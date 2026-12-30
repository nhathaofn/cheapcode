# HANDOFF - CheapCode fork: full separation, CheapCode identity, artifact rename

## Request

Fork `cheapcode` (`D:\nhathao\project\opencode`, v2.7.0) so CheapCode is a completely separate
desktop/CLI/TUI application from installed/old OpenCode on the same machine, while keeping the
OpenCode provider/service/wire flow working:

- Isolate all CLI/TUI/Desktop-sidecar/browser/office data away from installed OpenCode using the
  `cheapcode` slug (config/state/data/cache/logs/DBs/engine dirs), so CheapCode never shares a
  location with OpenCode or any other app.
- CheapCode branding everywhere user-visible (wordmark, splash/about/logo, TUI, OAuth page, themes,
  locales, prompts, dictation source, fixture skill name, notifications, icons).
- Rename internal build/packaged artifacts from `opencode-desktop` / OpenCode-Rune to
  `cheapcode` / CheapCode (approved by user).
- Keep OpenCode provider/integration/wire identity: `WIRE_VERSION = "2.7.0"`, UA `opencode/...`,
  `x-opencode-*`, provider/model IDs (`opencode`, `opencode-go`, `opencode/deepseek-v4.1-flash-free`),
  OAuth `client_id = "opencode-cli"`, baseURL `https://opencode.ai/inference/openai/v1`, Console,
  OpenCode Go/Zen/Web Search, `opencode.json`, `.opencode`, `OPENCODE_*` env, `@opencode/*` packages,
  CLI binary name `opencode-cli.exe` (also `opencode.exe` in CLI dist), `opencode.ai` URLs.
- Never touch existing OpenCode install/data/registry/running services; never echo fixture API key;
  no commit/push unless asked.

## Repo state

- Branch `main`, HEAD `686a203f7e` (`origin/main` same). Uncommitted working tree only; no commit,
  no push.
- `git diff --stat`: 944 files changed, +10036 / -10958 (before the final HANDOFF.md rewrite);
  `git status --short`: 952 entries. `packages/desktop/Cargo.lock` updated (145+/145-) for the
  renamed workspace packages.
- `git diff --check`: exit 0.
- `HANDOFF.md` updated with this phase.

## Final separation / identity decisions

### Data, logs, services
- Data slug `cheapcode`: XDG config/state/data/cache under `cheapcode`; `~/.config/cheapcode/cli.json`;
  global config dir `~/.config/cheapcode` (filenames `opencode.json`/`opencode.jsonc` kept);
  log `~/.local/share/cheapcode/log/cheapcode.log` / `cheapcode-<channel>.log`; DB filename stays
  `opencode.db` inside the `cheapcode` data dir; temp runtime dir `os.tmpdir()/cheapcode`; system
  dirs `C:\ProgramData\cheapcode`, `/etc/cheapcode`, `/Library/Application Support/cheapcode`;
  managed prefs `ai.cheapcode.managed.plist`; Windows policy `HKLM\SOFTWARE\Policies\cheapcode`.
- Service ports moved off old OpenCode's occupied 28893/28894: stable/dev/beta/next `0xc0e0`
  (28896 on Windows via `0x7000 | (port & 0xfff)`, `0x70e0`); local channel `0xc0e1` (28897 /
  `0x70e1`). Tests updated (`packages/cli/test/service.test.ts`, `service-config.test.ts`).
- Desktop app dirs (`apps/desktop/src/workspace/system/dirs.rs`): `APP_ID = "cheapcode"`,
  `cheapcode.debug`, PR `cheapcode.pr-<N>`, stable/beta `cheapcode.stable`/`cheapcode.beta`;
  engine root `ai.cheapcode.desktop.engine`; mac bundle IDs `ai.cheapcode.desktop`,
  `.dev`, `.beta`, `.pr.<N>`.
- No sharing with OpenCode: no Electron adoption/replacement/removal/hand-back/restore/scheme
  fallback/legacy `rune-opencode` plugin tier/official OpenCode CLI fallback; Electron cookie
  reading + migration disabled (legacy cookie source code remains compiled but unreferenced);
  `official_dirs` removed from sidecar env and inactive in browser-pane helpers; sidecar CLI
  resolution uses `find_system_cli` only (no official OpenCode CLI candidates); `InstallLocation`
  side-by-side; `other_installs`/family CheapCode-only; refresh refreshes registered CheapCode only.
