import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cheapcode-auto-rotate-reset-test-"))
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

async function useWarp(exitIp = "203.0.113.5") {
  harness.warpReady(exitIp)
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

describe("autoReset refusal filter and trigger rules", () => {
  test.each([429, 403])(
    "rotates, probes and prompts continue on opencode.ai status %s FreeUsageLimitError",
    async (status) => {
      await useWarp()
      h.sessions.set("ses_chat", {})

      await harness.runResponse("https://opencode.ai/v1/messages", status, QUOTA, "ses_chat")
      await harness.waitFor(() => h.promptCalls.length === 1, "auto-reset prompt")
      await harness.sleep(20)

      expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
      expect(h.rotateCalls).toBe(1)
      expect(h.probeCreated).toEqual(["ses_probe_1"])
      expect(history.isBurnedIp("203.0.113.5")).toBe(true)
      expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
    },
  )

  test("ignores probes, other quota errors, other statuses and other hosts", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.sessions.set("ses_probe_abc", {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_probe_abc")
    await harness.runResponse("https://opencode.ai/v1/messages", 429, '{"error":"BudgetLimitError"}', "ses_chat")
    await harness.runResponse("https://opencode.ai/v1/messages", 429, '{"error":"GoUsageLimitError"}', "ses_chat")
    await harness.runResponse("https://opencode.ai/v1/messages", 429, "rate limit exceeded", "ses_chat")
    await harness.runResponse("https://opencode.ai/v1/messages", 500, QUOTA, "ses_chat")
    await harness.runResponse("https://notopencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.runResponse("https://api.example.com/v1/messages", 429, QUOTA, "ses_chat")
    await harness.sleep(40)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.rotateCalls).toBe(0)
    expect(h.probeCreated).toHaveLength(0)
    expect(history.burnedIps()).toHaveLength(0)
  })

  test.each([
    [
      "Direct",
      () => {
        harness.directOff()
      },
    ],
    [
      "a settings/snapshot mismatch",
      () => {
        process.env.OPENCODE_EGRESS = "tor"
        process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "wireguard"
        state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.5" })
      },
    ],
    [
      "NO_PROXY covering the host",
      async () => {
        await useWarp()
        process.env.NO_PROXY = "opencode.ai"
      },
    ],
    [
      "autoRotate off",
      async () => {
        await useWarp()
        process.env.OPENCODE_EGRESS_AUTO_ROTATE = "0"
      },
    ],
    [
      "a failed tunnel",
      () => {
        process.env.OPENCODE_EGRESS = "warp"
        process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "wireguard"
        state.setEgressSnapshot({ mode: "warp", phase: "failed", exitIp: "203.0.113.5" })
      },
    ],
  ])("with %s skips rotation, burning and prompting under autoReset", async (_name, arrange) => {
    await arrange()
    h.sessions.set("ses_chat", {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.sleep(50)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.rotateCalls).toBe(0)
    expect(h.probeCreated).toHaveLength(0)
    expect(history.isBurnedIp("203.0.113.5")).toBe(false)
    expect(history.burnedIps()).toHaveLength(0)
  })

  test("does not clear burned IPs or touch local usage counters", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    history.burnIp("198.51.100.7", "earlier", "warp")
    history.noteIpUsage("198.51.100.7", { tokens: 123 })
    const usageBefore = history.ipUsage()

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "auto-reset prompt")

    expect(history.isBurnedIp("198.51.100.7")).toBe(true)
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.ipUsage()).toEqual(usageBefore)
    expect(history.burnedIps().map((entry) => entry.ip)).toEqual(
      expect.arrayContaining(["198.51.100.7", "203.0.113.5"]),
    )
  })

  test("under autoReset the retry hook leaves the retry decision object untouched", async () => {
    await useWarp()
    const decision = { retry: false as const }
    const event = harness.retryEvent("ses_chat", decision)

    await harness.runRetryEvent(event)

    expect(event.decision).toBe(decision)
    expect(event.decision).toEqual({ retry: false })

    const retryDecision = { retry: true as const, delay: 12 }
    const retryEvent = harness.retryEvent("ses_chat", retryDecision)
    await harness.runRetryEvent(retryEvent)
    expect(retryEvent.decision).toBe(retryDecision)
    expect(h.promptCalls).toHaveLength(0)
    expect(h.rotateCalls).toBe(0)
  })

  test("autoReset=false keeps the legacy waiter/rotation flow without continue prompts", async () => {
    await useWarp()
    process.env.OPENCODE_EGRESS_AUTO_RESET = "0"
    h.sessions.set("ses_chat", {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    const event = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(event)

    expect(event.decision).toEqual({ retry: true, delay: 250 })
    expect(h.rotateCalls).toBe(1)
    expect(h.promptCalls).toHaveLength(0)
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
  })

  test("autoReset=false with autoRotate off does nothing", async () => {
    await useWarp()
    process.env.OPENCODE_EGRESS_AUTO_RESET = "0"
    process.env.OPENCODE_EGRESS_AUTO_ROTATE = "0"
    h.sessions.set("ses_chat", {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.sleep(40)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.rotateCalls).toBe(0)
    expect(history.burnedIps()).toHaveLength(0)
  })
})

describe("autoReset participants", () => {
  test("prompts the trigger plus active roots, resolving children and skipping probes/missing/cycles", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.sessions.set("ses_root2", {})
    h.sessions.set("ses_child", { parentID: "ses_root2" })
    h.sessions.set("ses_grandchild", { parentID: "ses_child" })
    h.sessions.set("ses_root3", {})
    h.sessions.set("ses_orphan", { parentID: "ses_gone" })
    h.sessions.set("ses_loop_a", { parentID: "ses_loop_b" })
    h.sessions.set("ses_loop_b", { parentID: "ses_loop_a" })
    h.activeSessions = new Set([
      "ses_probe_1",
      "ses_missing",
      "ses_root2",
      "ses_child",
      "ses_grandchild",
      "ses_orphan",
      "ses_loop_a",
      "ses_loop_b",
      "ses_root3",
    ])

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length >= 3, "participant prompts")
    await harness.sleep(40)

    expect(h.promptCalls).toEqual([
      { sessionID: "ses_chat", text: "continue" },
      { sessionID: "ses_root2", text: "continue" },
      { sessionID: "ses_root3", text: "continue" },
    ])
  })

  test("a child session that triggered the limit is prompted itself", async () => {
    await useWarp()
    h.sessions.set("ses_sub", { parentID: "ses_root9" })
    h.sessions.set("ses_root9", {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_sub")
    await harness.waitFor(() => h.promptCalls.length === 1, "child trigger prompt")
    await harness.sleep(40)

    expect(h.promptCalls).toEqual([{ sessionID: "ses_sub", text: "continue" }])
  })

  test("waits for the triggering session to settle and includes roots that became active", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoSettleWaitMs: 200, autoSettlePollMs: 10 },
      rotate: harness.defaultRotate,
    })
    h.sessions.set("ses_chat", {})
    h.sessions.set("ses_late", {})
    h.activeSessions = new Set(["ses_chat"])
    setTimeout(() => {
      h.activeSessions = new Set(["ses_late"])
    }, 40)

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length >= 2, "settled participants")
    await harness.sleep(30)

    expect(h.promptCalls.map((call) => call.sessionID).sort()).toEqual(["ses_chat", "ses_late"])
  })

  test("bounds the settle wait when the triggering session never settles", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoSettleWaitMs: 120, autoSettlePollMs: 10 },
      rotate: harness.defaultRotate,
    })
    h.sessions.set("ses_chat", {})
    h.activeSessions = new Set(["ses_chat"])
    const began = Date.now()

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "bounded settle prompt")
    const elapsed = Date.now() - began

    expect(elapsed).toBeGreaterThanOrEqual(100)
    expect(elapsed).toBeLessThan(1_500)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("caps the number of prompted participants", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoParticipantCap: 3 },
      rotate: harness.defaultRotate,
    })
    for (const id of ["ses_chat", "ses_a", "ses_b", "ses_c", "ses_d"]) h.sessions.set(id, {})
    h.activeSessions = new Set(["ses_a", "ses_b", "ses_c", "ses_d"])

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length >= 3, "capped prompts")
    await harness.sleep(40)

    expect(h.promptCalls.map((call) => call.sessionID)).toEqual(["ses_chat", "ses_a", "ses_b"])
  })

  test("one failing prompt does not stop the other prompts", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.sessions.set("ses_root2", {})
    h.activeSessions = new Set(["ses_root2"])
    h.promptFailures.add("ses_chat")

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length >= 2, "resilient prompts")
    await harness.sleep(30)

    expect(h.promptCalls).toEqual([
      { sessionID: "ses_chat", text: "continue" },
      { sessionID: "ses_root2", text: "continue" },
    ])
  })
})

