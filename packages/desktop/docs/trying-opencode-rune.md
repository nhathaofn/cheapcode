# Building and trying CheapCode (Rune)

**CheapCode (Rune)** is the desktop client in this fork (`packages/desktop`). It keeps the OpenCode provider and CLI wire flow but isolates its app data, artifacts, and branding under CheapCode.

## 1. Build and run from source

From the repository root:

```sh
bun install
bun run dev:desktop
```

Or from `packages/desktop`:

```sh
cargo run -p cheapcode-desktop -- --live
```

For faster local iteration on Windows:

```powershell
pwsh scripts/dev-fast.ps1
```

The CLI binary remains named `opencode.exe` in `packages/cli/dist/cli-windows-x64/bin/` (and `opencode-cli.exe` when staged beside the desktop app) because the desktop sidecar and updater contract still expects those names.

## 2. Isolation and defaults

- App data, config, state, cache, logs, and engine directories use the `cheapcode` slug so they do not share locations with an installed OpenCode.
- Release builds do not contact OpenCode update or engine feeds by default. The updater stays disabled unless a feed is configured at build time (or in a debug build), and engine feeds stay disabled in release builds unless build-time source/trust values are supplied. See [releasing.md](releasing.md) for the exact variables.
- The built-in browser and office engines are downloaded lazily only when a feed is configured and a pane needs them; debug builds can use the local stand-ins described in `crates/browser-pane/README.md` and `features/office/src/engine/source.rs`.

## 3. Packaging a Windows release build

Follow [releasing.md](releasing.md). Local packaging uses `apps/installer/scripts/package.ps1 -Profile release` from `packages/desktop` and writes `CheapCode-<version>-windows-x64` artifacts to the chosen output directory.