- Console OAuth: OpenCode provider uses device flow (`/auth/device/code`, `client_id=opencode-cli`,
  callback poll). `console_desktop_return()` returns `false` for CheapCode, so
  `append_console_desktop_params` (sets `client_id=opencode-desktop` + `return_window`) is never
  reached and Console never redirects to `opencode://`; device-flow polling completes sign-in.
  `features/connect/src/run.rs` keeps those helpers as provider identity for other Rune apps.

### CheapCode identity / artifacts
- Windows product: `EXE="CheapCode.exe"`, `DLL="CheapCode.dll"`, publisher `CheapCode` (homepage
  stays `https://opencode.ai`), AUMID/bundle IDs `ai.cheapcode.desktop` (`.dev`, `.local`,
  `.beta`), family prefix `ai.cheapcode.desktop`, schemes `cheapcode`, `cheapcode-local`,
  `cheapcode-beta`; names `CheapCode`, `CheapCode Beta`/`CheapCode (Rune) Beta`, `CheapCode Dev`;
  protected data dirs only CheapCode `%APPDATA%\ai.cheapcode.desktop*`.
- Cargo workspace package/binary/library rename:
  - `cheapcode-desktop` (lib `cheapcode_desktop`, bin `cheapcode-desktop`),
  - `cheapcode-desktop-thin` (bin `cheapcode-desktop-thin`, loads `CheapCode.dll`),
  - `cheapcode-desktop-library` (lib `cheapcode_desktop_app`, exports `cheapcode_desktop_run`),
  - `cheapcode-web` (lib `cheapcode_web`),
  - `cheapcode-setup` (Windows installer; resources `cheapcode-setup.exe` / `cheapcode-dev-setup.exe`).
  - Expected `--version` banner: `cheapcode $version ($channel)` (verified dev-fast binary).
- Layer crates renamed consistently: `cheapcode-layer-*`, `cheapcode_layer_*`,
  `libcheapcode_layer_*.dylib` (matches updater `config_os.rs` mac dylib prefix and `layers.py`
  lookup of Cargo package `cheapcode-desktop`); `build-app.sh`, `link-order.sh`,
  `layers-exports.py`, `c-names.py`, `main.rs` aligned.
- Windows packaging (`apps/installer/scripts/package.ps1`): artifact stem
  `CheapCode-$version-windows-$Arch` -> `.tar.zst`, `.zip`, `-setup.exe`; stage contains
  `CheapCode.exe` / `CheapCode.dll`; PDBs `cheapcode_desktop_app.pdb` / `cheapcode_desktop.pdb`;
  temp prefixes `cheapcode-pgo-version-`; toast icon CheapCode.
- Release/workflow scripts aligned to `cheapcode-desktop-*` artifact basenames while feed identity
  and update target remain OpenCode:
  - `release.yml`, `_build-desktop.yml`, `check-nix.yml`, `sign-windows-archive.ps1`,
    `sign-macos-bundle.sh`, `publish-desktop.sh`, `generate-desktop-deltas.sh`,
    `publish-github-release.sh`, `render-winget.sh` (WinGet packages `CheapCode.CheapCode` and
    `CheapCode.CheapCode.Desktop`, publisher CheapCode, protocol `cheapcode`).
  - `ProductSpec` receipt app/artifact remains `"opencode"`/`"desktop"`; unified service
    `https://opencode.ai/update`; `publish_update desktop opencode`; UA `opencode/...`;
    Authenticode publisher expectation `Anomaly Innovations, Inc` retained.
  - `nix/desktop.nix`, `flake.nix`: pname `cheapcode-desktop`, binary `cheapcode-desktop`, share
    `share/cheapcode` / `share/cheapcode-desktop/i18n`, desktop file `ai.cheapcode.desktop`,
    icon `ai.cheapcode.desktop.png`, app `CheapCode.app`, CFBundle IDs/names/schemes CheapCode,
    flake attr `cheapcode-desktop`.
