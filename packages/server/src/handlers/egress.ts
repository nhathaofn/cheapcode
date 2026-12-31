import {
  applyEgressMode,
  clearBurnedEgressIps,
  getBurnedIps,
  getClientDescriptor,
  getEgressState,
  getIpUsage,
  getRotationHistory,
  previewEgressRoute,
  readinessEgress,
  resetAutoRotateState,
  resetEgressHistory,
  resetRotationLimit,
  rotateEgress,
  setupEgress,
  stopEgress,
  testEgress,
} from "@opencode/core/egress"
import { Flag } from "@opencode/core/flag"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { AbsolutePath } from "@opencode/core/schema"
import { ForbiddenError, InvalidRequestError, ServiceUnavailableError } from "@opencode/protocol/errors"
import type {
  ModePayload,
  PreviewPayload,
  ProbePayload,
  ResetLimitsQuery,
  SettingsPatch,
  TestPayload,
} from "@opencode/schema/egress"
import { inspect } from "@opencode/util/egress-dependencies"
import { filePathForSettings, resolved, set, sources, type Patch } from "@opencode/util/egress-settings"
import { Global } from "@opencode/util/global"
import { Effect, Option } from "effect"
import type { HttpServerRequest } from "effect/http"

/** Whether the `egress` flag is on in the server's base configuration. */
export const egressFlagEnabled = Effect.gen(function* () {
  const global = yield* Global.Service
  const locations = yield* LocationServiceMap.Service
  return Flag.enabled("egress").pipe(
    Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(global.config) }))),
    Effect.orElseSucceed(() => false),
  )
})

function isLoopbackRequest(request: HttpServerRequest.HttpServerRequest): boolean {
  const address = Option.getOrUndefined(request.remoteAddress)
  if (address === undefined) return false
  const host = address.replace(/^::ffff:/i, "").toLowerCase()
  return host === "::1" || host.startsWith("127.")
}

function failureMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** `egress.*` in the `server.experimental` group. Every route needs the `egress` flag. */
export const makeEgress = Effect.gen(function* () {
  const enabled = yield* egressFlagEnabled
  const requireEnabled = Effect.gen(function* () {
    if (yield* enabled) return
    return yield* new ServiceUnavailableError({
      message: "Egress is disabled; enable experimental.egress",
      service: "egress",
    })
  })

  const settingsResponse = (state: { readonly ok: boolean; readonly error?: string } = { ok: true }) => {
    const report = inspect()
    return {
      ok: state.ok,
      settings: resolved(),
      sources: sources(),
      settingsPath: filePathForSettings(),
      egressState: getEgressState(),
      dependencies: report.dependencies,
      proxy: report.proxy,
      missing: report.missing,
      ...(state.error !== undefined ? { error: state.error } : {}),
    }
  }

  const writeSettings = (patch: Patch) =>
    Effect.result(
      Effect.try({
        try: () => set(patch),
        catch: (cause) => cause,
      }),
    )

  return {
    get: Effect.fn("EgressHandler.get")(function* () {
      yield* requireEnabled
      return { ok: true as const, state: getEgressState() }
    }),

    client: Effect.fn("EgressHandler.client")(function* (request: HttpServerRequest.HttpServerRequest) {
      yield* requireEnabled
      if (!isLoopbackRequest(request))
        return yield* new ForbiddenError({ message: "The egress client descriptor is only available on loopback." })
      return { ok: true as const, ...getClientDescriptor() }
    }),

    readiness: Effect.fn("EgressHandler.readiness")(function* () {
      yield* requireEnabled
      return { ok: true as const, ...readinessEgress() }
    }),

    getSettings: Effect.fn("EgressHandler.getSettings")(function* () {
      yield* requireEnabled
      return settingsResponse()
    }),

    setSettings: Effect.fn("EgressHandler.setSettings")(function* (payload: SettingsPatch) {
      yield* requireEnabled
      const patch: Patch = {
        ...(payload.autoRotate !== undefined ? { autoRotate: payload.autoRotate } : {}),
        ...(payload.autoRotateMaxPerHour !== undefined
          ? { autoRotateMaxPerHour: payload.autoRotateMaxPerHour }
          : {}),
        ...(payload.egress !== undefined ? { egress: payload.egress } : {}),
        ...(payload.autoReset !== undefined ? { autoReset: payload.autoReset } : {}),
        ...(payload.warpProtocol !== undefined ? { warpProtocol: payload.warpProtocol } : {}),
        ...(payload.resumeAfterRotation !== undefined
          ? { resumeAfterRotation: payload.resumeAfterRotation }
          : {}),
        ...(payload.egressIdentity !== undefined ? { egressIdentity: payload.egressIdentity } : {}),
      }
      if (Object.keys(patch).length === 0)
        return yield* new InvalidRequestError({ message: "no settings supplied" })

      const before = resolved()
      const written = yield* writeSettings(patch)
      if (written._tag === "Failure")
        return settingsResponse({ ok: false, error: `could not write settings: ${failureMessage(written.failure)}` })

      const after = resolved()
      const currentMode = getEgressState().mode
      const protocolChanged = patch.warpProtocol !== undefined && patch.warpProtocol !== before.warpProtocol
      const requestedEgress = patch.egress
      const applied =
        requestedEgress !== undefined
          ? yield* Effect.promise(() =>
              applyEgressMode(requestedEgress, {
                force:
                  requestedEgress === "warp" &&
                  (protocolChanged || (currentMode === "warp" && before.warpProtocol !== after.warpProtocol)),
              }),
            )
          : protocolChanged && (currentMode === "warp" || (currentMode === "direct" && after.egress === "warp"))
            ? yield* Effect.promise(() => applyEgressMode("warp", { force: true }))
            : undefined

      const response = settingsResponse()
      if (!applied) return response
      return {
        ...response,
        ok: applied.ok,
        egressState: applied.state,
        ...(applied.error !== undefined ? { error: applied.error } : {}),
      }
    }),

    setup: Effect.fn("EgressHandler.setup")(function* () {
      yield* requireEnabled
      return yield* Effect.promise(() => setupEgress())
    }),

    test: Effect.fn("EgressHandler.test")(function* (payload: TestPayload) {
      yield* requireEnabled
      const target = payload.url?.trim() || undefined
      return yield* Effect.promise(() => testEgress(target))
    }),

    rotate: Effect.fn("EgressHandler.rotate")(function* () {
      yield* requireEnabled
      const outcome = yield* Effect.promise(() => rotateEgress(undefined, { manual: true }))
      return {
        ok: outcome.status !== "failed",
        state: getEgressState(),
        outcome,
        ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      }
    }),

    stop: Effect.fn("EgressHandler.stop")(function* () {
      yield* requireEnabled
      return yield* Effect.promise(() => stopEgress())
    }),

    setMode: Effect.fn("EgressHandler.setMode")(function* (payload: ModePayload) {
      yield* requireEnabled
      if (payload.warpProtocol !== undefined && payload.mode !== "warp")
        return yield* new InvalidRequestError({
          message: "warpProtocol can only be set when egress mode is warp",
          field: "warpProtocol",
        })

      const before = resolved()
      const patch: Patch = {
        egress: payload.mode,
        ...(payload.mode === "warp" && payload.warpProtocol !== undefined
          ? { warpProtocol: payload.warpProtocol }
          : {}),
      }
      const written = yield* writeSettings(patch)
      if (written._tag === "Failure")
        return settingsResponse({ ok: false, error: `could not write settings: ${failureMessage(written.failure)}` })

      const protocolChanged =
        payload.mode === "warp" && payload.warpProtocol !== undefined && payload.warpProtocol !== before.warpProtocol
      const applied = yield* Effect.promise(() =>
        applyEgressMode(payload.mode, { force: payload.mode === "warp" && protocolChanged }),
      )
      return {
        ...settingsResponse(),
        ok: applied.ok,
        egressState: applied.state,
        ...(applied.error !== undefined ? { error: applied.error } : {}),
      }
    }),

    history: Effect.fn("EgressHandler.history")(function* () {
      yield* requireEnabled
      return {
        ok: true as const,
        rotations: getRotationHistory(50),
        burned: getBurnedIps(),
        usage: getIpUsage(),
      }
    }),

    log: Effect.fn("EgressHandler.log")(function* () {
      yield* requireEnabled
      return { ok: true as const, entries: getEgressState().requestLog ?? [] }
    }),

    clearBurned: Effect.fn("EgressHandler.clearBurned")(function* () {
      yield* requireEnabled
      clearBurnedEgressIps()
      return { ok: true as const, state: getEgressState(), burned: getBurnedIps() }
    }),

    resetLimits: Effect.fn("EgressHandler.resetLimits")(function* (query: ResetLimitsQuery) {
      yield* requireEnabled
      resetAutoRotateState()
      clearBurnedEgressIps()
      resetRotationLimit()
      const rotation =
        query.mode === "rotate"
          ? yield* Effect.promise(() => rotateEgress(undefined, { manual: true }))
          : undefined
      return {
        ok: true as const,
        deep: false as const,
        ...(rotation ? { egress: rotation, warp: rotation } : {}),
      }
    }),

    clearHistory: Effect.fn("EgressHandler.clearHistory")(function* () {
      yield* requireEnabled
      resetEgressHistory()
      return {
        ok: true as const,
        rotations: getRotationHistory(50),
        burned: getBurnedIps(),
        usage: getIpUsage(),
      }
    }),

    preview: Effect.fn("EgressHandler.preview")(function* (payload: PreviewPayload) {
      yield* requireEnabled
      const target = payload.url.trim()
      if (!target) return yield* new InvalidRequestError({ message: "url is required", field: "url" })
      return previewEgressRoute(target)
    }),

    probe: Effect.fn("EgressHandler.probe")(function* (payload: ProbePayload) {
      yield* requireEnabled
      const target = payload.url.trim()
      if (!target) return yield* new InvalidRequestError({ message: "url is required", field: "url" })
      const result = yield* Effect.promise(() => testEgress(target))
      return {
        ok: result.ok,
        state: result.state,
        ...(result.probe !== undefined ? { probe: result.probe } : {}),
        ...(result.error !== undefined ? { error: result.error } : {}),
      }
    }),
  }
})
