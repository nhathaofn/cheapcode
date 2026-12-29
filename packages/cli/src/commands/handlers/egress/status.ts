import type { Egress } from "@opencode/schema/egress"
import { filePathForSettings, resolved, sources } from "@opencode/util/egress-settings"
import { Effect } from "effect"
import { EOL } from "node:os"
import { Runtime } from "../../../framework/runtime"
import { Commands } from "../../commands"
import { discoverEndpoint, egressRequest, formatSettings, printJson, reportError } from "./shared"

const handler = Effect.fn("cli.egress.status")(function* (
  input: Runtime.Input<typeof Commands.commands.egress.commands.status>,
) {
  const endpoint = yield* discoverEndpoint()
  if (endpoint === undefined) {
    const settings = resolved()
    const settingSources = sources()
    const settingsPath = filePathForSettings()
    if (input.format === "json") {
      printJson({ ok: true, server: false, settings, sources: settingSources, settingsPath })
      return
    }
    const lines = [
      "server: not running (showing saved settings)",
      `mode: ${settings.egress}${settings.egress === "warp" ? ` (${settings.warpProtocol})` : ""} [${settingSources.egress}]`,
      `auto-rotate: ${settings.autoRotate ? "on" : "off"} (${settings.autoRotateMaxPerHour}/hour) [${settingSources.autoRotate}]`,
      `resume after rotation: ${settings.resumeAfterRotation ? "on" : "off"} [${settingSources.resumeAfterRotation}]`,
      `egress identity: ${settings.egressIdentity ? "on" : "off"} [${settingSources.egressIdentity}]`,
      `settings: ${settingsPath}`,
    ]
    process.stdout.write(lines.join(EOL) + EOL)
    return
  }
  const response = yield* egressRequest<Egress.SettingsResponse>(endpoint, "GET", "/api/experimental/egress/settings")
  if (input.format === "json") {
    printJson(response)
    return
  }
  process.stdout.write(formatSettings(response) + EOL)
})

export default Runtime.handler(Commands.commands.egress.commands.status, (input) =>
  handler(input).pipe(Effect.catch(reportError)),
)
