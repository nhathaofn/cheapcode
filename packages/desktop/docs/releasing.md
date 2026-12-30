# Releasing CheapCode (Rune)

CheapCode lives in `packages/desktop` in this fork. Release builds are currently produced locally; the upstream `.github/workflows/release.yml` pipeline is gated to `anomalyco/opencode` and still contains upstream signing/feed assumptions, so do not treat it as a working CheapCode release pipeline until CheapCode-owned signing and feed infrastructure exists.

## Default behavior in this fork

Release builds are fail-closed by default:

- **Updater:** disabled and makes no network requests unless `CHEAPCODE_RUNE_UPDATE_FEED` is set at compile time. Debug builds may also use `OPENCODE_RUNE_UPDATE_FEED` (or `OPENCODE_RUNE_RELEASE_URL` on macOS/Linux). With no feed configured, the host gate reports `start_decision = "unconfigured"`, the updater view is disabled, and no feed URL is baked into the build.
- **Feed identity:** `ProductSpec` uses app/artifact `cheapcode`/`desktop`; the updater user agent is `cheapcode/<channel>/<version>/desktop`; the feed app slug is `cheapcode`.
- **Signing trust:** Windows publisher trust comes only from `CHEAPCODE_RUNE_WINDOWS_PUBLISHER` and is disabled when empty. macOS Developer ID team trust comes only from `CHEAPCODE_RUNE_MAC_TEAM` and is disabled when empty. Ed25519 manifest verification stays disabled until CheapCode embeds a real public key.
- **Engine feeds:** release builds have no browser or office engine feed URL or trust default. Set `OPENCODE_BROWSER_ENGINE_SOURCE`, `OPENCODE_BROWSER_ENGINE_TRUST`, `OPENCODE_BROWSER_CEF_TRUST`, `OPENCODE_OFFICE_ENGINE_SOURCE`, and `OPENCODE_OFFICE_ENGINE_TRUST` at build time to point at CheapCode-owned feeds. Debug builds keep the local stand-ins on Windows (`http://127.0.0.1:47981/index.json` and `http://127.0.0.1:47982/index.json`).
- **Engine revisions:** `ENGINE_REVISION = 77` in `crates/browser-pane/src/installer.rs` and `OFFICE_ENGINE_REVISION = 15` in `features/office/src/engine/installer.rs`. These match the currently published upstream engine binaries; no new engine binaries are built or published by this fork yet. Engine input files are pinned to the matching upstream commit and recorded in `scripts/guardrails/engine-inputs.txt` and `scripts/guardrails/office-engine-inputs.txt`. Changing engine inputs requires re-recording them with `node scripts/guardrails/engine-revision.mjs --write` / `node scripts/guardrails/office-engine-revision.mjs --write` after bumping the revisions.

## Local Windows release build

Prerequisites: Rust/Cargo, Bun, PowerShell, and the prebuilt Web bundle in `packages/desktop/target/web` (see `scripts/web.ps1`). The package script stages the local CLI binary as `opencode-cli.exe`; the CLI build entry point is `packages/cli/script/build.ts`.

1. Build the CLI from `packages/cli`:

   ```sh
   bun run script/build.ts --single --skip-install
   ```

   This produces `dist/cli-windows-x64/bin/opencode.exe`.

2. From `packages/desktop`, set the required build identity and run the packager:

   ```powershell
   $env:OPENCODE_RUNE_VERSION = '2.7.0'
   $env:OPENCODE_RUNE_BUILD_CHANNEL = 'stable'
   $env:OPENCODE_RUNE_CLI_BIN = (Resolve-Path '..\cli\dist\cli-windows-x64\bin\opencode.exe').Path
   pwsh apps/installer/scripts/package.ps1 -Profile release -Out <output-dir>
   ```

   The packager emits `CheapCode-<version>-windows-x64.tar.zst`, `.zip`, and `-setup.exe` in the output directory. The staged app contains `CheapCode.exe`, `CheapCode.dll`, and the bundled `opencode-cli.exe`. `CheapCode.exe --version` must print `cheapcode <version> (<channel>)`.

3. PGO: release builds normally apply the checked-in profile in `apps/desktop/pgo/`. If the local compiler/profile stamp is incompatible, either refresh the profile or pass `-NoPgo` (or `-StaleProfileOk` when intentionally reusing a stale profile); record which path was used.

## Signing and feeds (not yet provisioned)

No CheapCode Authenticode certificate, Apple Developer ID team, or update feed is provisioned in this repository. Until they are:

- Keep updater and engine feeds disabled by default; do not point users at OpenCode feeds.
- Do not claim signed update or in-app engine download behavior is verified.
- When infrastructure exists, supply the build-time variables above and add CheapCode-specific verification/signing steps.

## Release checklist

- Run `pwsh scripts/guardrails.ps1` from `packages/desktop` (14 checks, including engine revisions 77/15).
- Run `bun run check` from the repository root.
- Build the CLI and run `package.ps1 -Profile release` as above.
- Smoke-test the packaged `CheapCode.exe` in an isolated data root (for example with `RUNE_DIRS_ROOT`), confirm `--version`, confirm no default OpenCode update/engine requests, and check diagnostics report the updater as disabled/unconfigured.
