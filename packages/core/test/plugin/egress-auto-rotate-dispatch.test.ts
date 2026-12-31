import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cheapcode-auto-rotate-dispatch-test-"))
const envKeys = [
  "XDG_DATA_HOME",
  "OPENCODE_EGRESS",
  "OPENCODE_EGRESS_AUTO_ROTATE",
  "OPENCODE_EGRESS_AUTO_RESET",
  "OPENCODE_EGRESS_WARP_PROTOCOL",
  "OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR",
  "OPENCODE_EGRESS_RESUME_AFTER_ROTATION",
  "OPENCODE_EGRESS_IDENTITY",
  "NO_PROXY",
  "no_proxy",
] as const
const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]])) as Record<
  (typeof envKeys)[number],
  string | undefined
>
process.env.XDG_DATA_HOME = root
for (const key of envKeys.slice(1)) delete process.env[key]

const plugin = await import("../../src/plugin/egress-auto-rotate.js")
const state = await import("@opencode/util/egress-state")
const history = await import("@opencode/util/egress-history")
const harness = await import("./egress-auto-rotate-harness.js")
const { h } = harness

const QUOTA = '{"error":"FreeUsageLimitError"}'
const diagPath = state.diagLogPath()

function diagLength(): number {
  return fs.existsSync(diagPath) ? fs.readFileSync(diagPath, "utf8").length : 0
}

function diagSince(offset: number): string {
  if (!fs.existsSync(diagPath)) return ""
  return fs.readFileSync(diagPath, "utf8").slice(offset)
}

beforeEach(async () => {
  harness.resetHarness()
  for (const key of envKeys.slice(1)) delete process.env[key]
  process.env.XDG_DATA_HOME = root
  history.resetEgressHistory()
  state.resetEgressSnapshot()
  plugin._resetAutoRotateForTests({ timing: harness.FAST_RESET, rotate: harness.defaultRotate })
  await harness.registerPlugin()
})

afterEach(async () => {
  plugin._resetAutoRotateForTests()
  history.resetEgressHistory()
  state.resetEgressSnapshot()
  await harness.sleep(5)
})

afterAll(() => {
  for (const key of envKeys) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  fs.rmSync(root, { recursive: true, force: true })
})

describe("autoReset dispatch attribution", () => {
  test.each([
    [
      "a Direct dispatch",
      () => ({
        dispatch: { mode: "direct" as const, phase: "off" as const },
        arrange: () => {},
      }),
    ],
    [
      "a NO_PROXY host with a Warp dispatch",
      () => ({
        dispatch: { mode: "warp" as const, phase: "ready" as const, exitIp: "203.0.113.5" },
        arrange: () => {
          process.env.NO_PROXY = "opencode.ai"
        },
      }),
    ],
  ])("%s does not schedule a wave even when live warp is ready", async (_name, setup) => {
    const { dispatch, arrange } = setup()
    harness.warpReady("203.0.113.5")
    arrange()
    h.sessions.set("ses_chat", {})
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, dispatch)
    const before = diagLength()

    await harness.runResponseEvent(event)
    await harness.sleep(40)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.rotateCalls).toBe(0)
    expect(h.probeCreated).toHaveLength(0)
    expect(history.burnedIps()).toHaveLength(0)
    expect(diagSince(before)).toContain("skip session=ses_chat reason=no-mode")
  })

  test("a no-mode skip does not latch the turn", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_chat", {})
    const direct = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(direct.request, { mode: "direct", phase: "off" })
    await harness.runResponseEvent(direct)
    await harness.sleep(20)
    expect(history.burnedIps()).toHaveLength(0)

    const valid = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.runResponseEvent(valid)
    await harness.waitFor(() => h.promptCalls.length === 1, "wave after ignored direct trigger")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(1)
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("fresh-live probe ok burns the dispatch IP, keeps the fresh live IP and prompts", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_chat", {})
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, { mode: "warp", phase: "ready", exitIp: "203.0.113.5" })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })

    await harness.runResponseEvent(event)
    await harness.waitFor(() => h.promptCalls.length === 1, "fresh-live prompt")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(0)
    expect(h.probeCreated).toEqual(["ses_probe_1"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("fresh-live probe unknown keeps the live IP, does not rotate and still prompts", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["unknown"]
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, { mode: "warp", phase: "ready", exitIp: "203.0.113.5" })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })

    await harness.runResponseEvent(event)
    await harness.waitFor(() => h.promptCalls.length === 1, "fresh-live unknown prompt")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(0)
    expect(h.probeCreated).toEqual(["ses_probe_1"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("fresh-live probe limit burns the live IP and rotates until the next probe succeeds", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["limit", "ok"]
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, { mode: "warp", phase: "ready", exitIp: "203.0.113.5" })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.20" })

    await harness.runResponseEvent(event)
    await harness.waitFor(() => h.promptCalls.length === 1, "fresh-live limit prompt")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(1)
    expect(h.probeCreated).toEqual(["ses_probe_1", "ses_probe_2"])
    expect(h.probeRemoved).toEqual(["ses_probe_1"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.20")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("fresh-live probe failed burns only the dispatch IP and does not rotate or prompt", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["fail"]
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, { mode: "warp", phase: "ready", exitIp: "203.0.113.5" })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.20" })

    await harness.runResponseEvent(event)
    await harness.waitFor(() => h.probeCreated.length === 1, "fresh-live probe")
    await harness.sleep(40)

    expect(h.rotateCalls).toBe(0)
    expect(h.promptCalls).toHaveLength(0)
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.20")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.20" })
  })

  test("a live IP that was already burned is not treated as fresh-live and rotation still runs", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_chat", {})
    history.burnIp("203.0.113.20", "earlier", "warp")
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, { mode: "warp", phase: "ready", exitIp: "203.0.113.5" })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.20" })

    await harness.runResponseEvent(event)
    await harness.waitFor(() => h.promptCalls.length === 1, "rotation after burned live")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(1)
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.20")).toBe(true)
    expect(history.burnedIps().filter((entry) => entry.ip === "203.0.113.20")).toHaveLength(1)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("a dispatch without exitIp burns nothing and still rotates", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_chat", {})
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, { mode: "warp", phase: "ready" })

    await harness.runResponseEvent(event)
    await harness.waitFor(() => h.promptCalls.length === 1, "rotation without dispatch IP")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(1)
    expect(history.burnedIps()).toHaveLength(0)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })
})

