# HANDOFF — cheapcode fork cleanup (Desktop + TUI only)

## Request

Ritmada authorized cleanup of the `cheapcode` fork (`D:\nhathao\project\opencode`, v2.7.0) for personal/small-team use with **Desktop + TUI only**, keeping plugin/skill/MCP support intact:

- Remove unused services/packages and stale workflows/dependencies (no Electron rewrite; Desktop stays Rust/Rune).
- Keep `packages/plugins/*`, `packages/plugin`, `packages/plugin-browser`, `.opencode`, `opencode.json`, plugin/skill/MCP config untouched.
- Never remove `packages/cli` (TUI host and Desktop sidecar `opencode-cli.exe serve --service`).
- Keep `packages/identity` for future rebrand; keep egress customizations and wire identity (`WIRE_VERSION = "2.7.0"`, UA `opencode/<channel>/<version>/<name>`, `x-opencode-*` headers, provider/model IDs, OAuth `client_id = "opencode-cli"`, baseURL `https://opencode.ai/inference/openai/v1`).
- Verify with real end-to-end runs on CLI/TUI/Desktop before committing; do not push.

## Current repo state

- Branch: `main`, base before cleanup: `45557df474`.
- Commit made this session (not pushed): `34ad7da31b586fe51044ed0f0bdb70357e45f3ed` — `chore: trim fork to desktop and tui runtime`.
- `git status`: clean except untracked `HANDOFF.md` (this file).
- Changed summary: 6,812 files changed, 55 insertions, 1,591,439 deletions.
- Removed: `services/*`, `packages/cli-rs`, `packages/ai-rs`, `packages/data/*`, `packages/sdk`, `packages/nav-menus`, `packages/locale`, `packages/effect-drizzle-sqlite`, `sdks/vscode`, `salesforce`, `specs`, obsolete GitHub workflows/release assets, `script/check-greys.ts`, 4 stale patch files + their `patchedDependencies` entries in `package.json` (lockfile regenerated with `bun install`, 907 packages).
- Kept runtime closure + tooling: `cli`, `tui`, `server`, `core`, `protocol`, `schema`, `client`, `ai`, `codemode`, `plugin`, `plugin-browser`, `simulation`, `theme`, `ui`, `util`, `latex`, `merman`, `script`, `http-recorder`, `httpapi-codegen`, `process-daemon` (`@opencode/pty`), `packages/desktop`, `packages/identity`, `packages/plugins/*`.
- 30 modified tracked files + 6,782 deleted files (6,812 total) in the commit; `.opencode/agent/translator.md` intentionally left untouched despite stale `services/site` references.

### Egress guardrail fix

Two prebaked hashes were stale after removing unrelated plugin dependency files; fixed in:

- `packages/desktop/apps/desktop/src/plugin_host/runtime/prebaked_en.json`: egress native hash `d54f77757adb29da` -> `ea990255845167fc`.
- `packages/desktop/apps/desktop/assets/web-plugin-records-en.json`: egress web hash `0a0fc7a91ae722bc` -> `770b5b2748ac0326`.

Only hash fields changed; no plugin source, wire identity, or egress logic touched.

## Toolchain / environment facts (measured)

- Windows, Rust `1.99.1-x86_64-pc-windows-msvc`, Bun 1.4.4 at `C:\Users\PC\AppData\Roaming\npm\node_modules\bun\bin\bun.exe`.
- Installed wasm prerequisites: `rustup target add wasm32-unknown-unknown`; `wasm-bindgen 0.2.129` and Binaryen `version_134.a` `wasm-opt.exe` in `C:\Users\PC\.cargo\bin`.
- WSL bash is broken (`Failed to attach disk ... ext4.vhdx ... ERROR_PATH_NOT_FOUND`); all work done native Windows (Bun/PowerShell/Rust).
- Existing services that must not be killed/restarted: real LarpCode `opencode-cli.exe` PID 12108 (port 3085, hosts prior session), LarpCode usque PID 20596, stable rune service PID 3444 (port 28894).

## Verification performed (measured)

### Static / generated / guardrails (all exit 0)

- `bun install --frozen-lockfile` -> exit 0 (after lockfile regeneration).
- `bun run lint` -> exit 0 (existing `anti-slop` warnings in `packages/ui` only).
- `bun run typecheck` -> exit 0 (23/23 tasks).
- `packages/client`: `bun run check:generated` -> exit 0.
- `packages/protocol`: `bun run check:generated` -> exit 0.
- `packages/ai`: catalog tests 2 pass (from earlier verification of same commit state).
- `packages/desktop`: `pwsh -NoProfile -File scripts/guardrails.ps1` -> exit 0, 14/14 passed; `prebaked records: 2/2 match dormant::VERSION (4), hashes native 19/19, web 13/13`.

### Builds (all exit 0)

