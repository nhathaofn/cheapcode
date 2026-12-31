export * as EgressAutoRotatePlugin from "./egress-auto-rotate.js"

import { define, type Context as PluginContext } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import type { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import * as EgressSettings from "@opencode/util/egress-settings"
import { decideRoute } from "@opencode/util/egress-router"
import { isBurnedIp } from "@opencode/util/egress-history"
import { canonicalEgressIdentity } from "@opencode/util/egress-identity"
import {
  boundRequestEgress,
  getEgressSnapshot,
  egressDataDir,
  writeDiag,
  type EgressMode,
  type EgressSnapshot,
} from "@opencode/util/egress-state"
import { Cause, Effect, Exit } from "effect"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { burnEgressIp, rotateEgress, type RotationOutcome } from "../egress-service.js"
import { Session } from "../session.js"

// OpenCode auto-rotate on opencode.ai free-pool refusal.
//
// On a 429 or 403 from opencode.ai whose body carries `FreeUsageLimitError`,
// this plugin marks the current exit IP as burned and rotates the configured
// egress so the next request leaves on a fresh address: a new WARP
// registration/tunnel, or a new Tor circuit when the user selected Tor.
//
// Other quota errors (BudgetLimitError, GoUsageLimitError, generic usage-limit
// text) are not free-pool refusals and do not rotate: another IP does not
// change an account's budget or Go allowance.
//
// After a rotation, a fresh archived OpenCode chat (same model/agent/tools as
// the stopped chat) tests the new address; each rotation replaces the previous
// probe chat instead of reusing one across addresses. The verdict comes from
// the stored assistant message:
//   - answer content or output tokens -> the address works;
//   - `provider.free-limit` from a fresh probe chat -> the address is spent
//     (the chat is removed, a short reset is waited for and retested, and a
//     spent address is burned);
//   - `provider.free-limit` from a probe chat that was already used -> the
//     limit may belong to the chat, not the address: the chat is dropped, the
//     result is unknown, and the same address is tested again with a fresh
//     chat before it can be burned;
//   - any other error or no answer in time -> unknown: stop rotating and let
//     the waiting chat resume directly, like sending "continue" anyway.
// A spent address that resets within 150 seconds is waited for and re-tested
// instead of burning another rotation immediately.
//
// Rotation failures are retried while chats wait, a few times at most;
// rotations are spaced, consecutive spent/transport failures are capped, and a
// long streak pauses for a few minutes before trying again. WARP failures
// pause/back off with their own status; there is no automatic fallback to Tor.
//
// When `resumeAfterRotation` is on (the default), the session retry hook waits
// for that rotation and asks the runner to retry only when the probe answered
// (or could not tell). Rotation failures (including the shared hourly cap)
// leave the original free-limit error in place.
//
// It deliberately does not touch session ids, project ids, client labels, or
// User-Agent values: opencode.ai's free gateway rejects non-official request
// shapes with a synthetic `FreeUsageLimitError`. Shape-valid identity rotation
// is a separate opt-in plugin (`egressIdentity`).
//
// Toggles (persisted in <data>/egress/settings.json, environment wins):
//   autoRotate=false  disable (default ON).
//   egress=warp|tor  choose app-scoped Cloudflare WARP (all OpenCode traffic
//     except loopback/private/LAN/NO_PROXY hosts) or Tor (only opencode.ai
//     traffic). Default is direct.
//   resumeAfterRotation=false  rotate but let the refused request fail.
//   OPENCODE_EGRESS_AUTO_ROTATE=0 / OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR=<n>
//     environment overrides. Hitting the hourly cap lets the 429 pass through.

export const PROBE_MODEL = "opencode/deepseek-v4.1-flash-free"
export const PROBE_TITLE = "IP probe"
export const PROBE_PROMPT = "Reply with exactly the word: pong"
export const PROBE_ID_PREFIX = "ses_probe"
export const PROBE_DONE_MS = 5 * 60_000
export const PROBE_MAX_MESSAGES = 40
export const SHORT_RESET_WAIT_MS = 150_000
export const SHORT_RESET_MARGIN_MS = 5_000
export const PENDING_MAX_AGE_MS = 30 * 60_000
export const READINESS_WAIT_MS = 15_000
export const READINESS_POLL_MS = 250

export const ROTATION_BUDGET = 15
export const LIMIT_RETRIES = 3
export const LIMIT_RETRY_MS = 180_000
export const ROTATION_SPACING_MS = 3_000
export const LOCKED_RETRY_MS = 2_000
export const MAX_ROTATION_STREAK = 10
export const STREAK_PAUSE_MS = 180_000
export const STREAK_RESET_MS = 180_000
export const RESUME_DELAY_MS = 250

export const AUTO_WAVE_COOLDOWN_MS = 5_000
export const AUTO_WINDOW_MS = 10 * 60_000
// Deliberately conservative: each wave can rotate and probe
// up to five times, so 30 waves per 10 minutes bounds quota spend and keeps the
// burned-address list from cycling through too many /64s.
export const AUTO_MAX_WAVES_PER_WINDOW = 30
export const AUTO_ROTATE_MAX_ATTEMPTS = 5
export const AUTO_ROTATE_RETRY_DELAY_MS = 1_000
export const AUTO_SETTLE_WAIT_MS = 5_000
export const AUTO_SETTLE_POLL_MS = 100
export const AUTO_PARTICIPANT_CAP = 32
export const AUTO_PARENT_MAX_DEPTH = 16
export const AUTO_PROMPT_TEXT = "continue"
export const AUTO_TURN_LATCH_MS = 10 * 60_000

export type ProbeState = "ok" | "limit" | "retry" | "unknown" | "failed" | "stopped"

export type AutoRotateOutcome = RotationOutcome & {
  readonly probe?: ProbeState
  readonly tries?: number
}

export type RotationDecision =
  | { readonly run: true }
  | { readonly run: false; readonly retryMs?: number; readonly pause?: boolean }

export type ProbeError = {
  readonly type?: unknown
  readonly message?: unknown
}

export type AutoRotateTiming = {
  readonly lockedRetryMs: number
  readonly rotationSpacingMs: number
  readonly minRetryMs: number
  readonly turnWaitChunkMs: number
  readonly maxStreak: number
  readonly streakPauseMs: number
  readonly streakResetMs: number
  readonly retryWaitMs: number
  readonly retryWaitChunkMs: number
  readonly rotationBudget: number
  readonly attemptPauseMs: number
  readonly probePollMs: number
  readonly probeMaxPolls: number
  readonly probeRetryDelayMs: number
  readonly probeSettleMs: number
  readonly probeDeleteRetryMs: number
  readonly probeDeleteAttempts: number
  readonly probeDoneMs: number
  readonly probeMaxMessages: number
  readonly readinessWaitMs: number
  readonly readinessPollMs: number
  readonly shortResetWaitMs: number
  readonly shortResetMarginMs: number
  readonly pendingMaxAgeMs: number
  readonly waiterWaitMs: number
  readonly autoWaveCooldownMs: number
  readonly autoWindowMs: number
  readonly autoMaxWavesPerWindow: number
  readonly autoRotateMaxAttempts: number
  readonly autoRotateRetryDelayMs: number
  readonly autoSettleWaitMs: number
  readonly autoSettlePollMs: number
  readonly autoParticipantCap: number
  readonly autoParentMaxDepth: number
  readonly autoTurnLatchMs: number
}

const DEFAULT_TIMING: AutoRotateTiming = {
  lockedRetryMs: LOCKED_RETRY_MS,
  rotationSpacingMs: ROTATION_SPACING_MS,
  minRetryMs: 100,
  turnWaitChunkMs: 250,
  maxStreak: MAX_ROTATION_STREAK,
  streakPauseMs: STREAK_PAUSE_MS,
  streakResetMs: STREAK_RESET_MS,
  retryWaitMs: LIMIT_RETRY_MS,
  retryWaitChunkMs: 500,
  rotationBudget: ROTATION_BUDGET,
  attemptPauseMs: 1_000,
  probePollMs: 500,
  probeMaxPolls: 90,
  probeRetryDelayMs: 700,
  probeSettleMs: 800,
  probeDeleteRetryMs: 300,
  probeDeleteAttempts: 3,
  probeDoneMs: PROBE_DONE_MS,
  probeMaxMessages: PROBE_MAX_MESSAGES,
  readinessWaitMs: READINESS_WAIT_MS,
  readinessPollMs: READINESS_POLL_MS,
  shortResetWaitMs: SHORT_RESET_WAIT_MS,
  shortResetMarginMs: SHORT_RESET_MARGIN_MS,
  pendingMaxAgeMs: PENDING_MAX_AGE_MS,
  // One rotation round can outlast a single retry wait (short-reset sleep,
  // probe polls, then the 3-minute retry waits), so keep the hook bound aligned
  // with the pending-waiter lifetime instead of cutting the round off.
  waiterWaitMs: PENDING_MAX_AGE_MS,
  autoWaveCooldownMs: AUTO_WAVE_COOLDOWN_MS,
  autoWindowMs: AUTO_WINDOW_MS,
  autoMaxWavesPerWindow: AUTO_MAX_WAVES_PER_WINDOW,
  autoRotateMaxAttempts: AUTO_ROTATE_MAX_ATTEMPTS,
  autoRotateRetryDelayMs: AUTO_ROTATE_RETRY_DELAY_MS,
  autoSettleWaitMs: AUTO_SETTLE_WAIT_MS,
  autoSettlePollMs: AUTO_SETTLE_POLL_MS,
  autoParticipantCap: AUTO_PARTICIPANT_CAP,
  autoParentMaxDepth: AUTO_PARENT_MAX_DEPTH,
  autoTurnLatchMs: AUTO_TURN_LATCH_MS,
}

let timing: AutoRotateTiming = { ...DEFAULT_TIMING }

type ProbeContext = Pick<PluginContext, "session">

type Waiter = {
  readonly sessionID: string
  readonly mode: Exclude<EgressMode, "direct">
  readonly createdAt: number
  readonly promise: Promise<AutoRotateOutcome | undefined>
  resolve: (outcome: AutoRotateOutcome | undefined) => void
  settled: boolean
}

type ReadyOutcome = {
  readonly outcome: AutoRotateOutcome
  readonly mode: Exclude<EgressMode, "direct">
  readonly at: number
}

type RoundResult = {
  readonly ok: boolean
  readonly outcome?: AutoRotateOutcome
  readonly probe?: ProbeState
  readonly tries: number
  readonly rateLimited?: boolean
  readonly paused?: boolean
  readonly pauseMs?: number
  readonly stopped?: boolean
}

type EffectResult<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly error: unknown }

type AutoResetTrigger = {
  readonly sessionID: string
  readonly url: string
  readonly at: number
  readonly model?: Model.Ref
  readonly agent?: Agent.ID
  readonly dispatch: EgressSnapshot
}

type AutoResetServices = {
  readonly active: Effect.Effect<ReadonlySet<Session.ID>>
}

type RotateRunOptions = {
  readonly isActive?: () => boolean
  readonly waveUrl?: string
  readonly waveDispatch?: EgressSnapshot
}

const state = {
  generation: 0,
  last: 0,
  streak: 0,
  retries: 0,
  rotationRequested: false,
  roundActive: false,
  retryWaiting: false,
  cooldownUntil: 0,
  cooldownMode: undefined as string | undefined,
  controller: undefined as Promise<void> | undefined,
  pending: new Map<string, Waiter>(),
  ready: new Map<string, ReadyOutcome>(),
  probing: new Set<string>(),
  probeDone: new Map<string, number>(),
  probeModel: undefined as Model.Ref | undefined,
  probeAgent: undefined as Agent.ID | undefined,
}

