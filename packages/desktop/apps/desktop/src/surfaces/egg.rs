//! Desktop host adapter for `opencode-feature-egg` (`features/egg`).
//!
//! On `wasm32`, the 3D `wgpu` pin board, Brick Breaker game, and Web Audio synth are omitted to
//! keep `app_bg.wasm` lean; only the static new-session wordmark and a zero-sized `EGG` slot
//! remain so `view::draft` and `view::mod` work identically without `opencode-feature-egg`.

use opencode_kernel::Slot;

pub(crate) static EGG: Slot<Egg> = Slot::new();

const WORDMARK_COUNTER_BIT: u8 = 0x80;

const fn wordmark_entry(x: u8, y: u8, w: u8, h: u8, counter: bool) -> [u8; 4] {
    assert!(h < WORDMARK_COUNTER_BIT);
    [x, y, w, if counter { h | WORDMARK_COUNTER_BIT } else { h }]
}

/// Shared 45-rect `240×42` CheapCode wordmark in `[x, y, w, h | counter_bit]` layout (`180 B`),
/// pinned in `.rodata` for the `wasm32` draft wordmark and `connect_screen` (which lives in the
/// lazy `connect_servers` split chunk).
pub(crate) static WORDMARK_RECTS: [[u8; 4]; 45] = [
    wordmark_entry(0, 6, 24, 6, false), wordmark_entry(0, 12, 6, 18, false), wordmark_entry(0, 30, 24, 6, false), wordmark_entry(6, 18, 18, 12, true), wordmark_entry(27, 0, 6, 36, false),
    wordmark_entry(33, 6, 12, 6, false), wordmark_entry(45, 12, 6, 24, false), wordmark_entry(33, 18, 12, 18, true), wordmark_entry(54, 6, 24, 6, false), wordmark_entry(54, 12, 6, 24, false),
    wordmark_entry(72, 12, 6, 12, false), wordmark_entry(60, 18, 12, 6, false), wordmark_entry(60, 24, 18, 6, true), wordmark_entry(60, 30, 18, 6, false), wordmark_entry(81, 6, 24, 6, false),
    wordmark_entry(99, 12, 6, 18, false), wordmark_entry(81, 18, 18, 6, false), wordmark_entry(81, 24, 6, 6, false), wordmark_entry(87, 24, 12, 6, true), wordmark_entry(81, 30, 24, 6, false),
    wordmark_entry(108, 6, 24, 6, false), wordmark_entry(108, 12, 6, 30, false), wordmark_entry(126, 12, 6, 24, false), wordmark_entry(114, 30, 12, 6, false), wordmark_entry(114, 18, 12, 12, true),
    wordmark_entry(135, 6, 24, 6, false), wordmark_entry(135, 12, 6, 18, false), wordmark_entry(135, 30, 24, 6, false), wordmark_entry(141, 18, 18, 12, true), wordmark_entry(162, 6, 24, 6, false),
    wordmark_entry(162, 12, 6, 24, false), wordmark_entry(180, 12, 6, 24, false), wordmark_entry(168, 30, 12, 6, false), wordmark_entry(168, 18, 12, 12, true), wordmark_entry(189, 6, 18, 6, false),
    wordmark_entry(207, 0, 6, 36, false), wordmark_entry(189, 12, 6, 24, false), wordmark_entry(195, 30, 12, 6, false), wordmark_entry(195, 18, 12, 12, true), wordmark_entry(216, 6, 24, 6, false),
    wordmark_entry(216, 12, 6, 24, false), wordmark_entry(234, 12, 6, 12, false), wordmark_entry(222, 18, 12, 6, false), wordmark_entry(222, 24, 18, 6, true), wordmark_entry(222, 30, 18, 6, false),
];