describe("autoReset probe outcomes and rotation failures", () => {
  test("probe unknown still prompts continue", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["unknown"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "prompt after unknown probe")
    await harness.sleep(20)

    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
    expect(h.rotateCalls).toBe(1)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
  })

  test("probe limit on a new IP burns it and continues to the next rotation until ok", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["limit", "ok"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "prompt after retry")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(2)
    expect(h.probeCreated).toEqual(["ses_probe_1", "ses_probe_2"])
    expect(h.probeRemoved).toEqual(["ses_probe_1"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(true)
    expect(history.isBurnedIp("203.0.113.10")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.10" })
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("probe limit exhausting max attempts stops without prompting and keeps original error behavior", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoRotateMaxAttempts: 3 },
      rotate: harness.defaultRotate,
    })
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["limit", "limit", "limit"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.rotateCalls === 3, "three rotation attempts")
    await harness.sleep(40)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.probeCreated).toHaveLength(3)
    expect(h.probeRemoved).toHaveLength(3)
    expect(history.isBurnedIp("203.0.113.9")).toBe(true)
    expect(history.isBurnedIp("203.0.113.10")).toBe(true)
    expect(history.isBurnedIp("203.0.113.11")).toBe(true)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.11" })

    const event = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(event)
    expect(event.decision).toEqual({ retry: false })
  })

  test("same_ip rotation retries and succeeds on the next address", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.rotateHandler = async ({ call, ipBefore }) => {
      if (call === 1) {
        return {
          status: "same_ip",
          mode: "warp",
          ip_before: ipBefore,
          ip_after: "203.0.113.5",
          steps: ["register fresh wgcf identity"],
        }
      }
      return harness.rotatedTo(ipBefore, "203.0.113.10")
    }

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "prompt after same_ip retry")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(2)
    expect(h.probeCreated).toHaveLength(1)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.10" })
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test.each([
    [
      "register failure",
      async () => ({
        status: "failed" as const,
        mode: "warp" as const,
        ip_before: "203.0.113.5",
        ip_after: null,
        steps: [],
        step: "register",
        error: "boom",
      }),
      1,
    ],
    [
      "hourly rate limit",
      async () => ({
        status: "failed" as const,
        mode: "warp" as const,
        ip_before: "203.0.113.5",
        ip_after: null,
        steps: [],
        step: "rate-limit",
        error: "hourly cap",
        retryAfterMs: 60_000,
      }),
      1,
    ],
    [
      "not-running failure",
      async () => ({
        status: "failed" as const,
        mode: "warp" as const,
        ip_before: "203.0.113.5",
        ip_after: null,
        steps: [],
        step: "not-running",
        error: "tunnel not running",
      }),
      1,
    ],
    [
      "unverified status",
      async () => ({
        status: "unverified" as const,
        mode: "warp" as const,
        ip_before: "203.0.113.5",
        ip_after: null,
        steps: [],
      }),
      1,
    ],
    [
      "same_ip failures exhausting attempts",
      async ({ ipBefore, call }: { ipBefore: string | null; call: number }) => ({
        status: "failed" as const,
        mode: "warp" as const,
        ip_before: ipBefore,
        ip_after: ipBefore ?? "203.0.113.5",
        steps: [],
        step: "same-ip",
        error: `same ${call}`,
      }),
      3,
    ],
  ])("%s produces no prompt", async (_name, rotate, expectedCalls) => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoRotateMaxAttempts: 3 },
      rotate: async () => {
        h.rotateCalls += 1
        h.rotateTimes.push(Date.now())
        return await rotate({ ipBefore: state.getEgressSnapshot().exitIp ?? null, call: h.rotateCalls })
      },
    })
    h.sessions.set("ses_chat", {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.rotateCalls === expectedCalls, `${expectedCalls} rotation attempts`)
    await harness.sleep(40)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.probeCreated).toHaveLength(0)
    expect(h.rotateCalls).toBe(expectedCalls)
  })

  test("probe failure stops without prompting", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["fail"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.probeCreated.length === 1, "probe attempted")
    await harness.sleep(40)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.rotateCalls).toBe(1)
  })
})

