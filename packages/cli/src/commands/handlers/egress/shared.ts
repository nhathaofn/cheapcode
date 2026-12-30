import { Service, type Endpoint } from "@opencode/client/effect/service"
import type { Egress } from "@opencode/schema/egress"
import { Effect, Option, Redacted, Schema } from "effect"
import { EOL } from "node:os"
import { Env } from "../../../env"
import { ServiceConfig } from "../../../services/service-config"
import { errorMessage } from "../../../util/error"
import { Server } from "../../commands"

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

export const discoverEndpoint = Effect.fn("cli.egress.discover-endpoint")(function* () {
  const server = yield* Effect.serviceOption(Server).pipe(Effect.map(Option.flatten))
  if (Option.isSome(server)) {
    const password = yield* Env.password
    return {
      url: server.value,
      auth: password
        ? { type: "basic" as const, username: "opencode", password: Redacted.value(password) }
        : undefined,
    } satisfies Endpoint
  }
  const options = yield* ServiceConfig.options({ checkVersion: false })
  return yield* Service.discover({ ...options, version: undefined })
})

export const requireEndpoint = Effect.fn("cli.egress.require-endpoint")(function* () {
  const endpoint = yield* discoverEndpoint()
  if (endpoint !== undefined) return endpoint
  return yield* Effect.fail(new Error("No running CheapCode server found. Start it or pass --server URL."))
})

export function egressRequest<A>(
  endpoint: Endpoint,
  method: "GET" | "POST",
  path: string,
  options: { readonly body?: unknown; readonly timeoutMs?: number } = {},
): Effect.Effect<A, Error> {
  return Effect.tryPromise({
    try: async (signal) => {
      const headers = new Headers(Service.headers(endpoint))
      headers.set("accept", "application/json")
      const hasBody = options.body !== undefined
      if (hasBody) headers.set("content-type", "application/json")
      const response = await fetch(new URL(path, endpoint.url), {
        method,
        headers,
        body: hasBody ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs ?? 30_000)]),
      })
      const text = await response.text()
      const payload = Option.getOrUndefined(decodeJson(text))
      if (!response.ok) throw new Error(httpError(response, payload, text))
      return payload as A
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(errorMessage(cause))),
  })
}

function httpError(response: Response, payload: unknown, text: string) {
  const detail = readErrorMessage(payload) ?? (text.trim() || response.statusText || "unknown error")
  return `Egress request failed (${response.status}): ${detail}`
}

function readErrorMessage(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (value === null || typeof value !== "object") return undefined
  if ("message" in value && typeof value.message === "string") return value.message
  if ("error" in value) return readErrorMessage(value.error)
  return undefined
}

export const reportError = (error: unknown) =>
  Effect.sync(() => {
    process.stderr.write(errorMessage(error) + EOL)
    process.exitCode = 1
  })

export function printJson(value: unknown) {
  process.stdout.write(JSON.stringify(value, null, 2) + EOL)
}

export function stateLines(state: Egress.PublicEgressState) {
  const lines = [`mode: ${state.mode}`, `phase: ${state.phase}`]
  if (state.step) lines.push(`step: ${state.step}`)
  if (state.exitIp) lines.push(`exit ip: ${state.exitIp}`)
  if (state.error) lines.push(`error: ${state.error}`)
  if (state.lastRotation)
    lines.push(
      `last rotation: ${state.lastRotation.status} (${state.lastRotation.ipBefore ?? "?"} -> ${state.lastRotation.ipAfter ?? "?"})`,
    )
  return lines
}

export function formatSettings(response: Egress.SettingsResponse) {
  const { settings, sources, egressState, dependencies, proxy, missing } = response
  const installed = dependencies.filter((item) => item.installed).length
  return [
    `mode: ${settings.egress}${settings.egress === "warp" ? ` (${settings.warpProtocol})` : ""} [${sources.egress}]`,
    ...stateLines(egressState),
    `auto-rotate: ${settings.autoRotate ? "on" : "off"} (${settings.autoRotateMaxPerHour}/hour) [${sources.autoRotate}]`,
    `resume after rotation: ${settings.resumeAfterRotation ? "on" : "off"} [${sources.resumeAfterRotation}]`,
    `egress identity: ${settings.egressIdentity ? "on" : "off"} [${sources.egressIdentity}]`,
    `settings: ${response.settingsPath}`,
    `dependencies: ${installed}/${dependencies.length} installed${missing > 0 ? ` (${missing} missing)` : ""}`,
    `proxy: ${proxy.configured ? "configured" : "not configured"}`,
    ...(response.error ? [`error: ${response.error}`] : []),
  ].join(EOL)
}

export function formatOperation(result: Egress.OperationResult) {
  const lines = [`ok: ${result.ok}`, ...stateLines(result.state)]
  if (result.probe) {
    const probe = result.probe
    lines.push(
      `probe: ${probe.ok ? "ok" : "failed"} ${probe.url}${probe.status !== undefined ? ` (HTTP ${probe.status})` : ""} in ${probe.durationMs}ms${probe.exitIp ? ` exit ip ${probe.exitIp}` : ""}${probe.error ? ` error: ${probe.error}` : ""}`,
    )
  }
  if (result.error) lines.push(`error: ${result.error}`)
  return lines.join(EOL)
}

export function formatRotate(response: Egress.RotateResponse) {
  const outcome = response.outcome
  return [
    `rotation: ${outcome.status}`,
    `mode: ${outcome.mode}`,
    `exit ip: ${outcome.ip_before ?? "?"} -> ${outcome.ip_after ?? "?"}`,
    ...(outcome.step ? [`step: ${outcome.step}`] : []),
    ...(outcome.steps.length > 0 ? [`steps: ${outcome.steps.join(", ")}`] : []),
    ...(outcome.error ? [`outcome error: ${outcome.error}`] : []),
    ...(response.ok ? [] : ["ok: false"]),
    ...(response.error && response.error !== outcome.error ? [`error: ${response.error}`] : []),
  ].join(EOL)
}
