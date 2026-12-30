//! Only the hidden last window owns a tray icon. Releasing the slot removes it.

use opencode_i18n::t;
use opencode_kernel::Slot;
use rune::{AppHandle, Tray, TrayError, TrayEvent, TrayIcon, TrayItem, TraySpec};

use crate::App;

pub(super) static ICON: Slot<Tray> = Slot::new();

fn tray_icon(dark: bool) -> Result<TrayIcon, TrayError> {
    let stable = matches!(option_env!("OPENCODE_RUNE_BUILD_CHANNEL"), Some(ch) if matches!(ch.as_bytes(), b"stable"));
    let png: &[u8] = match (stable, dark) {
        (true, true) => &include_bytes!("../../../assets/icon-prod/32x32-dark.png")[..],
        (true, false) => &include_bytes!("../../../assets/icon-prod/32x32.png")[..],
        (false, true) => &include_bytes!("../../../assets/icon-dev/32x32-dark.png")[..],
        (false, false) => &include_bytes!("../../../assets/icon-dev/32x32.png")[..],
    };
    TrayIcon::from_png(png)
}

pub(super) fn create(app: AppHandle<App>) -> Result<Tray, TrayError> {
    let product = crate::launch::product();
    let dark = rune::tray::taskbar_dark().unwrap_or(false);
    let spec = TraySpec::new(product.id(), product.name(), tray_icon(dark)?)
        .tooltip(product.name())
        .menu(vec![
            TrayItem::action("open", t!("common.open")),
            TrayItem::Separator,
            TrayItem::action("quit", t!("desktop.backgroundNotice.quit")),
        ]);
    Tray::new(spec, move |event| match event {
        TrayEvent::Activate { .. } => app.open(),
        TrayEvent::Menu(id) if id == "open" => app.open(),
        TrayEvent::Menu(id) if id == "quit" => app.update(|s, tx| s.quit(tx)),
        TrayEvent::ThemeChanged(dark) => app.update(move |s, _tx| {
            let Some(tray) = s.kernel.slots.try_untracked(&ICON) else { return };
            if let Ok(icon) = tray_icon(dark) {
                let _ = tray.set_icon(icon);
            }
        }),
        _ => {}
    })
}