describe("autoReset loop guards", () => {
  test("sends another continue when a limit repeats after the previous prompt", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "first prompt")
    await harness.sleep(10)

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 2, "repeat prompt")
    await harness.sleep(20)

    expect(h.promptCalls).toEqual([
      { sessionID: "ses_chat", text: "continue" },
      { sessionID: "ses_chat", text: "continue" },
    ])
    expect(h.rotateCalls).toBe(2)
  })

  test("a trigger during an in-flight wave is drained by one follow-up pass after cooldown", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoWaveCooldownMs: 90 },
      rotate: harness.defaultRotate,
    })
    h.sessions.set("ses_a", {})
    h.sessions.set("ses_b", {})
    let releaseA!: () => void
    const gateA = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    h.promptHook = (sessionID) => (sessionID === "ses_a" ? gateA : undefined)

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_a")
    await harness.waitFor(() => h.promptCalls.length === 1, "wave A prompt (blocked)")
    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_b")
    await harness.sleep(20)
    expect(h.rotateCalls).toBe(1)
    expect(h.promptCalls.map((call) => call.sessionID)).toEqual(["ses_a"])

    releaseA()
    await harness.waitFor(() => h.promptCalls.length >= 2, "wave B prompt")
    await harness.sleep(30)

    expect(h.promptCalls.map((call) => call.sessionID)).toEqual(["ses_a", "ses_b"])
    expect(h.rotateCalls).toBe(2)
    expect(h.rotateTimes[1]! - h.rotateTimes[0]!).toBeGreaterThanOrEqual(70)
  })

  test("a trigger queued before the wave prompt is stale and skipped", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    let releaseRotate!: () => void
    const rotateGate = new Promise<void>((resolve) => {
      releaseRotate = resolve
    })
    h.rotateHandler = async ({ call, ipBefore }) => {
      if (call === 1) await rotateGate
      const ip = `203.0.113.${8 + call}`
      state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: ip })
      return {
        status: "rotated",
        mode: "warp",
        ip_before: ipBefore,
        ip_after: ip,
        steps: ["register fresh wgcf identity"],
      }
    }

    await harness.runResponseEvent(
      harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat"),
    )
    await harness.waitFor(() => h.rotateCalls === 1, "first rotation in flight")
    await harness.runResponseEvent(
      harness.responseEvent(
        "https://opencode.ai/v1/messages",
        429,
        QUOTA,
        "ses_chat",
        "another-free-model",
      ),
    )
    await harness.sleep(10)
    releaseRotate()
    await harness.waitFor(() => h.promptCalls.length === 1, "first prompt")
    await harness.sleep(60)

    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
    expect(h.rotateCalls).toBe(1)
  })

  test("the rolling window cap stops further waves", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoMaxWavesPerWindow: 2 },
      rotate: harness.defaultRotate,
    })
    for (const id of ["ses_a", "ses_b", "ses_c"]) h.sessions.set(id, {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_a")
    await harness.waitFor(() => h.promptCalls.length === 1, "wave A")
    await harness.sleep(20)
    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_b")
    await harness.waitFor(() => h.promptCalls.length === 2, "wave B")
    await harness.sleep(20)

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_c")
    await harness.sleep(60)

    expect(h.promptCalls.map((call) => call.sessionID)).toEqual(["ses_a", "ses_b"])
    expect(h.rotateCalls).toBe(2)
  })

  test("resetAutoRotateState cancels a follow-up pass waiting on cooldown", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoWaveCooldownMs: 120 },
      rotate: harness.defaultRotate,
    })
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
    releaseA()
    await harness.sleep(20)
    plugin.resetAutoRotateState()
    await harness.sleep(180)

    expect(h.promptCalls.map((call) => call.sessionID)).toEqual(["ses_a"])
    expect(h.rotateCalls).toBe(1)
  })

  test("settings changes during cooldown invalidate the queued follow-up pass", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoWaveCooldownMs: 100 },
      rotate: harness.defaultRotate,
    })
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
    releaseA()
    await harness.sleep(20)
    process.env.OPENCODE_EGRESS_AUTO_RESET = "0"
    await harness.sleep(180)

    expect(h.promptCalls.map((call) => call.sessionID)).toEqual(["ses_a"])
    expect(h.rotateCalls).toBe(1)
  })
})

