//! Beluga's login service (BLG-1329): on a computer of yours the daemon puts it in place
//! (src/machines/keep-running.ts, src/cli/service.ts), so it keeps running when this app quits and
//! starts at login. This app starts it instead of a daemon of its own, and hands its own daemon
//! over to it when it quits. launchd on a Mac, a systemd user service on Linux; none on Windows.

use std::path::PathBuf;
#[cfg(unix)]
use std::process::{Command, Stdio};

/// launchd's name for it (src/cli/service.ts LAUNCHD_LABEL).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const LAUNCHD_LABEL: &str = "io.github.kayraucklnc.beluga.server";
/// systemd's name for it (src/cli/service.ts SYSTEMD_UNIT).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const SYSTEMD_UNIT: &str = "beluga.service";

/// Where the service's file is for this user, on a system that has one.
fn file() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    if cfg!(target_os = "macos") {
        Some(
            home.join("Library")
                .join("LaunchAgents")
                .join(format!("{LAUNCHD_LABEL}.plist")),
        )
    } else if cfg!(target_os = "linux") {
        Some(
            home.join(".config")
                .join("systemd")
                .join("user")
                .join(SYSTEMD_UNIT),
        )
    } else {
        None
    }
}

/// Whether the service is in place (this Mac keeps running when the app quits).
pub fn installed() -> bool {
    file().is_some_and(|f| f.exists())
}

/// launchctl or systemctl, quietly (Windows has no service: nothing runs there).
#[cfg(unix)]
fn run(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

#[cfg(target_os = "macos")]
fn domain() -> String {
    // SAFETY: getuid(2) takes nothing and can't fail.
    format!("gui/{}", unsafe { libc::getuid() })
}

/// Start it now. launchd loads a new agent only at login, so it's loaded first (that fails
/// harmlessly when it already is).
#[cfg(target_os = "macos")]
pub fn start() -> bool {
    let domain = domain();
    if let Some(plist) = file() {
        run(
            "/bin/launchctl",
            &["bootstrap", &domain, &plist.to_string_lossy()],
        );
    }
    run(
        "/bin/launchctl",
        &["kickstart", &format!("{domain}/{LAUNCHD_LABEL}")],
    )
}

/// Start it again on what's installed now (after this app was updated).
#[cfg(target_os = "macos")]
pub fn restart() -> bool {
    run(
        "/bin/launchctl",
        &["kickstart", "-k", &format!("{}/{LAUNCHD_LABEL}", domain())],
    )
}

/// Stop it and unload it until the next login (it was switched off in Settings).
#[cfg(target_os = "macos")]
pub fn stop() -> bool {
    run(
        "/bin/launchctl",
        &["bootout", &format!("{}/{LAUNCHD_LABEL}", domain())],
    )
}

#[cfg(target_os = "linux")]
pub fn start() -> bool {
    run("systemctl", &["--user", "start", SYSTEMD_UNIT])
}

#[cfg(target_os = "linux")]
pub fn restart() -> bool {
    run("systemctl", &["--user", "restart", SYSTEMD_UNIT])
}

#[cfg(target_os = "linux")]
pub fn stop() -> bool {
    run("systemctl", &["--user", "stop", SYSTEMD_UNIT])
}

#[cfg(windows)]
pub fn start() -> bool {
    false
}

#[cfg(windows)]
pub fn restart() -> bool {
    false
}

#[cfg(windows)]
pub fn stop() -> bool {
    false
}

/// What quitting this app does with Beluga's daemon.
#[derive(Debug, PartialEq, Eq)]
pub enum Quit {
    /// Stop the daemon this app started (your app Mac, as always).
    StopOwn,
    /// Stop the daemon this app started, then start the service in its place: a computer of yours
    /// stays reachable.
    HandOff,
    /// The service's daemon runs, but it was switched off: stop it fully.
    StopService,
    /// Leave it running: the service's own daemon, or one started by hand.
    Leave,
}

/// Decide the quit (pure, for the tests). `own`: this app started the daemon that runs.
/// `service_runs`: the daemon that runs is the service's. A development build never hands off or
/// stops the service: that's your installed Beluga's.
pub fn on_quit(own: bool, installed: bool, service_runs: bool, dev_build: bool) -> Quit {
    match (own, installed && !dev_build) {
        (true, true) => Quit::HandOff,
        (true, false) => Quit::StopOwn,
        (false, _) if service_runs && !installed && !dev_build => Quit::StopService,
        (false, _) => Quit::Leave,
    }
}

/// What opening this app does when no daemon runs: start the service's (it was put in place for
/// this Mac) rather than one of its own. A development build starts its own.
pub fn start_with_service(installed: bool, dev_build: bool) -> bool {
    installed && !dev_build
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_computer_of_yours_hands_its_daemon_to_the_service_when_the_app_quits() {
        assert_eq!(on_quit(true, true, false, false), Quit::HandOff);
    }

    #[test]
    fn the_service_daemon_keeps_running_when_the_app_quits() {
        assert_eq!(on_quit(false, true, true, false), Quit::Leave);
    }

    #[test]
    fn your_app_mac_quits_as_before() {
        assert_eq!(on_quit(true, false, false, false), Quit::StopOwn);
        // A daemon started by hand is left alone, as before.
        assert_eq!(on_quit(false, false, false, false), Quit::Leave);
    }

    #[test]
    fn switched_off_it_stops_fully_on_quit() {
        assert_eq!(on_quit(false, false, true, false), Quit::StopService);
    }

    #[test]
    fn a_development_build_never_touches_the_service() {
        assert_eq!(on_quit(true, true, false, true), Quit::StopOwn);
        assert_eq!(on_quit(false, false, true, true), Quit::Leave);
        assert!(!start_with_service(true, true));
    }

    #[test]
    fn opening_the_app_starts_the_service_when_it_is_in_place() {
        assert!(start_with_service(true, false));
        assert!(!start_with_service(false, false));
    }

    #[test]
    fn the_service_file_is_where_beluga_service_writes_it() {
        if let Some(f) = file() {
            let name = f.file_name().unwrap().to_string_lossy().into_owned();
            assert!(name == format!("{LAUNCHD_LABEL}.plist") || name == SYSTEMD_UNIT);
        }
    }
}