- Rune Web release bundle: `packages/desktop`: `pwsh -NoProfile -File scripts/web.ps1 -NoServe` -> exit 0; `target/web` has `index.html` (13,188 B), `app_bg.wasm` (31,438,659 B), `app.js` (160,985 B), `boot.js` (59,886 B), `chunk-loader.js` (54,759 B), `split-manifest.json`, `.br` variants, 13 lazy plugin packs.
- Desktop dev-fast: `$env:OPENCODE_RUNE_BUNDLE_I18N='1'; cargo build --profile dev-fast -p opencode-desktop --no-default-features --features knobs` -> exit 0 (11m21s, pre-existing warnings). Binary `packages/desktop/target/dev-fast/opencode-desktop.exe` (247,610,880 B), built 2026-12-30 11:19:34 +07 (newer than edited prebaked JSON 10:48:22, so embedded hashes match).
- Full CLI with embedded Web bundle: `packages/cli`: `bun run script/build.ts --single --skip-install` -> exit 0 (122.7s). `packages/cli/dist/cli-windows-x64/bin/opencode.exe` (277,661,184 B, 11:20:48); `--version` -> `opencode v2.7.0`.
- Node CLI build passed earlier (`bun run build:node` / headless build) exit 0; catalog tests 2 pass.
- Prepared for Desktop test: `target/dev-fast/opencode-cli.exe` (copy of built CLI, 11:20:48) + `opencode-cli.version` = `2.7.0`; the earlier `opencode-cli-dev.exe` copy was also present in `target/dev-fast`.

### Runtime e2e

- **Service smoke** (temp copy of `packages/cli/script/service-smoke.ts` patched to pass an explicit free port): exit 0; covers embedded web UI (`app.js`, `app_bg.wasm`, ETag 304), WebSocket MCP initialize, auth 401/200, query token auth, OpenAPI auth, plugin discovery, contender election, removed `/api/service/stop` 404, registration removal. Original script only fails on default port 28894 because PID 3444 occupies it (not our bug).
- **CLI service API e2e** (`cli-runtime-e2e.ts`, fresh isolated root `C:\Users\PC\AppData\Local\Temp\opencode\e2e-cli-2`): exit 0. `/api/info` version `2.7.0`; `/api/plugin` includes local `e2e-plugin` active plus `egress.auto-rotate` and `egress.identity` active builtin; `/api/skill` includes `e2e-skill`; `/api/mcp` reports `e2e` connected.
- **CLI real prompt** (`opencode run --standalone --format json --model opencode/deepseek-v4.1-flash-free "Reply with exactly OK"`, fresh root `e2e-cli-3`): exit 0, output `OK`.
- **TUI e2e** (`tui-e2e.ts`, node-pty, rebuilt `opencode.exe`, fresh root `e2e-tui-3`): exit 0. Prompt "What is the capital of France? Reply with only the city name in uppercase." rendered actual model reply `PARIS` (Build · DeepSeek V4.1 Flash 1214 Free · 1.6s · 363.6 tok/s), MCP `e2e` Connected, Ctrl-C exit code 0. Log: `C:\Users\PC\AppData\Local\Temp\opencode\tui-e2e-3.log`.
- **Desktop e2e** (real `target/dev-fast/opencode-desktop.exe`, test root `C:\Users\PC\AppData\Local\Temp\opencode\e2e-desktop-1`, launcher `launch-desktop-e2e.ps1`, notes below): manual UI verification via screenshots.
  - Window `OpenCode Dev`, PID 22084; sidecar bundled `opencode-cli.exe` PID 10084 (not Bun source; source path for non-isolated dev is `target/dev-fast/opencode-cli.exe` beside the app exe, no staging copy existed under the test root), listening on chosen port 63538; registration `<root>\xdg\state\opencode\service.json`; `/api/info` version `2.7.0`.
  - `/api/plugin` (118 plugins) includes `egress.auto-rotate`, `egress.identity`, local `e2e-plugin` active; `/api/skill` returns `e2e-skill`; `/api/mcp` has `e2e` connected (sidecar log: `mcp connected server=e2e tools=1`).
  - `/api/experimental/egress` -> 200 `{"ok":true,"state":{"mode":"direct","phase":"off"}}`; `/api/experimental/egress/settings` -> 200 with defaults (`autoRotate:true, autoRotateMaxPerHour:30, egress:"direct", warpProtocol:"masque", resumeAfterRotation:true, egressIdentity:false`).
  - Desktop UI Settings → Egress page rendered via `/egress` slash command (screenshot `screenshots\egress-page.png`): Status Off / Exit IP none / Exit mode Direct / Behavior Auto-rotate ON. Proves desktop client `egress` plugin loaded against updated `web-plugin-records-en.json`.
  - Desktop UI chat prompt "What color is the sky on a clear day? Reply with one uppercase word." sent via composer; rendered reply `BLUE` (screenshot `screenshots\prompt-reply.png`); session `ses_d3aba5da2ffdEHqH16x9itwp99` `outcome: succeeded`, tokens input 6670 / output 9 / reasoning 116.
  - Resource sample before close: Desktop PID 22084 CPU 13.97s, WS 296 MB, private 205 MB; sidecar PID 10084 CPU 8.45s, WS 402 MB, private 668 MB.
  - Logs: `egress-diag.log` records `host=opencode.ai route=direct reason=selected` and localhost direct; no prebaked/hash rejection. stderr noise observed in this dev/redirected-env run: `plugin microsoft-office: Error: there is no service "Office"`, browser-engine `127.0.0.1:47981/index.json` connection refused, initial `sidecar GUI plugin sync failed ... actively refused` before sidecar ready; not investigated as pre-existing/isolated-dev behavior.
  - Cleanup: `CloseMainWindow()` did not terminate the dev-fast window within 12s; force-stopped Desktop then manual-stopped sidecar PID 10084; port 63538 freed. Preserved services (PID 12108 port 3085, PID 3444 port 28894) untouched.