- Browser/office engines: feed artifacts/names stay OpenCode
  (`OpenCode-Browser-*.tar.zst/.zip`, `OpenCode-Browser-Engine`, `OpenCode-Office-Engine`,
  `OpenCode Browser Engine.app`, `opencode-browser-engine*`, `opencode-office-engine*`) because
  they are published on OpenCode feed endpoints (`.../browser-engine/opencode`,
  `.../office-engine/opencode`). Only signing identifiers/paths changed to CheapCode:
  mach services `ai.cheapcode.desktop.browser.*` / `.office.*`, mac signing identifiers
  `ai.cheapcode.desktop.browser-engine` / `.office-engine`, engine state/profile root
  `ai.cheapcode.desktop.engine`, profile key marker `cheapcode-cookie-key`, local install path
  `ai.cheapcode.desktop.engine/browser-engine/$ENGINE_VERSION`, `bump-cef.sh` UA
  `cheapcode-bump-cef`.
  - `ENGINE_REVISION` bumped 78 -> 79 (146 input files recorded in
    `scripts/guardrails/engine-inputs.txt`).
  - `OFFICE_ENGINE_REVISION` bumped 15 -> 16 (41 inputs in
    `scripts/guardrails/office-engine-inputs.txt`).
  - Engine binaries/archives were not rebuilt or republished in this session; revisions are bumped
    for the next engine packaging.

### Icons
- Generated CheapCode-specific artwork (dark teal/amber gradient rounded-square, white glyph)
  into `apps/desktop/assets/{icon,icon-prod,icon-dev}` (`icon.ico`, `icon.icns`, PNG sets, Linux
  hicolor sizes, `icon-prod/icon.icon`, `art-512.png`, `icon-1024.png`), `apps/web/pwa/icons/*`
  and `target/web/icons/*`. Generator script kept in scratch:
  `C:\Users\PC\AppData\Local\Temp\opencode\gen_cheapcode_icons.py`.
- Verified embedded exe icon by extracting `CheapCode.exe` icon via `System.Drawing.Icon`
  (32x32 PNG saved at `e2e-cheapcode-desktop-7/logs/exe-icon.png`) shows the new amber icon.

### Runtime branding
- Log prefix `cheapcode:`, banner/format strings, `last_exit`/`place`/`os`/`fault_log` +
  `fault.rs` + export-logs crash labels, diag capture `cheapcode-*`, perf labels
  `cheapcode`/`cheapcode-beta`/`cheapcode-dev`, telemetry `cheapcode`, drive protocol
  `cheapcode`, storage IDB `cheapcode-storage`, seed temp `cheapcode-seed-`, glitch temp
  `cheapcode`, share dir `share/cheapcode`, web localStorage keys `cheapcode.*` + cookies
  `cheapcode-signin` / `cheapcode-server`, export-log redaction includes
  `ai.cheapcode.desktop`/`cheapcode`/`rune-opencode`.
- Deep links only `cheapcode`, `cheapcode-beta`, `cheapcode-local`.
- Uninstall temp `cheapcode-uninstall-<pid>.exe`, updater helper `cheapcode-update-helper-`,
  `GUI_EXE_NAMES` CheapCode names/`cheapcode-desktop*`, app slug `cheapcode`, Nix tag
  `ai.cheapcode.desktop.nix`, legacy stage slug `"CheapCode"`, Linux package names
  `cheapcode*`, WM class `ai.cheapcode.desktop*`, managed marker
  `X-CheapCode-Managed=true`, prefix key `X-CheapCode-Prefix`, uninstall self env
  `CHEAPCODE_UNINSTALL_SELF`/`CHEAPCODE_UNINSTALL_LIBRARY`.
- `packages/desktop/apps/desktop/src/main.rs`: `cheapcode_layer_base::on_alloc_failure`.

## Builds and static checks (measured this session)

| Command | CWD | Result |
| --- | --- | --- |
| `cargo check -p cheapcode-desktop -p cheapcode-desktop-thin -p cheapcode-desktop-library -p cheapcode-setup` | `packages/desktop` | exit 0 (only pre-existing warnings) |
| `$env:OPENCODE_RUNE_BUNDLE_I18N='1'; cargo build --profile dev-fast -p cheapcode-desktop --no-default-features --features knobs` | `packages/desktop` | exit 0 (55.04s; 25 pre-existing warnings); `target/dev-fast/cheapcode-desktop.exe` 247,441,408 B, 14:44:19 |
| `bun run script/build.ts --single --skip-install` | `packages/cli` | exit 0; `dist/cli-windows-x64/bin/opencode.exe` 277,256,192 B, 14:47:40; `--version` -> `opencode v2.7.0` |
| `bun test test/service.test.ts test/service-config.test.ts` | `packages/cli` | exit 0: 36 pass, 1 skip, 0 fail |
| `node scripts/guardrails/engine-revision.mjs --write` + `office-engine-revision.mjs --write` + `pwsh -NoProfile -File scripts/guardrails.ps1` | `packages/desktop` | exit 0: 14/14 passed (arch, file-size, folder-shape, dialog-size, tables, plugin-props, external-open, net-trust, engine-revision 79, office-engine-revision 16, cursor-allow, text-clip, private-strings, motion-check) |
| `bun run check` | repo root | exit 0: lint ok (pre-existing anti-slop warnings in `packages/ui` only), turbo typecheck 23/23 (cli 2,385 files etc.) |
| `bun run lint:changed HEAD` | repo root | exit 0: 0 problems in 0 of 6 changed files |
| `git diff --check` | repo root | exit 0 |

