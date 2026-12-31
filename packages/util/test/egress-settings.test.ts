import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

const utilRoot = path.join(import.meta.dir, "..")
const settingsUrl = pathToFileURL(path.join(utilRoot, "src", "egress-settings.ts")).href

/** Run one assertion script in a fresh process so global-roots sees the temp XDG root. */
function runIsolated(body: string): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-egress-settings-test-"))
  const dataRoot = path.join(root, "data")
  const env: Record<string, string | undefined> = { ...process.env, XDG_DATA_HOME: dataRoot }
  for (const key of Object.keys(env)) {
    if (key.startsWith("OPENCODE_EGRESS")) delete env[key]
  }
  const script = `
    import assert from "node:assert/strict"
    import fs from "node:fs"
    import path from "node:path"
    const dataRoot = process.env.XDG_DATA_HOME
    const settingsFile = path.join(dataRoot, "cheapcode", "egress", "settings.json")
    const settings = await import(${JSON.stringify(settingsUrl)})
    const baseSettings = {
      autoRotate: true,
      autoRotateMaxPerHour: 30,
      egress: "direct",
      autoReset: true,
      warpProtocol: "masque",
      resumeAfterRotation: true,
      egressIdentity: false,
    }
    const baseSources = {
      autoRotate: "default",
      autoRotateMaxPerHour: "default",
      egress: "default",
      autoReset: "default",
      warpProtocol: "default",
      resumeAfterRotation: "default",
      egressIdentity: "default",
    }
    ${body}
    console.log("ok")
  `
  try {
    const result = Bun.spawnSync({
      cmd: [process.execPath, "-e", script],
      cwd: utilRoot,
      env,
      stdout: "pipe",
      stderr: "pipe",
    })
    expect(result.exitCode, result.stderr.toString() || result.stdout.toString()).toBe(0)
    expect(result.stdout.toString().trim()).toBe("ok")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

describe("egress autoReset setting", () => {
  test("defaults to true with default source", () => {
    runIsolated(`
      assert.equal(settings.Defaults.autoReset, true)
      assert.deepEqual(settings.resolved(), baseSettings)
      assert.deepEqual(settings.sources(), baseSources)
    `)
  })

  test("env 0/false disables and 1/true enables, and env beats file", () => {
    runIsolated(`
      for (const value of ["0", "false", "off", "no"]) {
        process.env.OPENCODE_EGRESS_AUTO_RESET = value
        assert.equal(settings.resolved().autoReset, false)
        assert.equal(settings.sources().autoReset, "env")
      }
      for (const value of ["1", "true", "on", "yes"]) {
        process.env.OPENCODE_EGRESS_AUTO_RESET = value
        assert.equal(settings.resolved().autoReset, true)
        assert.equal(settings.sources().autoReset, "env")
      }
      settings.set({ autoReset: true })
      process.env.OPENCODE_EGRESS_AUTO_RESET = "0"
      assert.equal(settings.resolved().autoReset, false)
      assert.equal(settings.sources().autoReset, "env")
      delete process.env.OPENCODE_EGRESS_AUTO_RESET
      assert.equal(settings.resolved().autoReset, true)
      assert.equal(settings.sources().autoReset, "file")
    `)
  })

  test("file override wins over default and reports file source", () => {
    runIsolated(`
      settings.set({ autoReset: false })
      assert.equal(settings.resolved().autoReset, false)
      assert.equal(settings.sources().autoReset, "file")
      assert.equal(JSON.parse(fs.readFileSync(settingsFile, "utf8")).autoReset, false)
      settings.set({ autoReset: true })
      assert.equal(settings.resolved().autoReset, true)
      assert.equal(settings.sources().autoReset, "file")
      assert.throws(() => settings.set({ autoReset: "yes" }), /autoReset must be a boolean/)
    `)
  })

  test("invalid env value is ignored and does not override file/default", () => {
    runIsolated(`
      settings.set({ autoReset: false })
      process.env.OPENCODE_EGRESS_AUTO_RESET = "maybe"
      assert.equal(settings.resolved().autoReset, false)
      assert.equal(settings.sources().autoReset, "file")
    `)
  })
})
