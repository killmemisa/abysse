use crate::core::structure::KillSwitchPolicy;
use anyhow::{Result, ensure};

#[cfg(all(windows, not(any(feature = "development-channel", feature = "test"))))]
mod state;
#[cfg(all(windows, not(any(feature = "development-channel", feature = "test"))))]
mod windows;

pub(crate) fn validate(policy: Option<&KillSwitchPolicy>) -> Result<()> {
    if let Some(policy) = policy {
        ensure!(
            crate::KILL_SWITCH_SUPPORTED,
            "This service does not support Kill switch"
        );
        ensure!(
            !policy.interface.is_empty() && policy.interface.len() <= 128 && !policy.interface.contains('\0'),
            "Invalid Kill switch TUN interface"
        );
    }
    Ok(())
}

pub(crate) async fn arm<T: Send + 'static>(
    owner: &str,
    policy: Option<&KillSwitchPolicy>,
    core: &str,
    reserve: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<Option<T>> {
    validate(policy)?;
    #[cfg(all(windows, not(any(feature = "development-channel", feature = "test"))))]
    return state::arm(owner, policy, core, reserve).await;
    #[cfg(not(all(windows, not(any(feature = "development-channel", feature = "test")))))]
    {
        let _ = (owner, core, reserve);
        Ok(None)
    }
}

pub(crate) async fn restore() -> Result<()> {
    #[cfg(all(windows, not(any(feature = "development-channel", feature = "test"))))]
    return state::restore().await;
    #[cfg(not(all(windows, not(any(feature = "development-channel", feature = "test")))))]
    Ok(())
}

pub(crate) async fn refresh_tunnel(owner: &str) -> Result<()> {
    #[cfg(all(windows, not(any(feature = "development-channel", feature = "test"))))]
    return state::refresh_tunnel(owner).await;
    #[cfg(not(all(windows, not(any(feature = "development-channel", feature = "test")))))]
    {
        let _ = owner;
        Ok(())
    }
}

pub(crate) async fn release(owner: Option<&str>) -> Result<()> {
    #[cfg(all(windows, not(any(feature = "development-channel", feature = "test"))))]
    return state::release(owner).await;
    #[cfg(not(all(windows, not(any(feature = "development-channel", feature = "test")))))]
    {
        ensure!(owner.is_none(), "This service does not support Kill switch");
        Ok(())
    }
}

pub(crate) async fn last_applied(owner: &str) -> Option<bool> {
    #[cfg(all(windows, not(any(feature = "development-channel", feature = "test"))))]
    return state::last_applied(owner);
    #[cfg(not(all(windows, not(any(feature = "development-channel", feature = "test")))))]
    {
        let _ = owner;
        None
    }
}

pub(crate) fn matches_applied(owner: &str, policy: &KillSwitchPolicy, core: &str) -> bool {
    #[cfg(all(windows, not(any(feature = "development-channel", feature = "test"))))]
    return state::matches_applied(owner, policy, core);
    #[cfg(not(all(windows, not(any(feature = "development-channel", feature = "test")))))]
    {
        let _ = (owner, policy, core);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_policy_is_always_accepted() {
        assert!(validate(None).is_ok());
    }

    #[test]
    fn policy_requires_a_supported_build_and_named_tun() {
        for interface in ["".to_owned(), "invalid\0name".to_owned(), "a".repeat(129)] {
            assert!(
                validate(Some(&KillSwitchPolicy {
                    interface,
                    allow_local_network: true
                }))
                .is_err()
            );
        }
        assert_eq!(
            validate(Some(&KillSwitchPolicy {
                interface: "TestTun".into(),
                allow_local_network: true
            }))
            .is_ok(),
            cfg!(all(
                windows,
                not(any(feature = "development-channel", feature = "test"))
            ))
        );
    }

    #[test]
    fn policy_saved_before_the_local_network_choice_keeps_it_blocked() -> Result<()> {
        let policy: KillSwitchPolicy = serde_json::from_str(r#"{"interface":"TestTun"}"#)?;
        assert!(!policy.allow_local_network);
        Ok(())
    }
}