Earlier this phase (still valid, unchanged by later edits except where noted):
- Web bundle `packages/desktop/target/web`: index.html 13,191 B; app_bg.wasm 31,438,874 B; br
  9,872,264 B; 173 root files; 13 plugin packs; sidecar sha256
  `8bb1329690390712e66ea0be4d320e8db32e8482bb2fa8d60967c8c5920a21e1`. PWA icon files and
  `target/web/icons` were replaced with CheapCode icons afterwards; the CLI was rebuilt so its
  embedded web archive includes them.
- `bash -n` passed for the modified shell scripts (`sign-macos-bundle.sh`, `render-winget.sh`,
  `publish-desktop.sh`, `generate-desktop-deltas.sh`, `publish-github-release.sh`, etc.) before
  the latest small edits; no shell script was changed after that check except none.
- CLI/E2E runs from earlier in the phase (CLI service, real prompt, TUI, desktop-1) passed as
  recorded previously; the refreshed desktop run below is the latest measurement.

## Runtime verification (measured this session)

- Fresh isolated Desktop E2E root:
  `C:\Users\PC\AppData\Local\Temp\opencode\e2e-cheapcode-desktop-7`.
  Launched `cheapcode-new-bin\CheapCode.exe --live` (same pair as `target/cheapcode-clean/`:
  `CheapCode.exe` 247,441,408 B + rebuilt `opencode-cli.exe` 277,256,192 B +
  `opencode-cli.version` = `2.7.0`), isolated env `RUNE_DIRS_ROOT`/`HOME`/`USERPROFILE`/
  `XDG_*` under that root, `OPENCODE_VERSION=2.7.0`, `OPENCODE_CLIENT=desktop`,
  `OPENCODE_FLAGS=egress`, `OPENCODE_EGRESS_DIAG=1`.
- Result (`desktop-runtime-e2e-cheapcode.ts`): `OK true` exit 0.
  - Service `http://127.0.0.1:28896`, /api/info version `2.7.0`, sidecar PID 20528
    (`opencode-cli.exe serve --service`), main window process `CheapCode.exe` PID 24860,
    window title `CheapCode Dev`.
  - state `xdg/state/cheapcode` -> `service.json`; data `xdg/data/cheapcode` -> `opencode.db`
    (+shm/wal), `log/cheapcode.log`, `log/egress-diag.log`, `repos`; config
    `xdg/config/cheapcode` -> `cli.json`, `opencode.json`, `service.json`; no
    `xdg/{state,data,config,cache}/opencode` dirs and no non-work directory matching
    `opencode|rune` under the e2e root.
  - 118 plugins; `e2e-plugin` active (`source: local`); `egress.auto-rotate` and
    `egress.identity` active; skills `opencode` display name `CheapCode` + `e2e-skill`;
    MCP `e2e` connected; `/api/experimental/egress` 200
    `{"ok":true,"state":{"mode":"direct","phase":"off"}}`.
  - Screenshot `e2e-cheapcode-desktop-7/screenshots/desktop-home.png` shows `cheapcode` wordmark,
    Quick prompt, provider/model `OpenCode / DeepSeek V4.1 Flash 1214 Free` (intentional provider
    branding), `Build`, `Default Project`, app menu `CheapCode`.
  - Known dev-fast-only toast: "Microsoft Office failed to start" because this build uses
    `--no-default-features --features knobs` (the `office` cargo feature is disabled, so
    `microsoft-office` plugin logs `Error: there is no service "Office"`). The earlier
    `e2e-cheapcode-desktop-1` log has the same error, so it is pre-existing for this build config,
    not a regression from the rename/isolation. A packaged build uses default features incl. `office`.
- Coexistence / untouched old OpenCode: during the run old services on 28893 (PID 8740) and 28894
  (PID 4472) stayed listening, and old PIDs 12108, 17536 (`opencode-cli`), 23556
  (`opencode-desktop`), 7012, 10288 (`opencode-pty`) stayed alive. After test cleanup (killed
  only our e2e PIDs 24860 and 20528 trees) port 28896 closed; old OpenCode processes/ports remain
  untouched. Old install/registry under `ai.opencode.desktop`, `opencode` scheme, AppData dirs,
  Start Menu/Desktop shortcuts were not modified.

