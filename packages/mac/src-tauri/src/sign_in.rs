//! Start Beluga when you sign in (Settings › General), the system's own way on each OS: the Run
//! key on Windows, a launchd agent on a Mac, an XDG autostart entry on Linux. Beluga starts without
//! its window (updater::BACKGROUND_ARG) and starts the engine as it always does (lib.rs setup), so a
//! plan goes on after the computer restarts. It waits for you to turn it on, on every system: a
//! login item added unasked makes macOS warn about it, and on Windows it surprised people (#891).
//! The choice is kept, and turning it off is never undone.

use std::path::{Path, PathBuf};

use crate::daemon::beluga_home;
use crate::updater::BACKGROUND_ARG;

/// The name it's listed under (the Run key's value, the autostart file).
const NAME: &str = "Beluga";
/// The launchd agent's label, after the app's identifier (the CLI's server agent is `.server`).
const LAUNCHD_LABEL: &str = "io.github.kayraucklnc.beluga.login";

/// Where the choice is kept ("on" / "off"), so a first launch turns it on only once.
fn choice_file() -> PathBuf {
    beluga_home().join("start-at-sign-in")
}

fn remember(choice: &str) {
    let file = choice_file();
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(file, choice);
}

/// The Run key's value: this app, quoted, without its window.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn run_value(exe: &Path) -> String {
    format!("\"{}\" {BACKGROUND_ARG}", exe.display())
}

/// The launchd agent: run once at login (RunAtLoad), never kept alive (quitting Beluga stays quit).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn launchd_plist(program: &[String]) -> String {
    let xml = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let args: String = program.iter().map(|a| format!("    <string>{}</string>\n", xml(a))).collect();
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n  <key>Label</key>\n  <string>{LAUNCHD_LABEL}</string>\n  <key>ProgramArguments</key>\n  <array>\n{args}  </array>\n  <key>RunAtLoad</key>\n  <true/>\n</dict>\n</plist>\n"
    )
}

/// The XDG autostart entry (freedesktop Exec quoting: the path in "…", with " ` $ \\ escaped).
#[cfg_attr(any(windows, target_os = "macos"), allow(dead_code))]
pub fn desktop_entry(exe: &str) -> String {
    let quoted: String = exe.chars().fold(String::new(), |mut out, c| {
        if matches!(c, '"' | '`' | '$' | '\\') {
            out.push('\\');
        }
        out.push(c);
        out
    });
    format!("[Desktop Entry]\nType=Application\nName={NAME}\nExec=\"{quoted}\" {BACKGROUND_ARG}\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n")
}

#[cfg(windows)]
mod os {
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::{Command, Stdio};

    use super::{run_value, NAME};

    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    /// reg.exe without a console window flashing up.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn reg(args: &[&str]) -> bool {
        Command::new("reg")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }

    pub fn is_set(key: &str, name: &str) -> bool {
        reg(&["query", key, "/v", name])
    }

    pub fn set(key: &str, name: &str, value: Option<&str>) -> Result<(), String> {
        let ok = match value {
            Some(v) => reg(&["add", key, "/v", name, "/t", "REG_SZ", "/d", v, "/f"]),
            None => !is_set(key, name) || reg(&["delete", key, "/v", name, "/f"]),
        };
        if ok {
            Ok(())
        } else {
            Err("Windows didn’t take the change".into())
        }
    }

    pub fn is_on() -> bool {
        is_set(RUN_KEY, NAME)
    }

    pub fn write(on: bool, exe: &Path) -> Result<(), String> {
        set(RUN_KEY, NAME, on.then(|| run_value(exe)).as_deref())
    }
}

#[cfg(unix)]
mod os {
    use std::path::{Path, PathBuf};

    #[cfg(target_os = "macos")]
    use super::BACKGROUND_ARG;

    #[cfg(target_os = "macos")]
    fn path() -> Option<PathBuf> {
        Some(dirs::home_dir()?.join("Library").join("LaunchAgents").join(format!("{}.plist", super::LAUNCHD_LABEL)))
    }

    #[cfg(not(target_os = "macos"))]
    fn path() -> Option<PathBuf> {
        Some(dirs::config_dir()?.join("autostart").join("beluga.desktop"))
    }

    /// Through Launch Services when it's an app bundle (as the updater's relaunch), in the background.
    #[cfg(target_os = "macos")]
    fn entry(exe: &Path) -> String {
        let program: Vec<String> = match crate::updater::bundle_path() {
            Some(b) => vec!["/usr/bin/open".into(), "-g".into(), b.to_string_lossy().into_owned(), "--args".into(), BACKGROUND_ARG.into()],
            None => vec![exe.to_string_lossy().into_owned(), BACKGROUND_ARG.into()],
        };
        super::launchd_plist(&program)
    }

    /// An AppImage runs from a mount that changes each time: the AppImage file itself starts it.
    #[cfg(not(target_os = "macos"))]
    fn entry(exe: &Path) -> String {
        super::desktop_entry(&std::env::var("APPIMAGE").unwrap_or_else(|_| exe.to_string_lossy().into_owned()))
    }

