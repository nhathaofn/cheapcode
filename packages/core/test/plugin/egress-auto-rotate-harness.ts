import { Effect } from "effect"
import type { RotationOutcome } from "../../src/egress-service.js"
import * as plugin from "../../src/plugin/egress-auto-rotate.js"
import { Session } from "../../src/session.js"
import * as history from "@opencode/util/egress-history"
import * as state from "@opencode/util/egress-state"

export type ProbeOutcome = "ok" | "limit" | "unknown" | "empty" | "retry" | "fail" | "rate-limit"

type Handler = (event: unknown) => Effect.Effect<void, unknown, never>

export type RotateInput = {
  readonly call: number
  readonly ipBefore: string | null
}

export const FAST_RESET = {
  autoWaveCooldownMs: 0,
  autoSettleWaitMs: 0,
  autoSettlePollMs: 1,
  autoWindowMs: 600_000,
  autoMaxWavesPerWindow: 120,
  autoRotateMaxAttempts: 5,
  autoRotateRetryDelayMs: 0,
  probePollMs: 1,
  probeMaxPolls: 5,
  probeRetryDelayMs: 0,
  probeDeleteRetryMs: 1,
  probeDeleteAttempts: 3,
  probeDoneMs: 300_000,
  probeMaxMessages: 40,
  autoParticipantCap: 32,
  autoParentMaxDepth: 16,
  autoTurnLatchMs: 600_000,
  // Legacy controller timing: keep rotations instant and probes bounded.
  rotationSpacingMs: 0,
  minRetryMs: 0,
  turnWaitChunkMs: 1,
  lockedRetryMs: 0,
  maxStreak: 10,
  streakPauseMs: 0,
  streakResetMs: 600_000,
  retryWaitMs: 0,
  retryWaitChunkMs: 1,
  rotationBudget: 5,
  attemptPauseMs: 0,
  readinessWaitMs: 200,
  readinessPollMs: 1,
  shortResetWaitMs: 150_000,
  shortResetMarginMs: 0,
  pendingMaxAgeMs: 30_000,
  waiterWaitMs: 5_000,
} as const

export const h = {
  handlers: new Map<string, Handler>(),
  sessions: new Map<string, { parentID?: string }>(),
  activeSessions: new Set<string>(),
  promptCalls: [] as Array<{ sessionID: string; text: string }>,
  promptFailures: new Set<string>(),
  promptHook: undefined as ((sessionID: string, text: string) => Promise<void> | undefined) | undefined,
  probeCreated: [] as string[],
  probeRemoved: [] as string[],
  probeRemoveFailures: 0,
  probeRemoveFailed: 0,
  probeRemoveHook: undefined as ((sessionID: string) => void) | undefined,
  probeRemoveFailWhen: undefined as ((sessionID: string) => boolean) | undefined,
  probeMessages: new Map<string, Array<Record<string, unknown>>>(),
  probePromptOutcomes: [] as ProbeOutcome[],
  probeLimitRetryAfterMs: 0,
  probeSeq: 0,
  probeMessageSeq: 0,
  rotateCalls: 0,
  rotateIps: [] as string[],
  rotateTimes: [] as number[],
  rotateHandler: undefined as ((input: RotateInput) => Promise<RotationOutcome> | RotationOutcome) | undefined,
}

function nextMessageId(): string {
  return `msg_probe_${++h.probeMessageSeq}`
}

function probeTurnMessage(outcome: ProbeOutcome): Record<string, unknown> | undefined {
  if (outcome === "ok") {
    return {
      id: nextMessageId(),
      type: "assistant",
      content: [{ type: "text", text: "pong" }],
      time: { created: Date.now() },
    }
  }
  if (outcome === "limit") {
    return {
      id: nextMessageId(),
      type: "assistant",
      error: {
        type: "provider.free-limit",
        ...(h.probeLimitRetryAfterMs > 0 ? { retryAfterMs: h.probeLimitRetryAfterMs } : {}),
      },
      time: { created: Date.now() },
    }
  }
  if (outcome === "unknown") {
    return {
      id: nextMessageId(),
      type: "assistant",
      error: { type: "provider.auth", message: "another error" },
      time: { created: Date.now() },
    }
  }
  return undefined
}