## Artifacts / deliverable copies

- `packages/desktop/target/dev-fast/cheapcode-desktop.exe` - current single-exe dev-fast build
  (CheapCode icon embedded).
- `packages/desktop/target/cheapcode-clean/` - current complete runnable pair:
  `CheapCode.exe` + rebuilt `opencode-cli.exe` + `opencode-cli.version` (`2.7.0`).
- `C:\Users\PC\AppData\Local\Temp\opencode\cheapcode-new-bin/` - scratch copy of the same
  pair used for the E2E above.
- `packages/desktop/target/cheapcode-desktop/` - `CheapCode.exe` refreshed, but its
  `opencode-cli.exe` could not be overwritten because it is locked by preserved service PID 8740
  (started 13:41 from that path, listening on 28893); left running per instruction not to kill old
  services. Use `target/cheapcode-clean/` for the current pair.
- `packages/cli/dist/cli-windows-x64/bin/opencode.exe` - rebuilt CLI (277,256,192 B).

## Open items / notes

- No packaged/release build (Windows setup/zip/tar, macOS app/dmg, Linux AppImage/deb/rpm/tar.zst),
  no installer/updater/delta run, and no macOS/Linux native build this session. Scripts/workflows
  were updated and shell syntax-checked earlier, but they were not executed on those platforms.
- Browser/office engine binaries for revisions 79/16 were not built or published; feed artifacts
  remain OpenCode-named by design (OpenCode update endpoints).
- `apps/desktop/pgo/startup-order-linux.txt` still contains old pre-existing symbol names
  (`find_system_or_official_cli`, `find_official_app_cli`); it is a stale checked-in PGO input
  and was not regenerated.
- Low-priority old-name comments/aux scripts remain (non-Windows/capture/PGO tooling): e.g.
  `apps/desktop/scripts/capture-*.sh`, `badge-icon.swift`, `layers.py` comments,
  `link-order*.sh`, `pgo-train-macos.sh`, `make-zsync.py`, `squirrel-shipit-shim.c`,
  `packages/desktop/scripts/{guardrails/{tables-check.mjs},new-plugin.mjs,arch-check.sh,web-icons.mjs,new-feature.sh/.ps1,patch-local-rune.ps1}`,
  `packages/desktop/strobe.json`, `perf/*`, some Rust comments/tests (`trampoline.rs`,
  `boot.rs`, `exports.rs`, `app.rs`, stories, `split_bridge*`, tips `utm_source`,
  `opencode-storage` legacy key names/docs, cookie sources), `cli.rs` comments,
  `packages/cli/test/app-archive.test.ts` temp prefix `opencode-rune-web-`.
- `features/connect/src/run.rs` `client_id=opencode-desktop` helpers remain compiled but
  unreachable for CheapCode (`console_desktop_return() == false`); device flow uses
  `client_id=opencode-cli`.
- Legacy cookie definitions/migration code in `crates/browser-pane/src/cookies/` remain compiled
  but unreferenced; `official_dirs()`/trait helpers inactive.
- Export-log redaction intentionally still recognizes old paths (`ai.opencode.desktop`,
  `rune-opencode`) in case user logs mention them.
- Locks not touched: `target/dev-fast/opencode-cli.exe` (PID 4472) and
  `target/cheapcode-desktop/opencode-cli.exe` (PID 8740).
- No commit or push was made.

## Next steps

1. When packaging: run the real Windows package script (`apps/installer/scripts/package.ps1`) to
   produce `CheapCode-$version-windows-x64-{setup.exe,.zip,.tar.zst}`, verify embedded CheapCode
   icons/resources, install side-by-side with OpenCode, and check upgrade/uninstall/scheme/data
   isolation against a real install.
2. Rebuild/publish browser engine at `ENGINE_REVISION` 79 and office engine at
   `OFFICE_ENGINE_REVISION` 16 when engine releases are cut.
3. On macOS/Linux, run `build-app.sh`/`package-linux.sh`/`sign-macos-bundle.sh` sanity builds to
   validate the renamed layer crates (`libcheapcode_layer_*.dylib`) and dmg/AppImage/deb/rpm
   identities.
4. Review the large diff (`git diff --stat`), then commit on a short branch if requested.