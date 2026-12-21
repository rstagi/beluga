//! Windows: the window's own Minimize, Maximize and Close, and the beluga button's menu, which the
//! page draws because the window has no title bar there (layout/WindowControls.tsx, AppMenu.tsx).
//!
//! They were Tauri's window API called from the page (`core:window:allow-minimize` and the rest),
//! and on a real PC they did nothing, silently (BLG-1410). These are the app's own commands: like
//! every app command they need no permission in a capability, so neither the page's origin nor a
//! capability's scope can stop them, and each says what went wrong, in the page and in the log.

use tauri::{Manager, Window};

/// What a window button asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Action {
    Minimize,
    ToggleMaximize,
    Close,
    /// Only asks: is it maximized now (the middle button's picture)?
    IsMaximized,
}

impl Action {
    fn name(self) -> &'static str {
        match self {
            Action::Minimize => "minimize",
            Action::ToggleMaximize => "maximize",
            Action::Close => "close",
            Action::IsMaximized => "read the size of",
        }
    }
}

fn run(window: &Window, action: Action) -> tauri::Result<bool> {
    match action {
        Action::Minimize => window.minimize()?,
        Action::ToggleMaximize => {
            if window.is_maximized()? {
                window.unmaximize()?;
            } else {
                window.maximize()?;
            }
        }
        // As the title bar's own Close: the main window hides to the tray (lib.rs on_window_event).
        Action::Close => window.close()?,
        Action::IsMaximized => {}
    }
    window.is_maximized()
}

/// Do `action` to the window that asked, and say whether it's maximized after. Async, so it runs
/// off the main thread and waits for the window there instead of holding it.
#[tauri::command]
pub async fn window_control(window: Window, action: Action) -> Result<bool, String> {
    run(&window, action).map_err(|e| {
        let why = format!("couldn't {} the window: {e}", action.name());
        crate::daemon::note(&why);
        why
    })
}

/// Windows: the menu bar's menus as one menu, opened at a place in the window (the beluga button).
/// Its items run as the menu bar's do. An error (no menu, or it didn't open) goes back to the page,
/// which opens its own copy of the menus instead.
#[tauri::command]
pub async fn popup_app_menu(window: Window, x: f64, y: f64) -> Result<(), String> {
    let Some(menu) = window.app_handle().menu() else {
        let why = "the app menu didn't open: the window has no menu".to_string();
        crate::daemon::note(&why);
        return Err(why);
    };
    window
        .popup_menu_at(&menu, tauri::LogicalPosition::new(x, y))
        .map_err(|e| {
            let why = format!("the app menu didn't open: {e}");
            crate::daemon::note(&why);
            why
        })
}

/// Windows: the first time Close hides the window, say that Beluga is still running and where
/// (the system tray, by the clock), since nothing on screen shows it. Once: a marker in Beluga's
/// folder remembers it was said.
pub fn say_where_it_went<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(windows)]
    {
        use tauri_plugin_notification::NotificationExt;
        let marker = crate::daemon::beluga_home().join("told-tray-on-close");
        if marker.exists() {
            return;
        }
        let shown = app
            .notification()
            .builder()
            .title("Beluga is still running")
            .body("It's in the system tray, by the clock. Click the whale there to open it again, or right-click it to quit.")
            .show();
        match shown {
            Ok(()) => {
                let _ = std::fs::write(&marker, b"");
            }
            Err(e) => crate::daemon::note(&format!("couldn't say where the window went: {e}")),
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::Action;

    #[test]
    fn the_page_names_each_action_in_kebab_case() {
        let read = |s: &str| serde_json::from_str::<Action>(s).ok();
        assert_eq!(read("\"minimize\""), Some(Action::Minimize));
        assert_eq!(read("\"toggle-maximize\""), Some(Action::ToggleMaximize));
        assert_eq!(read("\"close\""), Some(Action::Close));
        assert_eq!(read("\"is-maximized\""), Some(Action::IsMaximized));
        assert_eq!(read("\"toggleMaximize\""), None);
    }
}
