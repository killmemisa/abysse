import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { test } from 'node:test'

const read = (file) =>
  fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8')

test('Windows package cannot inherit the upstream identity or updater', async () => {
  const app = JSON.parse(await read('src-tauri/tauri.conf.json'))
  const windows = JSON.parse(await read('src-tauri/tauri.windows.conf.json'))
  const permissions = JSON.parse(
    await read('src-tauri/capabilities/desktop.json'),
  )
  assert.equal(app.productName, 'Abysse')
  assert.equal(app.identifier, 'local.abysse.desktop')
  assert.equal(windows.identifier, app.identifier)
  assert.equal(app.plugins.updater, undefined)
  assert.equal(app.bundle.createUpdaterArtifacts, false)
  assert.deepEqual(app.plugins['deep-link'].desktop.schemes, ['abysse'])
  assert.ok(
    permissions.permissions.every(
      (p) => typeof p !== 'string' || !p.startsWith('updater:'),
    ),
  )
  assert.deepEqual(app.bundle.externalBin, [
    'sidecar/abysse-mihomo',
    'sidecar/abysse-mihomo-alpha',
  ])
})

test('Windows Alpha packages its own identity and service resources', async () => {
  const release = JSON.parse(await read('src-tauri/tauri.conf.json'))
  const alpha = JSON.parse(await read('src-tauri/tauri.alpha.conf.json'))
  assert.equal(alpha.productName, 'Abysse Alpha')
  assert.equal(alpha.mainBinaryName, 'abysse-alpha')
  assert.notEqual(alpha.identifier, release.identifier)
  assert.deepEqual(alpha.build.features, ['abysse-alpha'])
  assert.deepEqual(alpha.bundle.resources, { 'resources-alpha/': 'resources/' })
  assert.deepEqual(alpha.plugins['deep-link'].desktop.schemes, ['abysse-alpha'])
  assert.match(alpha.build.beforeBuildCommand, /VITE_ABYSSE_ALPHA=true/)
})

test('Windows installer cannot clean up another client or reset TCP/IP', async () => {
  const installer = await read('src-tauri/packages/windows/installer.nsi')
  assert.doesNotMatch(
    installer,
    /clash[-_ ](?:verge|meta)|koala|verge-mihomo|netsh\s+int\s+tcp/i,
  )
  assert.match(installer, /abysse_service/)
  assert.match(installer, /abysse-mihomo/)
  assert.doesNotMatch(
    installer,
    /(?:FindProcess|KillProcess)(?:CurrentUser)?\s+"abysse-(?:service|mihomo(?:-alpha)?)\.exe"/i,
  )
  assert.doesNotMatch(installer, /SimpleSC::RemoveService/i)
})

test('Windows maintenance separates service repair from explicit removal', async () => {
  const source = await read('src-tauri/packages/windows/installer.nsi')
  const installer = source.replaceAll('\r\n', '\n')
  const block = (start, end) => {
    const body = installer.split(`\n${start}\n`)[1]
    assert.ok(body, start)
    assert.ok(body.includes(`\n${end}`), end)
    return body.split(`\n${end}`, 1)[0]
  }
  const install = block('Section Install', 'SectionEnd')
  const remove = block('Section Uninstall', 'SectionEnd')
  const repair = block('!macro RepairAbysseService', '!macroend')
  const cleanup = block('!macro UninstallAbysseService', '!macroend')
  const verify = block('!macro VerifyPackagePaths Mode', '!macroend')
  const fail = block('!macro FailMaintenance Message', '!macroend')

  assert.ok(install.includes('!insertmacro VerifyPackagePaths "install"'))
  assert.match(install, /!insertmacro RepairAbysseService/)
  assert.doesNotMatch(
    install,
    /UninstallAbysseService|DeleteLaunchTask|DeleteRegValue.*\\Run|schtasks\.exe|Delete .*\$APPDATA/i,
  )
  assert.match(repair, /--repair-if-installed/)
  for (const [core, digest] of [
    ['abysse-mihomo.exe', '${MIHOMO_SHA256}'],
    ['abysse-mihomo-alpha.exe', '${MIHOMO_ALPHA_SHA256}'],
  ]) {
    assert.ok(repair.includes(`--install-core "$INSTDIR\\${core}" --sha256 "${digest}"`))
  }
  assert.match(cleanup, /\$MaintenanceDir\\abysse-service-uninstall\.exe/i)
  assert.doesNotMatch(cleanup, /\$INSTDIR\\resources\\abysse-service-uninstall\.exe/i)
  const firstRemoval = remove.search(
    /^\s*(?:Delete(?:RegKey|RegValue)?|RMDir|!insertmacro Delete(?:LaunchTask|ProductFile))\s/im,
  )
  assert.ok(firstRemoval >= 0)
  const preflight = remove.slice(0, firstRemoval)
  assert.ok(preflight.includes('!insertmacro VerifyPackagePaths "remove"'))
  assert.ok(preflight.includes('!insertmacro UninstallAbysseService'))
  assert.ok(verify.includes('File "/oname=verify.exe" "${SERVICE_INSTALL_SOURCE}"'))
  assert.doesNotMatch(verify, /SERVICE_UNINSTALL_SOURCE/)
  for (const body of [repair, cleanup]) {
    assert.match(body, /nsExec::ExecToLog '[^\n]+'\s+Pop \$0/)
    assert.match(body, /\$\{If\} \$0 != "0"\s+(?:!insertmacro RemoveMaintenanceDirectory\s+)?!insertmacro FailMaintenance/)
  }
  assert.match(fail, /SetErrorLevel 2\s+Quit/)
})

