# Beluga on Linux and Windows

The same Beluga runs on Linux and Windows. Some things stay Mac only.

## What's different there

| | macOS | Linux | Windows |
|---|---|---|---|
| Main shortcut key | ⌘ | Ctrl | Ctrl |
| Keys shown as | ⇧⌘F | Ctrl+Shift+F | Ctrl+Shift+F |
| Copy and paste in the terminal | ⌘C / ⌘V | Ctrl+Shift+C / V | Ctrl+Shift+C / V |
| Shell for setup and run commands | your shell | your shell | Git Bash (Git for Windows), the shell Claude Code uses too |
| A friend's screenshot | screen or one app's window | whole screen (grim, gnome-screenshot, spectacle, scrot or ImageMagick) | screen or one app's window |
| Device info | sw_vers, system_profiler, pmset | os-release, /sys | PowerShell (CIM) |
| Keeping awake for the phone | caffeinate | systemd-inhibit | SetThreadExecutionState |
| Keeping awake while an agent works (on by default) | caffeinate -i | systemd-inhibit | SetThreadExecutionState |
| Moving to the Trash | Finder / trash | gio trash | Recycle Bin |
| Window | blur, traffic lights | solid, the desktop's own title bar | solid, the system title bar |
| Packages | .dmg | AppImage (updates itself), .deb, .rpm | installer (updates itself) || Sound and media in the window | built in | GStreamer: the AppImage carries its plugins (so it works on Arch, CachyOS and the like); the .deb and .rpm depend on the base and good plugins | built in |

Your pass on the Usage tab is drawn in 3D with WebGL. Where the window has none (a computer
whose GPU the web view won't use, a remote desktop, a virtual machine), the driver won't take
its shaders, or the GPU keeps taking the context back, the pass is drawn flat in the same place
(`views/usage/FlatPass.tsx`), and the console says why once (`[usage] The 3D pass can't be drawn
here (…)`). Lanyard reports it through `onFail` instead of leaving its place empty.

On Windows, the installer gives you the `beluga` command: it writes `bin\beluga.cmd` in the install
folder (it runs the bundled Node with the engine's CLI) and adds that folder to your user PATH, so
`beluga pair --computer` works in a new terminal. The uninstaller takes both away again. A user
PATH too long for the installer to read whole is left as it is (`windows/installer-hooks.nsh`).

`beluga stop` closes the app too, on every system (#891). Before, the app reconnected and started
the engine again. The daemon's goodbye says why (`STOPPED_REASON` in `src/ipc/protocol.ts`), and the
app quits only on that reason. *Start Beluga when I sign in* is off until you turn it on, on Windows
too. An install where an older build turned it on keeps it.

Mac only: desktop widgets, Focus, the macOS permission steps in the welcome, the Dock badge,
sleeping only after the outbox is mailed (BLG-277), and notification sounds played from files
(on Linux and Windows the window plays them).

Shortcuts that use ⌃ on a Mac have their own keys elsewhere: Toggle Sidebar is Ctrl+B,
Approve / Decline / Always Allow are Alt+Shift+Y / N / A, Move Project is Alt+Shift+↑/↓, and
Archive has no key (it's in the menu and ⌘K).

## Factories

A member can use a factory from any of the three systems: join it, claim work, knock, run work on
it. A factory itself runs on Linux or macOS. Windows can't be a factory. The full guide is in
[Factories](factory.md).

| | macOS | Windows | Linux |
|---|---|---|---|
| Join a factory and work there | Yes | Yes | Yes |
| SSH config folder for your computers | `~/.ssh/beluga` | `%USERPROFILE%\.ssh\beluga` | `~/.ssh/beluga` |
| Start Desktop | For a factory that runs Linux | For a factory that runs Linux | For a factory that runs Linux |
| Be a factory | Yes, as a launchd service | No | Yes, as a systemd user service |

For a factory on Ubuntu, see [What the factory needs on Ubuntu](factory.md#what-the-factory-needs-on-ubuntu).

## Where the platform code lives

- The daemon branches by `process.platform` where the systems differ, behind the ports that
  already existed (SystemPort in `src/core/gateway/device.ts`, `Awake`'s platform option), so
  tests fake Linux and Windows on any machine (`pretendSystem({ platform })`).
- `src/core/process-tree.ts` stops a command together with everything it started: a process
  group on Mac and Linux, `taskkill /T` on Windows (where `detached` would open a console).
- `src/terminal/pty.ts`: `defaultShell` and `posixSh` for each system.
- The shortcut table (`packages/mac/src/lib/shortcuts-model.ts`) reads "Cmd" as the main
  modifier, as Tauri's CmdOrCtrl does. `keyPlatform()` says which keyboard it is.
- The Tauri shell gates Mac-only code with `cfg(target_os = "macos")`.
  `tauri.linux.conf.json` and `tauri.windows.conf.json` set the window and the bundles.
- Windows and Linux give every window the app's menu bar. The small windows (the request card, the
  call card, the call overlay) take it off with `menu::without_menu_bar` and `menu::drop_menu_bar`:
  on Linux they start with an empty menu, because taking the app's menu off a GTK window makes GTK
  warn once per shortcut ("no accelerator … installed in accel group"). A language switch clears
  the old menu's shortcuts (`menu::clear_keys`) before swapping it out, for the same reason.
- Windows shows no menu bar across the main window (`menu::hide_main_bar`: hidden, not removed, so
  its shortcuts still work). The beluga with three dots at the window's top left
  (`layout/AppMenu.tsx`), or F10, opens the same menus as one menu (`popup_app_menu`). Linux keeps
  its menu bar.
- Windows has no title bar either (`decorations: false` in `tauri.windows.conf.json`). The app
  draws minimize, maximize and close at the top right (`layout/WindowControls.tsx`). What sits
  under them keeps clear with `--window-controls-w`: the toolbar while the panel is closed, the
  panel's top right strip while it is open. The window state plugin does not restore decorations
  there. Without a title bar, hovering maximize shows no Windows 11 snap layouts (Win+Z still does).

## Checks and releases

- `ci.yml` runs the types check and the tests on Ubuntu for every pull request. macOS and Windows
  run on every push to main, and on a PR that changes how the tests run (`ci.yml`,
  `vitest.config.ts`, the test scripts and helpers, the root dependencies). `gh workflow run CI
  --ref <branch>` runs all three for any branch. A failed test runs again up to twice on CI.
- `desktop.yml` builds the Rust shell with clippy and runs its tests on Linux and Windows, for a
  PR that changes `packages/mac/src-tauri`.
- `release-desktop.yml` runs when a `-mac` release is published (or by hand for a tag). It
  builds the Linux and Windows packages, uploads them to the same release, and adds
  `linux-x86_64` and `windows-x86_64` to its `latest.json`. `release-mac.mjs` keeps those
  entries when it uploads again.
- The repository needs the `TAURI_SIGNING_PRIVATE_KEY` (and `_PASSWORD`) secrets for update
  signatures. Windows code signing isn't set up yet, so SmartScreen warns on the first install.
