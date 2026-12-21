//! A record of the window's page stopping, on Windows.
//!
//! The daemon keeps its own freezes (logs/incidents, src/core/blackbox). The page had nothing: when
//! it stopped answering while the window still moved, no log said so. WebView2 tells the app when a
//! page's process stops answering or ends (ProcessFailed), so that is written down with the other
//! incidents, with how long ago files were last dropped on the window (src/drop_paths.rs).

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    COREWEBVIEW2_PROCESS_FAILED_REASON,
};
use webview2_com::ProcessFailedEventHandler;
use windows_core::Interface;

/// A page that stays stuck is told again and again: one record for each this long.
const QUIET_MS: u64 = 30_000;

static LAST_NOTE_AT: AtomicU64 = AtomicU64::new(0);

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// What stopped, in words (src/core/blackbox/report.ts shows `reason`).
fn words(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> String {
    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE {
        "The window's page stopped answering".into()
    } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
        "The window's page ended by itself".into()
    } else {
        format!("A WebView2 process of the window ended (kind {})", kind.0)
    }
}

/// The record: what stopped, WebView2's own numbers for it, and the last drop if there was one.
fn note(
    kind: COREWEBVIEW2_PROCESS_FAILED_KIND,
    reason: Option<i32>,
    exit: Option<i32>,
    at: u64,
    last_drop_at: u64,
) -> serde_json::Value {
    let since_drop = (last_drop_at > 0).then(|| at.saturating_sub(last_drop_at));
    let after = since_drop.map_or(String::new(), |ms| {
        format!(", {} s after files were dropped on it", ms / 1000)
    });
    serde_json::json!({
        "kind": "page",
        "at": at,
        "failedKind": kind.0,
        "failedReason": reason,
        "exitCode": exit,
        "msSinceDrop": since_drop,
        "reason": format!("{}{after}", words(kind)),
    })
}

/// Keep a record when the window's page stops answering or ends.
pub fn install(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(move |webview| {
        // SAFETY: with_webview runs this on the main thread with the window's live WebView2.
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            return;
        };
        let handler = ProcessFailedEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            // SAFETY: `args` is this event's own. An error is never returned: WebView2 would skip the handlers after this one.
            if unsafe { args.ProcessFailedKind(&mut kind) }.is_err() {
                return Ok(());
            }
            let at = now_ms();
            if at.saturating_sub(LAST_NOTE_AT.swap(at, Ordering::Relaxed)) < QUIET_MS {
                return Ok(());
            }
            let more = args.cast::<ICoreWebView2ProcessFailedEventArgs2>().ok();
            let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
            let mut exit = 0i32;
            // SAFETY: as above.
            let reason = more
                .as_ref()
                .and_then(|m| unsafe { m.Reason(&mut reason) }.ok().map(|()| reason.0));
            let exit = more
                .as_ref()
                .and_then(|m| unsafe { m.ExitCode(&mut exit) }.ok().map(|()| exit));
            let dir = crate::daemon::beluga_home().join("logs").join("incidents");
            if std::fs::create_dir_all(&dir).is_ok() {
                let body = note(
                    kind,
                    reason,
                    exit,
                    at,
                    crate::drop_paths::LAST_DROP_AT.load(Ordering::Relaxed),
                );
                let _ = std::fs::write(dir.join(format!("{at}-page.json")), body.to_string());
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: `core` is live; the handler stays for the webview's life.
        let _ = unsafe { core.add_ProcessFailed(&handler, &mut token) };
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_stopped_and_the_drop_before_it() {
        let stuck = note(
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
            Some(1),
            Some(0),
            50_000,
            38_000,
        );
        assert_eq!(stuck["kind"], "page");
        assert_eq!(stuck["msSinceDrop"], 12_000);
        assert_eq!(
            stuck["reason"],
            "The window's page stopped answering, 12 s after files were dropped on it"
        );
    }

    #[test]
    fn names_no_drop_when_there_was_none() {
        let ended = note(
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            None,
            None,
            50_000,
            0,
        );
        assert!(ended["msSinceDrop"].is_null());
        assert_eq!(ended["reason"], "The window's page ended by itself");
    }
}
