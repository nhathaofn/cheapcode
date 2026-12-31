# HANDOFF - CheapCode fork

Paths in this file are relative to the repository root. Measurements are labelled by when they were taken: "earlier session" was not re-run during the follow-up below.

## Request

Fork `cheapcode` (v2.7.0) so CheapCode is a separate desktop/CLI/TUI application from any installed OpenCode on the same machine, while keeping the OpenCode provider/service/wire flow working:

- Isolate CLI/TUI/Desktop-sidecar/browser/office data using the `cheapcode` slug (config/state/data/cache/logs/DBs/engine dirs); never share a location with OpenCode.
- CheapCode branding everywhere user-visible (wordmark, splash/about/logo, TUI, OAuth page, themes, locales, prompts, dictation source, fixture skill name, notifications, icons).
- Rename internal build/packaged artifacts from `opencode-desktop` / OpenCode-Rune to `cheapcode` / CheapCode.
- Keep OpenCode provider/integration/wire identity: `WIRE_VERSION = "2.7.0"`, UA `opencode/...`, `x-opencode-*`, provider/model IDs (`opencode`, `opencode-go`, `opencode/deepseek-v4.1-flash-free`), OAuth `client_id = "opencode-cli"`, baseURL `https://opencode.ai/inference/openai/v1`, Console, OpenCode Go/Zen/Web Search, `opencode.json`, `.opencode`, `OPENCODE_*` env, `@opencode/*` packages, CLI binary names `opencode-cli.exe` / `opencode.exe`, and provider/upstream documentation URLs.
- Never touch existing OpenCode install/data/registry/running services; never echo fixture API keys; no commit/push unless asked.

Follow-up request (this phase):

1. Fix stale OpenCode brand expectations in `packages/core/test/plugin/skill.test.ts`.
2. Fix root `package.json` `dev:desktop` crate name (`opencode-desktop` -> `cheapcode-desktop`) and stale docs.
3. Produce and smoke-test a real packaged release build (`package.ps1 -Profile release`), not only dev-fast builds.
4. Resolve the `ENGINE_REVISION` 77->79 / `OFFICE_ENGINE_REVISION` 15->16 bump whose engine binaries were not rebuilt/published.
5. Remove OpenCode updater/feed/trust defaults (OpenCode update URL, ProductSpec slugs, Anomaly publisher trust, engine feed URLs).
6. Make the `egress` feature flag default-on on release builds.
7. Change the CLI name from `opencode.exe` only if side-effect-free; otherwise keep it and explain.
8. Update docs using relative paths only.

Follow-up request (this phase, after r1):

1. Explain and fix the wrong visible project path `C:\Users\PC\AppData\Local\Temp\opencode\smoke-cheapcode-release-2.7.0\Documents\Default Project`.
2. Recolor the CheapCode logo: light = white background + black mark, dark = black background + white mark, switching automatically with the system theme; build and smoke again.

## Repo state

- Branch `main`, remote `https://github.com/nhathaofn/cheapcode.git`.
- Existing commits from earlier phases: `a56c01b23a` (isolation/rename), `34ad7da31b`, `45557df474`, `921ccaaedb`, `c82b4c2906`, `686a203f7e`, `f3638ae7bb`, `f6733a8e19` (v2.7.0 fork follow-up from the previous handoff).
- The egress rotation upgrade/stabilization, repository metadata cleanup, desktop free-limit hide, and this handoff update were committed and pushed to `origin/main` on 2026-12-31. Working tree is clean; locally excluded task prompt files (`PROMPT-*.md` in `.git/info/exclude`) stay untracked.

## Decisions

