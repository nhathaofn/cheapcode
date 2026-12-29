import { Egress } from "@opencode/schema/egress"
import { HttpApiEndpoint, OpenApi } from "effect/http-api"
import { ForbiddenError, InvalidRequestError, ServiceUnavailableError } from "../errors.js"

const EXPERIMENTAL = "Experimental: may change without compatibility guarantees."

const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.egress.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

const errors = [ServiceUnavailableError] as const

/** Lives in the `server.experimental` group (see `groups/experimental.ts`). */
export const EgressEndpoints = [
  HttpApiEndpoint.get("egress.get", "/api/experimental/egress", {
    success: Egress.StatusResponse,
    error: errors,
  }).annotateMerge(
    annotations(
      "get",
      "Get egress state",
      "Return the public egress state: tunnel mode, readiness phase, exit IP and recent activity. Never returns proxy credentials.",
    ),
  ),
  HttpApiEndpoint.get("egress.client", "/api/experimental/egress/client", {
    success: Egress.ClientResponse,
    error: [ForbiddenError, ServiceUnavailableError],
  }).annotateMerge(
    annotations(
      "client",
      "Get loopback egress client descriptor",
      "Return the loopback-only descriptor with proxy endpoints for local clients. Restricted to loopback requests.",
    ),
  ),
  HttpApiEndpoint.get("egress.readiness", "/api/experimental/egress/readiness", {
    success: Egress.ReadinessResponse,
    error: errors,
  }).annotateMerge(
    annotations(
      "readiness",
      "Check egress readiness",
      "Check mode, dependencies, tunnel state, exit-IP verification and auto-rotate settings.",
    ),
  ),
  HttpApiEndpoint.get("egress.settings.get", "/api/experimental/egress/settings", {
    success: Egress.SettingsResponse,
    error: errors,
  }).annotateMerge(
    annotations(
      "settings.get",
      "Get egress settings",
      "Return resolved egress settings, their sources, dependency report and current state.",
    ),
  ),
  HttpApiEndpoint.post("egress.settings.set", "/api/experimental/egress/settings", {
    payload: Egress.SettingsPatch,
    success: Egress.SettingsResponse,
    error: [InvalidRequestError, ServiceUnavailableError],
  }).annotateMerge(
    annotations(
      "settings.set",
      "Update egress settings",
      "Persist a partial egress settings patch and apply mode changes when needed.",
    ),
  ),
  HttpApiEndpoint.post("egress.setup", "/api/experimental/egress/setup", {
    success: Egress.OperationResult,
    error: errors,
  }).annotateMerge(
    annotations(
      "setup",
      "Set up egress",
      "Install missing pinned dependencies and start the selected tunnel mode.",
    ),
  ),
  HttpApiEndpoint.post("egress.test", "/api/experimental/egress/test", {
    payload: Egress.TestPayload,
    success: Egress.OperationResult,
    error: errors,
  }).annotateMerge(
    annotations(
      "test",
      "Test egress",
      "Probe the active route and exit IP, optionally against a URL.",
    ),
  ),
  HttpApiEndpoint.post("egress.rotate", "/api/experimental/egress/rotate", {
    success: Egress.RotateResponse,
    error: errors,
  }).annotateMerge(
    annotations(
      "rotate",
      "Rotate egress exit IP",
      "Rotate the active tunnel exit IP after verifying a different, unburned address.",
    ),
  ),
  HttpApiEndpoint.post("egress.stop", "/api/experimental/egress/stop", {
    success: Egress.OperationResult,
    error: errors,
  }).annotateMerge(annotations("stop", "Stop egress tunnel", "Stop the active tunnel without changing the mode.")),
  HttpApiEndpoint.post("egress.mode.set", "/api/experimental/egress/mode", {
    payload: Egress.ModePayload,
    success: Egress.SettingsResponse,
    error: [InvalidRequestError, ServiceUnavailableError],
  }).annotateMerge(
    annotations(
      "mode.set",
      "Set egress mode",
      "Persist and apply direct, Cloudflare WARP or Tor routing. WARP may select a protocol.",
    ),
  ),
  HttpApiEndpoint.get("egress.history", "/api/experimental/egress/history", {
    success: Egress.HistoryResponse,
    error: errors,
  }).annotateMerge(
    annotations(
      "history",
      "Get egress history",
      "Return recent rotation records, burned exit IPs and per-IP usage.",
    ),
  ),
  HttpApiEndpoint.get("egress.log", "/api/experimental/egress/log", {
    success: Egress.LogResponse,
    error: errors,
  }).annotateMerge(annotations("log", "Get egress request log", "Return the bounded recent outbound request log.")),
  HttpApiEndpoint.post("egress.burned.clear", "/api/experimental/egress/burned/clear", {
    success: Egress.BurnedClearResponse,
    error: errors,
  }).annotateMerge(
    annotations("burned.clear", "Clear burned IPs", "Clear the burned exit-IP list used by auto-rotation."),
  ),
  HttpApiEndpoint.post("egress.resetLimits", "/api/experimental/egress/reset-limits", {
    query: Egress.ResetLimitsQuery,
    success: Egress.ResetLimitsResponse,
    error: errors,
  }).annotateMerge(
    annotations(
      "resetLimits",
      "Reset egress limits",
      "Reset the rolling rotation cap, clear burned IPs and auto-rotate state; mode=rotate also rotates once.",
    ),
  ),
  HttpApiEndpoint.post("egress.clearHistory", "/api/experimental/egress/history/clear", {
    success: Egress.HistoryResponse,
    error: errors,
  }).annotateMerge(
    annotations(
      "clearHistory",
      "Clear egress history",
      "Clear persisted rotation history, burned exit IPs and per-IP usage.",
    ),
  ),
  HttpApiEndpoint.post("egress.preview", "/api/experimental/egress/preview", {
    payload: Egress.PreviewPayload,
    success: Egress.RoutePreview,
    error: [InvalidRequestError, ServiceUnavailableError],
  }).annotateMerge(
    annotations("preview", "Preview egress route", "Decide which route would carry a URL under the current settings."),
  ),
  HttpApiEndpoint.post("egress.probe", "/api/experimental/egress/probe", {
    payload: Egress.ProbePayload,
    success: Egress.ProbeResponse,
    error: [InvalidRequestError, ServiceUnavailableError],
  }).annotateMerge(
    annotations("probe", "Probe a URL through egress", "Send a bounded test request to a URL through the egress path."),
  ),
] as const