// Kept separate from the legacy waiter/controller state so a wave can clear
// the legacy controller without disturbing its own single-flight guard or
// generation counter.
const autoState = {
  generation: 0,
  running: false,
  pending: new Map<string, AutoResetTrigger>(),
  // Last time each session was sent "continue". A trigger that arrived before
  // that prompt is stale (the same failed request); a trigger after it is a
  // real repeat limit and schedules another pass.
  lastPromptAt: new Map<string, number>(),
  waveCooldownUntil: 0,
  waveWindow: [] as number[],
  // Per-session, per-model latch: repeated 429s for the same model before the
  // next prompt collapse into one trigger; another model is a separate event.
  turnLatch: new Map<string, Map<string, number>>(),
  settingsKey: undefined as string | undefined,
}

export const PROBE_PENDING_DELETE_MAX = 16

export type ProbeStore = {
  sid?: string
  model?: string
  day?: string
  count: number
  drop?: boolean
  recent: string[]
  pendingDelete: string[]
}

type ProbeResult = {
  readonly state: ProbeState
  readonly backAt?: number
  readonly note?: string
  readonly sessionID?: string
  /** The limit came from an already-used probe chat; retest the same address with a fresh chat. */
  readonly reprobeFresh?: boolean
  /** Whether the verdict came from a newly created probe chat (undefined when no chat was used). */
  readonly freshChat?: boolean
}

let probeStore: ProbeStore | undefined

type LimitPath = "fresh-live" | "cooldown" | "abandoned" | "rotate-queued"

function warnLog(message: string): void {
  console.warn(`[egress-auto-rotate] ${message}`)
}

function noteText(note: string | undefined): string {
  if (!note) return ""
  const compact = note
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
  return compact.slice(0, 160)
}

function logProbeResult(probe: ProbeResult): void {
  warnLog(
    `probeResult probe=${probe.state} sessionID=${probe.sessionID ?? ""} freshChat=${probe.freshChat === undefined ? "unknown" : probe.freshChat} reprobeFresh=${probe.reprobeFresh === true} backAt=${probe.backAt ?? 0} note=${JSON.stringify(noteText(probe.note))}`,
  )
}

function logQuotaRefusal(input: {
  readonly sessionID: string
  readonly dispatch: EgressSnapshot
  readonly dispatchIdentity: string | undefined
  readonly live: EgressSnapshot
  readonly roundActive: boolean
  readonly path: LimitPath
  readonly resumedImmediate: boolean
}): void {
  warnLog(
    `limit sessionID=${input.sessionID} dispatchMode=${input.dispatch.mode} dispatchIp=${input.dispatch.exitIp ?? ""} dispatchIdentity=${input.dispatchIdentity ?? ""} liveMode=${input.live.mode} liveIp=${input.live.exitIp ?? ""} livePhase=${input.live.phase} roundActive=${input.roundActive} path=${input.path} resumedImmediate=${input.resumedImmediate}`,
  )
}

const sleepers = new Set<() => void>()
const autoSleepers = new Set<() => void>()
let rotateOverride: (() => Promise<RotationOutcome>) | undefined
let controllerFailure: string | undefined

function cancellableSleep(ms: number): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(false)
  return new Promise((resolve) => {
    let finished = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (cancelled: boolean) => {
      if (finished) return
      finished = true
      if (timer !== undefined) clearTimeout(timer)
      sleepers.delete(cancel)
      resolve(cancelled)
    }
    const cancel = () => finish(true)
    timer = setTimeout(() => finish(false), ms)
    ;(timer as unknown as { unref?: () => void }).unref?.()
    sleepers.add(cancel)
  })
}

function autoSleep(ms: number): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(false)
  return new Promise((resolve) => {
    let finished = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (cancelled: boolean) => {
      if (finished) return
      finished = true
      if (timer !== undefined) clearTimeout(timer)
      autoSleepers.delete(cancel)
      resolve(cancelled)
    }
    const cancel = () => finish(true)
    timer = setTimeout(() => finish(false), ms)
    ;(timer as unknown as { unref?: () => void }).unref?.()
    autoSleepers.add(cancel)
  })
}

function cancelSleepers(): void {
  for (const cancel of [...sleepers]) cancel()
  sleepers.clear()
}

async function runSessionEffect<A>(effect: () => Effect.Effect<A, unknown>): Promise<EffectResult<A>> {
  try {
    const exit = await Effect.runPromiseExit(effect())
    if (Exit.isSuccess(exit)) return { ok: true, value: exit.value }
    return { ok: false, error: Cause.squash(exit.cause) }
  } catch (error) {
    return { ok: false, error }
  }
}

function probeStatePath(): string {
  return join(egressDataDir(), "ip-probe.json")
}

function sanitizePendingDelete(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const pending: string[] = []
  for (const item of raw) {
    if (pending.length >= PROBE_PENDING_DELETE_MAX) break
    if (typeof item !== "string") continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    pending.push(id)
  }
  return pending
}

function sanitizeProbeStore(raw: unknown): ProbeStore {
  if (!raw || typeof raw !== "object") return { count: 0, recent: [], pendingDelete: [] }
  const value = raw as Record<string, unknown>
  const recent = Array.isArray(value.recent)
    ? value.recent.filter((item): item is string => typeof item === "string" && item !== "").slice(0, 5)
    : []
  const count = typeof value.count === "number" && Number.isFinite(value.count) ? Math.max(0, Math.floor(value.count)) : 0
  return {
    ...(typeof value.sid === "string" && value.sid ? { sid: value.sid } : {}),
    ...(typeof value.model === "string" ? { model: value.model } : {}),
    ...(typeof value.day === "string" ? { day: value.day } : {}),
    count,
    ...(value.drop === true ? { drop: true } : {}),
    recent,
    pendingDelete: sanitizePendingDelete(value.pendingDelete),
  }
}

function loadProbeStore(): ProbeStore {
  if (probeStore) return probeStore
  try {
    probeStore = sanitizeProbeStore(JSON.parse(readFileSync(probeStatePath(), "utf8")))
  } catch {
    probeStore = { count: 0, recent: [], pendingDelete: [] }
  }
  return probeStore
}

