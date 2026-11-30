//! A system proxy must not outlive the core it points at.
//!
//! A controlled stop clears the proxy before the core goes away. A core that dies on its own
//! leaves the proxy behind, so it is cleared afterwards; a clear that fails then stays owed
//! until a later proxy write lands or the app exits.

use crate::core::manager::RunningMode;
use anyhow::{Context as _, Result};
use clash_verge_logging::{Type, logging};
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) struct OrphanedProxy {
    clear_owed: AtomicBool,
}

impl OrphanedProxy {
    pub(super) const fn new() -> Self {
        Self {
            clear_owed: AtomicBool::new(false),
        }
    }

    /// Any proxy write that lands leaves nothing owed.
    pub(super) fn settle(&self, write: &Result<()>) {
        if write.is_ok() {
            self.clear_owed.store(false, Ordering::Release);
        }
    }

    /// Clears the proxy of a core that died on its own.
    pub(super) async fn clear_after_core_loss<Clear, ClearFuture>(&self, clear_proxy: Clear)
    where
        Clear: FnOnce() -> ClearFuture,
        ClearFuture: Future<Output = Result<()>>,
    {
        if let Err(error) = clear_proxy().await {
            logging!(
                error,
                Type::Core,
                "failed to clear the system proxy after the core exited; the app exit will retry: {error:#}"
            );
            self.clear_owed.store(true, Ordering::Release);
        }
    }

    /// Finishes an owed clear once no core is left to stop; a running core is cleared by its own stop.
    pub(super) async fn finish_clear<Clear, ClearFuture>(
        &self,
        running_mode: RunningMode,
        clear_proxy: Clear,
    ) -> Result<()>
    where
        Clear: FnOnce() -> ClearFuture,
        ClearFuture: Future<Output = Result<()>>,
    {
        if !matches!(running_mode, RunningMode::NotRunning) || !self.clear_owed.load(Ordering::Acquire) {
            return Ok(());
        }
        let cleared = clear_proxy().await;
        self.settle(&cleared);
        cleared.context("failed to clear the system proxy left behind by the stopped core")
    }
}

#[cfg(test)]
mod tests {
    use super::OrphanedProxy;
    use crate::core::manager::RunningMode;
    use std::sync::atomic::{AtomicUsize, Ordering};

    async fn owe_a_clear(orphaned: &OrphanedProxy) {
        orphaned
            .clear_after_core_loss(|| async { anyhow::bail!("the system call failed") })
            .await;
    }

    /// Whether the exit may go on, and how many times its clear reached the proxy.
    async fn finish(orphaned: &OrphanedProxy, running_mode: RunningMode, clear_succeeds: bool) -> (bool, usize) {
        let clears = AtomicUsize::new(0);
        let finished = orphaned
            .finish_clear(running_mode, || async {
                clears.fetch_add(1, Ordering::SeqCst);
                anyhow::ensure!(clear_succeeds, "the system call failed again");
                Ok(())
            })
            .await;
        (finished.is_ok(), clears.load(Ordering::SeqCst))
    }

    #[tokio::test]
    async fn a_core_that_died_on_its_own_has_its_proxy_cleared() {
        let orphaned = OrphanedProxy::new();
        let clears = AtomicUsize::new(0);

        orphaned
            .clear_after_core_loss(|| async {
                clears.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .await;

        assert_eq!(clears.load(Ordering::SeqCst), 1);
        assert_eq!(finish(&orphaned, RunningMode::NotRunning, true).await, (true, 0));
    }

    #[tokio::test]
    async fn the_exit_finishes_a_clear_that_failed_when_the_core_died() {
        let orphaned = OrphanedProxy::new();
        owe_a_clear(&orphaned).await;

        assert_eq!(
            finish(&orphaned, RunningMode::NotRunning, false).await,
            (false, 1),
            "a clear that fails again must keep the exit from going on"
        );
        assert_eq!(finish(&orphaned, RunningMode::NotRunning, true).await, (true, 1));
        assert_eq!(
            finish(&orphaned, RunningMode::NotRunning, true).await,
            (true, 0),
            "a finished clear is not repeated"
        );
    }

    #[tokio::test]
    async fn a_proxy_write_that_lands_leaves_the_exit_nothing_to_finish() {
        let orphaned = OrphanedProxy::new();
        owe_a_clear(&orphaned).await;

        orphaned.settle(&Err(anyhow::anyhow!("the restarted core never became ready")));
        assert_eq!(finish(&orphaned, RunningMode::NotRunning, false).await, (false, 1));

        orphaned.settle(&Ok(()));
        assert_eq!(finish(&orphaned, RunningMode::NotRunning, true).await, (true, 0));
    }

    #[tokio::test]
    async fn with_nothing_owed_or_a_core_still_to_stop_the_exit_leaves_the_proxy_alone() {
        let orphaned = OrphanedProxy::new();
        for running_mode in [RunningMode::NotRunning, RunningMode::Sidecar, RunningMode::Service] {
            assert_eq!(
                finish(&orphaned, running_mode, true).await,
                (true, 0),
                "{running_mode:?}"
            );
        }

        owe_a_clear(&orphaned).await;
        for running_mode in [RunningMode::Sidecar, RunningMode::Service] {
            assert_eq!(
                finish(&orphaned, running_mode, true).await,
                (true, 0),
                "{running_mode:?}"
            );
        }
    }
}
