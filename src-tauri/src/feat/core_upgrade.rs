//! Manual stable Mihomo updates with a persistent, verified rollback copy.

use crate::{
    config::Config,
    core::{CoreManager, handle::Handle, manager::RunningMode},
    utils::{
        dirs,
        network::{NetworkManager, ProxyType},
    },
};
use anyhow::{Context as _, Result, anyhow, bail, ensure};
use clash_verge_logging::{Type, logging};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use std::{
    fs::File,
    io::{Read as _, Write as _},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

const RELEASE_API: &str = "https://api.github.com/repos/MetaCubeX/mihomo/releases";
const RELEASE_DOWNLOAD: &str = "https://github.com/MetaCubeX/mihomo/releases/download";
const CORE_NAME: &str = "abysse-mihomo";
const MAX_PACKAGE_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXECUTABLE_BYTES: u64 = 128 * 1024 * 1024;
static UPGRADE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static STAGING_GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreUpdateState {
    pub current_version: String,
    pub previous_version: Option<String>,
    pub can_rollback: bool,
    pub busy: bool,
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CoreUpdateCheck {
    #[serde(flatten)]
    pub state: CoreUpdateState,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct CoreUpgradeReport {
    pub upgraded: bool,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct StoredCore {
    version: String,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CoreManifest {
    active: StoredCore,
    previous: Option<StoredCore>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RecoveryRecord {
    restore: StoredCore,
    before: CoreManifest,
}

impl RecoveryRecord {
    fn restored_manifest(&self) -> CoreManifest {
        if self.restore == self.before.active {
            self.before.clone()
        } else {
            CoreManifest {
                active: self.restore.clone(),
                previous: self
                    .before
                    .previous
                    .clone()
                    .filter(|previous| previous != &self.restore),
            }
        }
    }
}

#[derive(Debug, Deserialize)]
struct ReleaseAsset {
    name: String,
    browser_download_url: String,
    digest: Option<String>,
    size: usize,
}

#[derive(Debug, Deserialize)]
struct Release {
    tag_name: String,
    prerelease: bool,
    draft: bool,
    assets: Vec<ReleaseAsset>,
}

struct VerifiedRelease {
    version: String,
    url: String,
    sha256: String,
    size: usize,
}

#[derive(Clone, Copy)]
enum CorePackage {
    WindowsX64,
    MacArm64,
}

impl CorePackage {
    const fn current() -> Option<Self> {
        if cfg!(all(windows, target_arch = "x86_64")) {
            Some(Self::WindowsX64)
        } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            Some(Self::MacArm64)
        } else {
            None
        }
    }

    fn asset_name(self, version: &str) -> String {
        match self {
            Self::WindowsX64 => format!("mihomo-windows-amd64-v2-{version}.zip"),
            Self::MacArm64 => format!("mihomo-darwin-arm64-{version}.gz"),
        }
    }
}

fn stable_version(value: &str) -> Option<[u64; 3]> {
    let parts = value.strip_prefix('v')?.split('.').collect::<Vec<_>>();
    if parts.len() != 3
        || parts
            .iter()
            .any(|part| part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    Some([parts[0].parse().ok()?, parts[1].parse().ok()?, parts[2].parse().ok()?])
}

fn is_newer(candidate: &str, installed: &str) -> bool {
    stable_version(candidate).is_some_and(|next| stable_version(installed).is_none_or(|current| next > current))
}

fn valid_sha256(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn hex_digest(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn binary_name(core: &str) -> String {
    format!("{core}{}", std::env::consts::EXE_SUFFIX)
}

fn bundled_path(core: &str) -> Result<PathBuf> {
    ensure!(
        crate::config::IVerge::VALID_CLASH_CORES.contains(&core),
        "unsupported core name"
    );
    Ok(std::env::current_exe()?.with_file_name(binary_name(core)))
}

fn store_root() -> Result<PathBuf> {
    Ok(dirs::app_home_dir()?.join("core-updates"))
}

fn manifest_path(root: &Path) -> PathBuf {
    root.join("current.json")
}

fn recovery_path(root: &Path) -> PathBuf {
    root.join("pending-rollback.json")
}

fn read_recovery(root: &Path) -> Result<Option<RecoveryRecord>> {
    match std::fs::read(recovery_path(root)) {
        Ok(bytes) => {
            ensure!(bytes.len() <= 4096, "core recovery record is too large");
            Ok(Some(serde_json::from_slice(&bytes)?))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn clear_recovery(root: &Path) -> Result<()> {
    match std::fs::remove_file(recovery_path(root)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).context("could not commit core change: recovery record is still present"),
    }
}

fn read_manifest(root: &Path) -> Result<Option<CoreManifest>> {
    match std::fs::read(manifest_path(root)) {
        Ok(bytes) => {
            ensure!(bytes.len() <= 4096, "core update manifest is too large");
            Ok(Some(
                serde_json::from_slice(&bytes).context("invalid core update manifest")?,
            ))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn stored_path(root: &Path, core: &StoredCore) -> Result<PathBuf> {
    ensure!(stable_version(&core.version).is_some(), "invalid stored core version");
    ensure!(valid_sha256(&core.sha256), "invalid stored core digest");
    Ok(root.join(&core.sha256).join(binary_name(CORE_NAME)))
}

fn hash_file(path: &Path) -> Result<String> {
    let metadata = std::fs::symlink_metadata(path)?;
    ensure!(metadata.file_type().is_file(), "core must be an ordinary file");
    ensure!(
        metadata.len() > 0 && metadata.len() <= MAX_EXECUTABLE_BYTES,
        "invalid core size"
    );
    let mut source = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0_u8; 65536].into_boxed_slice();
    loop {
        let length = source.read(&mut buffer)?;
        if length == 0 {
            break;
        }
        hash.update(&buffer[..length]);
    }
    Ok(hex_digest(&hash.finalize()))
}

fn verified_stored_path(root: &Path, core: &StoredCore) -> Result<PathBuf> {
    let path = stored_path(root, core)?;
    ensure!(hash_file(&path)? == core.sha256, "stored core checksum mismatch");
    Ok(path)
}

/// The bundle remains intact even in Program Files; only a verified update overrides it.
pub fn active_core_path(core: &str) -> Result<PathBuf> {
    let bundled = bundled_path(core)?;
    if core != CORE_NAME || CorePackage::current().is_none() {
        return Ok(bundled);
    }
    let selected = (|| -> Result<Option<PathBuf>> {
        let root = store_root()?;
        read_manifest(&root)?
            .map(|manifest| verified_stored_path(&root, &manifest.active))
            .transpose()
    })();
    match selected {
        Ok(Some(path)) => Ok(path),
        Ok(None) => Ok(bundled),
        Err(error) => {
            logging!(warn, Type::Core, "Invalid managed core; using bundled core: {error:#}");
            Ok(bundled)
        }
    }
}

pub async fn core_update_state() -> Result<CoreUpdateState> {
    let core = Config::verge().await.latest_arc().get_valid_clash_core();
    let root = store_root()?;
    let manifest = read_manifest(&root).ok().flatten();
    let path = active_core_path(&core)?;
    // Read the file rather than the live API so rollback remains available after a failed start.
    let current_version = read_core_version(&path).await.unwrap_or_else(|_| {
        manifest
            .as_ref()
            .map_or_else(|| "unknown".to_owned(), |manifest| manifest.active.version.clone())
    });
    let previous = read_recovery(&root)
        .ok()
        .flatten()
        .map(|record| record.restore)
        .or_else(|| manifest.and_then(|manifest| manifest.previous))
        .filter(|previous| core == CORE_NAME && verified_stored_path(&root, previous).is_ok());
    Ok(CoreUpdateState {
        previous_version: previous.as_ref().map(|previous| previous.version.clone()),
        can_rollback: previous.is_some(),
        current_version,
        busy: UPGRADE_LOCK.try_lock().is_err(),
    })
}

pub async fn check_core_update() -> Result<CoreUpdateCheck> {
    supported_core().await?;
    let (_, release) = fetch_release(None).await?;
    let state = core_update_state().await?;
    Ok(CoreUpdateCheck {
        update_available: is_newer(&release.version, &state.current_version),
        latest_version: release.version.clone(),
        release_url: format!("https://github.com/MetaCubeX/mihomo/releases/tag/{}", release.version),
        state,
    })
}

async fn supported_core() -> Result<()> {
    ensure!(
        CorePackage::current().is_some(),
        "manual core updates support Windows x64 and macOS Apple Silicon"
    );
    ensure!(
        Config::verge().await.latest_arc().get_valid_clash_core() == CORE_NAME,
        "switch to the stable Mihomo core before updating"
    );
    Ok(())
}

fn verify_release(release: Release, expected: Option<&str>) -> Result<VerifiedRelease> {
    ensure!(
        !release.draft && !release.prerelease,
        "only stable public releases are accepted"
    );
    ensure!(
        stable_version(&release.tag_name).is_some(),
        "invalid stable release version"
    );
    ensure!(
        expected.is_none_or(|expected| expected == release.tag_name),
        "release version changed"
    );
    let name = CorePackage::current()
        .context("unsupported core platform")?
        .asset_name(&release.tag_name);
    let url = format!("{RELEASE_DOWNLOAD}/{}/{name}", release.tag_name);
    let asset = release
        .assets
        .into_iter()
        .find(|asset| asset.name == name)
        .context("official package for this platform is unavailable")?;
    ensure!(
        asset.browser_download_url == url,
        "release asset URL is not the official versioned package"
    );
    let digest = asset
        .digest
        .as_deref()
        .and_then(|digest| digest.strip_prefix("sha256:"))
        .context("official package has no SHA-256 digest")?
        .to_ascii_lowercase();
    ensure!(valid_sha256(&digest), "invalid official package SHA-256 digest");
    ensure!(
        asset.size > 0 && asset.size <= MAX_PACKAGE_BYTES,
        "unexpected official package size"
    );
    Ok(VerifiedRelease {
        version: release.tag_name,
        url,
        sha256: digest,
        size: asset.size,
    })
}

async fn fetch_release(version: Option<&str>) -> Result<(ProxyType, VerifiedRelease)> {
    if let Some(version) = version {
        ensure!(stable_version(version).is_some(), "invalid requested version");
    }
    let endpoint = version.map_or_else(
        || format!("{RELEASE_API}/latest"),
        |version| format!("{RELEASE_API}/tags/{version}"),
    );
    let mut last_error = anyhow!("could not reach the official release API");
    for proxy in [ProxyType::Localhost, ProxyType::System, ProxyType::None] {
        let response = NetworkManager::new()
            .get_bytes(&endpoint, proxy, Some(20), 4 * 1024 * 1024)
            .await;
        match response.and_then(|body| verify_release(serde_json::from_slice(&body)?, version)) {
            Ok(release) => return Ok((proxy, release)),
            Err(error) => last_error = error,
        }
    }
    Err(last_error.context("failed to check official Mihomo releases"))
}

pub async fn install_core_update(expected_version: &str) -> Result<CoreUpgradeReport> {
    let _serialized = UPGRADE_LOCK
        .try_lock()
        .map_err(|_| anyhow!("another core update or rollback is in progress"))?;
    supported_core().await?;
    let root = store_root()?;
    std::fs::create_dir_all(&root).context("cannot create the Abysse core update directory")?;
    let installed_path = active_core_path(CORE_NAME)?;
    let installed_version = read_core_version(&installed_path)
        .await
        .context("cannot verify the current core for backup; use rollback if available")?;
    if !matches!(*CoreManager::global().get_running_mode(), RunningMode::NotRunning) {
        verify_running_version(&installed_version)
            .await
            .context("selected core differs from the running version; restart Abysse before updating")?;
    }
    let (proxy, release) = fetch_release(Some(expected_version)).await?;
    if !is_newer(&release.version, &installed_version) {
        return Ok(CoreUpgradeReport {
            upgraded: false,
            from: installed_version.clone(),
            to: installed_version,
        });
    }
    let package = NetworkManager::new()
        .get_bytes(&release.url, proxy, Some(300), MAX_PACKAGE_BYTES)
        .await?;
    verify_package(&package, &release)?;
    let staged = stage_package(&root, &package)?;
    ensure!(
        read_core_version(&staged.0).await? == release.version,
        "downloaded executable version does not match its release"
    );
    validate_candidate_config(&staged.0).await?;
    let candidate = store_binary(&root, &staged.0, &release.version)?;
    let previous = store_binary(&root, &installed_path, &installed_version)?;
    apply_core_change(&root, &candidate, &previous, Some(previous.clone()), &previous).await?;
    logging!(
        info,
        Type::Core,
        "Mihomo updated from {installed_version} to {}",
        release.version
    );
    Ok(CoreUpgradeReport {
        upgraded: true,
        from: installed_version,
        to: release.version,
    })
}

pub async fn rollback_core_update() -> Result<CoreUpgradeReport> {
    let _serialized = UPGRADE_LOCK
        .try_lock()
        .map_err(|_| anyhow!("another core update or rollback is in progress"))?;
    supported_core().await?;
    let root = store_root()?;
    let manifest = read_manifest(&root)?.context("no previous core is saved")?;
    let recovery = read_recovery(&root)?;
    let next_previous = recovery.as_ref().and_then(|record| record.restored_manifest().previous);
    let previous = recovery
        .map(|record| record.restore)
        .or(manifest.previous)
        .context("no previous core is saved")?;
    let previous_path = verified_stored_path(&root, &previous)?;
    ensure!(
        read_core_version(&previous_path).await? == previous.version,
        "previous core version does not match its backup"
    );
    let current = manifest.active;
    // A corrupt current executable must not make a verified rollback inaccessible.
    apply_core_change(&root, &previous, &current, next_previous, &previous).await?;
    Ok(CoreUpgradeReport {
        upgraded: true,
        from: current.version,
        to: previous.version,
    })
}

fn verify_package(package: &[u8], release: &VerifiedRelease) -> Result<()> {
    ensure!(package.len() == release.size, "downloaded core package size mismatch");
    ensure!(
        hex_digest(&Sha256::digest(package)) == release.sha256,
        "downloaded core package SHA-256 mismatch"
    );
    Ok(())
}

struct StagedFile(PathBuf);
impl Drop for StagedFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn new_staged_file(root: &Path, suffix: &str) -> Result<(StagedFile, File)> {
    for _ in 0..32 {
        let generation = STAGING_GENERATION.fetch_add(1, Ordering::Relaxed);
        let path = root.join(format!(".stage-{}-{generation}.{suffix}", std::process::id()));
        match File::options().create_new(true).write(true).open(&path) {
            Ok(file) => return Ok((StagedFile(path), file)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.into()),
        }
    }
    bail!("cannot create a unique core staging file")
}

fn stage_package(root: &Path, package: &[u8]) -> Result<StagedFile> {
    stage_platform_package(
        root,
        package,
        CorePackage::current().context("unsupported core platform")?,
    )
}

fn stage_platform_package(root: &Path, package: &[u8], platform: CorePackage) -> Result<StagedFile> {
    if matches!(platform, CorePackage::MacArm64) {
        let mut decoder = flate2::read::GzDecoder::new(package);
        let mut header = [0_u8; 8];
        decoder.read_exact(&mut header).context("invalid macOS core package")?;
        // MH_MAGIC_64 and CPU_TYPE_ARM64, little-endian. Never execute an Intel or universal core.
        ensure!(
            header == [0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1],
            "core is not an ARM64 Mach-O executable"
        );
        let (staged, mut file) = new_staged_file(root, "bin")?;
        file.write_all(&header)?;
        let size = std::io::copy(
            &mut decoder.take(MAX_EXECUTABLE_BYTES - header.len() as u64 + 1),
            &mut file,
        )?;
        ensure!(
            size + header.len() as u64 <= MAX_EXECUTABLE_BYTES,
            "unpacked core exceeds size limit"
        );
        make_executable(&file)?;
        file.sync_all()?;
        return Ok(staged);
    }
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(package))?;
    ensure!(archive.len() == 1, "core package must contain exactly one executable");
    let entry = archive.by_index(0)?;
    ensure!(
        !entry.is_dir()
            && entry
                .enclosed_name()
                .is_some_and(|path| path.components().count() == 1 && path.extension().is_some_and(|ext| ext == "exe")),
        "invalid core archive entry"
    );
    ensure!(
        entry.size() > 0 && entry.size() <= MAX_EXECUTABLE_BYTES,
        "invalid unpacked core size"
    );
    let (staged, mut file) = new_staged_file(root, "exe")?;
    let size = std::io::copy(&mut entry.take(MAX_EXECUTABLE_BYTES + 1), &mut file)?;
    ensure!(size <= MAX_EXECUTABLE_BYTES, "unpacked core exceeds size limit");
    file.sync_all()?;
    Ok(staged)
}

#[cfg_attr(
    not(unix),
    expect(
        clippy::missing_const_for_fn,
        clippy::unnecessary_wraps,
        reason = "The Unix variant sets permissions fallibly; the signature is shared"
    )
)]
fn make_executable(file: &File) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        file.set_permissions(std::fs::Permissions::from_mode(0o755))?;
    }
    #[cfg(not(unix))]
    let _ = file;
    Ok(())
}

fn store_binary(root: &Path, source: &Path, version: &str) -> Result<StoredCore> {
    let core = StoredCore {
        version: version.to_owned(),
        sha256: hash_file(source)?,
    };
    let target = stored_path(root, &core)?;
    if target.exists() {
        verified_stored_path(root, &core)?;
        return Ok(core);
    }
    let directory = target.parent().context("core directory is missing")?;
    std::fs::create_dir_all(directory)?;
    let (staged, mut out) = new_staged_file(directory, "exe")?;
    let mut input = File::open(source)?;
    std::io::copy(&mut input, &mut out)?;
    make_executable(&out)?;
    out.sync_all()?;
    drop(out);
    ensure!(
        hash_file(&staged.0)? == core.sha256,
        "core changed while saving its backup"
    );
    std::fs::rename(&staged.0, &target)?;
    Ok(core)
}

fn write_manifest(root: &Path, manifest: &CoreManifest) -> Result<()> {
    write_json_atomic(root, &manifest_path(root), manifest)
}

fn write_json_atomic(root: &Path, target: &Path, value: &impl Serialize) -> Result<()> {
    let (staged, mut file) = new_staged_file(root, "json")?;
    file.write_all(&serde_json::to_vec(value)?)?;
    file.sync_all()?;
    drop(file);
    atomic_replace(&staged.0, target)?;
    Ok(())
}

#[cfg(windows)]
fn atomic_replace(source: &Path, destination: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt as _;
    use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW};
    let source = source.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let destination = destination.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    // SAFETY: Both buffers are NUL-terminated UTF-16 paths and remain alive for this call.
    if unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(windows))]
fn atomic_replace(source: &Path, destination: &Path) -> std::io::Result<()> {
    std::fs::rename(source, destination)
}

async fn read_core_version(path: &Path) -> Result<String> {
    let mut command = tokio::process::Command::new(path);
    command.arg("-v").kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(Duration::from_secs(8), command.output())
        .await
        .context("core version probe timed out")??;
    ensure!(output.status.success(), "core version probe failed");
    let output = String::from_utf8_lossy(&output.stdout);
    let version = output
        .split_whitespace()
        .nth(2)
        .context("unexpected core version output")?;
    ensure!(stable_version(version).is_some(), "core is not a stable release");
    Ok(version.to_owned())
}

async fn validate_candidate_config(path: &Path) -> Result<()> {
    let root = store_root()?;
    let (config, mut file) = new_staged_file(&root, "yaml")?;
    file.write_all(Config::runtime_config_yaml().await?.as_bytes())?;
    file.sync_all()?;
    drop(file);
    let mut command = tokio::process::Command::new(path);
    command
        .args(["-t", "-d"])
        .arg(dirs::app_home_dir()?)
        .arg("-f")
        .arg(&config.0)
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(Duration::from_secs(30), command.output())
        .await
        .context("new core config check timed out")??;
    ensure!(
        output.status.success(),
        "new core rejected the current configuration: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(())
}

async fn stage_service_core_if_needed(path: &Path, digest: &str) -> Result<()> {
    let requirements = [clash_verge_service_ipc::CoreRequirement {
        name: binary_name(CORE_NAME),
        sha256: Some(digest.to_owned()),
    }];
    let already_approved = tokio::time::timeout(
        Duration::from_secs(8),
        clash_verge_service_ipc::inspect_installation(&requirements),
    )
    .await
    .is_ok_and(|result| result.is_ok_and(|status| status.satisfies(&requirements)));
    if !already_approved {
        crate::core::service::stage_approved_core(path)?;
    }
    Ok(())
}

fn bundle_marker_path(root: &Path) -> PathBuf {
    root.join("bundled-version")
}

/// Drops the stored selection when an app update bundles a newer core, so the update takes effect.
/// Each bundled version is weighed once: a rollback below it afterwards is the user's choice.
fn retire_superseded_selection(root: &Path, bundled_version: &str) -> bool {
    let marker = bundle_marker_path(root);
    if std::fs::read_to_string(&marker).is_ok_and(|weighed| weighed == bundled_version) {
        return false;
    }
    let stored = read_manifest(root)
        .ok()
        .flatten()
        .map(|manifest| manifest.active.version)
        .filter(|stored| is_newer(bundled_version, stored));
    if let Some(stored) = &stored {
        if let Err(error) = std::fs::remove_file(manifest_path(root)) {
            logging!(warn, Type::Core, "Cannot retire stored Mihomo {stored}: {error}");
            return false;
        }
        logging!(
            info,
            Type::Core,
            "Bundled Mihomo {bundled_version} replaces stored {stored}"
        );
    }
    if let Err(error) = std::fs::write(&marker, bundled_version) {
        logging!(warn, Type::Core, "Cannot record the bundled core version: {error}");
    }
    stored.is_some()
}

pub async fn recover_interrupted_core_update() -> Result<()> {
    if CorePackage::current().is_none() || Config::verge().await.latest_arc().get_valid_clash_core() != CORE_NAME {
        return Ok(());
    }
    let root = store_root()?;
    if !manifest_path(&root).exists() && !recovery_path(&root).exists() {
        return Ok(());
    }
    let _serialized = UPGRADE_LOCK.lock().await;
    let Some(recovery) = read_recovery(&root)? else {
        if let Ok(bundled) = read_core_version(&bundled_path(CORE_NAME)?).await {
            retire_superseded_selection(&root, &bundled);
        }
        // App upgrades or antivirus removal can put the approved copy out of sync with the pointer.
        let path = active_core_path(CORE_NAME)?;
        #[cfg(any(windows, target_os = "macos"))]
        if crate::core::service::trusted_service_evidence()? {
            stage_service_core_if_needed(&path, &hash_file(&path)?)
                .await
                .context("selected core requires service approval before starting")?;
        }
        return Ok(());
    };
    let previous = &recovery.restore;
    let path = verified_stored_path(&root, previous)?;
    ensure!(
        read_core_version(&path).await? == previous.version,
        "interrupted update backup is invalid"
    );
    #[cfg(any(windows, target_os = "macos"))]
    if crate::core::service::trusted_service_evidence()? {
        stage_service_core_if_needed(&path, &previous.sha256)
            .await
            .context("interrupted core update requires recovery approval before starting")?;
    }
    write_manifest(&root, &recovery.restored_manifest())?;
    clear_recovery(&root)?;
    logging!(
        warn,
        Type::Core,
        "Recovered interrupted core update to {}",
        previous.version
    );
    Ok(())
}

async fn verify_running_version(version: &str) -> Result<()> {
    let running = tokio::time::timeout(Duration::from_secs(8), Handle::mihomo().get_version())
        .await
        .context("core readiness check timed out")??;
    ensure!(
        running.version == version,
        "running core does not match requested version"
    );
    Ok(())
}

async fn change_with_recovery<Change, ChangeFuture, Recover, RecoverFuture>(
    change: Change,
    recover: Recover,
) -> Result<()>
where
    Change: FnOnce() -> ChangeFuture,
    ChangeFuture: std::future::Future<Output = Result<()>>,
    Recover: FnOnce() -> RecoverFuture,
    RecoverFuture: std::future::Future<Output = Result<()>>,
{
    if let Err(error) = change().await {
        return match recover().await {
            Ok(()) => Err(error.context("core change failed; the previous core was restored")),
            Err(recovery) => Err(error.context(format!("core change failed and recovery needs attention: {recovery:#}; the saved previous core is retained for rollback"))),
        };
    }
    Ok(())
}

async fn apply_core_change(
    root: &Path,
    candidate: &StoredCore,
    current: &StoredCore,
    previous: Option<StoredCore>,
    recovery_target: &StoredCore,
) -> Result<()> {
    let target = verified_stored_path(root, candidate)?;
    let manager = CoreManager::global();
    ensure!(
        manager.try_start_config_update(),
        "configuration update is already running"
    );
    scopeguard::defer! { manager.finish_config_update(); }
    let _lifecycle = manager.lifecycle_lock.lock().await;
    supported_core().await?;
    let running_mode = *manager.get_running_mode();
    let verge = Config::verge().await.latest_arc();
    let selected = crate::core::kill_switch::selected(&verge);
    crate::core::kill_switch::check_request(selected)?;
    if selected {
        ensure!(running_mode != RunningMode::Sidecar, "A protected core update requires the channel service");
        crate::core::kill_switch::policy(
            true,
            crate::core::kill_switch::allows_local_network(&verge),
            &Config::runtime_config_yaml().await?,
        )?;
        if running_mode == RunningMode::Service {
            crate::core::kill_switch::confirm_enabled().await?;
        } else {
            crate::core::kill_switch::check_service().await?;
        }
    }
    let had_running_core = !matches!(running_mode, RunningMode::NotRunning);
    let required_mode = if matches!(running_mode, RunningMode::NotRunning)
        && Config::verge().await.latest_arc().enable_tun_mode.unwrap_or(false)
    {
        RunningMode::Service
    } else {
        running_mode
    };
    #[cfg(any(windows, target_os = "macos"))]
    let service_present = crate::core::service::trusted_service_evidence()?;
    #[cfg(not(any(windows, target_os = "macos")))]
    let service_present = false;
    let before = read_manifest(root)?.unwrap_or_else(|| CoreManifest {
        active: current.clone(),
        previous: None,
    });
    // Persist a usable rollback before a privileged copy or process interruption can happen.
    write_manifest(root, &before)?;
    write_json_atomic(
        root,
        &recovery_path(root),
        &RecoveryRecord {
            restore: recovery_target.clone(),
            before: before.clone(),
        },
    )?;
    // Cancelled administrator approval leaves the current process and pointer untouched.
    if service_present && let Err(error) = stage_service_core_if_needed(&target, &candidate.sha256).await {
        // Keep the recovery record: the elevated installer might have copied the file before failing.
        return Err(error.context("core approval failed; the current core has not been stopped"));
    }
    let next = CoreManifest {
        active: candidate.clone(),
        previous,
    };
    change_with_recovery(
        || async {
            manager.controlled_stop_core_inner().await?;
            write_manifest(root, &next)?;
            manager.start_after_core_file_change(required_mode).await?;
            verify_running_version(&candidate.version).await?;
            clear_recovery(root)?;
            Ok::<_, anyhow::Error>(())
        },
        || async {
            logging!(warn, Type::Core, "Core change failed; restoring previous version");
            manager.controlled_stop_core_inner().await?;
            let old_path = verified_stored_path(root, current)?;
            write_manifest(root, &before)?;
            if service_present {
                stage_service_core_if_needed(&old_path, &current.sha256).await?;
            }
            if had_running_core {
                manager.start_after_core_file_change(required_mode).await?;
                verify_running_version(&current.version).await?;
            }
            clear_recovery(root)?;
            Ok::<_, anyhow::Error>(())
        },
    )
    .await?;
    Handle::refresh_clash();
    Ok(())
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    struct TestRoot(PathBuf);
    impl TestRoot {
        fn new() -> Result<Self> {
            let root = std::env::temp_dir().join(format!(
                "abysse-core-update-test-{}-{}",
                std::process::id(),
                STAGING_GENERATION.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&root)?;
            Ok(Self(root))
        }
    }
    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn stable_versions_are_ordered_and_cannot_steer_urls() {
        assert!(is_newer("v1.20.0", "v1.19.32"));
        assert!(!is_newer("v1.19.31", "v1.19.32"));
        assert!(!is_newer("v1.19.32", "v1.19.32"));
        for value in [
            "",
            "../v1.2.3",
            "v1.2.3/extra",
            "alpha-abc",
            "v1.2.3-beta",
            "v1.2",
            "v1.2.3 ",
        ] {
            assert!(stable_version(value).is_none(), "{value}");
        }
    }

    fn release() -> Release {
        let name = CorePackage::current().unwrap().asset_name("v1.19.32");
        Release {
            tag_name: "v1.19.32".into(),
            prerelease: false,
            draft: false,
            assets: vec![ReleaseAsset {
                browser_download_url: format!("{RELEASE_DOWNLOAD}/v1.19.32/{name}"),
                name,
                digest: Some(format!("sha256:{}", "ab".repeat(32))),
                size: 123,
            }],
        }
    }

    #[test]
    fn only_official_stable_asset_with_digest_is_accepted() {
        assert!(verify_release(release(), Some("v1.19.32")).is_ok());
        let mut bad = release();
        bad.prerelease = true;
        assert!(verify_release(bad, None).is_err());
        let mut bad = release();
        bad.assets[0].browser_download_url = "https://example.invalid/core.zip".into();
        assert!(verify_release(bad, None).is_err());
        let mut bad = release();
        bad.assets[0].digest = None;
        assert!(verify_release(bad, None).is_err());
        assert!(verify_release(release(), Some("v1.19.31")).is_err());
    }

    #[test]
    fn corrupted_package_never_reaches_extraction() {
        let package = b"verified package";
        let release = VerifiedRelease {
            version: "v1.19.32".into(),
            url: String::new(),
            size: package.len(),
            sha256: hex_digest(&Sha256::digest(package)),
        };
        assert!(verify_package(package, &release).is_ok());
        assert!(verify_package(b"tampered package", &release).is_err());
    }

    #[test]
    fn store_preserves_previous_bytes_and_atomic_manifest_selects_rollback() -> Result<()> {
        let root = TestRoot::new()?;
        let source = root.0.join("source.exe");
        std::fs::write(&source, b"old trusted binary")?;
        let previous = store_binary(&root.0, &source, "v1.19.31")?;
        std::fs::write(&source, b"new trusted binary")?;
        let active = store_binary(&root.0, &source, "v1.19.32")?;
        write_manifest(
            &root.0,
            &CoreManifest {
                active: active.clone(),
                previous: Some(previous.clone()),
            },
        )?;
        assert_eq!(
            std::fs::read(verified_stored_path(&root.0, &previous)?)?,
            b"old trusted binary"
        );
        assert_eq!(read_manifest(&root.0)?.context("manifest missing")?.active, active);
        write_manifest(
            &root.0,
            &CoreManifest {
                active: previous.clone(),
                previous: None,
            },
        )?;
        assert_eq!(read_manifest(&root.0)?.context("manifest missing")?.active, previous);
        assert!(verified_stored_path(&root.0, &active).is_ok());
        Ok(())
    }

    #[test]
    fn tampered_backup_and_path_components_are_rejected() -> Result<()> {
        let root = TestRoot::new()?;
        let source = root.0.join("source.exe");
        std::fs::write(&source, b"old core")?;
        let mut backup = store_binary(&root.0, &source, "v1.19.31")?;
        std::fs::write(stored_path(&root.0, &backup)?, b"changed core")?;
        assert!(verified_stored_path(&root.0, &backup).is_err());
        backup.sha256 = "../elsewhere".into();
        assert!(stored_path(&root.0, &backup).is_err());
        Ok(())
    }

    fn transaction_fixture(root: &Path) -> Result<(StoredCore, StoredCore)> {
        let source = root.join("source.exe");
        std::fs::write(&source, b"previous core bytes")?;
        let previous = store_binary(root, &source, "v1.19.31")?;
        std::fs::write(&source, b"candidate core bytes")?;
        let candidate = store_binary(root, &source, "v1.19.32")?;
        Ok((previous, candidate))
    }

    #[tokio::test]
    async fn failed_start_restores_previous_pointer_and_binary() -> Result<()> {
        let root = TestRoot::new()?;
        let (previous, candidate) = transaction_fixture(&root.0)?;
        let before = CoreManifest {
            active: previous.clone(),
            previous: None,
        };
        let next = CoreManifest {
            active: candidate,
            previous: Some(previous.clone()),
        };
        write_json_atomic(
            &root.0,
            &recovery_path(&root.0),
            &RecoveryRecord {
                restore: previous.clone(),
                before: before.clone(),
            },
        )?;
        let error = change_with_recovery(
            || async {
                write_manifest(&root.0, &next)?;
                bail!("candidate failed its readiness check")
            },
            || async {
                verified_stored_path(&root.0, &previous)?;
                write_manifest(&root.0, &before)?;
                clear_recovery(&root.0)?;
                Ok(())
            },
        )
        .await
        .expect_err("failed start must be reported");
        assert!(format!("{error:#}").contains("previous core was restored"));
        assert_eq!(read_manifest(&root.0)?.context("manifest missing")?.active, previous);
        assert!(read_recovery(&root.0)?.is_none());
        Ok(())
    }

    #[tokio::test]
    async fn failed_recovery_keeps_durable_verified_rollback() -> Result<()> {
        let root = TestRoot::new()?;
        let (previous, candidate) = transaction_fixture(&root.0)?;
        let before = CoreManifest {
            active: previous.clone(),
            previous: None,
        };
        write_json_atomic(
            &root.0,
            &recovery_path(&root.0),
            &RecoveryRecord {
                restore: previous.clone(),
                before,
            },
        )?;
        let error = change_with_recovery(
            || async {
                write_manifest(
                    &root.0,
                    &CoreManifest {
                        active: candidate,
                        previous: Some(previous.clone()),
                    },
                )?;
                bail!("candidate failed to start")
            },
            || async { bail!("recovery approval cancelled") },
        )
        .await
        .expect_err("recovery failure must be reported");
        assert!(format!("{error:#}").contains("recovery needs attention"));
        let recovery = read_recovery(&root.0)?.context("rollback was lost")?;
        assert_eq!(recovery.restore, previous);
        assert!(verified_stored_path(&root.0, &recovery.restore).is_ok());
        Ok(())
    }

    #[tokio::test]
    async fn journal_commit_failure_cannot_report_update_success() -> Result<()> {
        let root = TestRoot::new()?;
        std::fs::create_dir(recovery_path(&root.0))?;
        let recovered = std::sync::atomic::AtomicBool::new(false);
        let result = change_with_recovery(
            || async { clear_recovery(&root.0) },
            || async {
                recovered.store(true, Ordering::Relaxed);
                Ok(())
            },
        )
        .await;
        assert!(result.is_err());
        assert!(recovered.load(Ordering::Relaxed));
        Ok(())
    }

    #[test]
    fn cancelled_update_preserves_older_rollback_on_next_start() -> Result<()> {
        let root = TestRoot::new()?;
        let (previous, current) = transaction_fixture(&root.0)?;
        let before = CoreManifest {
            active: current.clone(),
            previous: Some(previous.clone()),
        };
        write_manifest(&root.0, &before)?;
        write_json_atomic(
            &root.0,
            &recovery_path(&root.0),
            &RecoveryRecord {
                restore: current.clone(),
                before,
            },
        )?;
        let recovery = read_recovery(&root.0)?.context("journal missing")?;
        write_manifest(&root.0, &recovery.restored_manifest())?;
        let restored = read_manifest(&root.0)?.context("manifest missing")?;
        assert_eq!(restored.active, current);
        assert_eq!(restored.previous, Some(previous));
        let rolled_back = RecoveryRecord {
            restore: restored.previous.clone().context("previous missing")?,
            before: restored,
        }
        .restored_manifest();
        assert!(rolled_back.previous.is_none());
        Ok(())
    }

    #[test]
    fn a_newer_bundled_core_retires_the_stored_selection_once() -> Result<()> {
        let root = TestRoot::new()?;
        let (previous, current) = transaction_fixture(&root.0)?;
        write_manifest(
            &root.0,
            &CoreManifest {
                active: current,
                previous: Some(previous.clone()),
            },
        )?;
        for bundled in ["v1.19.31", "v1.19.32"] {
            assert!(!retire_superseded_selection(&root.0, bundled), "{bundled}");
        }
        assert!(read_manifest(&root.0)?.is_some());
        assert!(retire_superseded_selection(&root.0, "v1.19.34"));
        assert!(read_manifest(&root.0)?.is_none());
        // A rollback made under this bundle stays, although it is older than the bundle.
        write_manifest(
            &root.0,
            &CoreManifest {
                active: previous,
                previous: None,
            },
        )?;
        assert!(!retire_superseded_selection(&root.0, "v1.19.34"));
        assert!(read_manifest(&root.0)?.is_some());
        Ok(())
    }

    #[test]
    fn archive_paths_and_multiple_executables_are_rejected() -> Result<()> {
        let root = TestRoot::new()?;
        for names in [
            vec!["../unexpected.exe"],
            vec!["one.exe", "two.exe"],
            vec!["readme.txt"],
        ] {
            let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            for name in names {
                zip.start_file(name, zip::write::SimpleFileOptions::default())?;
                zip.write_all(b"MZ")?;
            }
            let package = zip.finish()?.into_inner();
            assert!(stage_platform_package(&root.0, &package, CorePackage::WindowsX64).is_err());
        }
        Ok(())
    }

    #[test]
    fn mac_package_requires_arm64_and_survives_backup() -> Result<()> {
        let root = TestRoot::new()?;
        let arm = [0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0, 0, 1, 0, 0, 0, 0];
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gzip.write_all(&arm)?;
        let package = gzip.finish()?;
        let staged = stage_platform_package(&root.0, &package, CorePackage::MacArm64)?;
        let stored = store_binary(&root.0, &staged.0, "v1.19.31")?;
        let backup = verified_stored_path(&root.0, &stored)?;
        assert_eq!(std::fs::read(&backup)?, arm);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(std::fs::metadata(&backup)?.permissions().mode() & 0o777, 0o755);
        }
        let mut intel = arm;
        intel[4] = 7;
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gzip.write_all(&intel)?;
        assert!(stage_platform_package(&root.0, &gzip.finish()?, CorePackage::MacArm64).is_err());
        assert!(stage_platform_package(&root.0, &package[..package.len() - 4], CorePackage::MacArm64).is_err());
        Ok(())
    }
}