function saveProbeStore(store: ProbeStore): void {
  const canonical = sanitizeProbeStore(store)
  probeStore = canonical
  try {
    const file = probeStatePath()
    mkdirSync(dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
    writeFileSync(temp, JSON.stringify(canonical, null, 2), { encoding: "utf8", mode: 0o600 })
    renameSync(temp, file)
  } catch {
    /* probe persistence is best effort */
  }
}

function resetProbeStore(): void {
  probeStore = undefined
  try {
    rmSync(probeStatePath(), { force: true })
  } catch {
    /* ignore */
  }
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

function modelKey(model: Model.Ref): string {
  return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`
}

function isProbeSessionID(sessionID: string): boolean {
  if (!sessionID) return false
  if (sessionID.startsWith(PROBE_ID_PREFIX)) return true
  if (state.probing.has(sessionID)) return true
  const store = loadProbeStore()
  if (store.sid === sessionID) return true
  if (store.recent.includes(sessionID)) return true
  const done = state.probeDone.get(sessionID)
  if (done === undefined) return false
  if (Date.now() - done < timing.probeDoneMs) return true
  state.probeDone.delete(sessionID)
  return false
}

function pruneProbeDone(current: number): void {
  for (const [id, at] of state.probeDone) {
    if (current - at >= timing.probeDoneMs) state.probeDone.delete(id)
  }
}

/** Whether a refused provider request should be retried once rotation proves a new address. */
export function resumeDecision(
  errorType: string,
  outcome: Pick<RotationOutcome, "status"> & { readonly probe?: ProbeState },
  settings: { readonly resumeAfterRotation: boolean; readonly egress: string },
): { retry: true; delay: number } | undefined {
  if (errorType !== "provider.free-limit") return undefined
  if (!settings.resumeAfterRotation) return undefined
  if (settings.egress === "direct") return undefined
  if (outcome.status === "failed") return undefined
  if (outcome.probe !== "ok" && outcome.probe !== "unknown") return undefined
  return { retry: true, delay: RESUME_DELAY_MS }
}

export type RotationMode = Exclude<EgressMode, "direct">

/**
 * Only rotate when the persisted selection and the live snapshot agree on a
 * usable tunnel. A Direct request (including one that routes Direct inside
 * WARP/Tor mode because of NO_PROXY or a loopback/private host) must never
 * start or rotate a tunnel. `allowRotating` lets a request piggyback on the
 * round that is already in flight.
 */
export function rotationMode(
  settings: Pick<EgressSettings.Resolved, "autoRotate" | "egress">,
  snapshot: Pick<EgressSnapshot, "mode" | "phase">,
  options: { readonly allowRotating?: boolean } = {},
): RotationMode | undefined {
  if (!settings.autoRotate) return undefined
  if (settings.egress === "direct") return undefined
  if (snapshot.mode !== settings.egress) return undefined
  if (snapshot.phase === "ready" || snapshot.phase === "active") return settings.egress
  if (options.allowRotating === true && snapshot.phase === "rotating") return settings.egress
  return undefined
}

/** Rotation turn decision: one rotation at a time, spaced, and paused after a long streak. */
export function decideRotation(
  current: {
    readonly now: number
    readonly last: number
    readonly streak: number
    readonly locked: boolean
    readonly pending: boolean
  },
  options: {
    readonly lockedRetryMs?: number
    readonly spacingMs?: number
    readonly maxStreak?: number
    readonly pauseMs?: number
  } = {},
): RotationDecision {
  const lockedRetryMs = options.lockedRetryMs ?? LOCKED_RETRY_MS
  const spacingMs = options.spacingMs ?? ROTATION_SPACING_MS
  const maxStreak = options.maxStreak ?? MAX_ROTATION_STREAK
  const pauseMs = options.pauseMs ?? STREAK_PAUSE_MS
  if (current.locked) {
    return { run: false, ...(current.pending ? { retryMs: lockedRetryMs } : {}) }
  }
  const since = current.now - current.last
  if (since < spacingMs) {
    return { run: false, ...(current.pending ? { retryMs: spacingMs - since } : {}) }
  }
  if (current.streak >= maxStreak) {
    return { run: false, pause: true, ...(current.pending ? { retryMs: pauseMs } : {}) }
  }
  return { run: true }
}

/** Retry a failed rotation only while chats wait, unless it was superseded or stopped, and only a few times. */
export function shouldRetryRotation(
  result: { readonly superseded?: boolean; readonly stopped?: boolean } | undefined | null,
  waiting: boolean,
  retries: number,
): boolean {
  return waiting && result?.superseded !== true && result?.stopped !== true && retries < LIMIT_RETRIES
}

/** "limit" answers in a row before a route is spent: Auto moves on after two, a hand-picked route tries longer. */
export function limitStreakMax(autoRoute: boolean): number {
  return autoRoute ? 2 : 5
}

export function routeIsSpent(fails: number, limitStreak: number, autoRoute: boolean): boolean {
  return autoRoute && (fails >= 2 || limitStreak >= limitStreakMax(autoRoute))
}

export function classifyProbeError(error: ProbeError): "limit" | "retry" | "failed" {
  const type = typeof error?.type === "string" ? error.type : ""
  const message = typeof error?.message === "string" ? error.message.toLowerCase() : ""
  if (type.includes("free-limit") || message.includes("free usage limit")) return "limit"
  if (
    type.includes("transport") ||
    message.includes("econnreset") ||
    message.includes("econnrefused") ||
    message.includes("network error") ||
    type.includes("rate-limit") ||
    message.includes("rate limit") ||
    message.includes("too many requests")
  )
    return "retry"
  return "failed"
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error)
    return String((error as { readonly message?: unknown }).message ?? "")
  return String(error)
}

function probeErrorRetryAfter(error: unknown): number {
  if (!error || typeof error !== "object") return 0
  const value = error as { readonly retryAfterMs?: unknown; readonly error?: unknown }
  if (typeof value.retryAfterMs === "number" && Number.isFinite(value.retryAfterMs) && value.retryAfterMs > 0)
    return value.retryAfterMs
  if (value.error && typeof value.error === "object") {
    const nested = (value.error as { readonly retryAfterMs?: unknown }).retryAfterMs
    if (typeof nested === "number" && Number.isFinite(nested) && nested > 0) return nested
  }
  return 0
}

function epochMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (value && typeof value === "object") {
    const object = value as { readonly epochMilliseconds?: unknown; readonly epochMillis?: unknown }
    if (typeof object.epochMilliseconds === "number" && Number.isFinite(object.epochMilliseconds))
      return object.epochMilliseconds
    if (typeof object.epochMillis === "number" && Number.isFinite(object.epochMillis)) return object.epochMillis
  }
  return undefined
}

function probeMessages(messages: unknown): ReadonlyArray<Record<string, unknown>> {
  if (!Array.isArray(messages)) return []
  return messages.filter(
    (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
  )
}

type ProbeBaseline = {
  readonly count: number
  readonly ids: ReadonlySet<string>
}

function probeBaseline(messages: ReadonlyArray<Record<string, unknown>>): ProbeBaseline {
  const ids = new Set<string>()
  for (const message of messages) {
    if (typeof message.id === "string" && message.id) ids.add(message.id)
  }
  return { count: messages.length, ids }
}

function isNewProbeMessage(message: Record<string, unknown>, index: number, baseline: ProbeBaseline): boolean {
  if (baseline.ids.size > 0 && typeof message.id === "string") return !baseline.ids.has(message.id)
  return index >= baseline.count
}

function hasProbeContent(message: Record<string, unknown>): boolean {
  const content = message.content
  if (Array.isArray(content) && content.length > 0) return true
  if (typeof content === "string" && content.trim() !== "") return true
  const tokens = message.tokens
  if (tokens && typeof tokens === "object") {
    const output = (tokens as Record<string, unknown>).output
    if (typeof output === "number" && output > 0) return true
  }
  return false
}

function probeVerdict(
  messages: ReadonlyArray<Record<string, unknown>>,
  baseline: ProbeBaseline,
  sessionID: string,
): ProbeResult | undefined {
  let sawIdle = false
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    if (!isNewProbeMessage(message, index, baseline)) continue
    if (message.type === "idle") {
      sawIdle = true
      continue
    }
    if (message.type !== "assistant") continue
    const error = message.error
    if (error && typeof error === "object") {
      const value = error as Record<string, unknown>
      if (value.type === "provider.free-limit") {
        const retry =
          typeof value.retryAfterMs === "number" && value.retryAfterMs > 0
            ? value.retryAfterMs
            : typeof message.retryAfterMs === "number" && message.retryAfterMs > 0
              ? message.retryAfterMs
              : 0
        const time =
          message.time && typeof message.time === "object"
            ? (message.time as Record<string, unknown>).created
            : undefined
        const created = epochMs(time) ?? Date.now()
        return { state: "limit", backAt: retry > 0 ? created + retry : 0, sessionID }
      }
      const type = typeof value.type === "string" ? value.type : ""
      const text = typeof value.message === "string" ? value.message : ""
      return {
        state: "unknown",
        note: `${type}${type && text ? ": " : ""}${text}`.slice(0, 160) || "another error",
        sessionID,
      }
    }
    if (hasProbeContent(message)) return { state: "ok", sessionID }
  }
  if (sawIdle) return { state: "unknown", note: "probe turn ended without an answer", sessionID }
  return undefined
}

function isNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  const value = error as { readonly _tag?: unknown; readonly name?: unknown; readonly message?: unknown }
  if (value._tag === "NotFoundError" || value.name === "NotFoundError") return true
  return typeof value.message === "string" && /(?:not found|404)/i.test(value.message)
}

async function deleteProbeSession(
  ctx: ProbeContext,
  sessionID: string,
  gen: number,
): Promise<"removed" | "queued" | "stopped"> {
  for (let attempt = 0; attempt < timing.probeDeleteAttempts; attempt++) {
    if (attempt > 0) {
      const cancelled = await cancellableSleep(timing.probeDeleteRetryMs)
      if (cancelled || gen !== state.generation) return "stopped"
    }
    if (gen !== state.generation) return "stopped"
    const removed = await runSessionEffect(() => ctx.session.remove({ sessionID: Session.ID.make(sessionID) }))
    if (removed.ok || isNotFound(removed.error)) {
      if (gen === state.generation) {
        const store = loadProbeStore()
        if (store.pendingDelete.includes(sessionID)) {
          saveProbeStore({ ...store, pendingDelete: store.pendingDelete.filter((id) => id !== sessionID) })
        }
      }
      return "removed"
    }
  }
  if (gen !== state.generation) return "stopped"
  const store = loadProbeStore()
  const pendingDelete = store.pendingDelete.includes(sessionID)
    ? store.pendingDelete
    : [...store.pendingDelete, sessionID].slice(-PROBE_PENDING_DELETE_MAX)
  if (pendingDelete !== store.pendingDelete) saveProbeStore({ ...store, pendingDelete })
  warnLog(`probe session ${sessionID} was not deleted; queued for cleanup (pending=${pendingDelete.length})`)
  return "queued"
}

async function flushPendingProbeDeletes(ctx: ProbeContext, gen: number, skipID?: string): Promise<void> {
  if (gen !== state.generation) return
  const pending = loadProbeStore().pendingDelete.filter((id) => id !== skipID)
  if (pending.length === 0) return
  const removedIDs: string[] = []
  for (const sessionID of pending) {
    if (gen !== state.generation) return
    const removed = await runSessionEffect(() => ctx.session.remove({ sessionID: Session.ID.make(sessionID) }))
    if (gen !== state.generation) return
    if (removed.ok || isNotFound(removed.error)) removedIDs.push(sessionID)
  }
  if (removedIDs.length === 0 || gen !== state.generation) return
  const removed = new Set(removedIDs)
  const store = loadProbeStore()
  const pendingDelete = store.pendingDelete.filter((id) => !removed.has(id))
  if (pendingDelete.length !== store.pendingDelete.length) {
    saveProbeStore({ ...store, pendingDelete })
  }
}

async function discardProbeSession(ctx: ProbeContext, sessionID: string, gen: number): Promise<boolean> {
  await deleteProbeSession(ctx, sessionID, gen)
  if (gen !== state.generation) return false
  const store = loadProbeStore()
  if (store.sid === sessionID) {
    const next = { ...store }
    delete next.sid
    saveProbeStore(next)
  }
  await flushPendingProbeDeletes(ctx, gen, sessionID)
  return gen === state.generation
}

function requestFreshProbeSession(): void {
  const store = loadProbeStore()
  if (store.drop) return
  saveProbeStore({ ...store, drop: true })
}

async function pollProbeAnswer(
  ctx: ProbeContext,
  sessionID: string,
  baseline: ProbeBaseline,
  gen: number,
): Promise<ProbeResult> {
  let sawContext = false
  let lastError: unknown
  for (let poll = 0; poll < timing.probeMaxPolls; poll++) {
    const cancelled = await cancellableSleep(timing.probePollMs)
    if (cancelled || gen !== state.generation) return { state: "stopped" }
    const result = await runSessionEffect(() => ctx.session.context({ sessionID: Session.ID.make(sessionID) }))
    if (!result.ok) {
      if (isNotFound(result.error)) return { state: "failed", note: "probe session not found", sessionID }
      lastError = result.error
      continue
    }
    sawContext = true
    const verdict = probeVerdict(probeMessages(result.value), baseline, sessionID)
    if (verdict) return verdict
  }
  if (!sawContext && lastError !== undefined) {
    const classified = classifyProbeError({
      type: (lastError as { readonly type?: unknown } | undefined)?.type,
      message: errorText(lastError),
    })
    if (classified === "retry") return { state: "retry", note: errorText(lastError), sessionID }
  }
  return { state: "unknown", note: "no answer in time", sessionID }
}

async function probeOnce(ctx: ProbeContext, model: Model.Ref, gen: number): Promise<ProbeResult> {
  if (gen !== state.generation) return { state: "stopped" }
  await flushPendingProbeDeletes(ctx, gen)
  if (gen !== state.generation) return { state: "stopped" }
  const now = Date.now()
  const day = utcDay(now)
  const key = modelKey(model)
  const store = loadProbeStore()
  let sessionID = store.sid
  let baseline: ProbeBaseline = { count: 0, ids: new Set() }
  let used = false
  const reusable =
    Boolean(sessionID) &&
    store.model === key &&
    store.day === day &&
    store.count < timing.probeMaxMessages &&
    !store.drop

  if (reusable && sessionID) {
    const baselineResult = await runSessionEffect(() =>
      ctx.session.context({ sessionID: Session.ID.make(sessionID!) }),
    )
    if (gen !== state.generation) return { state: "stopped" }
    if (baselineResult.ok) {
      baseline = probeBaseline(probeMessages(baselineResult.value))
      used = true
      warnLog(`probeChat=reused sessionID=${sessionID}`)
    } else if (isNotFound(baselineResult.error)) {
      const next = { ...loadProbeStore() }
      delete next.sid
      saveProbeStore(next)
      sessionID = undefined
    } else {
      return { state: "retry", note: errorText(baselineResult.error) }
    }
  } else {
    sessionID = undefined
  }

  if (!sessionID) {
    const previous = loadProbeStore().sid
    if (previous) {
      await deleteProbeSession(ctx, previous, gen)
      if (gen !== state.generation) return { state: "stopped" }
      const next = { ...loadProbeStore() }
      delete next.sid
      saveProbeStore(next)
      await flushPendingProbeDeletes(ctx, gen, previous)
      if (gen !== state.generation) return { state: "stopped" }
    }
    const agent = state.probeAgent
    const created = await runSessionEffect(() =>
      ctx.session.create({
        title: PROBE_TITLE,
        model,
        ...(agent ? { agent } : {}),
      }),
    )
    if (!created.ok) return { state: "failed", note: errorText(created.error) }
    const createdID = (created.value as { readonly id?: unknown } | undefined)?.id
    if (typeof createdID !== "string" || !createdID) {
      return { state: "failed", note: "probe session create returned no id" }
    }
    sessionID = createdID
    if (gen !== state.generation) {
      // A reset landed while the probe chat was being created: do not write it
      // back into the probe store or leave an orphaned archived chat.
      await runSessionEffect(() => ctx.session.remove({ sessionID: Session.ID.make(createdID) }))
      return { state: "stopped" }
    }
    const current = loadProbeStore()
    saveProbeStore({
      ...current,
      sid: sessionID,
      model: key,
      day,
      count: 0,
      drop: false,
      recent: [sessionID, ...current.recent.filter((id) => id !== sessionID)].slice(0, 5),
    })
    warnLog(`probeChat=new sessionID=${sessionID}`)
    const archived = await runSessionEffect(() =>
      ctx.session.update({ sessionID: Session.ID.make(sessionID!), archived: true }),
    )
    if (!archived.ok) {
      console.warn(`[egress-auto-rotate] could not archive probe session ${sessionID}: ${errorText(archived.error)}`)
    }
    if (gen !== state.generation) return { state: "stopped" }
  }

  const activeID = sessionID!
  state.probing.add(activeID)
  let result: ProbeResult
  try {
    const prompted = await runSessionEffect(() =>
      ctx.session.prompt({ sessionID: Session.ID.make(activeID), text: PROBE_PROMPT }),
    )
    if (!prompted.ok) {
      const classified = classifyProbeError({
        type: (prompted.error as { readonly type?: unknown } | undefined)?.type,
        message: errorText(prompted.error),
      })
      const retryAfter = probeErrorRetryAfter(prompted.error)
      result =
        classified === "limit"
          ? {
              state: "limit",
              backAt: retryAfter > 0 ? Date.now() + retryAfter : 0,
              note: errorText(prompted.error),
              sessionID: activeID,
            }
          : {
              state: classified === "retry" ? "retry" : "failed",
              note: errorText(prompted.error),
              sessionID: activeID,
            }
    } else {
      result = await pollProbeAnswer(ctx, activeID, baseline, gen)
    }
  } finally {
    if (gen === state.generation) {
      state.probing.delete(activeID)
      state.probeDone.set(activeID, Date.now())
      pruneProbeDone(Date.now())
    }
  }

  if (gen !== state.generation || result.state === "stopped") return { state: "stopped" }

  const latest = loadProbeStore()
  saveProbeStore(latest.sid === activeID ? { ...latest, count: (latest.count ?? 0) + 1 } : latest)

  if (result.state === "limit") {
    warnLog(`probeLimit sessionID=${activeID} usedChat=${used} reprobeFresh=${used}`)
    if (used) {
      if (!(await discardProbeSession(ctx, activeID, gen))) return { state: "stopped" }
      return {
        state: "unknown",
        note: "the probe chat had already been used; testing this address with a fresh chat",
        sessionID: activeID,
        reprobeFresh: true,
        freshChat: false,
      }
    }
    if (!(await discardProbeSession(ctx, activeID, gen))) return { state: "stopped" }
    return { ...result, freshChat: !used }
  }
  return { ...result, freshChat: !used }
}

async function waitForProbeReadiness(gen: number): Promise<"ready" | "direct" | "not-ready" | "stopped"> {
  const deadline = Date.now() + timing.readinessWaitMs
  while (gen === state.generation) {
    if (EgressSettings.resolved().egress === "direct") return "direct"
    const snapshot = getEgressSnapshot()
    if (snapshot.mode !== "direct" && (snapshot.phase === "ready" || snapshot.phase === "active")) return "ready"
    if (snapshot.phase === "failed" || snapshot.phase === "off" || snapshot.mode === "direct") return "not-ready"
    // starting / rotating / stopping: wait instead of probing mid-transition
    const remaining = deadline - Date.now()
    if (remaining <= 0) return "not-ready"
    const cancelled = await cancellableSleep(Math.min(timing.readinessPollMs, remaining))
    if (cancelled) return "stopped"
  }
  return "stopped"
}

async function probeOnceGated(ctx: ProbeContext, model: Model.Ref, gen: number): Promise<ProbeResult> {
  const ready = await waitForProbeReadiness(gen)
  if (ready === "stopped") return { state: "stopped" }
  if (ready === "direct") return { state: "failed", note: "Direct mode has no tunnel to rotate." }
  if (ready === "not-ready") return { state: "retry", note: "Egress is not ready" }
  return probeOnce(ctx, model, gen)
}

async function probeState(ctx: ProbeContext, model: Model.Ref, gen: number): Promise<ProbeResult> {
  let result = await probeOnceGated(ctx, model, gen)
  if (result.state === "stopped" || gen !== state.generation) return { state: "stopped" }
  if (result.state === "retry") {
    const cancelled = await cancellableSleep(timing.probeRetryDelayMs)
    if (cancelled || gen !== state.generation) return { state: "stopped" }
    result = await probeOnceGated(ctx, model, gen)
    if (result.state === "stopped" || gen !== state.generation) return { state: "stopped" }
    if (result.state === "retry") result = { ...result, state: "failed" }
  }
  if (result.state === "unknown" && result.reprobeFresh) {
    // The limit came from an already-used probe chat, so it says nothing about
    // the address: retest the same address with a fresh chat before burning it.
    result = await probeOnceGated(ctx, model, gen)
    if (result.state === "stopped" || gen !== state.generation) return { state: "stopped" }
    if (result.state === "retry") result = { ...result, state: "failed" }
  }
  return result
}

function fallbackFailure(mode: RotationMode, error: unknown): RotationOutcome {
  return {
    status: "failed",
    mode,
    ip_before: null,
    ip_after: null,
    steps: [],
    error: error instanceof Error ? error.message : String(error),
  }
}

async function safeRotate(mode: RotationMode): Promise<RotationOutcome> {
  try {
    const outcome = rotateOverride ? await rotateOverride() : await rotateEgress(mode)
    if (outcome.status === "failed" && outcome.step === "rate-limit") {
      // The hourly cap is expected; the controller settles immediately without a warning.
    } else if (outcome.status === "failed" && outcome.retryAfterMs !== undefined) {
      // WARP registration backoff (Cloudflare 429): stop the round instead of
      // burning the budget on immediate backoff failures; the live tunnel stays up.
      console.warn(`[egress-auto-rotate] ${outcome.mode} rotation paused: ${outcome.error ?? "backoff"}`)
    } else if (outcome.status === "failed" && (outcome.step === "same-ip" || outcome.step === "burned")) {
      // No fresh /64 is available right now; pause instead of spinning.
      console.warn(`[egress-auto-rotate] ${outcome.mode} rotation paused: ${outcome.error ?? outcome.step}`)
    } else if (outcome.status === "failed") {
      console.warn(`[egress-auto-rotate] ${outcome.mode} ${outcome.status}: ${JSON.stringify(outcome)}`)
    }
    return outcome
  } catch (error) {
    console.warn(`[egress-auto-rotate] rotation threw: ${String(error)}`)
    return fallbackFailure(mode, error)
  }
}

async function waitForShortReset(backAt: number | undefined, gen: number): Promise<boolean> {
  if (!backAt || !Number.isFinite(backAt)) return false
  const remaining = backAt - Date.now()
  if (remaining > timing.shortResetWaitMs) return false
  if (remaining > 0) {
    const cancelled = await cancellableSleep(remaining + timing.shortResetMarginMs)
    if (cancelled || gen !== state.generation) return false
  }
  // A reset time that has already passed should be re-tested immediately
  // instead of burning another rotation on a possibly fresh address.
  return gen === state.generation
}

async function rotateUntilAnswer(
  ctx: ProbeContext,
  gen: number,
  mode: RotationMode,
  run: RotateRunOptions = {},
): Promise<RoundResult> {
  const wave = run.waveUrl !== undefined
  const active = () => {
    if (gen !== state.generation) return false
    if (run.isActive && !run.isActive()) return false
    if (!wave) return true
    const current = EgressSettings.resolved()
    if (autoState.settingsKey !== undefined && autoResetSettingsKey(current) !== autoState.settingsKey) {
      syncAutoResetSettings(current)
      return false
    }
    return true
  }
  const settings = EgressSettings.resolved()
  if (settings.egress === "direct") {
    const outcome: AutoRotateOutcome = {
      status: "failed",
      mode: "direct",
      ip_before: null,
      ip_after: null,
      steps: [],
      step: "mode",
      error: "Direct mode has no tunnel to rotate.",
      probe: "failed",
      tries: 0,
    }
    return { ok: false, outcome, probe: "failed", tries: 0, stopped: true }
  }
  if (settings.egress !== mode || getEgressSnapshot().mode !== mode) {
    const outcome: AutoRotateOutcome = {
      status: "failed",
      mode,
      ip_before: null,
      ip_after: null,
      steps: [],
      step: "mode",
      error: `Egress changed to ${settings.egress} while rotating ${mode}.`,
      probe: "failed",
      tries: 0,
    }
    return { ok: false, outcome, probe: "failed", tries: 0, stopped: true }
  }
  const budget = wave
    ? Math.max(1, Math.floor(timing.autoRotateMaxAttempts))
    : Math.max(1, Math.floor(timing.rotationBudget))
  const betweenAttemptsMs = wave ? Math.max(0, timing.autoRotateRetryDelayMs) : timing.attemptPauseMs
  const model = state.probeModel ?? Model.Ref.parse(PROBE_MODEL)
  const autoRoute = settings.autoRotate
  let tries = 0
  let fails = 0
  let limitStreak = 0
  let lastOutcome: RotationOutcome | undefined
  let lastProbe: ProbeState | undefined
  const seen = new Set<string>()
  const initialIdentity = canonicalEgressIdentity(getEgressSnapshot().exitIp)
  if (initialIdentity) seen.add(initialIdentity)

  const stoppedWith = (outcome: RotationOutcome, probe: ProbeState | undefined): RoundResult => ({
    ok: false,
    outcome: { ...outcome, ...(probe ? { probe } : {}), tries },
    probe,
    tries,
    stopped: true,
  })

  const pauseBeforeNext = async (outcome: RotationOutcome): Promise<RoundResult | undefined> => {
    if (tries >= budget) return undefined
    if (wave) {
      if (betweenAttemptsMs > 0) {
        const cancelled = await cancellableSleep(betweenAttemptsMs)
        if (cancelled || !active()) return stoppedWith(outcome, lastProbe)
      }
      return active() ? undefined : stoppedWith(outcome, lastProbe)
    }
    const cancelled = await cancellableSleep(timing.attemptPauseMs)
    if (cancelled || !active()) return stoppedWith(outcome, lastProbe)
    return undefined
  }

  while (tries < budget) {
    if (!active()) {
      return {
        ok: false,
        outcome: lastOutcome ? { ...lastOutcome, ...(lastProbe ? { probe: lastProbe } : {}), tries } : undefined,
        probe: lastProbe,
        tries,
        stopped: true,
      }
    }
    const currentSettings = EgressSettings.resolved()
    if (currentSettings.egress === "direct") {
      const outcome: AutoRotateOutcome = {
        status: "failed",
        mode: "direct",
        ip_before: lastOutcome?.ip_before ?? null,
        ip_after: null,
        steps: [],
        step: "mode",
        error: "Direct mode has no tunnel to rotate.",
        ...(lastProbe ? { probe: lastProbe } : {}),
        tries,
      }
      return { ok: false, outcome, probe: lastProbe, tries, stopped: true }
    }
    if (currentSettings.egress !== mode || getEgressSnapshot().mode !== mode) {
      const outcome: AutoRotateOutcome = {
        status: "failed",
        mode,
        ip_before: lastOutcome?.ip_before ?? null,
        ip_after: null,
        steps: [],
        step: "mode",
        error: `Egress changed to ${currentSettings.egress} while rotating ${mode}.`,
        ...(lastProbe ? { probe: lastProbe } : {}),
        tries,
      }
      return { ok: false, outcome, probe: lastProbe, tries, stopped: true }
    }
    if (wave && autoResetDispatchMode(currentSettings, run.waveDispatch!, run.waveUrl!) !== mode) {
      const outcome: AutoRotateOutcome = {
        status: "failed",
        mode,
        ip_before: lastOutcome?.ip_before ?? getEgressSnapshot().exitIp ?? null,
        ip_after: null,
        steps: [],
        step: "mode",
        error: `Egress is not ready to rotate ${mode}.`,
        ...(lastProbe ? { probe: lastProbe } : {}),
        tries,
      }
      return { ok: false, outcome, probe: lastProbe, tries, stopped: true }
    }
    tries += 1
    const outcome = await safeRotate(mode)
    warnLog(
      `rotate try=${tries} mode=${mode} ipBefore=${outcome.ip_before ?? ""} ipAfter=${outcome.ip_after ?? ""} status=${outcome.status} step=${outcome.step ?? ""} probe=${lastProbe ?? ""}`,
    )
    if (!active()) {
      return {
        ok: false,
        outcome: { ...outcome, ...(lastProbe ? { probe: lastProbe } : {}), tries },
        probe: lastProbe,
        tries,
        stopped: true,
      }
    }
    lastOutcome = outcome
    const beforeIdentity = canonicalEgressIdentity(outcome.ip_before)
    if (beforeIdentity) seen.add(beforeIdentity)
    if (outcome.status === "failed") {
      if (outcome.step === "rate-limit" || outcome.retryAfterMs !== undefined) {
        const result: AutoRotateOutcome = { ...outcome, ...(lastProbe ? { probe: lastProbe } : {}), tries }
        return { ok: false, outcome: result, probe: lastProbe, tries, rateLimited: true }
      }
      if (outcome.step === "mode" || outcome.step === "cancelled") {
        return stoppedWith(outcome, lastProbe)
      }
      if (wave) {
        if (outcome.step === "not-running") return stoppedWith(outcome, lastProbe)
        if (outcome.step === "same-ip" || outcome.step === "burned") {
          const afterIdentity = canonicalEgressIdentity(outcome.ip_after)
          if (afterIdentity) seen.add(afterIdentity)
          lastProbe = "limit"
          if (tries >= budget) {
            return { ok: false, outcome: { ...outcome, probe: "limit", tries }, probe: "limit", tries }
          }
          const paused = await pauseBeforeNext(outcome)
          if (paused) return paused
          continue
        }
        lastProbe = "failed"
        return { ok: false, outcome: { ...outcome, probe: "failed", tries }, probe: "failed", tries }
      }
      if (outcome.step === "same-ip" || outcome.step === "burned") {
        const result: AutoRotateOutcome = { ...outcome, ...(lastProbe ? { probe: lastProbe } : {}), tries }
        return {
          ok: false,
          outcome: result,
          probe: lastProbe,
          tries,
          paused: true,
          pauseMs: timing.streakPauseMs,
        }
      }
      fails += 1
      limitStreak = 0
      if (routeIsSpent(fails, limitStreak, autoRoute)) break
      const paused = await pauseBeforeNext(outcome)
      if (paused) return paused
      continue
    }
    if (outcome.status === "same_ip") {
      // The exit address did not change, so there is nothing new to probe.
      const sameIdentity = canonicalEgressIdentity(outcome.ip_after ?? outcome.ip_before)
      if (sameIdentity) seen.add(sameIdentity)
      if (wave) {
        lastProbe = "limit"
        if (tries >= budget) {
          return { ok: false, outcome: { ...outcome, probe: "limit", tries }, probe: "limit", tries }
        }
        const paused = await pauseBeforeNext(outcome)
        if (paused) return paused
        continue
      }
      fails += 1
      limitStreak = 0
      if (routeIsSpent(fails, limitStreak, autoRoute)) break
      const paused = await pauseBeforeNext(outcome)
      if (paused) return paused
      continue
    }
    if (wave && outcome.status !== "rotated") {
      lastProbe = "failed"
      return { ok: false, outcome: { ...outcome, probe: "failed", tries }, probe: "failed", tries }
    }

    const ip = outcome.ip_after ?? getEgressSnapshot().exitIp ?? ""
    const identity = canonicalEgressIdentity(ip)
    if (identity && (seen.has(identity) || isBurnedIp(identity))) {
      // A fresh-looking rotation that still lands in a spent /64 (or reuses an
      // address from this round) must not be probed; move on instead.
      seen.add(identity)
      if (wave) {
        lastProbe = "limit"
        if (tries >= budget) {
          return { ok: false, outcome: { ...outcome, probe: "limit", tries }, probe: "limit", tries }
        }
        const paused = await pauseBeforeNext(outcome)
        if (paused) return paused
        continue
      }
      fails += 1
      limitStreak = 0
      if (routeIsSpent(fails, limitStreak, autoRoute)) break
      const paused = await pauseBeforeNext(outcome)
      if (paused) return paused
      continue
    }
    if (identity) seen.add(identity)
    requestFreshProbeSession()
    let probe = await probeState(ctx, model, gen)
    logProbeResult(probe)
    if (!active() || probe.state === "stopped") return stoppedWith(outcome, "stopped")
    if (wave) {
      if (probe.state === "limit") {
        warnLog(`burnIp=${ip} reason=probe-limit mode=${mode}`)
        burnEgressIp(ip, "quota limit", mode)
        lastProbe = "limit"
        if (tries >= budget) {
          return { ok: false, outcome: { ...outcome, probe: "limit", tries }, probe: "limit", tries }
        }
        requestFreshProbeSession()
        const paused = await pauseBeforeNext(outcome)
        if (paused) return paused
        continue
      }
      if (probe.state === "ok") {
        return { ok: true, outcome: { ...outcome, probe: "ok", tries }, probe: "ok", tries }
      }
      if (probe.state === "unknown") {
        if (!active()) return stoppedWith(outcome, "stopped")
        return { ok: true, outcome: { ...outcome, probe: "unknown", tries }, probe: "unknown", tries }
      }
      lastProbe = "failed"
      return { ok: false, outcome: { ...outcome, probe: "failed", tries }, probe: "failed", tries }
    }
    if (probe.state === "limit" && (await waitForShortReset(probe.backAt, gen))) {
      if (!active()) return stoppedWith(outcome, "stopped")
      probe = await probeState(ctx, model, gen)
      logProbeResult(probe)
      if (!active() || probe.state === "stopped") return stoppedWith(outcome, "stopped")
    }
    // Any error or missing answer from the probe is treated as unknown: resume the
    // waiting chats directly instead of rotating further.
    const verdict: ProbeState = probe.state === "failed" || probe.state === "retry" ? "unknown" : probe.state
    lastProbe = verdict
    if (verdict === "ok") {
      return { ok: true, outcome: { ...outcome, probe: "ok", tries }, probe: "ok", tries }
    }
    if (verdict === "unknown") {
      const latest = EgressSettings.resolved()
      if (latest.egress !== mode || getEgressSnapshot().mode !== mode) {
        const direct: AutoRotateOutcome = {
          ...outcome,
          status: "failed",
          mode: latest.egress,
          step: "mode",
          error:
            latest.egress === "direct"
              ? "Direct mode has no tunnel to rotate."
              : `Egress changed to ${latest.egress} while rotating ${mode}.`,
          probe: "unknown",
          tries,
        }
        return { ok: false, outcome: direct, probe: "unknown", tries, stopped: true }
      }
      return { ok: true, outcome: { ...outcome, probe: "unknown", tries }, probe: "unknown", tries }
    }
    if (verdict === "limit") {
      warnLog(`burnIp=${ip} reason=probe-limit mode=${mode}`)
      burnEgressIp(ip, "quota limit", mode)
    }
    limitStreak += 1
    fails = 0
    if (routeIsSpent(fails, limitStreak, autoRoute)) break
    const paused = await pauseBeforeNext(outcome)
    if (paused) return paused
  }

  const finalProbe: ProbeState = lastProbe ?? "failed"
  const base: RotationOutcome =
    lastOutcome ??
    {
      status: "failed",
      mode,
      ip_before: null,
      ip_after: null,
      steps: [],
      error: "No rotation attempt ran.",
    }
  const result: AutoRotateOutcome = { ...base, probe: finalProbe, tries }
  return { ok: false, outcome: result, probe: finalProbe, tries }
}

function hasPending(): boolean {
  return state.pending.size > 0
}

function hasWork(): boolean {
  return hasPending() || state.rotationRequested
}

function clearStaleCooldown(now: number): void {
  if (state.cooldownUntil === 0) return
  const mode = EgressSettings.resolved().egress
  if ((state.cooldownMode !== undefined && state.cooldownMode !== mode) || now >= state.cooldownUntil) {
    state.cooldownUntil = 0
    state.cooldownMode = undefined
  }
}

function inCooldown(now: number): boolean {
  clearStaleCooldown(now)
  return state.cooldownUntil > now
}

function noteCooldown(mode: string, retryAfterMs: number | undefined): void {
  if (retryAfterMs === undefined || !Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return
  state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + retryAfterMs)
  state.cooldownMode = mode
}

function pruneReady(current: number): void {
  for (const [sessionID, entry] of state.ready) {
    if (current - entry.at >= timing.probeDoneMs) state.ready.delete(sessionID)
  }
}

function settlePending(outcome: AutoRotateOutcome | undefined, mode?: RotationMode): void {
  if (state.pending.size === 0) return
  const waiters = [...state.pending.values()]
  state.pending.clear()
  const at = Date.now()
  for (const waiter of waiters) {
    if (waiter.settled) continue
    waiter.settled = true
    // Never hand a different tunnel's outcome to a waiter: that would resume
    // the chat under the wrong egress mode.
    const settleOutcome = outcome && (mode === undefined || waiter.mode === mode) ? outcome : undefined
    warnLog(
      `settle sessionID=${waiter.sessionID} hasOutcome=${settleOutcome !== undefined} probe=${outcome?.probe ?? ""} mode=${waiter.mode}`,
    )
    if (settleOutcome) {
      state.ready.set(waiter.sessionID, { outcome: settleOutcome, mode: waiter.mode, at })
      waiter.resolve(settleOutcome)
    } else {
      waiter.resolve(undefined)
    }
  }
  pruneReady(at)
}

function abandonWaiter(sessionID: string): void {
  const waiter = state.pending.get(sessionID)
  if (waiter) {
    state.pending.delete(sessionID)
    if (!waiter.settled) {
      waiter.settled = true
      waiter.resolve(undefined)
    }
  }
  state.ready.delete(sessionID)
}

function createWaiter(sessionID: string, mode: RotationMode): Waiter {
  let resolve!: (outcome: AutoRotateOutcome | undefined) => void
  const promise = new Promise<AutoRotateOutcome | undefined>((res) => {
    resolve = res
  })
  return { sessionID, mode, createdAt: Date.now(), promise, resolve, settled: false }
}

/** Bound how long a retry hook can block on a rotation so a session never stays WORKING forever. */
function waitForWaiter(waiter: Waiter): Promise<AutoRotateOutcome | undefined> {
  const max = Math.max(1, timing.waiterWaitMs)
  const started = Date.now()
  return new Promise((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (outcome: AutoRotateOutcome | undefined) => {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      // A timed-out retry hook must not leave its waiter pending: the session
      // has already failed and gone idle, so a stale waiter would keep the
      // controller rotating and retrying with nobody left to resume.
      if (state.pending.get(waiter.sessionID) === waiter) {
        state.pending.delete(waiter.sessionID)
        if (!waiter.settled) {
          waiter.settled = true
          waiter.resolve(undefined)
        }
      }
      resolve(outcome)
    }
    timer = setTimeout(() => {
      warnLog(
        `waiterTimeout sessionID=${waiter.sessionID} waitedMs=${Date.now() - started} pendingSize=${state.pending.size}`,
      )
      finish(undefined)
    }, max)
    ;(timer as unknown as { unref?: () => void }).unref?.()
    waiter.promise.then(finish)
  })
}

function prunePending(current: number): void {
  for (const [sessionID, waiter] of state.pending) {
    if (current - waiter.createdAt < timing.pendingMaxAgeMs) continue
    state.pending.delete(sessionID)
    if (!waiter.settled) {
      waiter.settled = true
      waiter.resolve(undefined)
    }
  }
}

async function waitForTurn(gen: number, waitMs: number): Promise<boolean> {
  let elapsed = 0
  while (elapsed < waitMs) {
    if (gen !== state.generation) return false
    if (!hasWork()) return false
    const chunk = Math.min(waitMs - elapsed, Math.max(1, timing.turnWaitChunkMs))
    const cancelled = await cancellableSleep(chunk)
    if (cancelled || gen !== state.generation) return false
    elapsed += chunk
  }
  return gen === state.generation && hasWork()
}

async function waitForRetry(gen: number): Promise<"done" | "empty" | "cancelled"> {
  let waited = 0
  while (waited < timing.retryWaitMs) {
    if (gen !== state.generation) return "cancelled"
    if (!hasPending()) return "empty"
    const step = Math.min(timing.retryWaitMs - waited, Math.max(1, timing.retryWaitChunkMs))
    const cancelled = await cancellableSleep(step)
    if (cancelled || gen !== state.generation) return "cancelled"
    waited += step
  }
  if (gen !== state.generation) return "cancelled"
  if (!hasPending()) return "empty"
  return "done"
}

async function runController(ctx: ProbeContext, gen: number): Promise<void> {
  if (controllerFailure) {
    const message = controllerFailure
    controllerFailure = undefined
    throw new Error(message)
  }
  while (gen === state.generation && hasWork()) {
    let shouldRun = false
    while (gen === state.generation && hasWork()) {
      const current = Date.now()
      if (inCooldown(current)) {
        // A rate limit or WARP registration backoff is still active. Release
        // waiting chats immediately instead of leaving them paused or
        // retrying into the same cooldown.
        state.rotationRequested = false
        settlePending(undefined)
        return
      }
      if (current - state.last > timing.streakResetMs) state.streak = 0
      const decision = decideRotation(
        {
          now: current,
          last: state.last,
          streak: state.streak,
          locked: false,
          pending: hasWork(),
        },
        {
          lockedRetryMs: timing.lockedRetryMs,
          spacingMs: timing.rotationSpacingMs,
          maxStreak: timing.maxStreak,
          pauseMs: timing.streakPauseMs,
        },
      )
      if (decision.run) {
        shouldRun = true
        break
      }
      if (decision.pause) {
        console.warn("[egress-auto-rotate] auto-rotate paused: 10 rotations in a row, it tries again in 3 minutes")
      }
      if (decision.retryMs === undefined) return
      const waitMs = Math.max(timing.minRetryMs, Math.ceil(decision.retryMs))
      const ok = await waitForTurn(gen, waitMs)
      if (!ok) return
    }
    if (!shouldRun || gen !== state.generation) return

    // Re-check at round start: a Direct or mismatched snapshot must never
    // start or rotate a tunnel, and waiters must not stay unresolved.
    const mode = rotationMode(EgressSettings.resolved(), getEgressSnapshot())
    if (!mode) {
      state.rotationRequested = false
      settlePending(undefined)
      return
    }

    state.rotationRequested = false
    state.last = Date.now()
    state.streak += 1
    state.roundActive = true
    let result: RoundResult
    try {
      result = await rotateUntilAnswer(ctx, gen, mode)
    } finally {
      state.roundActive = false
    }
    warnLog(
      `round result=${result.ok ? "ok" : "failed"} probe=${result.probe ?? ""} tries=${result.tries} rateLimited=${result.rateLimited === true} paused=${result.paused === true} stopped=${result.stopped === true}`,
    )
    if (gen !== state.generation) return
    if (result.ok) {
      state.retries = 0
      settlePending(result.outcome, mode)
      return
    }
    if (result.rateLimited || result.paused) {
      state.rotationRequested = false
      state.retries = 0
      noteCooldown(result.outcome?.mode ?? mode, result.outcome?.retryAfterMs ?? result.pauseMs)
    }
    const retry = !result.rateLimited && !result.paused && shouldRetryRotation(result, hasPending(), state.retries)
    if (retry) {
      state.retries += 1
      warnLog(`roundRetry retries=${state.retries} pendingSize=${state.pending.size}`)
      console.warn("[egress-auto-rotate] no working address yet; waiting chats stay paused, trying again in 3 minutes")
      state.retryWaiting = true
      let waited: "done" | "empty" | "cancelled"
      try {
        waited = await waitForRetry(gen)
      } finally {
        state.retryWaiting = false
      }
      if (waited === "cancelled") return
      if (waited === "empty") {
        settlePending(result.outcome, mode)
        return
      }
      continue
    }
    settlePending(result.outcome, mode)
    return
  }
}

function ensureController(ctx: ProbeContext): void {
  if (state.controller) return
  const gen = state.generation
  const run = runController(ctx, gen)
    .catch((error: unknown) => {
      console.warn(`[egress-auto-rotate] controller failed: ${String(error)}`)
      if (gen !== state.generation) return
      // Never leave chats waiting on a controller that is gone: release them
      // so their retry hooks fall through to the original provider error.
      state.rotationRequested = false
      state.retries = 0
      settlePending(undefined)
    })
    .finally(() => {
      if (state.controller === run) state.controller = undefined
      if (gen === state.generation && hasWork() && !state.controller) ensureController(ctx)
    })
  state.controller = run
}

function requestRotation(
  ctx: ProbeContext,
  sessionID: string,
  model: Model.Ref | undefined,
  agent: Agent.ID | undefined,
  resume: boolean,
  mode: RotationMode,
): "abandoned" | "cooldown" | "rotate-queued" {
  const current = Date.now()
  pruneReady(current)
  pruneProbeDone(current)
  prunePending(current)
  if (model) state.probeModel = model
  if (agent) state.probeAgent = agent
  const live = rotationMode(EgressSettings.resolved(), getEgressSnapshot(), {
    allowRotating: state.roundActive,
  })
  if (live !== mode) {
    // A Direct request, a settings/snapshot mismatch, or a non-ready tunnel
    // must not start or rotate anything, and must not leave a stale waiter
    // that a retry hook could resume from.
    abandonWaiter(sessionID)
    return "abandoned"
  }
  if (inCooldown(current)) {
    // Do not queue another doomed rotation or leave chats waiting while a
    // WARP registration backoff or hourly cap is active.
    state.rotationRequested = false
    settlePending(undefined)
    return "cooldown"
  }
  if (resume && sessionID) {
    const existing = state.pending.get(sessionID)
    if (existing && existing.mode !== mode) abandonWaiter(sessionID)
    if (!state.pending.has(sessionID)) {
      state.ready.delete(sessionID)
      state.pending.set(sessionID, createWaiter(sessionID, mode))
    }
  }
  // Coalesce triggers that arrive while a rotation round or retry wait is
  // already running: waiting chats share the outcome and retries are not
  // reset. Without resume, queue at most one follow-up round.
  if (state.controller) {
    if (state.roundActive || state.retryWaiting) {
      if (!resume || !sessionID) state.rotationRequested = true
      return "rotate-queued"
    }
    state.rotationRequested = true
    return "rotate-queued"
  }
  state.rotationRequested = true
  state.retries = 0
  ensureController(ctx)
  return "rotate-queued"
}

function isOpencodeURL(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase()
    return h === "opencode.ai" || h.endsWith(".opencode.ai")
  } catch {
    return false
  }
}

async function readBody(response: Response): Promise<string> {
  try {
    const clone = response.clone()
    return await clone.text()
  } catch {
    return ""
  }
}

const QUOTA_BODY = /FreeUsageLimitError/

function liveMovedToFreshIdentity(
  dispatchIdentity: string | undefined,
  live: EgressSnapshot,
  mode: RotationMode,
): boolean {
  if (!dispatchIdentity) return false
  if (live.mode !== mode || (live.phase !== "ready" && live.phase !== "active")) return false
  if (live.error) return false
  const liveIdentity = canonicalEgressIdentity(live.exitIp)
  if (!liveIdentity || liveIdentity === dispatchIdentity) return false
  return !isBurnedIp(liveIdentity)
}

function autoResetLog(line: string): void {
  writeDiag(`[auto-reset] ${line}`)
}

function autoResetSettingsKey(settings: EgressSettings.Resolved): string {
  return [
    settings.autoReset,
    settings.autoRotate,
    settings.egress,
    settings.warpProtocol,
    settings.resumeAfterRotation,
    settings.autoRotateMaxPerHour,
    settings.egressIdentity,
  ].join("|")
}

function clearAutoResetState(): void {
  for (const cancel of [...autoSleepers]) cancel()
  autoSleepers.clear()
  autoState.generation += 1
  autoState.running = false
  autoState.pending.clear()
  autoState.lastPromptAt.clear()
  autoState.waveCooldownUntil = 0
  autoState.waveWindow.length = 0
  autoState.turnLatch.clear()
  autoState.settingsKey = undefined
}

function syncAutoResetSettings(settings: EgressSettings.Resolved): boolean {
  const key = autoResetSettingsKey(settings)
  const previous = autoState.settingsKey
  if (previous === undefined) {
    autoState.settingsKey = key
    return true
  }
  if (previous === key) return true
  const wasActive = autoState.running || autoState.pending.size > 0
  clearAutoResetState()
  if (wasActive) {
    cancelSleepers()
    state.generation += 1
  }
  autoState.settingsKey = key
  autoResetLog("settings changed; wave state reset")
  return false
}

function autoResetDispatchMode(
  settings: Pick<EgressSettings.Resolved, "autoRotate" | "egress">,
  dispatch: EgressSnapshot,
  url: string,
): RotationMode | undefined {
  if (!settings.autoRotate) return undefined
  const mode = rotationMode(settings, dispatch, { allowRotating: true })
  if (!mode) return undefined
  const decision = decideRoute(dispatch.mode, url, dispatch)
  if (decision.route !== mode || decision.reason === "not-ready") return undefined
  return mode
}

function autoResetLiveMode(url: string): RotationMode | undefined {
  const settings = EgressSettings.resolved()
  if (!settings.autoRotate) return undefined
  const snapshot = getEgressSnapshot()
  const mode = rotationMode(settings, snapshot, { allowRotating: true })
  if (!mode) return undefined
  const decision = decideRoute(snapshot.mode, url, snapshot)
  if (decision.route !== mode || decision.reason === "not-ready") return undefined
  return mode
}

function autoWaveLimit(): number {
  return Math.max(1, Math.floor(timing.autoMaxWavesPerWindow))
}

function pruneAutoResetState(now: number): void {
  const cutoff = now - Math.max(0, timing.autoWindowMs)
  for (const [id, at] of autoState.lastPromptAt) {
    if (at <= cutoff) autoState.lastPromptAt.delete(id)
  }
  for (const [sessionID, models] of autoState.turnLatch) {
    for (const [modelName, at] of models) {
      if (now - at >= Math.max(0, timing.autoTurnLatchMs)) models.delete(modelName)
    }
    if (models.size === 0) autoState.turnLatch.delete(sessionID)
  }
  while (autoState.waveWindow.length > 0 && autoState.waveWindow[0]! <= cutoff) autoState.waveWindow.shift()
}

function autoResetWindowExhausted(now: number): boolean {
  pruneAutoResetState(now)
  return autoState.waveWindow.length >= autoWaveLimit()
}

function scheduleAutoReset(
  ctx: ProbeContext,
  services: AutoResetServices,
  sessionID: string,
  url: string,
  model: Model.Ref | undefined,
  agent: Agent.ID | undefined,
  dispatch: EgressSnapshot,
): void {
  const now = Date.now()
  pruneAutoResetState(now)
  if (autoState.waveWindow.length >= autoWaveLimit()) {
    autoResetLog(
      `skip session=${sessionID} reason=window-exhausted max=${autoWaveLimit()} window_ms=${Math.max(0, timing.autoWindowMs)}`,
    )
    return
  }
  const lastPrompt = autoState.lastPromptAt.get(sessionID)
  if (lastPrompt !== undefined && now <= lastPrompt) {
    autoResetLog(`skip session=${sessionID} reason=stale-trigger`)
    return
  }
  if (!autoResetDispatchMode(EgressSettings.resolved(), dispatch, url)) {
    autoResetLog(
      `skip session=${sessionID} reason=no-mode dispatchMode=${dispatch.mode} dispatchIp=${dispatch.exitIp ?? ""}`,
    )
    return
  }
  const modelName = model ? modelKey(model) : "unknown"
  const latches = autoState.turnLatch.get(sessionID)
  const latchAt = latches?.get(modelName)
  if (latchAt !== undefined && now - latchAt < Math.max(0, timing.autoTurnLatchMs)) {
    autoResetLog(`skip session=${sessionID} reason=turn-latch model=${modelName}`)
    return
  }
  if (latches) latches.set(modelName, now)
  else autoState.turnLatch.set(sessionID, new Map([[modelName, now]]))
  const existing = autoState.pending.get(sessionID)
  if (!existing || now >= existing.at) {
    autoState.pending.set(sessionID, {
      sessionID,
      url,
      at: now,
      ...(model ? { model } : {}),
      ...(agent ? { agent } : {}),
      dispatch,
    })
  }
  autoResetLog(
    `trigger session=${sessionID} model=${modelName} dispatchMode=${dispatch.mode} dispatchIp=${dispatch.exitIp ?? ""}`,
  )
  if (autoState.running) return
  autoState.running = true
  const gen = autoState.generation
  void runAutoResetLoop(ctx, services, gen).catch((error: unknown) => {
    autoResetLog(`wave failed: ${errorText(error)}`)
    console.warn(`[auto-reset] wave failed: ${String(error)}`)
  })
}

async function runAutoResetLoop(ctx: ProbeContext, services: AutoResetServices, gen: number): Promise<void> {
  try {
    while (gen === autoState.generation) {
      if (autoState.pending.size === 0) return
      const wait = autoState.waveCooldownUntil - Date.now()
      if (wait > 0) {
        const cancelled = await autoSleep(wait)
        if (cancelled || gen !== autoState.generation) return
      }
      const at = Date.now()
      if (autoResetWindowExhausted(at)) {
        autoResetLog(`pass skipped reason=window-exhausted max=${autoWaveLimit()} window_ms=${Math.max(0, timing.autoWindowMs)}`)
        autoState.pending.clear()
        return
      }
      const configured = EgressSettings.resolved()
      if (autoState.settingsKey !== undefined && autoResetSettingsKey(configured) !== autoState.settingsKey) {
        syncAutoResetSettings(configured)
        return
      }
      const batch: AutoResetTrigger[] = []
      for (const [sessionID, trigger] of [...autoState.pending.entries()]) {
        autoState.pending.delete(sessionID)
        if (trigger.at <= (autoState.lastPromptAt.get(sessionID) ?? 0)) continue
        batch.push(trigger)
      }
      if (batch.length === 0) continue
      autoState.waveCooldownUntil = at + Math.max(0, timing.autoWaveCooldownMs)
      autoState.waveWindow.push(at)
      await runAutoResetPass(ctx, services, gen, batch)
    }
  } finally {
    if (gen === autoState.generation) autoState.running = false
  }
}

async function runAutoResetPass(
  ctx: ProbeContext,
  services: AutoResetServices,
  gen: number,
  triggers: ReadonlyArray<AutoResetTrigger>,
): Promise<void> {
  if (gen !== autoState.generation) return
  const settings = EgressSettings.resolved()
  const candidates: Array<{ readonly trigger: AutoResetTrigger; readonly mode: RotationMode }> = []
  for (const trigger of triggers) {
    const mode = autoResetDispatchMode(settings, trigger.dispatch, trigger.url)
    if (!mode) {
      autoResetLog(
        `skip session=${trigger.sessionID} reason=no-mode dispatchMode=${trigger.dispatch.mode} dispatchIp=${trigger.dispatch.exitIp ?? ""}`,
      )
      continue
    }
    candidates.push({ trigger, mode })
  }
  if (candidates.length === 0) {
    const triggerIDs = triggers.map((trigger) => trigger.sessionID)
    autoResetLog(`triggers=${triggerIDs.join(",")} skip=no-mode`)
    return
  }
  const mode = candidates[0]!.mode
  const selected: AutoResetTrigger[] = []
  for (const candidate of candidates) {
    if (candidate.mode === mode) {
      selected.push(candidate.trigger)
      continue
    }
    autoResetLog(
      `skip session=${candidate.trigger.sessionID} reason=mode-mismatch mode=${candidate.mode} selected=${mode} dispatchMode=${candidate.trigger.dispatch.mode} dispatchIp=${candidate.trigger.dispatch.exitIp ?? ""}`,
    )
  }
  const url = selected[0]?.url ?? ""
  const triggerIDs = selected.map((trigger) => trigger.sessionID)
  const firstTrigger = selected[0]!
  const liveMode = autoResetLiveMode(url)
  if (liveMode !== mode) {
    const live = getEgressSnapshot()
    autoResetLog(
      `triggers=${triggerIDs.join(",")} mode=${mode} skip=live-mode-mismatch liveMode=${liveMode ?? "none"} liveModeSnapshot=${live.mode} livePhase=${live.phase} liveIp=${live.exitIp ?? ""} dispatchMode=${firstTrigger.dispatch.mode} dispatchIp=${firstTrigger.dispatch.exitIp ?? ""}`,
    )
    return
  }
  // Clear only the legacy controller's temporary state; the wave has its own
  // generation and must not clear burned IPs, usage history, or the DB.
  clearAutoRotateState()
  if (gen !== autoState.generation) return
  const probeModel = selected.find((trigger) => trigger.model)?.model
  const probeAgent = selected.find((trigger) => trigger.agent)?.agent
  if (probeModel) state.probeModel = probeModel
  if (probeAgent) state.probeAgent = probeAgent
  requestFreshProbeSession()
  const burnedIdentities = new Set<string>()
  for (const trigger of selected) {
    const dispatchIdentity = canonicalEgressIdentity(trigger.dispatch.exitIp)
    if (!dispatchIdentity || burnedIdentities.has(dispatchIdentity)) continue
    burnedIdentities.add(dispatchIdentity)
    burnEgressIp(trigger.dispatch.exitIp, "quota limit", mode)
  }
  const runGen = state.generation
  const ipBefore = firstTrigger.dispatch.exitIp ?? null
  const live = getEgressSnapshot()
  const liveIdentity = canonicalEgressIdentity(live.exitIp)
  const freshLive =
    burnedIdentities.size > 0 &&
    live.mode === mode &&
    (live.phase === "ready" || live.phase === "active") &&
    !live.error &&
    Boolean(liveIdentity) &&
    !burnedIdentities.has(liveIdentity) &&
    !isBurnedIp(liveIdentity)
  let egress: AutoRotateOutcome | undefined
  let probe: ProbeState | undefined
  let rounds = 0
  if (freshLive) {
    const model = state.probeModel ?? Model.Ref.parse(PROBE_MODEL)
    const result = await probeState(ctx, model, runGen)
    logProbeResult(result)
    if (gen !== autoState.generation) {
      autoResetLog(`pass triggers=${triggerIDs.join(",")} cancelled`)
      return
    }
    if (result.state === "ok" || result.state === "unknown") {
      egress = {
        status: "rotated",
        mode,
        ip_before: ipBefore,
        ip_after: live.exitIp ?? null,
        steps: [],
        probe: result.state,
        tries: 0,
      }
      probe = result.state
      rounds = 0
    } else if (result.state === "limit") {
      warnLog(`burnIp=${live.exitIp ?? ""} reason=fresh-live-limit mode=${mode}`)
      burnEgressIp(live.exitIp, "quota limit", mode)
      const rotated = await rotateUntilAnswer(ctx, runGen, mode, {
        waveUrl: url,
        waveDispatch: firstTrigger.dispatch,
        isActive: () => gen === autoState.generation,
      })
      egress = rotated.outcome
      probe = rotated.probe
      rounds = rotated.tries
      if (gen !== autoState.generation) {
        autoResetLog(`pass triggers=${triggerIDs.join(",")} cancelled`)
        return
      }
    } else {
      if (runGen !== state.generation) {
        autoResetLog(`pass triggers=${triggerIDs.join(",")} cancelled`)
        return
      }
      egress = {
        status: "failed",
        mode,
        ip_before: ipBefore,
        ip_after: live.exitIp ?? null,
        steps: [],
        step: "probe",
        probe: "failed",
        tries: 0,
      }
      probe = "failed"
      rounds = 0
    }
  } else {
    const result = await rotateUntilAnswer(ctx, runGen, mode, {
      waveUrl: url,
      waveDispatch: firstTrigger.dispatch,
      isActive: () => gen === autoState.generation,
    })
    egress = result.outcome
    probe = result.probe
    rounds = result.tries
    if (gen !== autoState.generation) {
      autoResetLog(`pass triggers=${triggerIDs.join(",")} cancelled`)
      return
    }
  }
  const summary = `triggers=${triggerIDs.join(",")} mode=${mode} egress=${egress?.status ?? "none"} probe=${probe ?? "none"} rounds=${rounds}`
  const canPrompt =
    egress?.status === "rotated" && (probe === "ok" || probe === "unknown")
  if (!canPrompt) {
    autoResetLog(`${summary} skip=no-prompt verdict=${probe ?? "none"}`)
    return
  }
  const active = await waitForAutoResetSettle(services, gen, triggerIDs)
  if (gen !== autoState.generation) return
  const participants = await collectAutoResetParticipants(ctx, gen, selected, active)
  if (gen !== autoState.generation) return
  autoResetLog(`${summary} verdict=${probe ?? "none"} participants=${participants.join(",") || "none"}`)
  for (const sessionID of participants) {
    if (gen !== autoState.generation) return
    const now = Date.now()
    autoState.lastPromptAt.set(sessionID, now)
    autoState.turnLatch.delete(sessionID)
    const prompted = await runSessionEffect(() =>
      ctx.session.prompt({ sessionID: Session.ID.make(sessionID), text: AUTO_PROMPT_TEXT }),
    )
    if (!prompted.ok) {
      console.warn(`[auto-reset] prompt failed for ${sessionID}: ${errorText(prompted.error)}`)
    }
  }
}

async function readActiveSessions(services: AutoResetServices): Promise<ReadonlySet<string>> {
  const result = await runSessionEffect(() => services.active)
  if (!result.ok) return new Set()
  return new Set(Array.from(result.value, (id) => String(id)))
}

async function waitForAutoResetSettle(
  services: AutoResetServices,
  gen: number,
  triggerIDs: ReadonlyArray<string>,
): Promise<ReadonlySet<string>> {
  const waitMs = Math.max(0, timing.autoSettleWaitMs)
  const pollMs = Math.max(1, timing.autoSettlePollMs)
  const deadline = Date.now() + waitMs
  const waiting = new Set(triggerIDs)
  let active = await readActiveSessions(services)
  while (gen === autoState.generation) {
    let busy = false
    for (const id of waiting) {
      if (active.has(id)) {
        busy = true
        break
      }
    }
    if (!busy) return active
    const remaining = deadline - Date.now()
    if (remaining <= 0) return active
    const cancelled = await autoSleep(Math.min(pollMs, remaining))
    if (cancelled || gen !== autoState.generation) return active
    active = await readActiveSessions(services)
  }
  return active
}

async function resolveAutoResetRoot(
  ctx: ProbeContext,
  gen: number,
  sessionID: string,
): Promise<string | undefined> {
  if (isProbeSessionID(sessionID)) return undefined
  const maxDepth = Math.max(0, Math.floor(timing.autoParentMaxDepth))
  let current = sessionID
  for (let depth = 0; ; depth += 1) {
    const result = await runSessionEffect(() => ctx.session.get({ sessionID: Session.ID.make(current) }))
    if (gen !== autoState.generation) return undefined
    if (!result.ok) return undefined
    const parentID = (result.value as { readonly parentID?: unknown } | undefined)?.parentID
    if (parentID === undefined || parentID === null) return current
    if (depth >= maxDepth) return undefined
    const parent = String(parentID)
    if (parent === current || isProbeSessionID(parent)) return undefined
    current = parent
  }
}

async function collectAutoResetParticipants(
  ctx: ProbeContext,
  gen: number,
  triggers: ReadonlyArray<AutoResetTrigger>,
  active: ReadonlySet<string>,
): Promise<string[]> {
  const cap = Math.max(1, Math.floor(timing.autoParticipantCap))
  const participants: string[] = []
  const seen = new Set<string>()
  const add = (id: string): void => {
    if (participants.length >= cap || seen.has(id)) return
    seen.add(id)
    participants.push(id)
  }
  for (const trigger of triggers) {
    if (participants.length >= cap) break
    const sessionID = trigger.sessionID
    if (isProbeSessionID(sessionID) || seen.has(sessionID)) continue
    const existing = await runSessionEffect(() => ctx.session.get({ sessionID: Session.ID.make(sessionID) }))
    if (gen !== autoState.generation) return participants
    if (!existing.ok) continue
    add(sessionID)
  }
  for (const id of active) {
    if (participants.length >= cap) break
    const root = await resolveAutoResetRoot(ctx, gen, id)
    if (gen !== autoState.generation) return participants
    if (root === undefined) continue
    add(root)
  }
  return participants
}

export type AutoRotateTestOverrides = {
  readonly timing?: Partial<AutoRotateTiming>
  readonly rotate?: () => Promise<RotationOutcome>
  readonly failController?: string
}

function clearAutoRotateState(): void {
  for (const cancel of [...sleepers]) cancel()
  sleepers.clear()
  state.generation += 1
  state.last = 0
  state.streak = 0
  state.retries = 0
  state.rotationRequested = false
  state.roundActive = false
  state.retryWaiting = false
  state.cooldownUntil = 0
  state.cooldownMode = undefined
  state.controller = undefined
  state.probeModel = undefined
  state.probeAgent = undefined
  controllerFailure = undefined
  const waiters = [...state.pending.values()]
  state.pending.clear()
  for (const waiter of waiters) {
    if (!waiter.settled) {
      waiter.settled = true
      waiter.resolve(undefined)
    }
  }
  state.ready.clear()
  state.probing.clear()
  state.probeDone.clear()
  resetProbeStore()
}

/**
 * Clear auto-rotate cooldown, probe and waiting-chat state after a usage-limit
 * reset. Waiting chats resume directly, the persisted probe store (including
 * its reused session and last spent address) is removed, and any controller
 * still running is invalidated without touching tunnels or sessions.
 */
export function resetAutoRotateState(): void {
  clearAutoRotateState()
  clearAutoResetState()
}

/** Test seam for the persisted probe store without touching session or file helpers directly. */
export const _probeStoreForTests = {
  sanitize: sanitizeProbeStore,
  load: loadProbeStore,
  save: saveProbeStore,
  reload(): ProbeStore {
    probeStore = undefined
    return loadProbeStore()
  },
}

/** Test seam: clear module state and pending waits without touching processes. */
export function _resetAutoRotateForTests(overrides: AutoRotateTestOverrides = {}): void {
  clearAutoRotateState()
  clearAutoResetState()
  timing = { ...DEFAULT_TIMING, ...overrides.timing }
  rotateOverride = overrides.rotate
  controllerFailure = overrides.failController
}

export const Plugin = define({
  id: "egress.auto-rotate",
  effect: Effect.fn("EgressAutoRotatePlugin")(function* (ctx) {
    const sessionService = yield* Session.Service
    const services: AutoResetServices = { active: sessionService.active }
    const hook = (event: SessionHooks["http.response"]) =>
      Effect.gen(function* () {
        const sessionID = String(event.sessionID)
        if (isProbeSessionID(sessionID)) return
        if (!isOpencodeURL(event.request.url)) return
        const status = event.response.status
        if (status !== 429 && status !== 403) return

        const body = yield* Effect.promise(() => readBody(event.response))
        if (!QUOTA_BODY.test(body)) return

        const settings = EgressSettings.resolved()
        syncAutoResetSettings(settings)
        // The response may arrive after another request already rotated to a
        // fresh tunnel. Attribute the refusal to the exit identity this request
        // actually left on so the newly rotated tunnel is not burned.
        const dispatch = boundRequestEgress(event.request) ?? getEgressSnapshot()
        if (settings.autoReset) {
          // Default path: schedule a single-flight wave that rotates, probes,
          // and then prompts "continue" into the refused chats. The hook
          // returns immediately so the failed request can settle first.
          scheduleAutoReset(ctx, services, sessionID, event.request.url, event.model, event.agent, dispatch)
          return
        }
        if (!settings.autoRotate) return
        const mode = rotationMode(settings, dispatch, { allowRotating: state.roundActive })
        if (!mode) {
          // Direct mode, a settings/snapshot mismatch, or a failed/off tunnel:
          // never burn the current IP or start/rotate a tunnel from here.
          abandonWaiter(sessionID)
          logQuotaRefusal({
            sessionID,
            dispatch,
            dispatchIdentity: canonicalEgressIdentity(dispatch.exitIp),
            live: getEgressSnapshot(),
            roundActive: state.roundActive,
            path: "abandoned",
            resumedImmediate: false,
          })
          return
        }
        const decision = decideRoute(dispatch.mode, event.request.url, dispatch)
        if (decision.route !== mode || decision.reason === "not-ready") {
          // The request actually left Direct (NO_PROXY, loopback/private, or
          // a non-Tor host), so rotating the tunnel would burn the wrong mode.
          abandonWaiter(sessionID)
          logQuotaRefusal({
            sessionID,
            dispatch,
            dispatchIdentity: canonicalEgressIdentity(dispatch.exitIp),
            live: getEgressSnapshot(),
            roundActive: state.roundActive,
            path: "abandoned",
            resumedImmediate: false,
          })
          return
        }

        const dispatchIdentity = canonicalEgressIdentity(dispatch.exitIp)
        if (dispatchIdentity) burnEgressIp(dispatch.exitIp, "quota limit", mode)

        const live = getEgressSnapshot()
        if (!state.roundActive && liveMovedToFreshIdentity(dispatchIdentity, live, mode)) {
          // A different request already finished rotating to a fresh, non-burned
          // identity. Let the refused session retry on that tunnel instead of
          // burning or rotating it again.
          const outcome: AutoRotateOutcome = {
            status: "rotated",
            mode,
            ip_before: dispatch.exitIp ?? null,
            ip_after: live.exitIp ?? null,
            steps: [],
            probe: "unknown",
          }
          const now = Date.now()
          pruneReady(now)
          const waiter = state.pending.get(sessionID)
          const resumedImmediate = Boolean(waiter && waiter.mode === mode && !waiter.settled)
          if (waiter && waiter.mode === mode) {
            state.pending.delete(sessionID)
            if (!waiter.settled) {
              waiter.settled = true
              waiter.resolve(outcome)
            }
          } else if (waiter) {
            abandonWaiter(sessionID)
          }
          state.ready.set(sessionID, { outcome, mode, at: now })
          logQuotaRefusal({
            sessionID,
            dispatch,
            dispatchIdentity,
            live,
            roundActive: state.roundActive,
            path: "fresh-live",
            resumedImmediate,
          })
          return
        }
        const path = requestRotation(ctx, sessionID, event.model, event.agent, settings.resumeAfterRotation, mode)
        logQuotaRefusal({
          sessionID,
          dispatch,
          dispatchIdentity,
          live,
          roundActive: state.roundActive,
          path,
          resumedImmediate: false,
        })
      }).pipe(Effect.catch(() => Effect.void))

    const retry = (event: SessionHooks["retry"]) =>
      Effect.gen(function* () {
        const sessionID = String(event.sessionID)
        if (isProbeSessionID(sessionID)) return
        const logResume = (probe: string | undefined, resumed: boolean, reason: string) => {
          warnLog(
            `resumeDecision sessionID=${sessionID} probe=${probe ?? ""} errorType=${event.error.type} resumed=${resumed} reason=${reason}`,
          )
        }
        const settings = EgressSettings.resolved()
        syncAutoResetSettings(settings)
        if (settings.autoReset) {
          abandonWaiter(sessionID)
          logResume(undefined, false, "auto-reset")
          return
        }
        if (event.error.type !== "provider.free-limit") {
          abandonWaiter(sessionID)
          logResume(undefined, false, "error-type")
          return
        }
        if (!settings.resumeAfterRotation || settings.egress === "direct") {
          abandonWaiter(sessionID)
          logResume(undefined, false, !settings.resumeAfterRotation ? "settings-off" : "direct")
          return
        }
        const snapshot = getEgressSnapshot()
        if (snapshot.mode !== settings.egress) {
          abandonWaiter(sessionID)
          logResume(undefined, false, "mode-mismatch")
          return
        }
        const waiter = state.pending.get(sessionID)
        if (waiter) {
          if (waiter.mode !== settings.egress) {
            abandonWaiter(sessionID)
            logResume(undefined, false, "mode-mismatch")
            return
          }
          warnLog(
            `retryWait sessionID=${sessionID} mode=${waiter.mode} probe=${state.ready.get(sessionID)?.outcome.probe ?? ""}`,
          )
          const outcome = yield* Effect.promise(() => waitForWaiter(waiter))
          const ready = state.ready.get(sessionID)
          if (ready && ready.outcome === outcome) state.ready.delete(sessionID)
          if (!outcome) {
            logResume(ready?.outcome.probe, false, "no-outcome")
            return
          }
          const latest = EgressSettings.resolved()
          const live = getEgressSnapshot()
          if (!latest.resumeAfterRotation || latest.egress !== waiter.mode || live.mode !== waiter.mode) {
            const reason = !latest.resumeAfterRotation
              ? "settings-off"
              : latest.egress === "direct"
                ? "direct"
                : "mode-mismatch"
            abandonWaiter(sessionID)
            logResume(outcome.probe, false, reason)
            return
          }
          const decision = resumeDecision(event.error.type, outcome, latest)
          if (decision) event.decision = decision
          const reason = decision ? "allowed" : outcome.status === "failed" ? "status-failed" : "probe-not-allowed"
          logResume(outcome.probe, Boolean(decision), reason)
          return
        }
        const mode = rotationMode(settings, snapshot)
        if (!mode) {
          abandonWaiter(sessionID)
          logResume(undefined, false, !settings.autoRotate ? "auto-rotate-off" : "not-ready")
          return
        }
        const ready = state.ready.get(sessionID)
        if (!ready) {
          logResume(undefined, false, "no-outcome")
          return
        }
        if (ready.mode !== mode) {
          state.ready.delete(sessionID)
          logResume(ready.outcome.probe, false, "mode-mismatch")
          return
        }
        state.ready.delete(sessionID)
        const decision = resumeDecision(event.error.type, ready.outcome, settings)
        if (decision) event.decision = decision
        const reason = decision ? "allowed" : ready.outcome.status === "failed" ? "status-failed" : "probe-not-allowed"
        logResume(ready.outcome.probe, Boolean(decision), reason)
      }).pipe(Effect.catch(() => Effect.void))

    const prompt = (event: SessionHooks["prompt"]) =>
      Effect.sync(() => {
        const sessionID = String(event.sessionID)
        if (isProbeSessionID(sessionID)) return
        autoState.turnLatch.delete(sessionID)
        autoResetLog(`reset session=${sessionID} reason=prompt`)
      }).pipe(Effect.catch(() => Effect.void))

    const idle = (event: SessionHooks["experimental.idle"]) =>
      Effect.sync(() => {
        const sessionID = String(event.sessionID)
        if (isProbeSessionID(sessionID)) return
        autoState.turnLatch.delete(sessionID)
        autoResetLog(`reset session=${sessionID} reason=idle`)
      }).pipe(Effect.catch(() => Effect.void))

    yield* ctx.session.hook("http.response", hook)
    yield* ctx.session.hook("retry", retry)
    yield* ctx.session.hook("prompt", prompt)
    yield* ctx.session.hook("experimental.idle", idle)
  }),
})