const fakeContext = {
  session: {
    hook: (name: string, fn: Handler) => {
      h.handlers.set(name, fn)
      return Effect.void
    },
    get: (input: { sessionID: unknown }) =>
      Effect.suspend(() => {
        const sessionID = String(input.sessionID)
        const info = h.sessions.get(sessionID)
        if (!info) return Effect.fail(new Error(`session not found: ${sessionID}`))
        return Effect.succeed({ id: sessionID, ...(info.parentID ? { parentID: info.parentID } : {}) })
      }),
    create: (_input: unknown) =>
      Effect.sync(() => {
        const id = `ses_probe_${++h.probeSeq}`
        h.probeMessages.set(id, [])
        h.probeCreated.push(id)
        return { id }
      }),
    prompt: (input: { sessionID: unknown; text: string }) =>
      Effect.suspend(() => {
        const sessionID = String(input.sessionID)
        if (h.probeMessages.has(sessionID) || sessionID.startsWith("ses_probe")) {
          const outcome = h.probePromptOutcomes.shift() ?? "ok"
          if (outcome === "retry") return Effect.fail(new Error("socket hang up: ECONNRESET"))
          if (outcome === "fail") return Effect.fail(new Error("invalid key"))
          if (outcome === "rate-limit") {
            return Effect.fail(
              Object.assign(new Error("RATE LIMIT exceeded"), { type: "provider.rate-limit" }),
            )
          }
          const message = probeTurnMessage(outcome)
          if (message) {
            const list = h.probeMessages.get(sessionID) ?? []
            list.push(message)
            h.probeMessages.set(sessionID, list)
          }
          return Effect.succeed({})
        }
        h.promptCalls.push({ sessionID, text: input.text })
        const gate = h.promptHook?.(sessionID, input.text)
        if (gate) return Effect.promise(() => gate).pipe(Effect.as({}))
        if (h.promptFailures.has(sessionID)) return Effect.fail(new Error(`prompt refused: ${sessionID}`))
        return Effect.succeed({})
      }),
    context: (input: { sessionID: unknown }) =>
      Effect.sync(() => [...(h.probeMessages.get(String(input.sessionID)) ?? [])]),
    update: (_input: unknown) => Effect.succeed(undefined),
    remove: (input: { sessionID: unknown }) =>
      Effect.suspend(() => {
        const sessionID = String(input.sessionID)
        h.probeRemoveHook?.(sessionID)
        const forced = h.probeRemoveFailWhen?.(sessionID) === true
        if (forced || h.probeRemoveFailures > 0) {
          if (!forced) h.probeRemoveFailures -= 1
          h.probeRemoveFailed += 1
          return Effect.fail(new Error(`probe session remove failed: ${sessionID}`))
        }
        h.probeRemoved.push(sessionID)
        h.probeMessages.delete(sessionID)
        return Effect.succeed(undefined)
      }),
  },
}

export function resetHarness(): void {
  h.handlers.clear()
  h.sessions.clear()
  h.activeSessions = new Set()
  h.promptCalls.length = 0
  h.promptFailures.clear()
  h.promptHook = undefined
  h.probeCreated.length = 0
  h.probeRemoved.length = 0
  h.probeRemoveFailures = 0
  h.probeRemoveFailed = 0
  h.probeRemoveHook = undefined
  h.probeRemoveFailWhen = undefined
  h.probeMessages.clear()
  h.probePromptOutcomes.length = 0
  h.probeLimitRetryAfterMs = 0
  h.probeSeq = 0
  h.probeMessageSeq = 0
  h.rotateCalls = 0
  h.rotateIps.length = 0
  h.rotateTimes.length = 0
  h.rotateHandler = undefined
}

