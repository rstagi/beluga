//! The microphone, the camera, the screen picker and call voices for Beluga's windows, on
//! Windows and Linux. (macOS asks once for the whole app, and WebKit there plays a call's voices.)
//!
//! Windows. By default Tauri starts WebView2 with `--disable-features=msWebOOUI,msPdfOOUI,
//! msSmartScreenProtection`. msWebOOUI is the UI WebView2 draws itself, outside the page (Tauri
//! turned it off for Edge's text mini menu). With it off, Share Screen did nothing on Windows:
//! no "choose what to share" picker came up, and the microphone was left to a prompt that didn't
//! come up either. So every Beluga window starts WebView2 with `WEBVIEW2_ARGS`: the same as
//! Tauri's, with msWebOOUI on, and voices that play without a click first (a call joined from the
//! floating card was never clicked in the main window, so its voices stayed silent). All windows
//! must pass the same arguments: WebView2 shares one browser between them and won't make a
//! window that asks for different ones.
//!
//! They also start it with `--force-prefers-no-reduced-motion`. WebView2 reads Windows' own
//! "Animation effects" switch as `prefers-reduced-motion: reduce`, and Windows often has it off
//! for speed (best performance, game streaming), not by choice: every spinner in Beluga then
//! stood still (BLG-1460). Beluga's own Settings › Appearance › Reduce motion still stops them.
//!
//! Linux. WebKitGTK has the microphone, the camera and WebRTC off unless the app turns them on,
//! and turns down every request nobody answers. So `install` turns them on for the main window.
//!
//! On both, the microphone, the camera (and on Linux, the screen) don't wait on a prompt: Beluga
//! answers for its own page (`install`). Any other page, and any other permission, is left to the
//! webview as before. The system's own switch (Windows: Settings › Privacy & security ›
//! Microphone) still decides, as for every desktop app. On Linux the screen picker is the
//! desktop's own (xdg-desktop-portal).

/// WebView2's arguments for every Beluga window: Tauri's own, with msWebOOUI left on, voices
/// that play without a click, and motion whatever Windows' animation switch says (above). tauri.windows.conf.json gives the main window the same (a
/// test checks).
pub const WEBVIEW2_ARGS: &str =
    "--disable-features=msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required --force-prefers-no-reduced-motion";

/// Whether a request comes from Beluga's own page: the built app (`tauri.localhost` on Windows,
/// `tauri://localhost` on Linux) or the dev server (`localhost:1420`, tauri.conf.json `devUrl`).
/// Never any other address.
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub fn own_page(uri: &str) -> bool {
    if let Some(rest) = uri.strip_prefix("tauri://") {
        return host_of(rest) == "localhost";
    }
    let Some(rest) = uri
        .strip_prefix("http://")
        .or_else(|| uri.strip_prefix("https://"))
    else {
        return false;
    };
    matches!(host_of(rest), "tauri.localhost" | "localhost:1420")
}

fn host_of(rest: &str) -> &str {
    rest.split(['/', '?', '#']).next().unwrap_or("")
}

#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{take_pwstr, PermissionRequestedEventHandler};
    use windows_core::PWSTR;

    let _ = window.with_webview(move |webview| {
        // SAFETY: with_webview runs this on the main thread with the window's live WebView2.
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            return;
        };
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            let mut uri = PWSTR::null();
            // SAFETY: `args` is this event's own, and the string is freed by take_pwstr.
            // An error here is never returned: WebView2 would then skip the handlers after this one.
            let read = unsafe {
                args.PermissionKind(&mut kind)
                    .and_then(|_| args.Uri(&mut uri))
            };
            if read.is_err() {
                return Ok(());
            }
            let uri = take_pwstr(uri);
            let media = kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA;
            if media && own_page(&uri) {
                // SAFETY: as above.
                let _ = unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW) };
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: `core` is live; the handler stays for the webview's life.
        let _ = unsafe { core.add_PermissionRequested(&handler, &mut token) };
    });
}

#[cfg(target_os = "linux")]
pub fn install(window: &tauri::WebviewWindow) {
    use webkit2gtk::glib::prelude::Cast;
    use webkit2gtk::{PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, WebViewExt};

    let _ = window.with_webview(|webview| {
        let view = webview.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_media_stream(true);
            settings.set_enable_webrtc(true);
            // A call's voices play as they come, as on the Mac (the window is Beluga's own).
            settings.set_media_playback_requires_user_gesture(false);
        }
        view.connect_permission_request(|view, request| {
            // The microphone, the camera or the screen: only for Beluga's own page.
            if request
                .downcast_ref::<UserMediaPermissionRequest>()
                .is_none()
            {
                return false;
            }
            if !view.uri().is_some_and(|uri| own_page(&uri)) {
                return false;
            }
            request.allow();
            true
        });
    });
}

#[cfg(test)]
mod tests {
    use super::{own_page, WEBVIEW2_ARGS};

    #[test]
    fn main_window_starts_webview2_like_the_others() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
        let main = &config["app"]["windows"][0];
        assert_eq!(main["label"], "main");
        assert_eq!(main["additionalBrowserArgs"], WEBVIEW2_ARGS);
        assert!(!WEBVIEW2_ARGS.contains("msWebOOUI"));
    }

    #[test]
    fn allows_only_belugas_own_page() {
        assert!(own_page("http://tauri.localhost/"));
        assert!(own_page("https://tauri.localhost/index.html#/call"));
        assert!(own_page("http://localhost:1420/"));
        assert!(own_page("tauri://localhost/"));
        assert!(!own_page("tauri://localhost.evil.com/"));
        assert!(!own_page("tauri://evil/"));
        assert!(!own_page("http://tauri.localhost.evil.com/"));
        assert!(!own_page("http://evil.com/?tauri.localhost"));
        assert!(!own_page("http://localhost:3000/"));
        assert!(!own_page("tauri.localhost"));
        assert!(!own_page(""));
    }
}