    pub fn is_on() -> bool {
        path().is_some_and(|p| p.exists())
    }

    pub fn write(on: bool, exe: &Path) -> Result<(), String> {
        let path = path().ok_or("no home folder")?;
        if !on {
            return match std::fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            };
        }
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, entry(exe)).map_err(|e| e.to_string())
    }
}

/// Whether the system starts Beluga when you sign in.
pub fn is_on() -> bool {
    os::is_on()
}

/// Write (or take out) the system's entry for this copy of Beluga.
fn write(on: bool) -> Result<(), String> {
    os::write(on, &std::env::current_exe().map_err(|e| e.to_string())?)
}

/// Whether a first launch turns it on by itself: never (see the top of this file). An install that
/// an older build turned on keeps it (its choice file says "on").
const ON_BY_DEFAULT: bool = false;

/// What a launch does with the system's entry, from the choice kept and whether the entry is there.
#[derive(Debug, PartialEq, Eq)]
enum AtLaunch {
    /// Leave it as it is.
    Nothing,
    /// Write it again, so it points at this copy of Beluga (moved or updated since).
    Refresh,
    /// Turn it on for the first time, and remember that.
    FirstOn,
}

fn at_launch(chosen: Option<&str>, is_on: bool, on_by_default: bool) -> AtLaunch {
    match chosen {
        Some("off") => AtLaunch::Nothing,
        Some(_) => if is_on { AtLaunch::Refresh } else { AtLaunch::Nothing },
        None if is_on => AtLaunch::Refresh,
        None if on_by_default => AtLaunch::FirstOn,
        None => AtLaunch::Nothing,
    }
}

/// At launch, in a release build: when it's on, it points at this copy of Beluga.
pub fn start() {
    if cfg!(debug_assertions) {
        return;
    }
    let chosen = std::fs::read_to_string(choice_file()).ok();
    match at_launch(chosen.as_deref().map(str::trim), is_on(), ON_BY_DEFAULT) {
        AtLaunch::Nothing => {}
        AtLaunch::Refresh => {
            let _ = write(true);
        }
        AtLaunch::FirstOn => {
            if write(true).is_ok() {
                remember("on");
            }
        }
    }
}

/// Settings › General › Start Beluga when I sign in.
#[tauri::command]
pub fn start_at_sign_in() -> bool {
    is_on()
}

#[tauri::command]
pub fn set_start_at_sign_in(on: bool) -> Result<(), String> {
    write(on)?;
    remember(if on { "on" } else { "off" });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_first_launch_turns_it_on_only_where_that_is_the_default() {
        assert_eq!(at_launch(None, false, true), AtLaunch::FirstOn);
        assert_eq!(at_launch(None, false, false), AtLaunch::Nothing);
        assert_eq!(at_launch(None, true, false), AtLaunch::Refresh);
        assert_eq!(at_launch(Some("on"), true, false), AtLaunch::Refresh);
        assert_eq!(at_launch(Some("on"), false, true), AtLaunch::Nothing);
        assert_eq!(at_launch(Some("off"), true, true), AtLaunch::Nothing);
    }

    #[test]
    fn the_run_key_starts_this_app_quoted_without_its_window() {
        let exe = Path::new(r"C:\Program Files\Beluga\Beluga.exe");
        assert_eq!(run_value(exe), r#""C:\Program Files\Beluga\Beluga.exe" --beluga-background"#);
    }

    #[test]
    fn the_launchd_agent_runs_once_at_login_and_escapes_its_arguments() {
        let p = launchd_plist(&["/usr/bin/open".into(), "-g".into(), "/Applications/A&B.app".into(), "--args".into(), BACKGROUND_ARG.into()]);
        assert!(p.contains(&format!("<string>{LAUNCHD_LABEL}</string>")));
        assert!(p.contains("<string>/Applications/A&amp;B.app</string>"));
        assert!(p.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(!p.contains("KeepAlive"), "quitting Beluga must stay quit");
    }

    #[test]
    fn the_autostart_entry_quotes_its_path() {
        let e = desktop_entry("/home/me/Apps/Be\"luga $1.AppImage");
        assert!(e.contains("Exec=\"/home/me/Apps/Be\\\"luga \\$1.AppImage\" --beluga-background\n"));
        assert!(e.starts_with("[Desktop Entry]\nType=Application\n"));
    }

    /// Against a key of its own (never the real Run key): written, read back, taken out.
    #[cfg(windows)]
    #[test]
    fn the_registry_entry_is_written_read_and_taken_out() {
        let key = format!(r"HKCU\Software\BelugaSignInTest{}", std::process::id());
        let value = run_value(Path::new(r"C:\Beluga\Beluga.exe"));
        assert!(!os::is_set(&key, NAME));
        os::set(&key, NAME, Some(&value)).unwrap();
        assert!(os::is_set(&key, NAME));
        os::set(&key, NAME, None).unwrap();
        assert!(!os::is_set(&key, NAME));
        // Taking out what isn't there is fine.
        os::set(&key, NAME, None).unwrap();
        let _ = std::process::Command::new("reg").args(["delete", &key, "/f"]).output();
    }
}
