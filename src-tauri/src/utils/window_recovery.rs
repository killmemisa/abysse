use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

#[derive(Clone, Copy)]
pub(crate) enum WebviewFailure {
    BrowserExited,
    RendererExited,
    Unresponsive,
    Other,
}

#[derive(Default)]
pub(crate) struct WindowRecovery {
    generation: u64,
    pending: bool,
    first_unresponsive: Option<Instant>,
    automatic_attempts: VecDeque<Instant>,
}

impl WindowRecovery {
    pub const fn window_created(&mut self) -> u64 {
        self.generation += 1;
        self.pending = false;
        self.first_unresponsive = None;
        self.generation
    }

    pub const fn needs_recreation(&self) -> bool {
        self.pending
    }

    pub fn process_failed(&mut self, generation: u64, failure: WebviewFailure, now: Instant) -> bool {
        if generation != self.generation {
            return false;
        }
        match failure {
            WebviewFailure::BrowserExited | WebviewFailure::RendererExited => self.pending = true,
            WebviewFailure::Unresponsive => {
                if let Some(first) = self.first_unresponsive {
                    if now.duration_since(first) > Duration::from_secs(45) {
                        self.first_unresponsive = Some(now);
                    } else if now.duration_since(first) >= Duration::from_secs(10) {
                        self.pending = true;
                    }
                } else {
                    self.first_unresponsive = Some(now);
                }
            }
            WebviewFailure::Other => return false,
        }
        self.pending
    }

    pub fn allow_automatic_attempt(&mut self, now: Instant) -> bool {
        while self
            .automatic_attempts
            .front()
            .is_some_and(|last| now.duration_since(*last) >= Duration::from_secs(60))
        {
            self.automatic_attempts.pop_front();
        }
        if !self.pending || self.automatic_attempts.len() >= 3 {
            return false;
        }
        self.automatic_attempts.push_back(now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_failure_survives_hiding_and_old_callbacks_cannot_poison_replacement() {
        let mut recovery = WindowRecovery::default();
        let generation = recovery.window_created();
        assert!(recovery.process_failed(generation, WebviewFailure::BrowserExited, Instant::now()));
        assert!(recovery.needs_recreation());
        recovery.window_created();
        assert!(!recovery.needs_recreation());
        assert!(!recovery.process_failed(generation, WebviewFailure::RendererExited, Instant::now()));
        assert!(!recovery.needs_recreation());
    }

    #[test]
    fn waits_for_persistent_unresponsiveness_and_ignores_auto_recoverable_processes() {
        let mut recovery = WindowRecovery::default();
        let generation = recovery.window_created();
        let now = Instant::now();
        assert!(!recovery.process_failed(generation, WebviewFailure::Other, now));
        assert!(!recovery.process_failed(generation, WebviewFailure::Unresponsive, now));
        assert!(!recovery.process_failed(generation, WebviewFailure::Unresponsive, now + Duration::from_secs(1)));
        assert!(recovery.process_failed(generation, WebviewFailure::Unresponsive, now + Duration::from_secs(15)));
    }

    #[test]
    fn isolated_unresponsive_events_do_not_accumulate_forever() {
        let mut recovery = WindowRecovery::default();
        let generation = recovery.window_created();
        let now = Instant::now();
        assert!(!recovery.process_failed(generation, WebviewFailure::Unresponsive, now));
        assert!(!recovery.process_failed(generation, WebviewFailure::Unresponsive, now + Duration::from_secs(60)));
        assert!(!recovery.needs_recreation());
    }

    #[test]
    fn repeated_crashes_have_a_bounded_automatic_recovery_budget() {
        let mut recovery = WindowRecovery::default();
        let now = Instant::now();
        for _ in 0..3 {
            let generation = recovery.window_created();
            recovery.process_failed(generation, WebviewFailure::BrowserExited, now);
            assert!(recovery.allow_automatic_attempt(now));
        }
        let generation = recovery.window_created();
        recovery.process_failed(generation, WebviewFailure::BrowserExited, now);
        assert!(!recovery.allow_automatic_attempt(now));
        assert!(recovery.needs_recreation());
        assert!(recovery.allow_automatic_attempt(now + Duration::from_secs(60)));
    }
}