/// Unpacks one [`WORDMARK_RECTS`] entry into `(x, y, w, h, counter)` in `240×42` units.
#[inline]
pub(crate) fn wordmark_rect([x, y, w, h]: [u8; 4]) -> (f32, f32, f32, f32, bool) {
    (f32::from(x), f32::from(y), f32::from(w), f32::from(h & !WORDMARK_COUNTER_BIT), (h & WORDMARK_COUNTER_BIT) != 0)
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    pub use opencode_feature_egg::*;

    use opencode_kernel::{CommandEntry, Feature, KernelBuilder};

    use super::EGG;
    use crate::{App, Route};

    impl opencode_feature_egg::EggHost for App {
        fn egg(&self) -> &Egg {
            // Untracked: egg frames step and draw without the view running; `egg::poll` says when
            // the view must rebuild.
            self.kernel.slots.untracked(&EGG)
        }

        fn egg_mut(&mut self) -> &mut Egg {
            self.kernel.slots.get_mut(&EGG)
        }

        fn is_draft_route(&self) -> bool {
            matches!(&*self.route, Route::Draft(_))
        }

        fn interface_sounds(&self) -> bool {
            self.settings.sounds.interface
        }

        fn focus_composer(&mut self) {
            self.composer.focused = true;
        }

        fn is_gpu_renderer(&self) -> bool {
            self.active_renderer().is_gpu()
        }
    }

    /// Kernel feature registration for the new-session Easter egg.
    pub struct EggFeature;

    impl Feature<App> for EggFeature {
        fn id(&self) -> &'static str {
            "feature.egg"
        }

        fn register(&self, builder: &mut KernelBuilder<App>) {
            builder.register_slot(&EGG);
            builder.add_command(
                CommandEntry::from_key(
                    "egg.play",
                    opencode_i18n::key!("rune.egg.play"),
                    crate::commands::order::EGG_PLAY,
                    |s, tx| run_play_command(s, tx),
                )
                .when(|s| can_play_command(s)),
            );
            builder.schedule(crate::tick::stage::INGEST_LOCAL, "egg.poll", |s, now, tx| {
                poll(s, now, tx)
            });
            builder.add_visibility("egg.visibility", |s, shown, tx| visibility(s, shown, tx));
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub use native::*;

#[cfg(target_arch = "wasm32")]
mod web {
    use opencode_kernel::{Feature, KernelBuilder};

    use super::EGG;
    use crate::App;

    #[derive(Default)]
    pub struct Egg;

    /// Kernel feature registration for the no-op browser wordmark slot.
    pub struct EggFeature;

    impl Feature<App> for EggFeature {
        fn id(&self) -> &'static str {
            "feature.egg"
        }

        fn register(&self, builder: &mut KernelBuilder<App>) {
            builder.register_slot(&EGG);
        }
    }

    pub mod view {
        use opencode_ui::palette::Pal;
        use rune::{El, el, row};

        use super::super::{WORDMARK_RECTS, wordmark_rect};
        use crate::App;

        /// The flat new-session CheapCode wordmark (`new-session/view.tsx:105-113`,
        /// `features/egg/src/view.rs`), without the interactive Easter egg.
        pub fn wordmark(_s: &App, p: &Pal, width: f32, top: Option<f32>, _dark: bool) -> El {
            let width = f64::from(if width > 0.0 { width } else { 1280.0 });
            let span = 0.8 * (width - 48.0).min(720.0);
            let content = (width - 48.0).min(880.0);
            let bx = 24.0 + (width - 48.0 - content) / 2.0 + (content - span) / 2.0;
            let by = f64::from(top.unwrap_or(0.0));
            let bw = span;
            let bh = span * 42.0 / 240.0;
            let pitch = (bw / 80.0).round().max(3.0);
            let sx = (bx + (bw - pitch * 80.0) / 2.0).round();
            let sy = (by + (bh - pitch * 14.0) / 2.0).round();
            let k = (pitch / 3.0) as f32;
            let at = [(sx - bx) as f32, (sy - by) as f32];
            let (stem, weak) = letter_colors(p);
            let (stem, weak) = (stem.alpha(stem.a * 0.16), weak.alpha(weak.a * 0.16));
            let still = logo_at(k, stem, weak).key("wordmark").absolute(at[0], at[1]);
            let boxed =
                el().key("wordmark-box").w(bw as f32).h(bh as f32).instant_changes().child(still);
            row().key("wordmark-row").w_full().justify_center().child(boxed)
        }

        fn logo_at(k: f32, stem: rune::Color, weak: rune::Color) -> El {
            let mut logo = el().size(80.0 * 3.0 * k, 14.0 * 3.0 * k).dir(rune::Direction::Ltr);
            for &packed in &WORDMARK_RECTS {
                let (x, y, w, h, counter) = wordmark_rect(packed);
                logo = logo.child(
                    el().absolute(x * k, y * k).size(w * k, h * k).fill(if counter { weak } else { stem }),
                );
            }
            logo
        }

        fn letter_colors(p: &Pal) -> (rune::Color, rune::Color) {
            let hex = |h: &str| rune::color::hex(h).unwrap_or(rune::Color::BLACK);
            match (p.theme, p.dark) {
                (0, true) => (hex("#7e7e7e"), hex("#343434")),
                (0, false) => (hex("#8f8f8f"), hex("#8f8f8f").alpha(0.3)),
                (_, _) => (p.standard.icon, p.standard.icon.alpha(0.3)),
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub use web::*;
