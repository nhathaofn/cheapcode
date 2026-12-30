//! App icon installation and system-theme synchronization.
//!
//! Runtime window/taskbar icons follow the system appearance: Windows and Linux get a theme-matched
//! PNG through [`sync_app_icon`]; macOS receives a light/dark [`rune::AppIcon::Pair`] that Rune
//! updates from the app's effective appearance. Explorer/shortcut icons embedded in the executable
//! remain the static light `.ico`/`.icns` assets from `assets/icon/build.py`.

use std::sync::atomic::Ordering;

/// Windows: the windows' title bar, taskbar and Alt+Tab icon start from icon resource 1 of the
/// module this code is linked into (the one-file exe, or a packaged build's library); the first
/// root view pass replaces it with the theme-matched PNG through [`sync_app_icon`].
#[cfg(target_os = "windows")]
pub fn apply_app_icon() {
    if !crate::headless() {
        rune::set_app_icon_resource(1);
    }
}

/// Sets the Dock/app-switcher icon to the embedded light/dark pair. macOS follows the app's
/// effective appearance itself once [`rune::set_app_icon_choice`] receives [`rune::AppIcon::Pair`];
/// leaving the bundle's static `.icns` in place would keep the light artwork in dark mode.
/// Bundled builds keep their bundle/Finder icon; the running Dock icon uses this pair. Both PNGs
/// carry the Apple grid and shadow from `assets/icon/build.py`, matching `icon.icns`.
///
/// Linux: the desktop finds the app's icon by the window's application id (Wayland `app_id`, X11
/// `WM_CLASS`), matched to `<id>.desktop`, as Desktop's `StartupWMClass: appId` does; the window
/// icon itself follows the system appearance through [`sync_app_icon`].
///
/// Headless runs skip icon and app-id registration: `rune::set_app_icon` eagerly decodes the
/// embedded PNG on macOS even when no window will open.
#[cfg(all(not(target_os = "windows"), not(target_arch = "wasm32")))]
pub fn apply_app_icon() {
    #[cfg(target_os = "linux")]
    if !crate::headless() {
        rune::set_app_id(super::boot::product().linux_id());
    }
    #[cfg(target_os = "macos")]
    if !crate::headless() {
        const LIGHT: &[u8] = match option_env!("OPENCODE_RUNE_BUILD_CHANNEL") {
            Some(ch) if matches!(ch.as_bytes(), b"stable") => include_bytes!("../../../../assets/icon-prod/dock-512.png"),
            _ => include_bytes!("../../../../assets/icon-dev/dock-512.png"),
        };
        const DARK: &[u8] = match option_env!("OPENCODE_RUNE_BUILD_CHANNEL") {
            Some(ch) if matches!(ch.as_bytes(), b"stable") => include_bytes!("../../../../assets/icon-prod/dock-512-dark.png"),
            _ => include_bytes!("../../../../assets/icon-dev/dock-512-dark.png"),
        };
        rune::set_app_icon_choice(rune::AppIcon::Pair { light: LIGHT.to_vec(), dark: DARK.to_vec() }).ok();
    }
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
static APPLIED_DARK: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(2);
#[cfg(any(target_os = "windows", target_os = "linux"))]
const STABLE_LIGHT: &[u8] = include_bytes!("../../../../assets/icon-prod/art-512.png");
#[cfg(any(target_os = "windows", target_os = "linux"))]
const STABLE_DARK: &[u8] = include_bytes!("../../../../assets/icon-prod/art-512-dark.png");
#[cfg(any(target_os = "windows", target_os = "linux"))]
const DEV_LIGHT: &[u8] = include_bytes!("../../../../assets/icon-dev/art-512.png");
#[cfg(any(target_os = "windows", target_os = "linux"))]
const DEV_DARK: &[u8] = include_bytes!("../../../../assets/icon-dev/art-512-dark.png");

/// Keeps the window, taskbar and Alt+Tab icon in step with the system appearance on Windows and
/// Linux. macOS follows the appearance itself through the pair installed in [`apply_app_icon`].
/// Cheap atomic check: `view::app` calls this every frame with `Cx::system_dark()`.
#[cfg(not(target_arch = "wasm32"))]
pub fn sync_app_icon(dark: bool) {
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        if crate::headless() {
            return;
        }
        let next = u8::from(dark);
        if APPLIED_DARK.load(Ordering::Relaxed) == next {
            return;
        }
        let stable = matches!(option_env!("OPENCODE_RUNE_BUILD_CHANNEL"), Some(ch) if matches!(ch.as_bytes(), b"stable"));
        let png = match (stable, dark) {
            (true, true) => STABLE_DARK,
            (true, false) => STABLE_LIGHT,
            (false, true) => DEV_DARK,
            (false, false) => DEV_LIGHT,
        };
        let _ = rune::set_app_icon(png.to_vec());
        APPLIED_DARK.store(next, Ordering::Relaxed);
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    let _ = dark;
}
