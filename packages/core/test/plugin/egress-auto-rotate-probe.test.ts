import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cheapcode-auto-rotate-probe-test-"))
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

function probePath(): string {
  return path.join(state.egressDataDir(), "ip-probe.json")
}

function readProbeFile(): {
  readonly sid?: string
  readonly pendingDelete?: string[]
} {
  return JSON.parse(fs.readFileSync(probePath(), "utf8"))
}

function rotateOnceThenStop(): void {
  h.rotateHandler = async ({ ipBefore }) => {
    if (h.rotateCalls % 2 === 1) {
      return harness.rotatedTo(ipBefore, `203.0.113.${20 + h.rotateCalls}`)
    }
    return {
      status: "failed" as const,
      mode: "warp" as const,
      ip_before: ipBefore,
      ip_after: null,
      steps: [],
      step: "cancelled",
      error: "stop legacy rotation after probe",
    }
  }
}

async function triggerLegacyRotation(): Promise<void> {
  await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
  await harness.runRetryEvent(harness.retryEvent("ses_chat", { retry: false }))
}

async function withCapturedWarnings<T>(fn: () => Promise<T>): Promise<{ readonly result: T; readonly warnings: string[] }> {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map((value) => String(value)).join(" "))
  }
  try {
    return { result: await fn(), warnings }
  } finally {
    console.warn = original
  }
}

