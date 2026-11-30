use super::{KillSwitchPolicy, windows};
use crate::core::{atomic_file, paths, platform_security, runtime_generation};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::PathBuf, time::Duration};
use tokio::sync::Mutex;

#[derive(Debug, PartialEq, Eq)]
enum Applied {
    Armed(ArmedState),
    Released(String),
}

type LastApplied = Option<Applied>;
static LAST_APPLIED: Mutex<LastApplied> = Mutex::const_new(None);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct ArmedState {
    owner: String,
    policy: KillSwitchPolicy,
    core: String,
}

trait Operations {
    fn read(&self) -> Result<Option<ArmedState>>;
    fn save(&mut self, state: Option<&ArmedState>) -> Result<()>;
    fn apply(&mut self, state: &ArmedState) -> Result<bool>;
    fn tunnel_present(&self, interface: &str) -> Result<bool>;
    fn ensure_released(&self) -> Result<()>;
    fn release_pending(&self) -> Result<bool>;
    fn begin_release(&mut self) -> Result<bool>;
    fn undo_begin_release(&mut self) -> Result<()>;
    fn finish_release(&mut self) -> Result<()>;
    fn release(&mut self) -> Result<()>;
}

struct Windows;

fn path() -> Result<PathBuf> {
    Ok(paths::service_paths()?.persistent_state_dir().join("kill-switch.json"))
}

fn read_saved(path: PathBuf) -> Result<Option<ArmedState>> {
    platform_security::secure_private_service_file_if_exists(&path)?;
    match fs::read(path) {
        Ok(bytes) => Ok(Some(
            serde_json::from_slice(&bytes).context("Invalid Kill switch state; protection was not released")?,
        )),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn remove_if_present(path: PathBuf) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

impl Operations for Windows {
    fn read(&self) -> Result<Option<ArmedState>> {
        read_saved(path()?)
    }

    fn save(&mut self, state: Option<&ArmedState>) -> Result<()> {
        let path = path()?;
        let Some(state) = state else {
            return remove_if_present(path).context("Could not remove saved Kill switch state");
        };
        paths::ensure_persistent_state_layout()?;
        let temporary = path.with_extension("json.pending");
        let mut file = fs::File::create(&temporary)?;
        file.write_all(&serde_json::to_vec(state)?)?;
        file.sync_all()?;
        drop(file);
        platform_security::secure_private_service_file_if_exists(&temporary)?;
        atomic_file::replace_windows(&temporary, &path)?;
        Ok(())
    }

    fn apply(&mut self, state: &ArmedState) -> Result<bool> {
        super::validate(Some(&state.policy))?;
        let core = runtime_generation::validate_core_path(&state.core)?;
        windows::apply(
            core.executable().to_str().context("Invalid Kill switch core path")?,
            &state.policy.interface,
            state.policy.allow_local_network,
        )
    }

    fn tunnel_present(&self, interface: &str) -> Result<bool> {
        Ok(windows::interface_luid(interface)?.is_some())
    }

    fn ensure_released(&self) -> Result<()> {
        windows::ensure_released()
    }

    fn release_pending(&self) -> Result<bool> {
        Ok(read_saved(path()?.with_extension("json.releasing"))?.is_some())
    }

    fn begin_release(&mut self) -> Result<bool> {
        let path = path()?;
        match atomic_file::replace_windows(&path, &path.with_extension("json.releasing")) {
            Ok(()) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error).context("Could not move Kill switch recovery state; filters retained"),
        }
    }

    fn undo_begin_release(&mut self) -> Result<()> {
        let path = path()?;
        Ok(atomic_file::replace_windows(
            &path.with_extension("json.releasing"),
            &path,
        )?)
    }

    fn finish_release(&mut self) -> Result<()> {
        let path = path()?;
        remove_if_present(path.with_extension("json.pending"))?;
        remove_if_present(path.with_extension("json.releasing"))
    }

    fn release(&mut self) -> Result<()> {
        windows::release()
    }
}

fn read_for_owner(ops: &impl Operations, last: &mut LastApplied, owner: &str) -> Result<Option<ArmedState>> {
    let saved = ops.read().inspect_err(|_| *last = None)?;
    ensure!(
        saved.as_ref().is_none_or(|state| state.owner == owner),
        "Kill switch belongs to another owner"
    );
    Ok(saved)
}

fn recover_pending_release(ops: &mut impl Operations, last: &mut LastApplied) -> Result<()> {
    if ops.release_pending().inspect_err(|_| *last = None)? {
        *last = None;
        // A legacy Alpha service may have written a newer policy during a downgrade.
        if ops.read()?.is_none() {
            ops.release()?;
        }
        ops.finish_release()?;
    }
    Ok(())
}

pub(super) fn last_applied(owner: &str) -> Option<bool> {
    let last = LAST_APPLIED.try_lock().ok()?;
    match last.as_ref()? {
        Applied::Armed(state) if state.owner == owner => Some(true),
        Applied::Released(released_by) if released_by == owner => Some(false),
        _ => None,
    }
}

pub(super) fn matches_applied(owner: &str, policy: &KillSwitchPolicy, core: &str) -> bool {
    LAST_APPLIED.try_lock().is_ok_and(|last| {
        matches!(last.as_ref(), Some(Applied::Armed(state))
            if state.owner == owner && state.policy == *policy && state.core == core)
    })
}

// Transfer the operation lock to the worker. A dropped IPC request cannot interrupt a
// file/WFP transition or let the next request overtake it on the blocking pool.
async fn run<T: Send + 'static>(operation: impl FnOnce(&mut LastApplied) -> Result<T> + Send + 'static) -> Result<T> {
    let mut guard = LAST_APPLIED.lock().await;
    tokio::task::spawn_blocking(move || {
        let mut last = guard.take();
        let result = operation(&mut last);
        *guard = last;
        result
    })
    .await
    .context("Kill switch worker did not finish")?
}

