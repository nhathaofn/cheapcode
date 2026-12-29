import { Effect, Layer } from "effect"
import { Socket } from "effect/socket"
import { routeProxy } from "./options.js"

// workerd exposes the standard global WebSocket constructor directly; Node proxy agents are
// unsupported and callers passing handshake headers will fail on this runtime.
export const layer = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const global = yield* Socket.WebSocketConstructor
    return (url, input) => {
      const selectedProxy = routeProxy(url)
      if (selectedProxy) throw new Error("This runtime cannot carry tunneled WebSocket connections. Switch to Direct.")
      return global(url, input)
    }
  }),
).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal))
