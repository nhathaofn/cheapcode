import type { Egress } from "@opencode/schema/egress"
import { Effect } from "effect"
import { EOL } from "node:os"
import { Runtime } from "../../../framework/runtime"
import { Commands } from "../../commands"
import { egressRequest, formatOperation, printJson, reportError, requireEndpoint } from "./shared"

const handler = Effect.fn("cli.egress.setup")(function* (
  input: Runtime.Input<typeof Commands.commands.egress.commands.setup>,
) {
  const endpoint = yield* requireEndpoint()
  const response = yield* egressRequest<Egress.OperationResult>(
    endpoint,
    "POST",
    "/api/experimental/egress/setup",
    { timeoutMs: 300_000 },
  )
  if (input.format === "json") {
    printJson(response)
  } else {
    process.stdout.write(formatOperation(response) + EOL)
  }
  if (!response.ok) process.exitCode = 1
})

export default Runtime.handler(Commands.commands.egress.commands.setup, (input) =>
  handler(input).pipe(Effect.catch(reportError)),
)