- **CLI name kept:** `packages/cli/dist/cli-windows-x64/bin/opencode.exe` stays `opencode.exe`. The desktop sidecar contract, `packages/desktop/scripts/fetch-cli.mjs`, installer staging (`opencode-cli.exe`), updater `EXCLUDED_SIBLING_BINARIES`, sidecar resolution, and tests expect these names; renaming would affect provider/CLI compatibility and multiple packaging/update paths without being required for CheapCode branding or isolation. The desktop-staged sidecar remains `opencode-cli.exe`.
- **Provider identity kept unchanged:** `WIRE_VERSION = "2.7.0"`, `opencode` provider IDs, `opencode-cli` OAuth client ID, `x-opencode-*` headers, `.opencode` config dir/file names, `OPENCODE_*` env vars, `@opencode/*` package names, and upstream OpenCode provider documentation URLs where they are provider/upstream references.
- **Updater/engine feeds fail closed:** release builds carry no OpenCode update URL, engine feed URL, or Anomaly publisher/team trust. They stay disabled unless CheapCode-owned feed/signing values are supplied at build time (debug builds also support local overrides).
- **Engine revisions reverted to match published binaries:** `ENGINE_REVISION = 77`, `OFFICE_ENGINE_REVISION = 15`. Engine input files and guardrail manifests match the upstream binaries; no new engine binaries are built or published by this fork.
- **Wrong path root cause:** the visible `...\Temp\opencode\smoke-cheapcode-release-2.7.0\Documents\Default Project` came from the release smoke environment, not from the app default. `onboarding.rs` `documents_dir()` honors `RUNE_DIRS_ROOT` (returning `<root>/Documents`); the old smoke launcher set `RUNE_DIRS_ROOT`, `HOME`, and `USERPROFILE` to a temp root whose path contained `opencode`. The agent shell also inherits `RUNE_DIRS_ROOT=C:\Users\PC\AppData\Local\Temp\opencode\egress-desktop-test` from the harness, so any app launched from that shell without clearing it would show a temp path too. Normal launches resolve Documents through `win_install::documents()` -> `SHGetKnownFolderPath(FOLDERID_Documents)` (measured `C:\Users\PC\Documents`) and use an unrooted profile (`%APPDATA%\cheapcode.stable`, `%LOCALAPPDATA%\cheapcode.stable`, ...). The `C:\Users\PC\Documents\Default Project` folder already existed on this machine (created 11/13/2026 2:55:09 PM, empty, origin unknown) and was left untouched; no unrooted normal-profile launch was performed, to avoid creating or modifying data outside the repo. The old smoke PIDs were stopped and the old root deleted; the smoke root moved to the neutral `C:\Users\PC\AppData\Local\Temp\cheapcode-smoke-release-2.7.0` (no `opencode` substring).
- **Theme-aware logo assets:** source pair per channel: `art-512.png` light (white rounded square + black mark), `art-512-dark.png` dark (black rounded square + white mark), same geometry/alpha as the original color art (alpha byte-identical). `assets/icon/recolor.py` derives the pair from the original color art: mark coverage via white-mark projection and nearest background colour, `m=0` on anti-aliased/alpha<255 edges. `assets/icon/build.py` derives all icons from the pair: `.ico`/`.icns`/Linux/2x/PWA use light as the static default; `32x32-dark.png` and `dock-512.png`/`dock-512-dark.png` (Apple grid + shadow) are runtime assets. Static `.ico`/`.icns`/Explorer/shortcut and the static PWA manifest keep light; favicons in `index.html` pick light/dark via `prefers-color-scheme`.
- **Runtime icon switching:** Windows/Linux `sync_app_icon(dark)` (called from `view::palette_sync` root palette sync with `Cx::system_dark()`) installs the matching 512 px PNG through `rune::set_app_icon` only on change; macOS `apply_app_icon` installs `rune::AppIcon::Pair` so Rune follows effective appearance (Dock/app switcher; Finder/bundle icon stays static light). Windows tray uses `32x32.png`/`32x32-dark.png`, initial `taskbar_dark()`, and switches on `TrayEvent::ThemeChanged`.
- **ICO encoder fix:** `assets/icon/build.py` originally encoded BMP XOR rows with `rgba[y, :, [2, 1, 0, 3]]`; NumPy advanced indexing turned that into shape `(4, size)`, corrupting every BMP entry below 256 px (the 256 px PNG entry was unaffected). Fixed to `rgba[y][:, [2, 1, 0, 3]]` and regenerated all channels. A raw DIB pixel check now confirms all 10 ICO entries are grayscale: center `(0,0,0,255)` for light, corners transparent, `non_gray=0`. The r2 package (built before this fix) was discarded because its embedded ICO blobs came from the buggy encoder; r3 embeds the fixed ICO and embedded PNG payloads.
- **Static icon surfaces and unverified platforms:** the embedded Windows `.ico`, macOS bundle `.icns`/`icon.icon` (only a static light layer in `icon.json`), Explorer/shortcut icons, and the static PWA manifest keep the light artwork. Runtime switching covers Windows/Linux window/titlebar/taskbar/Alt+Tab icons, the Windows tray icon and macOS Dock/app-switcher (`AppIcon::Pair`, which drops Rune's Liquid Glass/tinted `icon.icon` layers for the runtime image). macOS/Linux code paths were checked against Rune source and assets only; no native macOS/Linux build or run was performed. On the r3 packaged build under a dark OS, the default launch reported a white center in `WM_GETICON` (dark asset) and a `--theme light` launch reported a black center (light asset). A live OS theme change while the app is running (including `TrayEvent::ThemeChanged` tray swap) and the tray icon pixels were not observed.

## Changes made in this follow-up

### Blocker 1 - skill test/report brand

- `packages/core/test/plugin/skill.test.ts`: expects `name: "CheapCode"`, description containing `"any question about CheapCode itself"`, and report description `"CheapCode issue"`.
- `packages/core/src/plugin/skill/report.md`: issue/release commands target `nhathaofn/cheapcode`; docs point to repository README, `packages/desktop/docs`, and upstream OpenCode docs; `gh issue create --repo nhathaofn/cheapcode`.

### Blocker 2 - desktop dev command and stale docs

- `package.json`: `dev:desktop` now runs `cargo run -p cheapcode-desktop`.
- Updated docs with relative paths only and CheapCode/fork defaults:
  - `README.md`
  - `HANDOFF.md` (this file)
  - `AGENTS-1.md`, `GEMINI.md` (crate name in example command)
  - `packages/desktop/README.md`
  - `packages/desktop/AGENTS.md`
  - `packages/desktop/ARCHITECTURE.md`
  - `packages/desktop/apps/desktop/README.md`
  - `packages/desktop/crates/browser-pane/README.md`
  - `packages/desktop/crates/session-view/README.md`
  - `packages/desktop/crates/opencode-plugin-spec/docs/writing-a-plugin.md`
  - `packages/desktop/docs/trying-opencode-rune.md`
  - `packages/desktop/docs/releasing.md`
  - `packages/desktop/docs/fast-builds.md`
  - `packages/desktop/docs/diagnostic-capture.md`
  - `packages/desktop/docs/rust-best-practices.md`
  - `packages/desktop/skills/rune-ui/SKILL.md`
  - `packages/desktop/perf/README.md`
  - `packages/desktop/perf/tab-switch.md`
  - `packages/desktop/perf/tab-switch-worktrees.md`
  - `packages/desktop/apps/desktop/pgo/README.md`
  - `packages/desktop/THIRD_PARTY_NOTICES.md` (removed a stray captured-command line containing an absolute user path)

### Blocker 3 - release package and smoke test

See "Release build and smoke test" below.

### Blocker 4 - engine revisions consistent with published binaries

- Reverted the nine engine-input files to the upstream matching state from commit `12b55fa5d9` (staged): `packages/desktop/apps/browser-engine/scripts/{bump-cef.sh,install-local.sh,package-release.sh}`, `packages/desktop/apps/browser-engine/src/{mac_app.rs,profile.rs,startup/launch_mode.rs}`, `packages/desktop/apps/office-engine/scripts/package-macos.sh`, `packages/desktop/apps/office-engine/src/d3d_lane/iosurface.rs`, `packages/desktop/crates/office-protocol/src/gpu.rs`. Also reverted `packages/desktop/features/office/src/engine/trust.rs` and `packages/desktop/features/office/src/gpu_lane/mac_mach.rs`.
- `packages/desktop/crates/browser-pane/src/installer.rs`: `ENGINE_REVISION = 77`.
- `packages/desktop/features/office/src/engine/installer.rs`: `OFFICE_ENGINE_REVISION = 15`.
- Refreshed guardrail manifests: `packages/desktop/scripts/guardrails/engine-inputs.txt` (146 inputs, revision 77) and `packages/desktop/scripts/guardrails/office-engine-inputs.txt` (41 inputs, revision 15), via `node scripts/guardrails/engine-revision.mjs --write` and `node scripts/guardrails/office-engine-revision.mjs --write`.
- Note: reverted `packages/desktop/features/office/src/engine/trust.rs` contains upstream signing identifiers `co.anomaly.opencode.office-engine` / team `5NZ4Q7NXJ4`; do not change without intentionally bumping/recording engine guardrail inputs.

### Blocker 5 - remove OpenCode updater/feed/trust defaults

- Engine sources:
  - `packages/desktop/crates/browser-pane/src/source.rs`: removed `RELEASE_SOURCE` and OpenCode default URLs; release `DEV_SOURCE`/`DEV_TRUST` are empty on Windows/macOS/Linux. Debug Windows localhost stand-in remains. Compile-time overrides `OPENCODE_BROWSER_ENGINE_SOURCE`, `OPENCODE_BROWSER_ENGINE_TRUST`, `OPENCODE_BROWSER_CEF_TRUST` preserved.
  - `packages/desktop/features/office/src/engine/source.rs`: same removal of `RELEASE_SOURCE`/OpenCode URLs and release trust; debug Windows localhost stand-in remains. Compile-time overrides `OPENCODE_OFFICE_ENGINE_SOURCE`, `OPENCODE_OFFICE_ENGINE_TRUST` preserved.
- Updater config and host:
  - `packages/desktop/features/updater/src/config.rs`: removed `DEFAULT_SERVICE_URL`; added build-time `CHEAPCODE_RUNE_UPDATE_FEED` (`BUILD_FEED`) and `CHEAPCODE_RUNE_MAC_TEAM` (`MAC_SIGNING_TEAM`), both empty by default; `active_service_url()` returns debug feed or non-empty build feed or empty; added `updater_configured()`; unified-service detection only path suffix `/update` or `/api`; updater UA `cheapcode/{channel}/{version}/desktop`; macOS team policy disabled when team empty or debug skip-gatekeeper; Windows publisher policy disabled when loopback debug or no accepted publishers; non-Windows publisher policy disabled when expected publisher empty; feed app slug `cheapcode`.
  - `packages/desktop/features/updater/src/host.rs`: added `HostGate::Unconfigured` (`as_str() = "unconfigured"`); `eval_host_gate` returns it when `!config::updater_configured()`; diagnostics `custom_feed_configured` uses `updater_configured()`; log reason `"no update feed configured for this build"`; disabled view/suppression paths report disabled without error.
  - `packages/desktop/features/updater/src/config_os.rs`: `make_platform` returns `None` early when `active_service_url()` is empty, logging `updater: off: no update feed configured`.
  - `packages/desktop/features/updater/src/windows.rs`: `EXPECTED_PUBLISHER` comes from `CHEAPCODE_RUNE_WINDOWS_PUBLISHER` or empty string; `ACCEPTED_PUBLISHERS` re-export retained.
- Signing trust:
  - `packages/desktop/crates/authenticode/src/lib.rs`: removed Anomaly `LEGACY_PUBLISHER`/`CLEAN_PUBLISHER`; `BUILD_PUBLISHER` from `CHEAPCODE_RUNE_WINDOWS_PUBLISHER`; `ACCEPTED_PUBLISHERS` empty unless set; `publisher_matches` requires non-empty expected and exact equality.
  - `packages/desktop/crates/net-trust/src/sidecar/mod.rs`: `publisher_marker_matches` requires non-empty expected and exact equality (removed Windows Anomaly allowlist).
  - `packages/desktop/crates/win-install/src/product.rs`: homepage `https://github.com/nhathaofn/cheapcode`, `ProductSpec` app/artifact `"cheapcode"`/`"desktop"`.
- UI/diagnostic inspection: `packages/desktop/apps/desktop/src/dialogs/settings/updater_fallback.rs` maps disabled phase to disabled "Updates unavailable" button; `requests.rs` returns disabled view when suppressed; `features/export-logs` consumes new `suppressed`/`start_decision` fields unchanged.

### Blocker 6 - egress default-on in release

- `packages/schema/src/config/flag.ts`: added `defaultOn: ReadonlySet<Key> = new Set(["egress"])` and updated docs.
- `packages/core/src/flag/resolve.ts`: default `enabled` is `!optInOnly && (ConfigFlag.defaultOn.has(key) || onByDefault(input.channel))`; comments updated.
- `packages/core/test/flag.test.ts`: updated `every()` helper with egress expectation, channel default matrix, added egress override/config test, updated `all_flags: false` expectation.

### Follow-up - logo and path display

- Icons regenerated from verified 512 px source pairs (backups of the original color art were kept in scratch while converting; originals are in git history):
  - prod/dev/base `art-512.png` + new `art-512-dark.png`; prod/dev `icon.png`, `32x32.png`, `32x32-dark.png`, `64x64.png`, `128x128.png`, `128x128@2x.png`, `dock-512.png`, `dock-512-dark.png`, `icon.ico`, `icon.icns`, `linux/*.png`, `icon-1024.png` / `icon.icon/Assets/icon.png`; base `assets/icon.ico`, `assets/icon.icns`.
  - web PWA icons light + new `favicon-32-dark.png`, `favicon-96-dark.png`; `packages/desktop/apps/web/index.html` shortcuts favicon links for light/dark.
  - `packages/desktop/apps/desktop/assets/icon/build.py` rewritten to derive all outputs from the light/dark pair; new `assets/icon/recolor.py` records source-pair derivation. Fixed the BMP ICO row-channel indexing bug and re-ran `build.py` after r2; ICO entries are now verified pixel-by-pixel.
- Rust:
  - Moved app-icon logic out of `boot.rs` into `apps/desktop/src/workspace/lifecycle/launch/app_icon.rs` (`apply_app_icon`, `sync_app_icon`; re-exported from `launch/mod.rs`) to stay under the 800-line guardrail; `boot.rs` and `view/mod.rs` stay under 800 lines.
  - `palette_sync.rs` `sync_window_palette` calls `crate::launch::sync_app_icon(cx.system_dark())` under `cfg(not(target_arch = "wasm32"))`.
  - `workspace/windows/tray.rs`: light/dark 32 px icon, `taskbar_dark()` initial pick, `ThemeChanged` updates the `ICON` slot's tray via `Tray::set_icon`.
- Smoke environment: old root deleted and processes stopped; neutral root `C:\Users\PC\AppData\Local\Temp\cheapcode-smoke-release-2.7.0` holds copied launcher/smoke scripts with rewritten root. Launcher clears inherited `OPENCODE_*`/`RUNE_*`/`XDG_*` before setting the neutral root.

## Measurements

### This follow-up (re-measured)

| Command | CWD | Result |
| --- | --- | --- |
| `bun test test/flag.test.ts test/plugin/skill.test.ts` | `packages/core` | exit 0; 24 pass, 0 fail, 104 `expect()` calls, 2 files |
| `bun run script/build.ts --single --skip-install` | `packages/cli` | exit 0; rebuilt after the final web bundle: `dist/cli-windows-x64/bin/opencode.exe` (277,117,440 bytes, 17:17:09); `--version` -> `opencode v2.7.0` (earlier build was 277,256,704 bytes, 15:27:42) |
| `cargo check -p cheapcode-desktop` | `packages/desktop` | exit 0 (23.4s; 15 pre-existing warnings); includes the touched updater, authenticode, net-trust, win-install, browser-pane, office, and flag-related Rust code |
| `bun run check` | repo root | exit 0 (82.5s); lint ok (pre-existing `packages/ui` anti-slop warnings only), turbo typecheck 23/23 tasks. Ran before the final web/index and Rust icon/tray edits; the release compile of r3 covers the Rust changes |
| `pwsh -NoProfile -File scripts/guardrails.ps1` | `packages/desktop` | exit 0 (14/14; engine-revision 77, office-engine-revision 15) after final icon/path edits |
| `git diff --check` / `git diff --cached --check` | repo root | both exit 0 |

Note: an earlier combined `cargo check -p opencode-feature-updater -p authenticode -p net-trust -p win-install -p browser-pane -p opencode-feature-office` failed in `opencode-feature-office` because standalone feature resolution lacks `windows` `Win32_Security` (for `CreateJobObjectW`) and `rune::wgpu::dx12`; checking the full `cheapcode-desktop` package (feature unification as built) succeeded. This is a standalone-check resolution difference, not a regression from the follow-up edits.

Theme-aware icon asset check (scratch `verify_icons2.py`, Python/Pillow/numpy): prod/dev `icon.png`, `32x32-dark.png`, `dock-512*.png` and web favicons have `sat=0` (pure grayscale); light center `(0,0,0,255)`, dark center `(255,255,255,255)`; base `art-512.png`/`art-512-dark.png` alpha matches the original color art byte-for-byte (`alpha0=9076`); `icon.ico` has 10 entries (16..128 BMP, 256 PNG), `icon.icns` container length valid (prod 200,815 B; dev 200,605 B). Desktop guardrails after the icon/path edits: `pwsh -NoProfile -File scripts/guardrails.ps1` from `packages/desktop` -> exit 0 (14/14; arch-check 0 files >800 after moving icon code into `app_icon.rs`). `cargo check -p cheapcode-desktop` after the edits: 15 pre-existing warnings, `Finished dev profile` (re-checked; see r2 build below for release compile).

Release build and smoke test (r1, earlier this follow-up, PGO fallback `mode=off`):

- Command (from `packages/desktop`): `OPENCODE_RUNE_VERSION=2.7.0`, `OPENCODE_RUNE_BUILD_CHANNEL=stable`, `OPENCODE_RUNE_CLI_BIN=<packages/cli/dist/cli-windows-x64/bin/opencode.exe>`; `pwsh -NoProfile -File apps/installer/scripts/package.ps1 -Profile release -Out target\cheapcode-release-2.7.0-r1` -> exit 0 (2382.311s).
- Artifacts: `CheapCode-2.7.0-windows-x64.zip` 214,033,437 B sha256 `ffe00d717a6cb0ddb2ab3606472fc446cccfee3b48e640c0bf0927a268d2db00`; `.tar.zst` 169,086,070 B sha256 `6b70f7449e1041ac9e2a688e1db10367b6b5b8d762b674c899c6151e2cb4eead`; `-setup.exe` 170,046,464 B sha256 `6dd764b5f86244056701c6342d3061218c858663466128d9b2bbd55f3ce22149`. These r1 artifacts predate the icon/path follow-up and are stale.
- r1 smoke: `SMOKE_OK true`; service `http://127.0.0.1:28896`, `/api/info` version 2.7.0; data/log/config under `xdg/*/cheapcode`; 117 plugins; `egress.auto-rotate` and `egress.identity` active; `/api/experimental/egress` HTTP 200 `{"ok":true,"state":{"mode":"direct","phase":"off"}}`; logs `updater: off (no update feed configured for this build)`; env `OPENCODE_FLAGS="egress"`; `opencode-cli.exe --version` -> `opencode v2.7.0`; `CheapCode.exe --version` gave no shell output; file metadata `CheapCode 1.1.1`.
- r1 desktop guardrails: `pwsh -NoProfile -File scripts/guardrails.ps1` -> exit 0 (14/14; arch-check App fields 93/94; engine-revision 77, office 15). This was before the icon/path edits.
- r1 smoke root was the temp path containing `opencode`; the incorrect visible path was a smoke-environment artifact and the instance was stopped before the r2 build.

r3 (icon/path follow-up, current packaged build):

- A first post-fix package run (r2, `target/cheapcode-release-2.7.0-r2`) completed exit 0, but its embedded ICO BMP entries still decoded with mixed channels; the bug was in `build.py` row indexing, not in resource embedding. r2 artifacts and r1 artifacts were deleted; only r3 remains.
- Icon verification after the `build.py` fix: `verify_icons2.py` passed for all PNGs (sat=0, light center `(0,0,0,255)`, dark center `(255,255,255,255)`, alpha0 preserved: base 9,076; dock 75,596), ICO (10 entries, 16..128 BMP + 256 PNG) and ICNS (prod 200,815 B, dev 200,605 B). Scratch `check-ico-entries.py` confirmed every ICO entry (raw DIB and PIL 16/32 decode): all grayscale, `non_gray=0`, light center black; PIL-decode of entry 32x32 is clean.
- r3 build: from `packages/desktop`, with `OPENCODE_RUNE_VERSION=2.7.0`, `OPENCODE_RUNE_BUILD_CHANNEL=stable`, `OPENCODE_RUNE_CLI_BIN=<packages/cli/dist/cli-windows-x64/bin/opencode.exe>`, ran `pwsh -NoProfile -File apps/installer/scripts/package.ps1 -Profile release -NoPgo -Out target\cheapcode-release-2.7.0-r3` -> marker `PACKAGE_EXIT=0` (library release compile 32m13s, desktop-thin 10.18s, setup 19.95s; `-NoPgo` because r1 measured PGO fallback `mode=off`).
- r3 artifacts in `packages/desktop/target/cheapcode-release-2.7.0-r3`:
  - `CheapCode-2.7.0-windows-x64.zip`: 213,790,847 B, sha256 `d0712ae9d0a0ff62a84ff94fdf1cb3f2675f2ee5d4db952d43ee2f5895f9eb8a`
  - `CheapCode-2.7.0-windows-x64.tar.zst`: 168,883,717 B, sha256 `7b20efa868448bcd3f2aea1377f71669a6b3b0c396b25d0a7e04289ff3b4da40`
  - `CheapCode-2.7.0-windows-x64-setup.exe`: 169,931,264 B, sha256 `aecf2babd1453fc1491695a21f6d1922c088e51a6664d82a7e09428ded67d0ab`
- r3 unpacked contents under the neutral smoke root: `CheapCode.dll` 174,887,936 B (FileVersion 2.7.0, Product/Company CheapCode), `CheapCode.exe` 440,320 B (FileVersion 1.1.1, Product/Company CheapCode), `opencode-cli.exe` 277,117,440 B (`--version` -> `opencode v2.7.0`, exit 0), `opencode-cli.version` `2.7.0`, `notification-icon.png` 18,741 B, `i18n/`, LICENSE, THIRD_PARTY_NOTICES.md.
- Embedded icon/resource verification on r3: all 10 ICO blobs match between `icon-prod/icon.ico` and both `CheapCode.exe` (offsets 276704..425272) and `CheapCode.dll` (174526624..174675192); `CheapCode.dll` contains byte-identical `art-512.png`, `art-512-dark.png`, `32x32.png`, `32x32-dark.png` (shaMatch true); `CheapCode.exe`/`opencode-cli.exe` carry no embedded PNGs. `ExtractAssociatedIcon(CheapCode.exe)` yields 32x32 center `(0,0,0,255)`, corners transparent, `non_gray=0` (static exe icon is clean light artwork).
- r3 smoke (neutral root `C:\Users\PC\AppData\Local\Temp\cheapcode-smoke-release-2.7.0`, launcher clearing inherited `OPENCODE_*`/`RUNE_*`/`XDG_*`): `smoke-cheapcode-release.ts` exit 0, `SMOKE_OK true`, service `http://127.0.0.1:28896`, version 2.7.0, 117 plugins, `egress.auto-rotate`/`egress.identity` active, `/api/experimental/egress` HTTP 200 `{"ok":true,"state":{"mode":"direct","phase":"off"}}`, logs `updater: off (no update feed configured for this build)`, data/log/config under `xdg/*/cheapcode` (`opencode.db`, `cheapcode.log`, `egress-diag.log`), no `xdg/*/opencode` dirs, `OPENCODE_FLAGS=egress` inherited in smoke shell.
- r3 path/favicon inspection (`inspect-r2.ts`, fixed to read `p.canonical`): `R2_CHECK_OK true`; `/api/project` contains `C:\Users\PC\AppData\Local\Temp\cheapcode-smoke-release-2.7.0\Documents\Default Project` which exists after launch; index HTTP 200 contains dark favicon links and `media="(prefers-color-scheme: dark)"`; `index.html` sha256 `878acdc03005f1a11f7378b9dfbfe0971d4aaf8924902f533e9edcd6efdbf3b4`, `favicon-32.png` `e83671f0f98a6c035591244a96ad9fea96b734ca4e24d68eff41f37ba1d98d6f`, `favicon-32-dark.png` `c37c846512f9da33b09034ca1de64b12c644d66ecf3afff9e9b4a95ac857bc62`, `favicon-96.png` `070b6a9e929311e7ee90f4e4327bb7794efc7add98daf1e3388b3bf1c4c73ffe`, `favicon-96-dark.png` `19884a8b911283a3dc233701455b718fc52a5e829efc3f34fe615320d0a61633`; all match local `target/web`.
- Web bundle in `packages/desktop/target/web`: 182 root entries, 76 wasm chunks, 86 `.br` files, `index.html` 13,507 B, `app_bg.wasm` 31,437,832 B; `web.next` absent.
- Runtime icon on r3 packaged app: OS `AppsUseLightTheme=0` (dark). Default launch: `WM_GETICON` big 256x256 and small 32x32 both center `(255,255,255,255)`, `avgOpaque=44` (dark black-bg/white-mark asset). Launch with `--theme light` while OS still dark: big/small center `(0,0,0,255)`, `avgOpaque=210` (light white-bg/black-mark asset). `classBig`/`classSmall` returned null. Tray icon and a live OS theme toggle were not inspected.
- Test processes were stopped after inspection; port 28896 closed, existing OpenCode services on 28893 (PID 8740) and 28894 (PID 4472) untouched; `C:\Users\PC\Documents\Default Project` untouched.

### Earlier session (not re-run during this follow-up)

- `bun test` util egress: 37 pass; plugin-browser: 10 pass; core: 95 pass.
- `cargo check -p cheapcode-desktop -p cheapcode-desktop-thin -p cheapcode-desktop-library -p cheapcode-setup`: exit 0.
- dev-fast desktop build (`OPENCODE_RUNE_BUNDLE_I18N=1 cargo build --profile dev-fast -p cheapcode-desktop --no-default-features --features knobs`): exit 0, `target/dev-fast/cheapcode-desktop.exe` 247,441,408 bytes.
- CLI build before this follow-up: `dist/cli-windows-x64/bin/opencode.exe` 277,256,192 bytes, `--version` -> `opencode v2.7.0`.
- `bun test test/service.test.ts test/service-config.test.ts` in `packages/cli`: 36 pass, 1 skip, 0 fail.
- Desktop guardrails `pwsh -NoProfile -File scripts/guardrails.ps1`: 14/14 passed (then with revisions 79/16; re-check in this follow-up is listed below/above).
- `pwsh scripts/web.ps1` earlier web bundle in `packages/desktop/target/web` (index.html 13,191 B; app_bg.wasm 31,438,874 B; 173 root files; 13 plugin packs; sidecar sha256 `8bb1329690390712e66ea0be4d320e8db32e8482bb2fa8d60967c8c5920a21e1`), later CheapCode PWA icons and CLI rebuild changed embedded assets.
- Isolated dev-fast desktop E2E (earlier session): service on `127.0.0.1:28896`, version `2.7.0`, data in `xdg/{state,data,config,cache}/cheapcode`, no OpenCode dirs under test root, plugins/skills/MCP/egress checks OK, old OpenCode services on 28893/28894 and PIDs untouched.
- Earlier-session live feed observation (not re-verified): browser engine feed served `158.0.7-77` and office engine feed served `0.5.1-15`.

## Fork defaults and build-time overrides

- Updater disabled by default: no default feed; no OpenCode update requests. Set `CHEAPCODE_RUNE_UPDATE_FEED` at build time to enable a CheapCode feed. Debug builds may use `OPENCODE_RUNE_UPDATE_FEED` (or `OPENCODE_RUNE_RELEASE_URL` on macOS/Linux).
- Windows publisher trust: only `CHEAPCODE_RUNE_WINDOWS_PUBLISHER` (empty -> trust disabled).
- macOS Developer ID team trust: only `CHEAPCODE_RUNE_MAC_TEAM` (empty -> disabled); Ed25519 manifest verification stays disabled until CheapCode embeds a real public key.
- Engine feeds: release builds have no browser/office feed URL/trust. Supply `OPENCODE_BROWSER_ENGINE_SOURCE`, `OPENCODE_BROWSER_ENGINE_TRUST`, `OPENCODE_BROWSER_CEF_TRUST`, `OPENCODE_OFFICE_ENGINE_SOURCE`, `OPENCODE_OFFICE_ENGINE_TRUST` at build time for CheapCode-owned feeds. Debug Windows stand-ins: `http://127.0.0.1:47981/index.json` and `http://127.0.0.1:47982/index.json`.
- Feature flags: `egress` defaults on in every channel unless overridden by `OPENCODE_FLAGS=-egress` or config `experimental.egress: false`.

## Egress rotation upgrade and stabilization (2026-12-31)

Committed on `main`:

- Upgrade: in-place WireGuard device-key rotation and MASQUE `--regen-key` with endpoint sampling; WARP `not-running` rotation guard in `rotateEgress`; `autoReset` setting (default true, env `OPENCODE_EGRESS_AUTO_RESET`, schema/server/TUI/client wiring, generated client regenerated); auto-reset wave in `packages/core/src/plugin/egress-auto-rotate.ts` on top of the earlier fresh-chat probe WIP.
- Stability S1-S6: auto-reset triggers carry the request's dispatch snapshot and burn the dispatch identity; `prompt` and `experimental.idle` hooks clear the per-session turn latch; fresh WARP/MASQUE registration holds the registration lock; `classifyProbeError` treats generic rate limits as `retry`; new `packages/util/src/egress-route.ts` adds the WARP direct-route check and MASQUE reconnects only for `same-ip`/`burned`; probe cleanup failures persist a bounded `pendingDelete` queue in `ip-probe.json` and retry on later probes.
- Repository metadata: package repository/homepage/bugs URLs now point at `nhathaofn/cheapcode`; `SECURITY.md` advisory link updated; CI workflows target `main` and standard Ubuntu/macOS runners; session metadata description says CheapCode.
- Desktop: free-limit upsell panel disabled in `packages/desktop/apps/desktop/src/session/composer/free_limit.rs`.

Verification on 2026-12-31:

| Command | CWD | Result |
| --- | --- | --- |
| `bun test test/plugin/egress-auto-rotate.test.ts test/plugin/egress-auto-rotate-probe.test.ts test/plugin/egress-auto-rotate-reset.test.ts test/plugin/egress-auto-rotate-dispatch.test.ts test/egress-service.test.ts` | `packages/core` | exit 0; 81 pass, 0 fail, 431 expect() calls across 5 files |
| `bun test test/egress-route.test.ts test/egress-masque.test.ts test/egress-warp.test.ts test/egress-settings.test.ts test/egress-persistence.test.ts` | `packages/util` | exit 0; 82 pass, 0 fail, 671 expect() calls across 5 files |
| `bun test test/egress.test.ts` | `packages/schema` | exit 0; 3 pass, 0 fail, 12 expect() calls |
| `bun typecheck` and `bun run typecheck:tsc` | `packages/util`, `packages/core` | exit 0 |
| `bun run check` | repo root | exit 0; lint warnings only in pre-existing `packages/ui` files; turbo typecheck 23/23 tasks |
| `bun run generate` | `packages/client` | exit 0; generated files match the working tree |

All egress tests are offline (injected fetch/binary/clock seams). Live WARP/MASQUE rotation, route check, reconnect, auto-reset prompting, and the hidden desktop panel were not observed at runtime in this session.

## Open items / notes

- No CheapCode Authenticode certificate, Apple Developer ID team, update feed, or engine release feed exists in this repository. Signed/feed-driven update and engine download flows are therefore disabled by default and not verified end-to-end.
- Engine binaries at revisions 77/15 were served by upstream feeds in the earlier-session observation; no fork-built/republished engine archives exist. Engine feed artifacts retain OpenCode names by upstream contract, though release builds do not reference upstream feeds by default.
- `packages/desktop/apps/desktop/update-requirement.txt` still pins Anomaly team `5NZ4Q7NXJ4`; it is referenced only by `.github/workflows/release.yml`, which is gated to `anomalyco/opencode`. No CheapCode team ID is available yet.
- Remaining upstream/out-of-scope references: `crates/hex-client` download/tips URLs, `apps/desktop/src` menu/docs URLs and stories, export-log redaction paths, locale texts about Anomaly/OpenCode, engine protocol doc comments mentioning `opencode.ai/update`/`anoma.ly/release`, some PGO/aux scripts/comments.
- `package.json` `dev:desktop` fixed; `.github/workflows/release.yml` remains upstream CI and is not a working CheapCode release pipeline.
- No macOS/Linux native builds or installers were run. No installer/updater/delta execution was run locally.
- Live OS light<->dark switching while the app is running and the tray icon appearance were not observed; r3 was verified under a dark OS for the default dark asset and for the light asset via `--theme light`.
- Old locks/services from earlier sessions were left untouched: `target/cheapcode-desktop/opencode-cli.exe` was locked by an old OpenCode service PID; `target/cheapcode-clean/` contains the current dev-fast pair.
- Egress runtime behavior was verified only by the offline unit tests above; live rotation/route/reconnect/auto-reset behavior remains to be observed on a real build.

## Next steps

1. If CheapCode signing/feed infrastructure is provisioned, supply the build-time variables above and verify signed update + engine download flows.
2. If engine inputs need changes later, bump `ENGINE_REVISION`/`OFFICE_ENGINE_REVISION`, rebuild/publish engine archives, and refresh guardrail manifests with `node scripts/guardrails/engine-revision.mjs --write` / `node scripts/guardrails/office-engine-revision.mjs --write`.
3. On macOS/Linux, run `packages/desktop/apps/desktop/scripts/build-app.sh` and platform packaging scripts to validate renamed layer crates/artifacts.
4. On Windows with WARP/MASQUE available, observe a real rotation + route check + auto-reset prompt and record the diag log evidence.