## Redirected-env Desktop runtime notes (important for re-runs)

- Launcher: `C:\Users\PC\AppData\Local\Temp\opencode\launch-desktop-e2e.ps1`. It scrubs inherited `OPENCODE*/LARPCODE*/RUNE*/XDG*` env, sets `RUNE_DIRS_ROOT`, `HOME`, `USERPROFILE`, XDG dirs, `OPENCODE_VERSION=2.7.0`, `OPENCODE_CLIENT=desktop`, `OPENCODE_FLAGS=egress`, `OPENCODE_EGRESS_DIAG=1`. It does **not** set `OPENCODE_DESKTOP_ISOLATED_SERVER`, `OPENCODE_DESKTOP_CLI_DEV`, or `OPENCODE_DESKTOP_SERVER_CHANNEL`.
- Because `OPENCODE_DESKTOP_ISOLATED_SERVER` was unset, the dev-fast build ran its normal (non-isolated) path: `find_bundled_cli(false)` resolved `opencode-cli.exe` beside `opencode-desktop.exe` (no staging; `data/rune-opencode/cli` did not exist), spawned `opencode-cli.exe serve --service` with no port flags, took port 63538 from `<root>/xdg/config/opencode/service.json` (written beforehand with a free port), and registered `<root>/xdg/state/opencode/service.json`.
- Source behavior if you *do* set `OPENCODE_DESKTOP_ISOLATED_SERVER=1` (not exercised this run): `!packaged && isolated` resolves `opencode-cli-dev.exe` beside the exe, stages it under `<data_dir>/cli/<version>-x64-<fingerprint>/opencode-cli.exe`, passes `--hostname 0.0.0.0 --port 3084`, and uses `<data_dir>/opencode/service.json` as registration. Do not combine with `OPENCODE_DESKTOP_SERVER_CHANNEL=local` for the bundled CLI: full CLI writes `service.json` (channel `latest`), while `local` makes Desktop look for `service-local.json`.
- Fixture root `C:\Users\PC\AppData\Local\Temp\opencode\e2e-fixture` contains `prepare-e2e-root.ts`, MCP server script, skill/plugin fixtures, and `config/opencode.json` with `"model": "opencode/deepseek-v4.1-flash-free"` (needed because default `opencode/subq-savant-1.4` is unavailable). **The fixture config contains a real API key; never commit or echo it.**
- UI automation helpers in `C:\Users\PC\AppData\Local\Temp\opencode`:
  - `rune-ui.ps1`: `snap/click/key/focus/paste/type`. `type` uses `KEYEVENTF_UNICODE` and does **not** work reliably in Rune; clipboard paste also did not insert. Use physical VK events instead.
  - `rune-keys.ps1`: sends physical VK/scan key events (letters, digits, space, `/`, `?`, `-`, `.`, `,`, `_`, `:`). Do not tap Alt to focus: Rune opens the app menu on Alt. Click once with `rune-ui.ps1` to focus, then call `rune-keys.ps1` without refocus.
  - Flow used: click composer -> type `/egress` -> Enter (opens Settings → Egress) -> click `Back to app` -> click composer -> type prompt -> Enter. Screenshots saved under `e2e-desktop-1\screenshots`.

## What is not verified / open

- Not tested: packaged release Desktop build (only dev-fast, `--no-default-features --features knobs`), installers/deltas, Nix builds, actual WARP/Tor tunnel setup (only direct/default egress API + UI render), `OPENCODE_DESKTOP_ISOLATED_SERVER=1` true-isolated staging path, and future rebrand using `packages/identity`.
- `services/site` removal leaves a stale reference in `.opencode/agent/translator.md` intentionally untouched; some docs/scripts may still have incidental site references not exercised by `lint`/`typecheck`.
- Desktop dev-fast clean shutdown behavior (window close vs sidecar lifetime) was not verified beyond the redirected-env force-stop observation above.
- Nothing pushed: `main` is 1 commit ahead of `origin/main`.

## Next step

If packaging this fork for daily use: re-run `bun install --frozen-lockfile`, `bun run check`, and `pwsh scripts/guardrails.ps1` from `packages/desktop`; then build the packaged Desktop/CLI according to the chosen release channel. For further cleanup, grep remaining references to removed packages (`services/`, `cli-rs`, `ai-rs`, `sdk`, `data`, `locale`, `nav-menus`) and remove only those not required by retained runtime/docs.
