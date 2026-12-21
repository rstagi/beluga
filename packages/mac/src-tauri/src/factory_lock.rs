//! The Device Lock page on a factory's own screen (BLG-1585): it runs the same `beluga factory lock`
//! command as the console, never a daemon method. Reads (status, check) run as this user; the
//! changes (lock, harden, unlock) run under the system's own administrator prompt (polkit's
//! `pkexec` on Linux). Beluga never sees, asks for or keeps the password. The command itself
//! refuses a session that isn't at the device (ssh, the remote Desktop), so this page can't
//! weaken it. On macOS and Windows the page shows the command to run instead.

use std::process::Command;
use tauri::AppHandle;

#[derive(serde::Serialize)]
pub struct LockRun {
    code: i32,
    out: String,
    err: String,
}

/// What the page may ask for, and nothing else: the command's own words, and whether it needs the
/// administrator prompt.
fn cli_args(
    action: &str,
    domain: Option<&str>,
    tailnet: Option<&str>,
) -> Result<(Vec<String>, bool), String> {
    let own = |v: &[&str]| v.iter().map(|s| (*s).to_string()).collect::<Vec<_>>();
    match action {
        "status" => Ok((own(&["factory", "lock", "status", "--json"]), false)),
        "check" => Ok((own(&["factory", "lock", "check", "--json"]), false)),
        "harden" => Ok((own(&["factory", "lock", "harden", "--yes"]), true)),
        "unlock" => Ok((own(&["factory", "unlock"]), true)),
        "lock" => {
            let domain = domain.map(str::trim).unwrap_or_default().to_lowercase();
            let fine = |s: &str, max: usize| {
                !s.is_empty()
                    && s.len() <= max
                    && s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || ".,-".contains(c))
            };
            if !fine(&domain, 300) || domain.starts_with('-') {
                return Err("Say the company’s domain, like company.com.".into());
            }
            let mut args = own(&["factory", "lock", "--tailscale", "--domain"]);
            args.push(domain);
            if let Some(t) = tailnet.map(str::trim).filter(|t| !t.is_empty()) {
                if !fine(t, 120) || t.starts_with('-') || t.contains(',') {
                    return Err("That tailnet name isn’t one Beluga can use.".into());
                }
                args.push("--tailnet".into());
                args.push(t.to_string());
            }
            Ok((args, true))
        }
        _ => Err("Beluga doesn’t do that from here.".into()),
    }
}

/// The command to run by hand, where the app has no administrator prompt it trusts.
fn by_hand(args: &[String]) -> String {
    let line = format!("beluga {}", args.join(" ").replace(" --yes", ""));
    if cfg!(windows) {
        format!("Open a terminal with Run as administrator on this computer and run: {line}")
    } else {
        format!("Open Terminal on this computer and run: sudo {line}")
    }
}

#[tauri::command]
pub async fn factory_lock(
    app: AppHandle,
    action: String,
    domain: Option<String>,
    tailnet: Option<String>,
) -> Result<LockRun, String> {
    let (args, admin) = cli_args(&action, domain.as_deref(), tailnet.as_deref())?;
    if admin && !cfg!(target_os = "linux") {
        return Err(by_hand(&args));
    }
    let (node, script) = crate::daemon::bundled(&app).ok_or_else(|| by_hand(&args))?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = if admin {
            // polkit asks for an administrator's password in its own window (the policy installed
            // with the app names this action); Beluga never sees it.
            let mut c = Command::new("pkexec");
            c.arg(&node);
            c
        } else {
            Command::new(&node)
        };
        cmd.arg(&script).args(&args);
        let out = cmd
            .output()
            .map_err(|e| format!("Couldn’t start the command: {e}"))?;
        Ok(LockRun {
            code: out.status.code().unwrap_or(1),
            out: String::from_utf8_lossy(&out.stdout).into_owned(),
            err: String::from_utf8_lossy(&out.stderr).into_owned(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_run_as_this_user_and_changes_need_the_prompt() {
        assert_eq!(
            cli_args("status", None, None).unwrap(),
            (
                vec![
                    "factory".into(),
                    "lock".into(),
                    "status".into(),
                    "--json".into()
                ],
                false
            )
        );
        assert!(!cli_args("check", None, None).unwrap().1);
        assert!(cli_args("unlock", None, None).unwrap().1);
        assert!(cli_args("harden", None, None).unwrap().1);
        let (args, admin) = cli_args("lock", Some(" Company.com "), Some("company.com")).unwrap();
        assert!(admin);
        assert_eq!(
            args,
            vec![
                "factory",
                "lock",
                "--tailscale",
                "--domain",
                "company.com",
                "--tailnet",
                "company.com"
            ]
        );
    }

    #[test]
    fn nothing_else_gets_through() {
        assert!(cli_args("lock", Some("--yes"), None).is_err());
        assert!(cli_args("lock", Some("a.com; rm -rf /"), None).is_err());
        assert!(cli_args("lock", Some("a.com"), Some("x --grace 9")).is_err());
        assert!(cli_args("lock", None, None).is_err());
        assert!(cli_args("setup", None, None).is_err());
    }
}