beforeEach(async () => {
  harness.resetHarness()
  for (const key of envKeys.slice(1)) delete process.env[key]
  process.env.XDG_DATA_HOME = root
  process.env.OPENCODE_EGRESS_AUTO_RESET = "0"
  history.resetEgressHistory()
  state.resetEgressSnapshot()
  plugin._resetAutoRotateForTests({ timing: harness.FAST_RESET, rotate: harness.defaultRotate })
  harness.warpReady("203.0.113.5")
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

describe("legacy probe chat behavior (autoReset=false)", () => {
  test("fresh probe chat per rotation: a fresh-chat limit burns the IP and rotates again", async () => {
    h.probePromptOutcomes = ["limit", "ok"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    const event = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(event)

    expect(event.decision).toEqual({ retry: true, delay: plugin.RESUME_DELAY_MS })
    expect(h.rotateCalls).toBe(2)
    expect(h.probeCreated).toEqual(["ses_probe_1", "ses_probe_2"])
    expect(h.probeRemoved).toEqual(["ses_probe_1"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(true)
    expect(history.isBurnedIp("203.0.113.10")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.10" })
    expect(h.promptCalls).toHaveLength(0)
  })

  test("each new rotation replaces the previous probe chat with a fresh one", async () => {
    h.probePromptOutcomes = ["ok", "ok"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    const first = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(first)
    expect(first.decision).toEqual({ retry: true, delay: plugin.RESUME_DELAY_MS })
    await harness.sleep(10)

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    const second = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(second)
    expect(second.decision).toEqual({ retry: true, delay: plugin.RESUME_DELAY_MS })

    expect(h.rotateCalls).toBe(2)
    expect(h.probeCreated).toEqual(["ses_probe_1", "ses_probe_2"])
    expect(h.probeRemoved).toEqual(["ses_probe_1"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(true)
    expect(history.isBurnedIp("203.0.113.10")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.10" })
  })

  test("a limit on an already-used probe chat retests the same IP with a fresh chat before burning", async () => {
    h.probePromptOutcomes = ["retry", "limit", "ok"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    const event = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(event)

    expect(event.decision).toEqual({ retry: true, delay: plugin.RESUME_DELAY_MS })
    expect(h.rotateCalls).toBe(1)
    expect(h.probeCreated).toEqual(["ses_probe_1", "ses_probe_2"])
    expect(h.probeRemoved).toEqual(["ses_probe_1"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
  })

  test("a used-chat limit followed by a fresh-chat limit burns the IP and rotates again", async () => {
    h.probePromptOutcomes = ["retry", "limit", "limit", "ok"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    const event = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(event)

    expect(event.decision).toEqual({ retry: true, delay: plugin.RESUME_DELAY_MS })
    expect(h.rotateCalls).toBe(2)
    expect(h.probeCreated).toEqual(["ses_probe_1", "ses_probe_2", "ses_probe_3"])
    expect(h.probeRemoved).toEqual(["ses_probe_1", "ses_probe_2"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(true)
    expect(history.isBurnedIp("203.0.113.10")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.10" })
  })

  test("generic rate-limit probe failures stay unknown and resume without burning the new IP", async () => {
    h.probePromptOutcomes = ["rate-limit", "rate-limit"]

    await harness.runResponse("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    const event = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(event)

    expect(event.decision).toEqual({ retry: true, delay: plugin.RESUME_DELAY_MS })
    expect(h.rotateCalls).toBe(1)
    expect(h.probeCreated).toEqual(["ses_probe_1"])
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })
  })

  test("fresh-live: refusal bound to the old IP does not rotate when live already moved to a fresh IP", async () => {
    const event = harness.responseEvent("https://opencode.ai/v1/messages", 429, QUOTA, "ses_chat")
    state.bindRequestEgress(event.request, { mode: "warp", phase: "ready", exitIp: "203.0.113.5" })
    state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })

    await harness.runResponseEvent(event)
    await harness.sleep(20)

    expect(h.rotateCalls).toBe(0)
    expect(h.probeCreated).toHaveLength(0)
    expect(history.isBurnedIp("203.0.113.5")).toBe(true)
    expect(history.isBurnedIp("203.0.113.9")).toBe(false)
    expect(state.getEgressSnapshot()).toMatchObject({ mode: "warp", phase: "ready", exitIp: "203.0.113.9" })

    const retry = harness.retryEvent("ses_chat", { retry: false })
    await harness.runRetryEvent(retry)
    expect(retry.decision).toEqual({ retry: true, delay: plugin.RESUME_DELAY_MS })
    expect(h.rotateCalls).toBe(0)
  })

  test("probe session refusals and retries are ignored", async () => {
    const response = harness.responseEvent(
      "https://opencode.ai/v1/messages",
      429,
      QUOTA,
      "ses_probe_existing",
    )
    await harness.runResponseEvent(response)
    const retry = harness.retryEvent("ses_probe_existing", { retry: false })
    await harness.runRetryEvent(retry)
    await harness.sleep(30)

    expect(retry.decision).toEqual({ retry: false })
    expect(h.rotateCalls).toBe(0)
    expect(h.probeCreated).toHaveLength(0)
    expect(history.burnedIps()).toHaveLength(0)
  })
})

describe("probe orphan delete queue", () => {
  test("queues a probe session in pendingDelete when all delete attempts fail", async () => {
    rotateOnceThenStop()
    h.probePromptOutcomes = ["limit"]
    h.probeRemoveFailures = 3

    const { warnings } = await withCapturedWarnings(async () => {
      await triggerLegacyRotation()
    })

    expect(h.probeCreated).toEqual(["ses_probe_1"])
    expect(h.probeRemoveFailed).toBe(3)
    expect(h.probeRemoved).toEqual([])
    const warningText = warnings.join("\n")
    expect(warningText).toContain("probe session ses_probe_1 was not deleted; queued for cleanup (pending=1)")
    expect(warningText).not.toContain("will retry")
    const persisted = readProbeFile()
    expect(persisted.sid).toBeUndefined()
    expect(persisted.pendingDelete).toEqual(["ses_probe_1"])
  })

  test("the next probe flushes the orphan queue once removal succeeds", async () => {
    rotateOnceThenStop()
    h.probePromptOutcomes = ["limit"]
    h.probeRemoveFailures = 3
    await triggerLegacyRotation()

    expect(readProbeFile().pendingDelete).toEqual(["ses_probe_1"])

    h.rotateHandler = undefined
    h.probePromptOutcomes = ["ok"]
    await triggerLegacyRotation()

    expect(h.probeCreated).toEqual(["ses_probe_1", "ses_probe_2"])
    expect(h.probeRemoved).toEqual(["ses_probe_1"])
    const persisted = readProbeFile()
    expect(persisted.pendingDelete).toEqual([])
    expect(persisted.sid).toBe("ses_probe_2")
  })

  test("a failed flush keeps the queued session and retries only on the next probe", async () => {
    rotateOnceThenStop()
    h.probePromptOutcomes = ["limit"]
    h.probeRemoveFailures = 3
    await triggerLegacyRotation()
    expect(readProbeFile().pendingDelete).toEqual(["ses_probe_1"])

    h.probePromptOutcomes = ["limit"]
    h.probeRemoveFailWhen = (sessionID) => sessionID === "ses_probe_1"
    await triggerLegacyRotation()

    expect(h.probeRemoved).toEqual(["ses_probe_2"])
    expect(readProbeFile().pendingDelete).toEqual(["ses_probe_1"])

    h.probeRemoveFailWhen = undefined
    h.probePromptOutcomes = ["ok"]
    await triggerLegacyRotation()

    expect(h.probeRemoved).toEqual(["ses_probe_2", "ses_probe_1"])
    expect(readProbeFile().pendingDelete).toEqual([])
    expect(readProbeFile().sid).toBe("ses_probe_3")
  })

  test("bounds pendingDelete at the cap across repeated failed deletes", async () => {
    plugin._resetAutoRotateForTests({
      timing: { ...harness.FAST_RESET, maxStreak: 1_000 },
      rotate: harness.defaultRotate,
    })
    rotateOnceThenStop()
    h.probeRemoveFailures = 10_000
    h.probePromptOutcomes = Array.from({ length: plugin.PROBE_PENDING_DELETE_MAX + 2 }, () => "limit" as const)

    for (let cycle = 0; cycle < plugin.PROBE_PENDING_DELETE_MAX + 2; cycle++) {
      await triggerLegacyRotation()
      const persisted = readProbeFile()
      expect(persisted.pendingDelete?.length ?? 0).toBeLessThanOrEqual(plugin.PROBE_PENDING_DELETE_MAX)
    }

    const persisted = readProbeFile()
    expect(h.probeCreated).toHaveLength(plugin.PROBE_PENDING_DELETE_MAX + 2)
    expect(h.probeRemoved).toEqual([])
    expect(persisted.pendingDelete).toHaveLength(plugin.PROBE_PENDING_DELETE_MAX)
    expect(persisted.pendingDelete).not.toContain("ses_probe_1")
    expect(persisted.pendingDelete).toContain(`ses_probe_${plugin.PROBE_PENDING_DELETE_MAX + 2}`)
    expect(persisted.sid).toBeUndefined()
  })

  test("loads legacy probe files without pendingDelete and sanitizes stored garbage", () => {
    fs.mkdirSync(state.egressDataDir(), { recursive: true })
    fs.writeFileSync(
      probePath(),
      JSON.stringify({
        sid: "ses_probe_old",
        model: "opencode/model",
        day: "2026-01-01",
        count: 2,
        recent: ["ses_probe_old"],
      }),
    )
    const legacy = plugin._probeStoreForTests.load()
    expect(legacy.pendingDelete).toEqual([])
    expect(legacy.sid).toBe("ses_probe_old")
    expect(legacy.count).toBe(2)

    const many = Array.from({ length: 20 }, (_, index) => `ses_probe_${index + 1}`)
    const sanitized = plugin._probeStoreForTests.sanitize({
      count: 1,
      recent: ["ses_probe_1"],
      pendingDelete: ["", "   ", 7, null, "ses_probe_1", "ses_probe_1", ...many],
    })
    expect(sanitized.pendingDelete).toHaveLength(plugin.PROBE_PENDING_DELETE_MAX)
    expect(sanitized.pendingDelete).toEqual(
      Array.from({ length: plugin.PROBE_PENDING_DELETE_MAX }, (_, index) => `ses_probe_${index + 1}`),
    )
    expect(plugin._probeStoreForTests.sanitize(null).pendingDelete).toEqual([])
    expect(plugin._probeStoreForTests.sanitize({ pendingDelete: "ses_probe_1" }).pendingDelete).toEqual([])
  })

  test("round-trips pendingDelete through save and load", () => {
    const store = plugin._probeStoreForTests.sanitize({
      sid: "ses_probe_current",
      model: "opencode/model",
      day: "2026-01-02",
      count: 3,
      recent: ["ses_probe_current"],
      pendingDelete: ["ses_probe_orphan_1", "ses_probe_orphan_2", "ses_probe_orphan_1"],
    })
    plugin._probeStoreForTests.save(store)

    const persisted = readProbeFile()
    expect(persisted.pendingDelete).toEqual(["ses_probe_orphan_1", "ses_probe_orphan_2"])
    const reloaded = plugin._probeStoreForTests.reload()
    expect(reloaded.pendingDelete).toEqual(["ses_probe_orphan_1", "ses_probe_orphan_2"])
    expect(reloaded).toMatchObject({
      sid: "ses_probe_current",
      model: "opencode/model",
      day: "2026-01-02",
      count: 3,
      recent: ["ses_probe_current"],
    })
  })

  test("reset clears the persisted queue while a generation change suppresses old queue writes", async () => {
    plugin._probeStoreForTests.save({
      count: 1,
      recent: [],
      pendingDelete: ["ses_probe_reset"],
    })
    expect(readProbeFile().pendingDelete).toEqual(["ses_probe_reset"])
    plugin.resetAutoRotateState()
    expect(fs.existsSync(probePath())).toBe(false)
    expect(plugin._probeStoreForTests.load().pendingDelete).toEqual([])

    plugin._probeStoreForTests.save({
      count: 1,
      recent: [],
      pendingDelete: ["ses_probe_reset_2"],
    })
    plugin._resetAutoRotateForTests({ timing: harness.FAST_RESET, rotate: harness.defaultRotate })
    expect(fs.existsSync(probePath())).toBe(false)
    expect(plugin._probeStoreForTests.load().pendingDelete).toEqual([])

    plugin._resetAutoRotateForTests({ timing: harness.FAST_RESET, rotate: harness.defaultRotate })
    rotateOnceThenStop()
    h.probePromptOutcomes = ["limit"]
    h.probeRemoveFailures = 10
    h.probeRemoveHook = () => {
      h.probeRemoveHook = undefined
      plugin.resetAutoRotateState()
    }
    const { warnings } = await withCapturedWarnings(async () => {
      await triggerLegacyRotation()
    })

    expect(h.probeRemoveFailed).toBe(1)
    expect(h.probeRemoved).toEqual([])
    expect(warnings.join("\n")).not.toContain("queued for cleanup")
    expect(fs.existsSync(probePath())).toBe(false)
    expect(plugin._probeStoreForTests.load().pendingDelete).toEqual([])
  })
})
