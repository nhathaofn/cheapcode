import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-egress-service-test-"))
const dataRoot = path.join(root, "data")
const envKeys = [
  "XDG_DATA_HOME",
  "OPENCODE_EGRESS",
  "OPENCODE_EGRESS_AUTO_RESET",
  "OPENCODE_EGRESS_AUTO_ROTATE",
  "OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR",
  "OPENCODE_EGRESS_WARP_PROTOCOL",
  "OPENCODE_EGRESS_RESUME_AFTER_ROTATION",
  "OPENCODE_EGRESS_IDENTITY",
  "OPENCODE_EGRESS_OWNER",
  "OPENCODE_EGRESS_DIAG",
] as const
const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]])) as Record<string, string | undefined>

process.env.XDG_DATA_HOME = dataRoot
for (const key of envKeys.slice(1)) delete process.env[key]

const service = await import("../src/egress-service.js")
const state = await import("@opencode/util/egress-state")
const rotation = await import("@opencode/util/egress-rotation-limit")

const originalArgv = [...process.argv]

afterAll(() => {
  for (const key of envKeys) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  process.argv.splice(0, process.argv.length, ...originalArgv)
  fs.rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  process.argv.splice(0, process.argv.length, ...originalArgv)
  for (const key of envKeys.slice(1)) delete process.env[key]
  process.env.XDG_DATA_HOME = dataRoot
  state.resetEgressSnapshot()
  rotation.resetRotationLimit()
  service._resetEgressServiceForTests()
})

afterEach(async () => {
  await service.shutdownEgressService()
  service._resetEgressServiceForTests()
  state.resetEgressSnapshot()
  rotation.resetRotationLimit()
})

function rotationsFile(): string {
  return path.join(dataRoot, "cheapcode", "egress", "rotations.json")
}

function writeFullRotationCap(count: number): void {
  fs.mkdirSync(path.dirname(rotationsFile()), { recursive: true })
  const now = Date.now()
  const timestamps = Array.from({ length: count }, (_, index) => now - index * 1_000)
  fs.writeFileSync(rotationsFile(), JSON.stringify({ timestamps }), "utf8")
}

const warpEndpoint = { httpUrl: "http://u:p@127.0.0.1:41001", socksUrl: "socks5://u:p@127.0.0.1:41002" }

describe("egress rotation rate-limit cap", () => {
  test("manual rotation bypasses a full hourly cap without consuming it", async () => {
    process.env.OPENCODE_EGRESS = "warp"
    process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "wireguard"
    writeFullRotationCap(30)
    let rotateCalls = 0
    service._resetEgressServiceForTests({
      rotateWarp: async (options) => {
        rotateCalls += 1
        return {
          status: "rotated",
          ip_before: options?.ipBefore ?? "203.0.113.1",
          ip_after: "203.0.113.9",
          steps: [],
        }
      },
    })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.1", warp: warpEndpoint })

    const outcome = await service.rotateEgress(undefined, { manual: true })
    expect(outcome).toMatchObject({ status: "rotated", mode: "warp", ip_after: "203.0.113.9" })
    expect(rotateCalls).toBe(1)
    expect(rotation.rotationTimestamps()).toHaveLength(30)
  })

  test("auto rotation is refused at the hourly cap without calling rotate", async () => {
    process.env.OPENCODE_EGRESS = "warp"
    process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "wireguard"
    writeFullRotationCap(30)
    let rotateCalls = 0
    service._resetEgressServiceForTests({
      rotateWarp: async () => {
        rotateCalls += 1
        throw new Error("must not rotate past the hourly cap")
      },
    })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.1", warp: warpEndpoint })

    const outcome = await service.rotateEgress()
    expect(outcome).toMatchObject({
      status: "failed",
      mode: "warp",
      step: "rate-limit",
      ip_after: null,
    })
    expect(outcome.steps.some((line) => line.includes("rate_limit used=30 limit=30"))).toBe(true)
    expect(rotateCalls).toBe(0)
    expect(rotation.rotationTimestamps()).toHaveLength(30)
  })
})

describe("egress rotation not-running guard", () => {
  test("refuses to rotate a non-live WARP snapshot without consuming quota or touching state", async () => {
    process.env.OPENCODE_EGRESS = "warp"
    process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "wireguard"
    let rotateCalls = 0
    service._resetEgressServiceForTests({
      rotateWarp: async () => {
        rotateCalls += 1
        throw new Error("must not rotate a stopped WARP tunnel")
      },
    })

    for (const phase of ["off", "failed", "stopping"] as const) {
      state.setEgressSnapshot({
        mode: "warp",
        phase,
        step: "Stopped",
        error: "WARP is stopped.",
        retryable: true,
        exitIp: "203.0.113.5",
        warp: warpEndpoint,
      })
      const before = state.getEgressSnapshot()
      for (const options of [{}, { manual: true }]) {
        const outcome = await service.rotateEgress(undefined, options)
        expect(outcome).toMatchObject({
          status: "failed",
          mode: "warp",
          step: "not-running",
          error: "WARP is not running. Start WARP before rotating its identity.",
          ip_before: "203.0.113.5",
          ip_after: null,
          steps: [],
        })
        expect(state.getEgressSnapshot()).toEqual(before)
        expect(rotation.rotationTimestamps()).toHaveLength(0)
        expect(fs.existsSync(rotationsFile())).toBe(false)
      }
    }
    expect(rotateCalls).toBe(0)
  })

  test("refuses settings-selected WARP while snapshot is Direct and leaves Direct untouched", async () => {
    process.env.OPENCODE_EGRESS = "warp"
    process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "wireguard"
    let rotateCalls = 0
    service._resetEgressServiceForTests({
      rotateWarp: async () => {
        rotateCalls += 1
        throw new Error("must not rotate when Direct is active")
      },
    })
    state.setEgressSnapshot({ mode: "direct", phase: "off" })

    const outcome = await service.rotateEgress()
    expect(outcome).toMatchObject({
      status: "failed",
      mode: "warp",
      step: "not-running",
      error: "WARP is not running. Start WARP before rotating its identity.",
      ip_before: null,
      ip_after: null,
      steps: [],
    })
    expect(rotateCalls).toBe(0)
    expect(state.getEgressSnapshot()).toEqual({ mode: "direct", phase: "off" })
    expect(rotation.rotationTimestamps()).toHaveLength(0)
    expect(fs.existsSync(rotationsFile())).toBe(false)
  })

  test("Direct mode keeps its existing failure", async () => {
    process.env.OPENCODE_EGRESS = "direct"
    state.setEgressSnapshot({ mode: "direct", phase: "off" })

    const outcome = await service.rotateEgress()
    expect(outcome).toMatchObject({
      status: "failed",
      mode: "direct",
      step: "mode",
      error: "Direct mode has no tunnel to rotate.",
    })
  })
})