test('Windows setup installs into one protected directory and trusts nothing in a former one', async () => {
  const setup = (await read('src-tauri/packages/windows/installer.nsi')).replaceAll('\r\n', '\n')
  const block = (start, end) => setup.split(`\n${start}\n`)[1].split(`\n${end}`, 1)[0]
  // A folder made in a drive root lets every user change it: neither a page, the setup window
  // nor a remembered location may lead there.
  assert.match(setup, /!define MUI_PAGE_CUSTOMFUNCTION_PRE Skip\n!insertmacro MUI_PAGE_DIRECTORY/)
  const window = block('Function UiChooseInstall', 'FunctionEnd')
  assert.equal(window.match(/--mode install [^\n]*--dir-fixed'/g)?.length, 2)
  assert.doesNotMatch(window, /WM_GETTEXT|StrCpy \$INSTDIR/)
  const start = block('Function .onInit', 'FunctionEnd')
  assert.doesNotMatch(start, /StrCpy \$INSTDIR \$(?!DefaultInstallDir)|MANUPRODUCTKEY\}" ""/)
  assert.match(
    block('Function CheckInstallDirectory', 'FunctionEnd'),
    /\$\{If\} \$INSTDIR != \$DefaultInstallDir\s+!insertmacro FailMaintenance "\$\(installDirFixed\)"/,
  )
  // Any user may have written to the former directory: setup deletes its own files there by
  // name and neither runs anything from it elevated nor removes it with what it does not know.
  const former = block('!macro RemoveFormerInstallation', '!macroend')
  assert.doesNotMatch(former, /Exec|RunAsUser|RMDir \/r|^\s*(?:File|Call) /m)
  assert.match(former, /\$\{If\} \$R0 == 0\s+Delete "\$FormerInstallDir\\/)
  assert.match(block('Section Install', 'SectionEnd'), /"PendingInstall"[\s\S]+!insertmacro RemoveFormerInstallation/)
  assert.match(setup, /nsis_tauri_utils::RunAsUser "\$\{Dir\}\\\$\{MAINBINARYNAME\}\.exe" "--leave-for-setup"/)
  // The account's startup task and link handler keep naming the former directory until the
  // installed copy rewrites them: setup asks it to, with the argument that copy knows.
  assert.match(
    block('Section Install', 'SectionEnd'),
    /!insertmacro RemoveFormerInstallation[\s\S]+RunAsUser "\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe" "--moved-by-setup"/,
  )
  assert.match(await read('src-tauri/src/utils/schtasks.rs'), /MOVED_ARGUMENT: &str = "--moved-by-setup"/)
})

test('Windows full uninstall verifies the initiating account before accessing personal settings', async () => {
  const setup = (await read('src-tauri/packages/windows/installer.nsi')).replaceAll('\r\n', '\n')
  const launcher = await read('vendor/abysse-service/src/bin/installer/user_launcher.rs')
  const worker = setup.split('\nSection Uninstall\n')[1].split('\nSectionEnd')[0]
  const personal = setup.split('\n!macro CleanUninstallProfile\n')[1].split('\n!macroend')[0]
  const maintenance = setup.split('\nFunction RunPackagedUninstaller\n')[1].split('\nFunctionEnd')[0]
  assert.match(setup, /"UninstallString".*resources\\abysse-service-install\.exe.* --launch-product-uninstall"/)
  assert.match(setup, /CreateShortcut .*?resources\\abysse-service-install\.exe" "--launch-product-uninstall"/)
  assert.match(setup, /CopyFileW\(w "\$MaintenanceDir\\remove\.lnk", w "\$\{UNINSTALL_MENU_LINK\}", i 1\)/)
  // The common Start menu is writable by administrators only, so the link is removed by its name.
  const removeLink = setup.split('\nFunction un.RemoveUninstallMenuShortcut\n')[1].split('\nFunctionEnd')[0]
  assert.equal(removeLink.trim(), '!insertmacro DeleteProductFile "${UNINSTALL_MENU_LINK}"')
  assert.match(worker, /Call un\.RemoveUninstallMenuShortcut\s+!insertmacro DeleteProductRegistration/)
  assert.doesNotMatch(setup, /!define MUI_LANGDLL_REGISTRY_ROOT|!insertmacro MUI_UNGETLANGUAGE|QuietUninstallString/)
  assert.doesNotMatch(worker, /HKCU|0x80000001|DeleteLaunchTask|schtasks\.exe/i)
  assert.match(worker, /!insertmacro UninstallAbysseService\s+!insertmacro CleanUninstallProfile/)
  assert.match(personal, /StrCpy \$PersonalCleanupStatus 20\s+\$\{If\} \$PersonalGrant != ""/)
  // The setup window makes the run silent once the user has chosen: the choice may not depend on ${Silent}.
  assert.match(personal, /\$\{If\} \$PassiveMode != 1\s+\$\{AndIf\} \$DeleteAppDataCheckboxState == 1\s+StrCpy \$1 "remove"/)
  assert.doesNotMatch(personal, /\$\{(?:If|IfNot|AndIf|AndIfNot|OrIf|OrIfNot)\} \$\{Silent\}/)
  assert.match(personal, /--cleanup-uninstall-profile \$PersonalGrant \$1/)
  assert.doesNotMatch(personal, /FailMaintenance|Quit/)
  const personalShell = worker.match(/^\s*!insertmacro (?:UnpinShortcut|DeleteAppUserModelId).*$/gm)
  assert.equal(personalShell?.length, 4)
  for (const action of personalShell) {
    assert.ok(worker.includes('${If} $PersonalCleanupStatus == 0\n' + action))
  }
  const deregister = worker.indexOf('!insertmacro DeleteProductRegistration')
  const removeLauncher = worker.indexOf('!insertmacro DeleteProductFile "$INSTDIR\\resources\\abysse-service-install.exe"')
  const removeRecovery = worker.indexOf('!insertmacro DeleteProductFile "$INSTDIR\\uninstall.exe"')
  assert.ok(deregister >= 0 && deregister < removeLauncher && removeLauncher < removeRecovery)
  assert.ok(worker.includes('!if "{{this.[1]}}" != "resources\\abysse-service-install.exe"'))
  assert.match(worker.slice(removeRecovery), /SetErrorLevel \$PersonalCleanupStatus/)
  assert.match(maintenance, /ExecWait .* _\?=\$RegisteredInstallDir' \$ReinstallPageCheck/)
  assert.match(maintenance, /SetErrorLevel \$ReinstallPageCheck\s+Quit/)
  assert.ok(launcher.indexOf('verify_package_paths(') < launcher.indexOf('user_data::issue_grant()'))
  assert.ok(launcher.indexOf('user_data::issue_grant()') < launcher.indexOf('ShellExecuteExW(&mut request)'))
  // Without a grant only an interactive run asks for one, for the account at the desktop.
  const desktop = setup.split('\nFunction un.IssueDesktopGrant\n')[1].split('\nFunctionEnd')[0]
  assert.match(desktop, /\$\{If\} \$PersonalGrant != ""\s+\$\{OrIf\} \$\{Silent\}\s+\$\{OrIf\} \$PassiveMode == 1\s+Return/)
  assert.match(setup, /Call un\.IssueDesktopGrant\s+!ifdef SETUP_UI_EXE\s+Call un\.UiChooseUninstall/)
})

test('Supported builds pin their cores and use the service source from this fork', async () => {
  const manifest = JSON.parse(await read('abysse-build.json'))
  const cargo = await read('src-tauri/Cargo.toml')
  const prebuild = await read('scripts/prebuild.mjs')
  assert.deepEqual(Object.keys(manifest.mihomo.artifacts).sort(), [
    'aarch64-apple-darwin',
    'x86_64-pc-windows-msvc',
  ])
  assert.match(manifest.mihomo.version, /^v\d+\.\d+\.\d+$/)
  for (const artifact of Object.values(manifest.mihomo.artifacts)) {
    assert.match(artifact.sha256, /^[a-f0-9]{64}$/)
    assert.ok(artifact.archive.includes(manifest.mihomo.version))
  }
  assert.equal(
    manifest.mihomo.artifacts['aarch64-apple-darwin'].archive,
    `mihomo-darwin-arm64-${manifest.mihomo.version}.gz`,
  )
  assert.match(
    cargo,
    /clash_verge_service_ipc = \{ path = "\.\.\/vendor\/abysse-service"/,
  )
  assert.doesNotMatch(
    prebuild,
    /releases\/latest\/download\/version\.txt|Prerelease-Alpha/,
  )
})

test('macOS package isolates its identity and signs all service executables', async () => {
  const mac = JSON.parse(await read('src-tauri/tauri.macos.conf.json'))
  assert.equal(mac.productName, 'Abysse')
  assert.equal(mac.identifier, 'local.abysse.desktop')
  assert.equal(mac.bundle.macOS.minimumSystemVersion, '26.0')
  assert.ok(mac.bundle.macOS.signingIdentity)
  assert.deepEqual(mac.bundle.externalBin, [
    'sidecar/abysse-mihomo',
    'sidecar/abysse-mihomo-alpha',
    'sidecar/abysse-service',
    'sidecar/abysse-service-install',
    'sidecar/abysse-service-uninstall',
  ])
  assert.ok(mac.bundle.resources.every((file) => !file.endsWith('.exe')))
  assert.ok(!mac.bundle.icon.includes('icons/Assets.car'))
  for (const file of [
    'src-tauri/packages/macos/info_merge.plist',
    'src-tauri/packages/macos/entitlements.plist',
    'vendor/abysse-service/src/bin/shared/mod.rs',
    'src-tauri/src/core/service.rs',
  ]) {
    assert.doesNotMatch(
      await read(file),
      /io\.github\.clash(?:verge|[-.]verge)/,
    )
  }
})

test('WebView can reach only the files and hosts the frontend uses', async () => {
  const app = JSON.parse(await read('src-tauri/tauri.conf.json'))
  const desktop = JSON.parse(await read('src-tauri/capabilities/desktop.json'))
  const migrated = JSON.parse(
    await read('src-tauri/capabilities/migrated.json'),
  )
  const granted = (capability, plugin) =>
    capability.permissions.filter((permission) =>
      (permission.identifier ?? permission).startsWith(`${plugin}:`),
    )
  // Icons live in the data directory, which each build names after its APP_ID.
  const appIds = [
    ...(await read('src-tauri/src/utils/dirs.rs')).matchAll(
      /static APP_ID: &str = "([^"]+)"/g,
    ),
  ]
    .map(([, id]) => id)
    .sort()
  const services = (await read('src/services/api.ts'))
    .split('const IP_CHECK_SERVICES')[1]
    .split('export const getIpInfo')[0]
    .matchAll(/url: '([^']+)'/g)

  assert.deepEqual(granted(migrated, 'fs'), [
    { identifier: 'fs:allow-read-text-file', allow: ['**/*.yaml', '**/*.yml'] },
    {
      identifier: 'fs:allow-exists',
      allow: appIds.map((id) => `$DATA/${id}/icons/*`),
    },
  ])
  assert.deepEqual(
    app.app.security.assetProtocol.scope.allow,
    appIds.map((id) => `$DATA/${id}/icons/**`),
  )
  assert.deepEqual(
    granted(desktop, 'http').flatMap((permission) => permission.allow ?? []),
    [...services].map(([, url]) => ({ url })),
  )
})