describe("autoReset pass-time revalidation", () => {
  test("NO_PROXY added between scheduling and the pass skips burn, rotation and prompt", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_a", {})
    h.sessions.set("ses_b", {})
    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    h.promptHook = (sessionID) => (sessionID === "ses_a" ? gateA : undefined)

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_a")
    await harness.waitFor(() => h.promptCalls.length === 1, "wave A prompt blocked")
    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_b")
    await harness.sleep(10)
    expect(h.rotateCalls).toBe(1)
    const before = diagLength()
    process.env.NO_PROXY = "opencode.ai"
    releaseA()
    await harness.sleep(80)

    expect(h.promptCalls.map((call) => call.sessionID)).toEqual(["ses_a"])
    expect(h.rotateCalls).toBe(1)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(diagSince(before)).toContain("skip session=ses_b reason=no-mode")
  })

  test("a live mode change between scheduling and the pass skips burn, rotation and prompt", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_a", {})
    h.sessions.set("ses_b", {})
    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    h.promptHook = (sessionID) => (sessionID === "ses_a" ? gateA : undefined)

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_a")
    await harness.waitFor(() => h.promptCalls.length === 1, "wave A prompt blocked")
    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_b")
    await harness.sleep(10)
    const before = diagLength()
    state.setEgressSnapshot({ mode: "direct", phase: "off" })
    releaseA()
    await harness.sleep(80)

    expect(h.promptCalls.map((call) => call.sessionID)).toEqual(["ses_a"])
    expect(h.rotateCalls).toBe(1)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(diagSince(before)).toContain("skip=live-mode-mismatch")
  })
})

describe("autoReset live mode change during a wave", () => {
  test("stopping with step mode leaves the wave without prompting", async () => {
    harness.warpReady("203.0.113.5")
    h.sessions.set("ses_chat", {})
    h.rotateHandler = async ({ call, ipBefore }) => {
      if (call === 1) {
        state.setEgressSnapshot({ mode: "tor", phase: "ready", exitIp: "198.51.100.1" })
        return {
          status: "failed",
          mode: "warp",
          ip_before: ipBefore,
          ip_after: null,
          steps: [],
          step: "same-ip",
          error: "same address",
        }
      }
      return harness.rotatedTo(ipBefore, "203.0.113.10")
    }

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.rotateCalls === 1, "first rotation attempt")
    await harness.sleep(60)

    expect(h.rotateCalls).toBe(1)
    expect(h.promptCalls).toHaveLength(0)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "tor", phase: "ready" })
  })
})
