//! Startup decision about the auto-launch task. No system calls here, so the tests never reach
//! the scheduler.

/// `<Command>` of a task definition printed by `schtasks /Query /XML`.
pub(super) fn command(task_xml: &str) -> Option<String> {
    let (_, rest) = task_xml.split_once("<Command>")?;
    let (command, _) = rest.split_once("</Command>")?;
    Some(xml_unescape(command.trim()))
}

fn xml_unescape(value: &str) -> String {
    // `&amp;` goes last so that an escaped ampersand cannot complete another entity.
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// The first run registers the default. Later runs of an installed copy register an enabled
/// auto-launch again when none of the registered `commands` starts `exe`. A disabled auto-launch
/// is never turned on, and a copy that is not installed never takes the task over.
pub(super) fn needed(
    initialized: bool,
    enabled: bool,
    installed: bool,
    exe: &str,
    commands: impl IntoIterator<Item = String>,
) -> bool {
    enabled && (!initialized || (installed && !commands.into_iter().any(|command| starts(&command, exe))))
}

fn starts(command: &str, exe: &str) -> bool {
    command.trim_matches('"').to_lowercase() == exe.to_lowercase()
}

/// After setup has moved the installation, a task that still starts another copy follows it to
/// `exe`. No task means auto-launch is off, and the move must not turn it on.
pub(super) fn follows_move(exe: &str, command: Option<&str>) -> bool {
    command.is_some_and(|command| !starts(command, exe))
}

#[cfg(test)]
mod tests {
    use super::{command, follows_move, needed};

    const EXE: &str = r"D:\Apps\Abysse\abysse.exe";

    fn queried(command: &str) -> String {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n<Task version=\"1.2\">\r\n  \
             <Actions Context=\"Author\">\r\n    <Exec>\r\n      <Command>{command}</Command>\r\n    \
             </Exec>\r\n  </Actions>\r\n</Task>\r\n"
        )
    }

    fn old_folder() -> Option<String> {
        command(&queried(r"C:\Program Files\Abysse\abysse.exe"))
    }

    fn current() -> Option<String> {
        command(&queried(r"d:\apps\Abysse\ABYSSE.EXE"))
    }

    #[test]
    fn reads_the_command_of_a_queried_task() {
        assert_eq!(
            command(&queried(r"C:\R&amp;D\Abysse\abysse.exe")).as_deref(),
            Some(r"C:\R&D\Abysse\abysse.exe")
        );
        assert_eq!(command("ERROR: The system cannot find the file specified."), None);
    }

    #[test]
    fn enabled_auto_launch_is_registered_again_after_a_move() {
        assert!(needed(true, true, true, EXE, old_folder()));
    }

    #[test]
    fn enabled_auto_launch_is_registered_again_after_the_uninstaller_removed_it() {
        assert!(needed(true, true, true, EXE, None));
    }

    #[test]
    fn current_or_disabled_auto_launch_is_left_alone() {
        assert!(!needed(true, true, true, EXE, current()));
        let both_tasks = old_folder().into_iter().chain(current());
        assert!(!needed(true, true, true, EXE, both_tasks));
        assert!(!needed(true, true, true, EXE, Some(format!("\"{EXE}\""))));
        assert!(!needed(true, false, true, EXE, old_folder()));
        assert!(!needed(true, false, true, EXE, None));
        // A build run from elsewhere must not redirect the task of the installed copy.
        assert!(!needed(true, true, false, EXE, old_folder()));
    }

    #[test]
    fn a_moved_installation_takes_its_task_along_without_creating_one() {
        assert!(follows_move(EXE, old_folder().as_deref()));
        assert!(!follows_move(EXE, current().as_deref()));
        assert!(!follows_move(EXE, None));
    }

    #[test]
    fn first_run_registers_the_default_unless_auto_launch_is_off() {
        assert!(needed(false, true, false, EXE, current()));
        assert!(!needed(false, false, true, EXE, None));
    }
}
