import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

const utilRoot = path.join(import.meta.dir, "..")

function runIsolated(body: string): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-egress-state-"))
  const dataRoot = path.join(root, "data")
  const env: Record<string, string | undefined> = { ...process.env, XDG_DATA_HOME: dataRoot }
  for (const key of Object.keys(env)) {
    if (key.startsWith("OPENCODE_EGRESS")) delete env[key]
  }
  const url = (file: string) => JSON.stringify(pathToFileURL(path.join(utilRoot, "src", file)).href)
  const script = `
    import assert from "node:assert/strict"
    import fs from "node:fs"
    import path from "node:path"
    const dataRoot = process.env.XDG_DATA_HOME
    const settings = await import(${url("egress-settings.ts")})
    const history = await import(${url("egress-history.ts")})
    const limit = await import(${url("egress-rotation-limit.ts")})
    const install = await import(${url("egress-deps-install.ts")})
    const manifest = await import(${url("egress-manifest.ts")})
    ${body}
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

describe("egress settings persistence", () => {
  test("defaults, env precedence, file writes, validation and atomic path", () => {
    runIsolated(`
      assert.deepEqual(settings.resolved(), settings.Defaults)
      assert.deepEqual(settings.sources(), {
        autoRotate: "default",
        autoRotateMaxPerHour: "default",
        egress: "default",
        autoReset: "default",
        warpProtocol: "default",
        resumeAfterRotation: "default",
        egressIdentity: "default",
      })
      assert.equal(settings.filePathForSettings(), path.join(dataRoot, "cheapcode", "egress", "settings.json"))

      process.env.OPENCODE_EGRESS = "warp"
      process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "wireguard"
      process.env.OPENCODE_EGRESS_AUTO_ROTATE = "off"
      process.env.OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR = "5"
      process.env.OPENCODE_EGRESS_RESUME_AFTER_ROTATION = "0"
      process.env.OPENCODE_EGRESS_IDENTITY = "1"
      assert.deepEqual(settings.resolved(), {
        autoRotate: false,
        autoRotateMaxPerHour: 5,
        egress: "warp",
        autoReset: true,
        warpProtocol: "wireguard",
        resumeAfterRotation: false,
        egressIdentity: true,
      })
      assert.deepEqual(settings.sources(), {
        autoRotate: "env",
        autoRotateMaxPerHour: "env",
        egress: "env",
        autoReset: "default",
        warpProtocol: "env",
        resumeAfterRotation: "env",
        egressIdentity: "env",
      })

      // File writes work under env overrides and take effect once env is cleared.
      settings.set({
        egress: "tor",
        autoReset: true,
        autoRotate: true,
        autoRotateMaxPerHour: 7,
        warpProtocol: "masque",
        resumeAfterRotation: true,
        egressIdentity: true,
      })
      for (const key of [
        "OPENCODE_EGRESS",
        "OPENCODE_EGRESS_WARP_PROTOCOL",
        "OPENCODE_EGRESS_AUTO_ROTATE",
        "OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR",
        "OPENCODE_EGRESS_RESUME_AFTER_ROTATION",
        "OPENCODE_EGRESS_IDENTITY",
      ])
        delete process.env[key]
      assert.deepEqual(settings.resolved(), {
        autoRotate: true,
        autoRotateMaxPerHour: 7,
        egress: "tor",
        autoReset: true,
        warpProtocol: "masque",
        resumeAfterRotation: true,
        egressIdentity: true,
      })
      assert.deepEqual(settings.sources(), {
        autoRotate: "file",
        autoRotateMaxPerHour: "file",
        egress: "file",
        autoReset: "file",
        warpProtocol: "file",
        resumeAfterRotation: "file",
        egressIdentity: "file",
      })

      // Invalid env values are ignored and the stored file/defaults win.
      process.env.OPENCODE_EGRESS = "bogus"
      process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "quic"
      process.env.OPENCODE_EGRESS_AUTO_ROTATE = "maybe"
      process.env.OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR = "0"
      assert.deepEqual(settings.resolved(), {
        autoRotate: true,
        autoRotateMaxPerHour: 7,
        egress: "tor",
        autoReset: true,
        warpProtocol: "masque",
        resumeAfterRotation: true,
        egressIdentity: true,
      })
      assert.equal(settings.sources().egress, "file")
      for (const key of [
        "OPENCODE_EGRESS",
        "OPENCODE_EGRESS_WARP_PROTOCOL",
        "OPENCODE_EGRESS_AUTO_ROTATE",
        "OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR",
      ])
        delete process.env[key]

      assert.throws(() => settings.set({ egress: "bogus" }), /egress must be/)
      assert.throws(() => settings.set({ warpProtocol: "quic" }), /warpProtocol must be/)
      assert.throws(() => settings.set({ autoRotate: "yes" }), /autoRotate must be/)
      assert.throws(() => settings.set({ resumeAfterRotation: 1 }), /resumeAfterRotation must be/)
      assert.throws(() => settings.set({ egressIdentity: "true" }), /egressIdentity must be/)
      assert.throws(() => settings.set({ autoRotateMaxPerHour: 0 }), /at least 1/)
      assert.throws(() => settings.set({ autoRotateMaxPerHour: "5" }), /must be a number/)
      assert.equal(settings.set({ autoRotateMaxPerHour: 12.9 }).autoRotateMaxPerHour, 12)

      const file = settings.filePathForSettings()
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
      assert.deepEqual(Object.keys(parsed).sort(), [
        "autoReset",
        "autoRotate",
        "autoRotateMaxPerHour",
        "egress",
        "egressIdentity",
        "resumeAfterRotation",
        "warpProtocol",
      ])
      assert.equal(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith(".tmp")).length, 0)
      console.log("ok")
    `)
  })
})

describe("egress history persistence", () => {
  test("rotation ring, burned /64 and IPv4 TTLs, usage cap and clearing", () => {
    runIsolated(`
      const T0 = Date.UTC(2026, 0, 10, 12, 0, 0)
      const { BURNED_IP_TTL_MS } = history
      for (let index = 0; index < 105; index++) {
        history.recordRotation({
          at: T0 + index,
          mode: "warp",
          status: "rotated",
          ipBefore: "203.0.113.1",
          ipAfter: "203.0.113.2",
        }, T0 + index)
      }
      const rotations = history.rotationHistory(500, T0 + 105)
      assert.equal(rotations.length, 100)
      assert.equal(rotations[0].at, T0 + 104)
      assert.equal(rotations[99].at, T0 + 5)

      history.burnIp("203.0.113.9", "quota limit", "warp", T0)
      assert.equal(history.isBurnedIp("203.0.113.9", T0 + 1), true)
      // IPv4-mapped IPv6 canonicalizes to the same IPv4 burn.
      assert.equal(history.isBurnedIp("::ffff:203.0.113.9", T0 + 1), true)
      assert.equal(history.burnedIps(T0 + 1)[0].mode, "warp")
      history.burnIp("203.0.113.9", "repeated", "warp", T0 + 10)
      assert.equal(history.burnedIps(T0 + 11).length, 1)
      assert.equal(history.burnedIps(T0 + 11)[0].reason, "repeated")
      assert.equal(history.isBurnedIp("203.0.113.9", T0 + 10 + BURNED_IP_TTL_MS), false)
      assert.equal(history.isBurnedIp("203.0.113.9", T0 + 10 + BURNED_IP_TTL_MS - 1), true)

      const v6 = "2a09:bac5:509:2e6::1"
      const v6Sibling = "2a09:bac5:509:2e6:abcd:1:2:3"
      const reset = Date.UTC(2026, 0, 11, 1, 5, 0)
      history.burnIp(v6, "quota limit", "warp", T0)
      const burned = history.burnedIps(T0 + 1).find((entry) => entry.ip.startsWith("2a09:"))
      assert.equal(burned.ip, "2a09:bac5:509:2e6::")
      assert.equal(history.isBurnedIp(v6Sibling, T0 + 1), true)
      assert.equal(history.isBurnedIp(v6Sibling, reset - 1), true)
      assert.equal(history.isBurnedIp(v6Sibling, reset), false)

      history.noteIpUsage("198.51.100.4", { tokens: 10 }, T0)
      history.noteIpUsage("198.51.100.4", { tokens: 15 }, T0 + 5)
      let usage = history.ipUsage(T0 + 6).find((entry) => entry.ip === "198.51.100.4")
      assert.deepEqual(usage, { ip: "198.51.100.4", requests: 2, tokens: 25, firstAt: T0, lastAt: T0 + 5 })
      history.burnIp("198.51.100.4", "quota limit", "warp", T0 + 7)
      usage = history.ipUsage(T0 + 8).find((entry) => entry.ip === "198.51.100.4")
      assert.equal(usage.burnedAt, T0 + 7)
      history.clearBurnedIps()
      assert.equal(history.burnedIps(T0 + 9).length, 0)
      usage = history.ipUsage(T0 + 9).find((entry) => entry.ip === "198.51.100.4")
      assert.equal(usage.burnedAt, undefined)

      // clearBurnedIps uses the live clock, so exercise it with current timestamps too.
      const live = Date.now()
      history.burnIp("192.0.2.55", "live quota", "warp", live)
      history.noteIpUsage("192.0.2.55", { tokens: 3 }, live)
      assert.equal(history.isBurnedIp("192.0.2.55", live + 1), true)
      history.clearBurnedIps()
      assert.equal(history.isBurnedIp("192.0.2.55", live + 1), false)
      assert.equal(history.ipUsage(live + 1).find((entry) => entry.ip === "192.0.2.55").burnedAt, undefined)

      for (let index = 0; index < 205; index++) history.noteIpUsage("198.51.1." + index, {}, T0)
      assert.equal(history.ipUsage(T0 + 10).length, 200)
      assert.equal(history.rotationHistory(500, T0 + 10).length, 100)

      history.resetEgressHistory()
      assert.equal(history.rotationHistory(500, T0 + 11).length, 0)
      assert.equal(history.burnedIps(T0 + 11).length, 0)
      assert.equal(history.ipUsage(T0 + 11).length, 0)
      const file = path.join(dataRoot, "cheapcode", "egress", "history.json")
      assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { rotations: [], burned: [], usage: [] })
      console.log("ok")
    `)
  })
})

describe("egress rotation cap and dependency install", () => {
  test("rolling hour reservation enforces the cap under lock and resets cleanly", () => {
    runIsolated(`
      const T0 = Date.UTC(2026, 0, 1, 0, 0, 0)
      const first = await limit.reserveRotation(2, T0)
      assert.deepEqual(first, { ok: true, used: 1, limit: 2 })
      const second = await limit.reserveRotation(2, T0 + 1_000)
      assert.deepEqual(second, { ok: true, used: 2, limit: 2 })
      const third = await limit.reserveRotation(2, T0 + 2_000)
      assert.equal(third.ok, false)
      assert.equal(third.used, 2)
      assert.equal(third.retryAfterMs, 3_600_000 - 2_000)
      const lock = path.join(dataRoot, "cheapcode", "egress", "rotations.json.lock")
      assert.equal(fs.existsSync(lock), false)
      const file = path.join(dataRoot, "cheapcode", "egress", "rotations.json")
      assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).timestamps.length, 2)
      // Exactly one rolling hour later the old reservations expire.
      const allowed = await limit.reserveRotation(2, T0 + 3_601_500)
      assert.equal(allowed.ok, true)
      assert.equal(allowed.used, 1)
      assert.equal(limit.rotationTimestamps(T0 + 3_601_500).length, 1)
      limit.resetRotationLimit()
      assert.equal(limit.rotationTimestamps(T0 + 3_601_500).length, 0)
      assert.equal(fs.existsSync(file), false)

      const T1 = Date.UTC(2026, 0, 1, 5, 0, 0)
      const results = await Promise.all(Array.from({ length: 5 }, (_, index) => limit.reserveRotation(3, T1 + index)))
      assert.equal(results.filter((entry) => entry.ok).length, 3)
      assert.equal(results.filter((entry) => !entry.ok).length, 2)
      assert.equal(limit.rotationTimestamps(T1 + 10).length, 3)
      assert.equal(fs.existsSync(lock), false)
      console.log("ok")
    `)
  })

  test("installDependency fails closed on HTTP errors and SHA-256 mismatch", () => {
    runIsolated(`
      const root = path.join(dataRoot, "deps-test")
      const httpError = await install.installDependency("wgcf", {
        platform: "win32",
        arch: "x64",
        root,
        fetch: async () => new Response("nope", { status: 404 }),
      })
      assert.equal(httpError.ok, false)
      assert.match(httpError.error, /HTTP 404/)
      const mismatch = await install.installDependency("wgcf", {
        platform: "win32",
        arch: "x64",
        root,
        fetch: async () => new Response("tampered"),
      })
      assert.equal(mismatch.ok, false)
      assert.match(mismatch.error, /SHA256 mismatch/)
      assert.equal(fs.existsSync(path.join(root, "deps", "wgcf")), false)

      const unsupported = await install.installDependency("wireproxy", {
        platform: "win32",
        arch: "arm64",
        root,
      })
      assert.equal(unsupported.ok, false)
      assert.match(unsupported.error, /Windows arm64/)
      assert.equal(manifest.resolveAsset("wireproxy", "win32", "arm64"), undefined)
      console.log("ok")
    `)
  })
})
