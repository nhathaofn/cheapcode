<p align="center">
  <a href="https://github.com/nhathaofn/cheapcode">
    <picture>
      <source srcset=".github/assets/logo-ornate-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset=".github/assets/logo-ornate-light.svg" media="(prefers-color-scheme: light)">
      <img src=".github/assets/logo-ornate-light.svg" alt="CheapCode logo">
    </picture>
  </a>
</p>
<p align="center">CheapCode — a separate branded fork of the OpenCode CLI/TUI and Rune desktop app.</p>

---

### About this fork

CheapCode keeps the OpenCode provider, model, and wire compatibility flow (`WIRE_VERSION = "2.7.0"`, `opencode` provider IDs, `x-opencode-*` headers, `OPENCODE_*` environment variables, `.opencode` config, and `opencode.exe` CLI artifact naming), while isolating CheapCode app data, logs, services, desktop artifacts, and user-visible branding under the `cheapcode` slug.

- Desktop app source: [`packages/desktop`](./packages/desktop)
- CLI/TUI source: [`packages/cli`](./packages/cli)
- Local desktop development:
  ```sh
  bun install
  bun run dev:desktop
  ```
- Local Windows release packaging: see [`packages/desktop/docs/releasing.md`](./packages/desktop/docs/releasing.md)
- Release builds disable the updater and browser/office engine feeds by default; no OpenCode update endpoint, signing identity, or engine feed is trusted unless CheapCode-owned values are supplied at build time.

The OpenCode provider keeps using upstream OpenCode provider services and documentation links for model/sign-in configuration.

### Agents

OpenCode includes two built-in agents you can switch between with the `Tab` key.

- **build** - Default, full-access agent for development work
- **plan** - Read-only agent for analysis and code exploration
  - Denies file edits by default
  - Asks permission before running bash commands
  - Ideal for exploring unfamiliar codebases or planning changes

Also included is a **general** subagent for complex searches and multistep tasks.
This is used internally and can be invoked using `@general` in messages.

Learn more about [agents](https://opencode.ai/docs/agents).

### Documentation

For more info on how to configure OpenCode, [**head over to our docs**](https://opencode.ai/docs).

### Contributing

If you're interested in contributing to OpenCode, please read our [contributing docs](./CONTRIBUTING.md) before submitting a pull request.

### Building on OpenCode

If you are working on a project that's related to OpenCode and is using "opencode" as part of its name, for example "opencode-dashboard" or "opencode-mobile", please add a note to your README to clarify that it is not built by the OpenCode team and is not affiliated with us in any way.

---

**Join our community** [Discord](https://discord.gg/opencode) | [X.com](https://x.com/opencode)