fn arm_policy<T>(
    ops: &mut impl Operations,
    last: &mut LastApplied,
    owner: &str,
    requested: Option<&KillSwitchPolicy>,
    core: &str,
    reserve: impl FnOnce() -> Result<T>,
) -> Result<Option<T>> {
    recover_pending_release(ops, last)?;
    let previous = read_for_owner(ops, last, owner)?;
    let Some(policy) = requested.or_else(|| previous.as_ref().map(|state| &state.policy)) else {
        return Ok(None);
    };
    *last = None;
    let reservation = reserve()?;
    if previous.is_none() {
        // A missing owner record does not transfer orphaned filters to the next caller.
        ops.ensure_released()?;
    }
    let state = ArmedState {
        owner: owner.into(),
        policy: policy.clone(),
        core: core.into(),
    };
    ops.save(Some(&state))?;
    if let Err(error) = ops.apply(&state) {
        ops.save(previous.as_ref())
            .with_context(|| format!("Could not roll back Kill switch intent after: {error:#}"))?;
        return Err(error);
    }
    *last = Some(Applied::Armed(state));
    Ok(Some(reservation))
}

pub(super) async fn arm<T: Send + 'static>(
    owner: &str,
    policy: Option<&KillSwitchPolicy>,
    core: &str,
    reserve: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<Option<T>> {
    let (owner, policy, core) = (owner.to_owned(), policy.cloned(), core.to_owned());
    run(move |last| {
        arm_policy(&mut Windows, last, &owner, policy.as_ref(), &core, || {
            runtime_generation::validate_core_path(&core)?;
            reserve()
        })
    })
    .await
}

fn restore_policy(ops: &mut impl Operations, last: &mut LastApplied) -> Result<()> {
    *last = None;
    recover_pending_release(ops, last)?;
    if let Some(state) = ops.read()? {
        ops.apply(&state)?;
        *last = Some(Applied::Armed(state));
    }
    Ok(())
}

pub(super) async fn restore() -> Result<()> {
    run(|last| restore_policy(&mut Windows, last)).await
}

fn refresh_once(ops: &mut impl Operations, last: &mut LastApplied, owner: &str) -> Result<bool> {
    recover_pending_release(ops, last)?;
    let Some(state) = read_for_owner(ops, last, owner)? else {
        return Ok(true);
    };
    *last = None;
    if ops.tunnel_present(&state.policy.interface)? && ops.apply(&state)? {
        *last = Some(Applied::Armed(state));
        return Ok(true);
    }
    Ok(false)
}