describe("autoReset turn latch reset hooks", () => {
  test("prompt and experimental.idle hooks are registered", () => {
    expect(h.handlers.has("prompt")).toBe(true)
    expect(h.handlers.has("experimental.idle")).toBe(true)
  })

  test("prompt unlocks the turn latch after a wave that did not prompt", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["fail"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.probeCreated.length === 1, "first wave probe")
    await harness.sleep(40)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.rotateCalls).toBe(1)

    const before = diagLength()
    await harness.runPromptEvent({ sessionID: "ses_chat" })
    expect(diagSince(before)).toContain("reset session=ses_chat reason=prompt")

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "wave after prompt")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(2)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("experimental.idle unlocks the turn latch after a wave that did not prompt", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["fail"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.probeCreated.length === 1, "first wave probe")
    await harness.sleep(40)

    expect(h.promptCalls).toHaveLength(0)
    expect(h.rotateCalls).toBe(1)

    const before = diagLength()
    await harness.runIdleEvent({ sessionID: "ses_chat", background: false })
    expect(diagSince(before)).toContain("reset session=ses_chat reason=idle")

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "wave after idle")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(2)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("another model on the same session is not blocked by that model's turn latch", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["fail"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.probeCreated.length === 1, "first wave probe")
    await harness.sleep(40)
    expect(h.rotateCalls).toBe(1)
    expect(h.promptCalls).toHaveLength(0)

    await harness.runResponseEvent(
      harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat", "another-free-model"),
    )
    await harness.waitFor(() => h.promptCalls.length === 1, "other model wave")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(2)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("a prompt for another session leaves this session's turn latch intact", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.sessions.set("ses_other", {})
    h.probePromptOutcomes = ["fail"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.probeCreated.length === 1, "first wave probe")
    await harness.sleep(40)
    expect(h.rotateCalls).toBe(1)

    const before = diagLength()
    await harness.runPromptEvent({ sessionID: "ses_other" })
    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.sleep(50)

    expect(h.rotateCalls).toBe(1)
    expect(h.promptCalls).toHaveLength(0)
    expect(diagSince(before)).toContain("skip session=ses_chat reason=turn-latch")

    await harness.runPromptEvent({ sessionID: "ses_chat" })
    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "wave after session prompt")
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(2)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
  })

  test("prompt and idle leave lastPromptAt and burned IPs intact", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    let releaseRotate!: () => void
    const rotateGate = new Promise<void>((resolve) => {
      releaseRotate = resolve
    })
    h.rotateHandler = async ({ call, ipBefore }) => {
      if (call === 1) await rotateGate
      const ip = `203.0.113.${8 + call}`
      state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: ip })
      return {
        status: "rotated",
        mode: "warp",
        ip_before: ipBefore,
        ip_after: ip,
        steps: ["register fresh wgcf identity"],
      }
    }

    await harness.runResponseEvent(
      harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat"),
    )
    await harness.waitFor(() => h.rotateCalls === 1, "first rotation in flight")
    await harness.runResponseEvent(
      harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat", "another-free-model"),
    )
    await harness.sleep(10)
    releaseRotate()
    await harness.waitFor(() => h.promptCalls.length === 1, "first prompt")
    await harness.sleep(10)
    await harness.runPromptEvent({ sessionID: "ses_chat" })
    await harness.runIdleEvent({ sessionID: "ses_chat", background: false })
    await harness.sleep(60)

    expect(h.rotateCalls).toBe(1)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
  })

  test("prompt and idle do not reset the wave window", async () => {
    await useWarp()
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, autoMaxWavesPerWindow: 1 },
      rotate: harness.defaultRotate,
    })
    h.sessions.set("ses_chat", {})
    h.sessions.set("ses_other", {})

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.promptCalls.length === 1, "first wave prompt")
    await harness.sleep(20)
    await harness.runPromptEvent({ sessionID: "ses_chat" })
    await harness.runIdleEvent({ sessionID: "ses_chat", background: false })
    const before = diagLength()
    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_other")
    await harness.sleep(50)

    expect(h.rotateCalls).toBe(1)
    expect(h.promptCalls).toEqual([{ sessionID: "ses_chat", text: "continue" }])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(diagSince(before)).toContain("reason=window-exhausted")
  })

  test("prompt and idle leave the legacy fresh-live ready outcome intact", async () => {
    await useWarp("203.0.113.5")
    process.env.OPENCODE_EGRESS_AUTO_RESET = "0"
    h.sessions.set("ses_chat", {})
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, { mode: "warp", phase: "ready", exitIp: "203.0.113.5" })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })

    await harness.runResponseEvent(event)
    await harness.sleep(20)
    expect(h.rotateCalls).toBe(0)

    await harness.runPromptEvent({ sessionID: "ses_chat" })
    await harness.runIdleEvent({ sessionID: "ses_chat", background: false })
    const retry = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(retry)
    expect(retry.decision).toEqual({ retry: true, delay: plugin.RESUME_DELAY_MS })
  })

  test("prompt and idle ignore probe session IDs without logging reset", async () => {
    const before = diagLength()
    await harness.runPromptEvent({ sessionID: "ses_probe_skip" })
    await harness.runIdleEvent({ sessionID: "ses_probe_skip", background: false })
    expect(diagSince(before)).not.toContain("session=ses_probe_skip")
  })
})

describe("autoReset probe rate-limit handling", () => {
  test("generic rate-limit probe failures stop the wave without burning the new IP or prompting", async () => {
    await useWarp()
    h.sessions.set("ses_chat", {})
    h.probePromptOutcomes = ["rate-limit", "rate-limit"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    await harness.waitFor(() => h.probeCreated.length === 1, "wave probe chat")
    await harness.sleep(60)

    expect(h.rotateCalls).toBe(1)
    expect(h.probeCreated).toEqual(["ses_probe_1"])
    expect(h.promptCalls).toHaveLength(0)
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
  })
})
