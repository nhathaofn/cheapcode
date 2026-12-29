import type { Egress } from "@opencode/schema/egress"
import { Effect } from "effect"
import { EOL } from "node:os"
import { Runtime } from "../../../framework/runtime"
import { Commands } from "../../commands"
import { egressRequest, formatRotate, printJson, reportError, requireEndpoint } from "./shared"

const handler = Effect.fn("cli.egress.rotate")(function* (
  input: Runtime.Input<typeof Commands.commands.egress.commands.rotate>,
) {
  const endpoint = yield* requireEndpoint()
  const response = yield* egressRequest<Egress.RotateResponse>(
    endpoint,
    "POST",
    "/api/experimental/egress/rotate",
    { timeoutMs: 120_000 },
  )
  if (input.format === "json") {
    printJson(response)
  } else {
    process.stdout.write(formatRotate(response) + EOL)
  }
  if (!response.ok) process.exitCode = 1
})

export default Runtime.handler(Commands.commands.egress.commands.rotate, (input) =>
  handler(input).pipe(Effect.catch(reportError)),
)
