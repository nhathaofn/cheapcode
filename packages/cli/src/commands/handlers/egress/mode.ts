import type { Egress } from "@opencode/schema/egress"
import { filePathForSettings, set } from "@opencode/util/egress-settings"
import { Effect, Option } from "effect"
import { EOL } from "node:os"
import { Runtime } from "../../../framework/runtime"
import { Commands } from "../../commands"
import { discoverEndpoint, egressRequest, formatSettings, printJson, reportError } from "./shared"

const handler = Effect.fn("cli.egress.mode")(function* (
  input: Runtime.Input<typeof Commands.commands.egress.commands.mode>,
) {
  const protocol = Option.getOrUndefined(input.protocol)
  if (protocol !== undefined && input.mode !== "warp") {
    return yield* Effect.fail(new Error("--protocol can only be set when the egress mode is warp"))
  }
  const patch: Egress.SettingsPatch = {
    egress: input.mode,
    ...(protocol !== undefined ? { warpProtocol: protocol } : {}),
  }
  const endpoint = yield* discoverEndpoint()
  if (endpoint === undefined) {
    const settings = yield* Effect.try({
      try: () => set(patch),
      catch: (cause) => cause,
    })
    const settingsPath = filePathForSettings()
    if (input.format === "json") {
      printJson({ ok: true, server: false, settings, settingsPath })
      return
    }
    process.stdout.write(
      `Saved egress mode: ${settings.egress}${settings.egress === "warp" ? ` (${settings.warpProtocol})` : ""} in ${settingsPath} (server not running)` +
        EOL,
    )
    return
  }
  const response = yield* egressRequest<Egress.SettingsResponse>(
    endpoint,
    "POST",
    "/api/experimental/egress/mode",
    {
      body: { mode: input.mode, ...(protocol !== undefined ? { warpProtocol: protocol } : {}) },
      timeoutMs: 300_000,
    },
  )
  if (input.format === "json") {
    printJson(response)
  } else {
    process.stdout.write(formatSettings(response) + EOL)
  }
  if (!response.ok) process.exitCode = 1
})

export default Runtime.handler(Commands.commands.egress.commands.mode, (input) =>
  handler(input).pipe(Effect.catch(reportError)),
)