pub(super) async fn refresh_tunnel(owner: &str) -> Result<()> {
    for _ in 0..50 {
        let owner = owner.to_owned();
        if run(move |last| refresh_once(&mut Windows, last, &owner)).await? {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    anyhow::bail!("Kill switch TUN did not become available")
}

fn release_policy(ops: &mut impl Operations, last: &mut LastApplied, owner: Option<&str>) -> Result<()> {
    if let Some(owner) = owner {
        recover_pending_release(ops, last)?;
        let saved = read_for_owner(ops, last, owner)?;
        *last = None;
        if saved.is_none() {
            ops.ensure_released()?;
            *last = Some(Applied::Released(owner.to_owned()));
            return Ok(());
        }
    } else {
        // Only the elevated product uninstaller can recover orphaned filters or damaged state.
        *last = None;
    }
    let staged = ops.begin_release()?;
    ensure!(
        staged || owner.is_none(),
        "Kill switch recovery state disappeared before release"
    );
    if let Err(error) = ops.release() {
        if staged {
            ops.undo_begin_release()
                .with_context(|| format!("Could not roll back pending release after: {error:#}"))?;
        }
        return Err(error);
    }
    ops.finish_release()
        .context("Could not finish the pending Kill switch release")?;
    *last = owner.map(|owner| Applied::Released(owner.to_owned()));
    Ok(())
}

pub(super) async fn release(owner: Option<&str>) -> Result<()> {
    let owner = owner.map(str::to_owned);
    run(move |last| release_policy(&mut Windows, last, owner.as_deref())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Fake {
        saved: Option<ArmedState>,
        filters: Option<ArmedState>,
        releasing: Option<ArmedState>,
        writes: usize,
        wfp_calls: std::cell::Cell<usize>,
        apply_fails: bool,
        release_fails: bool,
        removal_fails: bool,
        cleanup_fails: bool,
        corrupt: bool,
        tun_visible: bool,
        tun_at_commit: bool,
    }

    impl Operations for Fake {
        fn read(&self) -> Result<Option<ArmedState>> {
            ensure!(!self.corrupt, "corrupt recovery file");
            Ok(self.saved.clone())
        }

        fn save(&mut self, state: Option<&ArmedState>) -> Result<()> {
            ensure!(state.is_some() || !self.removal_fails, "cannot remove intent");
            self.writes += 1;
            self.saved = state.cloned();
            Ok(())
        }

        fn apply(&mut self, state: &ArmedState) -> Result<bool> {
            self.wfp_calls.set(self.wfp_calls.get() + 1);
            ensure!(!self.apply_fails, "transaction aborted");
            self.filters = Some(state.clone());
            Ok(self.tun_at_commit)
        }

        fn tunnel_present(&self, _: &str) -> Result<bool> {
            Ok(self.tun_visible)
        }

        fn ensure_released(&self) -> Result<()> {
            self.wfp_calls.set(self.wfp_calls.get() + 1);
            ensure!(self.filters.is_none(), "orphaned filters");
            Ok(())
        }

        fn release_pending(&self) -> Result<bool> {
            Ok(self.releasing.is_some())
        }

        fn begin_release(&mut self) -> Result<bool> {
            ensure!(!self.removal_fails, "cannot move recovery state");
            if let Some(saved) = self.saved.take() {
                self.releasing = Some(saved);
                return Ok(true);
            }
            Ok(false)
        }

        fn undo_begin_release(&mut self) -> Result<()> {
            self.saved = self.releasing.take();
            Ok(())
        }

        fn finish_release(&mut self) -> Result<()> {
            ensure!(!self.cleanup_fails, "cannot remove marker");
            self.releasing = None;
            Ok(())
        }

        fn release(&mut self) -> Result<()> {
            self.wfp_calls.set(self.wfp_calls.get() + 1);
            ensure!(!self.release_fails, "WFP unavailable");
            self.filters = None;
            Ok(())
        }
    }

    fn arm_fake(ops: &mut Fake, last: &mut LastApplied) -> Result<()> {
        let policy = KillSwitchPolicy {
            interface: "TestTun".into(),
            allow_local_network: true,
        };
        assert_eq!(
            arm_policy(ops, last, "alice", Some(&policy), "first", || Ok(()))?,
            Some(())
        );
        Ok(())
    }

    #[test]
    fn clean_start_restore_and_refresh_leave_wfp_untouched() -> Result<()> {
        let mut ops = Fake::default();
        let mut last = None;
        restore_policy(&mut ops, &mut last)?;
        let reserved = arm_policy(&mut ops, &mut last, "alice", None, "unused", || -> Result<()> {
            panic!("unexpected execution reservation")
        })?;
        assert!(reserved.is_none());
        assert!(refresh_once(&mut ops, &mut last, "alice")?);
        assert_eq!((ops.writes, ops.wfp_calls.get()), (0, 0));
        assert_eq!(last, None);
        Ok(())
    }

    #[test]
    fn legacy_alpha_record_restores_with_its_original_owner() -> Result<()> {
        let old: ArmedState = serde_json::from_str(
            r#"{"owner":"alice","policy":{"interface":"AbysseAlpha"},"core":"C:\\test\\approved-core.exe"}"#,
        )?;
        let mut ops = Fake {
            saved: Some(old.clone()),
            ..Default::default()
        };
        let mut last = None;
        restore_policy(&mut ops, &mut last)?;
        assert_eq!(ops.filters, Some(old.clone()));
        assert!(release_policy(&mut ops, &mut last, Some("bob")).is_err());
        assert_eq!(last, Some(Applied::Armed(old)));
        Ok(())
    }

    #[test]
    fn restart_inherits_owner_policy_and_only_explicit_release_clears_it() -> Result<()> {
        let mut ops = Fake::default();
        let mut last = None;
        arm_fake(&mut ops, &mut last)?;
        assert_eq!(last, ops.saved.clone().map(Applied::Armed));
        let previous = ops.saved.clone();
        assert!(arm_policy(&mut ops, &mut last, "bob", None, "other", || Ok(())).is_err());
        assert!(release_policy(&mut ops, &mut last, Some("bob")).is_err());
        assert_eq!(last, previous.clone().map(Applied::Armed));
        assert_eq!(ops.saved, previous);
        assert_eq!(ops.filters, previous);

        assert!(
            arm_policy(&mut ops, &mut last, "alice", None, "second", || -> Result<()> {
                anyhow::bail!("busy")
            })
            .is_err()
        );
        assert_eq!(ops.saved, previous);
        assert_eq!(
            arm_policy(&mut ops, &mut last, "alice", None, "second", || Ok(7))?,
            Some(7)
        );
        assert_eq!(ops.filters.as_ref().unwrap().core, "second");
        last = None;
        restore_policy(&mut ops, &mut last)?;
        assert_eq!(last, ops.saved.clone().map(Applied::Armed));

        ops.tun_visible = true;
        assert!(!refresh_once(&mut ops, &mut last, "alice")?);
        assert_eq!(last, None);
        ops.tun_at_commit = true;
        assert!(refresh_once(&mut ops, &mut last, "alice")?);
        assert_eq!(ops.filters, ops.saved);
        release_policy(&mut ops, &mut last, Some("alice"))?;
        release_policy(&mut ops, &mut last, Some("alice"))?;
        assert_eq!(
            (ops.saved, ops.filters, last),
            (None, None, Some(Applied::Released("alice".into())))
        );
        Ok(())
    }

    #[test]
    fn failed_update_and_release_keep_the_previous_recovery_intent() -> Result<()> {
        let mut ops = Fake::default();
        let mut last = None;
        arm_fake(&mut ops, &mut last)?;
        let previous = ops.saved.clone();
        ops.apply_fails = true;
        assert!(arm_policy(&mut ops, &mut last, "alice", None, "other", || Ok(())).is_err());
        assert_eq!(last, None);
        assert_eq!(ops.filters, previous);
        assert_eq!(ops.saved, previous);
        ops.apply_fails = false;
        ops.release_fails = true;
        assert!(release_policy(&mut ops, &mut last, Some("alice")).is_err());
        assert_eq!(ops.filters, previous);
        assert_eq!(ops.saved, previous);
        ops.release_fails = false;
        ops.removal_fails = true;
        assert!(release_policy(&mut ops, &mut last, Some("alice")).is_err());
        assert_eq!(ops.filters, previous);
        assert_eq!(ops.saved, previous);
        Ok(())
    }

    #[test]
    fn orphaned_or_damaged_state_requires_elevated_cleanup() -> Result<()> {
        let mut ops = Fake::default();
        let mut last = None;
        arm_fake(&mut ops, &mut last)?;
        ops.saved = None;
        let orphan = ops.filters.clone();
        assert!(release_policy(&mut ops, &mut last, Some("bob")).is_err());
        let policy = KillSwitchPolicy {
            interface: "OtherTun".into(),
            allow_local_network: false,
        };
        assert!(arm_policy(&mut ops, &mut last, "bob", Some(&policy), "other", || Ok(())).is_err());
        assert_eq!(ops.filters, orphan);
        ops.corrupt = true;
        assert!(release_policy(&mut ops, &mut last, Some("alice")).is_err());
        assert!(restore_policy(&mut ops, &mut last).is_err());
        release_policy(&mut ops, &mut last, None)?;
        assert!(ops.filters.is_none());
        Ok(())
    }

    #[test]
    fn interrupted_release_retries_both_sides_of_commit_without_overwriting_a_newer_alpha_policy() -> Result<()> {
        let mut ops = Fake::default();
        let mut last = None;
        arm_fake(&mut ops, &mut last)?;
        let first = ops.saved.clone();
        assert!(ops.begin_release()?);
        // Crash after the file rename, before the WFP commit.
        restore_policy(&mut ops, &mut last)?;
        assert_eq!((&ops.filters, &ops.saved, &ops.releasing), (&None, &None, &None));

        arm_fake(&mut ops, &mut last)?;
        ops.cleanup_fails = true;
        assert!(release_policy(&mut ops, &mut last, Some("alice")).is_err());
        assert_eq!(last, None);
        assert!(ops.filters.is_none());
        assert_eq!(ops.releasing, first);
        ops.cleanup_fails = false;
        release_policy(&mut ops, &mut last, Some("alice"))?;
        assert_eq!(last, Some(Applied::Released("alice".into())));
        assert!(ops.releasing.is_none());
        // A downgraded Alpha could have rearmed while this marker was left behind.
        ops.releasing = first.clone();
        let mut newer = first.unwrap();
        newer.core = "newer".into();
        ops.save(Some(&newer))?;
        let wfp_calls = ops.wfp_calls.get();
        restore_policy(&mut ops, &mut last)?;
        assert_eq!(ops.wfp_calls.get(), wfp_calls + 1);
        assert!(ops.releasing.is_none());
        assert_eq!(ops.filters, Some(newer));
        Ok(())
    }

    #[tokio::test(flavor = "current_thread")]
    async fn cancelled_ipc_waiter_cannot_interrupt_or_overtake_a_transaction() -> Result<()> {
        let (started, started_rx) = tokio::sync::oneshot::channel();
        let (resume, resume_rx) = std::sync::mpsc::channel();
        let waiter = tokio::spawn(run(move |last| {
            started.send(()).unwrap();
            resume_rx.recv_timeout(Duration::from_secs(5))?;
            arm_fake(&mut Fake::default(), last)?;
            Ok(())
        }));
        started_rx.await?;
        waiter.abort();
        assert!(waiter.await.unwrap_err().is_cancelled());
        assert_eq!(last_applied("alice"), None);
        resume.send(())?;
        run(|last| {
            assert!(matches!(last, Some(Applied::Armed(state)) if state.core == "first"));
            Ok(())
        })
        .await?;
        assert_eq!(last_applied("bob"), None);
        assert_eq!(last_applied("alice"), Some(true));
        let policy = KillSwitchPolicy {
            interface: "TestTun".into(),
            allow_local_network: true,
        };
        assert!(matches_applied("alice", &policy, "first"));
        assert!(!matches_applied("alice", &policy, "replacement"));
        let lan_blocked = KillSwitchPolicy {
            allow_local_network: false,
            ..policy.clone()
        };
        assert!(!matches_applied("alice", &lan_blocked, "first"));
        let failed = run(|last| {
            let mut ops = Fake::default();
            arm_fake(&mut ops, last)?;
            ops.release_fails = true;
            release_policy(&mut ops, last, Some("alice"))
        })
        .await;
        assert!(failed.is_err());
        assert_eq!(last_applied("alice"), None);
        Ok(())
    }
}