export function rotatedTo(ipBefore: string | null, ip: string): RotationOutcome {
  state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp: ip })
  return {
    status: "rotated",
    mode: "warp",
    ip_before: ipBefore,
    ip_after: ip,
    steps: ["register fresh wgcf identity"],
  }
}

export async function defaultRotate(): Promise<RotationOutcome> {
  h.rotateCalls += 1
  h.rotateTimes.push(Date.now())
  const ipBefore = state.getEgressSnapshot().exitIp ?? null
  if (h.rotateHandler) return await h.rotateHandler({ call: h.rotateCalls, ipBefore })
  const ip = h.rotateIps.shift() ?? `203.0.113.${8 + h.rotateCalls}`
  return rotatedTo(ipBefore, ip)
}

export async function registerPlugin(): Promise<void> {
  await Effect.runPromise(
    Effect.scoped(plugin.Plugin.effect(fakeContext as never)).pipe(
      Effect.provideService(Session.Service, {
        active: Effect.sync(() => new Set(h.activeSessions)),
      } as never),
    ),
  )
}

export function responseEvent(
  url: string,
  status: number,
  body: string,
  sessionID = "ses_chat",
  modelId = "deepseek-v4.1-flash-free",
) {
  return {
    sessionID,
    agent: "build",
    model: { id: modelId, providerID: "opencode" },
    kind: "chat",
    request: new Request(url, { method: "POST" }),
    response: new Response(body, { status }),
  }
}

export function retryEvent(sessionID = "ses_chat", decision: Record<string, unknown> = { retry: false }) {
  return {
    sessionID,
    agent: "build",
    model: { id: "deepseek-v4.1-flash-free", providerID: "opencode" },
    error: { type: "provider.free-limit", message: "free limit" },
    attempt: 1,
    decision,
  }
}

export async function runResponseEvent(event: Record<string, unknown>): Promise<void> {
  const handler = h.handlers.get("http.response")
  if (!handler) throw new Error("http.response hook was not registered")
  await Effect.runPromise(handler(event) as Effect.Effect<void, unknown, never>)
}

export async function runResponse(url: string, status: number, body: string, sessionID = "ses_chat") {
  await runResponseEvent(responseEvent(url, status, body, sessionID))
}

export async function runRetryEvent(event: Record<string, unknown>): Promise<void> {
  const handler = h.handlers.get("retry")
  if (!handler) throw new Error("retry hook was not registered")
  await Effect.runPromise(handler(event) as Effect.Effect<void, unknown, never>)
}

export async function runPromptEvent(event: Record<string, unknown>): Promise<void> {
  const handler = h.handlers.get("prompt")
  if (!handler) throw new Error("prompt hook was not registered")
  await Effect.runPromise(handler(event) as Effect.Effect<void, unknown, never>)
}

export async function runIdleEvent(event: Record<string, unknown>): Promise<void> {
  const handler = h.handlers.get("experimental.idle")
  if (!handler) throw new Error("experimental.idle hook was not registered")
  await Effect.runPromise(handler(event) as Effect.Effect<void, unknown, never>)
}

export function warpReady(exitIp = "203.0.113.5"): void {
  process.env.OPENCODE_EGRESS = "warp"
  process.env.OPENCODE_EGRESS_WARP_PROTOCOL = "wireguard"
  state.setEgressSnapshot({ mode: "warp", phase: "ready", exitIp })
}

export function directOff(): void {
  process.env.OPENCODE_EGRESS = "direct"
  state.setEgressSnapshot({ mode: "direct", phase: "off" })
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitFor(check: () => boolean, label = "condition", timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await sleep(5)
  }
  if (check()) return
  throw new Error(`timed out waiting for ${label}`)
}

export function resetRuntimeState(): void {
  history.resetEgressHistory()
  state.resetEgressSnapshot()
  plugin._resetAutoRotateForTests({ timing: FAST_RESET, rotate: defaultRotate })
}
