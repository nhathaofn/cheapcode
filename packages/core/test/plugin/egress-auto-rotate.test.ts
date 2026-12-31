import { describe, expect, test } from "bun:test"
import {
  LIMIT_RETRIES,
  MAX_ROTATION_STREAK,
  RESUME_DELAY_MS,
  STREAK_PAUSE_MS,
  ROTATION_SPACING_MS,
  LOCKED_RETRY_MS,
  classifyProbeError,
  decideRotation,
  limitStreakMax,
  resumeDecision,
  rotationMode,
  routeIsSpent,
  shouldRetryRotation,
} from "../../src/plugin/egress-auto-rotate.js"

const settingsOn = { resumeAfterRotation: true, egress: "warp" }

describe("egress auto-rotate pure decisions", () => {
  test("resumeDecision only retries opencode.ai free-limit after a proven or unknown new address", () => {
    expect(resumeDecision("provider.free-limit", { status: "rotated", probe: "ok" }, settingsOn)).toEqual({
      retry: true,
      delay: RESUME_DELAY_MS,
    })
    expect(resumeDecision("provider.free-limit", { status: "rotated", probe: "unknown" }, settingsOn)).toEqual({
      retry: true,
      delay: RESUME_DELAY_MS,
    })
    expect(resumeDecision("provider.free-limit", { status: "same_ip", probe: "ok" }, settingsOn)).toEqual({
      retry: true,
      delay: RESUME_DELAY_MS,
    })
    for (const probe of ["limit", "failed", "stopped", "retry", undefined] as const) {
      expect(resumeDecision("provider.free-limit", { status: "rotated", probe }, settingsOn), String(probe)).toBeUndefined()
    }
    expect(resumeDecision("provider.free-limit", { status: "failed", probe: "ok" }, settingsOn)).toBeUndefined()
    expect(
      resumeDecision("provider.free-limit", { status: "rotated", probe: "ok" }, { ...settingsOn, resumeAfterRotation: false }),
    ).toBeUndefined()
    expect(resumeDecision("provider.free-limit", { status: "rotated", probe: "ok" }, { ...settingsOn, egress: "direct" })).toBeUndefined()
    for (const type of ["provider.rate-limit", "provider.budget-limit", "provider.go-limit", "provider.network", "unknown"]) {
      expect(resumeDecision(type, { status: "rotated", probe: "ok" }, settingsOn), type).toBeUndefined()
    }
  })

  test("rotationMode requires autoRotate, matching mode and a ready or active tunnel", () => {
    const ready = { mode: "warp" as const, phase: "ready" as const }
    expect(rotationMode({ autoRotate: true, egress: "warp" }, ready)).toBe("warp")
    expect(rotationMode({ autoRotate: true, egress: "warp" }, { mode: "warp", phase: "active" })).toBe("warp")
    expect(rotationMode({ autoRotate: true, egress: "tor" }, { mode: "tor", phase: "ready" })).toBe("tor")
    expect(rotationMode({ autoRotate: false, egress: "warp" }, ready)).toBeUndefined()
    expect(rotationMode({ autoRotate: true, egress: "direct" }, { mode: "direct", phase: "off" })).toBeUndefined()
    expect(rotationMode({ autoRotate: true, egress: "warp" }, { mode: "tor", phase: "ready" })).toBeUndefined()
    for (const phase of ["off", "starting", "failed", "stopping", "rotating"] as const) {
      expect(rotationMode({ autoRotate: true, egress: "warp" }, { mode: "warp", phase }), phase).toBeUndefined()
    }
    expect(rotationMode({ autoRotate: true, egress: "warp" }, { mode: "warp", phase: "rotating" }, { allowRotating: true })).toBe(
      "warp",
    )
    expect(rotationMode({ autoRotate: false, egress: "warp" }, { mode: "warp", phase: "rotating" }, { allowRotating: true })).toBeUndefined()
  })

  test("decideRotation serializes rounds, spaces rotations and pauses long streaks", () => {
    const now = 1_000_000
    expect(decideRotation({ now, last: 0, streak: 0, locked: false, pending: false })).toEqual({ run: true })
    expect(decideRotation({ now, last: 0, streak: 0, locked: true, pending: false })).toEqual({ run: false })
    expect(decideRotation({ now, last: 0, streak: 0, locked: true, pending: true })).toEqual({
      run: false,
      retryMs: LOCKED_RETRY_MS,
    })
    expect(decideRotation({ now, last: now - 1_000, streak: 0, locked: false, pending: false })).toEqual({ run: false })
    expect(decideRotation({ now, last: now - 1_000, streak: 0, locked: false, pending: true })).toEqual({
      run: false,
      retryMs: ROTATION_SPACING_MS - 1_000,
    })
    expect(decideRotation({ now, last: now - ROTATION_SPACING_MS, streak: 0, locked: false, pending: false })).toEqual({
      run: true,
    })
    expect(
      decideRotation({ now, last: 0, streak: MAX_ROTATION_STREAK, locked: false, pending: true }),
    ).toEqual({ run: false, pause: true, retryMs: STREAK_PAUSE_MS })
    expect(decideRotation({ now, last: 0, streak: MAX_ROTATION_STREAK - 1, locked: false, pending: false })).toEqual({
      run: true,
    })
    expect(
      decideRotation(
        { now, last: 0, streak: 4, locked: false, pending: true },
        { maxStreak: 4, pauseMs: 9_000, spacingMs: 100 },
      ),
    ).toEqual({ run: false, pause: true, retryMs: 9_000 })
  })

  test("shouldRetryRotation retries only waiting chats, a few times, unless superseded or stopped", () => {
    expect(shouldRetryRotation(undefined, true, 0)).toBe(true)
    expect(shouldRetryRotation(undefined, true, LIMIT_RETRIES - 1)).toBe(true)
    expect(shouldRetryRotation(undefined, true, LIMIT_RETRIES)).toBe(false)
    expect(shouldRetryRotation(undefined, false, 0)).toBe(false)
    expect(shouldRetryRotation({ superseded: true }, true, 0)).toBe(false)
    expect(shouldRetryRotation({ stopped: true }, true, 0)).toBe(false)
    expect(shouldRetryRotation({ superseded: false, stopped: false }, true, 0)).toBe(true)
  })

  test("routeIsSpent stops an auto-selected route after repeated limits but keeps a hand-picked route", () => {
    expect(limitStreakMax(true)).toBe(2)
    expect(limitStreakMax(false)).toBe(5)
    expect(routeIsSpent(0, 0, true)).toBe(false)
    expect(routeIsSpent(1, 1, true)).toBe(false)
    expect(routeIsSpent(2, 0, true)).toBe(true)
    expect(routeIsSpent(0, 2, true)).toBe(true)
    expect(routeIsSpent(5, 10, false)).toBe(false)
  })

  test("classifyProbeError separates quota limits, transient/rate-limit failures and other errors", () => {
    expect(classifyProbeError({ type: "provider.free-limit" })).toBe("limit")
    expect(classifyProbeError({ message: "Free Usage Limit reached" })).toBe("limit")
    expect(classifyProbeError({ message: "RATE LIMIT exceeded" })).toBe("retry")
    expect(classifyProbeError({ message: "Too Many Requests" })).toBe("retry")
    expect(classifyProbeError({ type: "provider.rate-limit" })).toBe("retry")
    expect(classifyProbeError({ message: "rate limit exceeded" })).toBe("retry")
    expect(classifyProbeError({ type: "provider.transport" })).toBe("retry")
    expect(classifyProbeError({ message: "socket hang up: ECONNRESET" })).toBe("retry")
    expect(classifyProbeError({ message: "connect ECONNREFUSED" })).toBe("retry")
    expect(classifyProbeError({ message: "Network error while probing" })).toBe("retry")
    expect(classifyProbeError({ type: "provider.auth", message: "invalid key" })).toBe("failed")
    expect(classifyProbeError({})).toBe("failed")
  })
})
