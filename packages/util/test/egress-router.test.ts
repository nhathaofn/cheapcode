import { describe, expect, test } from "bun:test"
import {
  assertCustomFetchUsable,
  classifyHost,
  decideRoute,
  isOpencodeHost,
  markRoutedFetch,
  matchesNoProxy,
  normalizeHost,
  routeCertifiedFetch,
  selectTransport,
  supportsCertifiedProxy,
} from "../src/egress-router.js"
import {
  EgressNotReadyError,
  publicEgressState,
  safeEndpoint,
  type EgressSnapshot,
} from "../src/egress-state.js"

const readyWarp: EgressSnapshot = {
  mode: "warp",
  phase: "ready",
  exitIp: "203.0.113.10",
  warp: { httpUrl: "http://user:secret@127.0.0.1:40001", socksUrl: "socks5://127.0.0.1:40002" },
}

const readyTor: EgressSnapshot = {
  mode: "tor",
  phase: "ready",
  exitIp: "198.51.100.7",
  tor: {
    socksUrl: "socks5://127.0.0.1:41001",
    httpUrl: "http://user:secret@127.0.0.1:41002",
    httpPort: 41002,
    controlPort: 41003,
  },
}

describe("egress routing table", () => {
  test("direct mode never tunnels any host", () => {
    const snapshot: EgressSnapshot = { mode: "direct", phase: "off" }
    expect(decideRoute("direct", "https://opencode.ai/api", snapshot, { noProxy: "" })).toEqual({
      route: "direct",
      reason: "selected",
      host: "opencode.ai",
      needsTunnel: false,
    })
    expect(decideRoute("direct", "https://example.com/", snapshot, { noProxy: "" }).route).toBe("direct")
  })

  test("loopback, private, LAN and NO_PROXY hosts always stay direct", () => {
    for (const url of [
      "http://localhost:4096/",
      "http://api.localhost/",
      "http://127.0.0.1:4096/",
      "http://127.9.9.9/",
      "http://0.0.0.0:8080/",
      "http://[::1]:4096/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
    ]) {
      const route = decideRoute("warp", url, readyWarp, { noProxy: "" })
      expect(route).toMatchObject({ route: "direct", reason: "loopback", needsTunnel: false })
      expect(decideRoute("tor", url, readyTor, { noProxy: "" }).reason).toBe("loopback")
    }
    for (const url of [
      "http://10.0.0.1/",
      "http://172.16.0.1/",
      "http://172.31.255.255/",
      "http://192.168.1.1/",
      "http://169.254.1.1/",
      "http://100.64.0.1/",
      "http://198.18.0.1/",
      "http://printer.local/",
      "http://service.internal/",
      "http://nas.lan/",
      "http://box.home.arpa/",
      "http://[fd12:3456::1]/",
      "http://[fe80::1]/",
      "http://[::ffff:10.0.0.1]/",
    ]) {
      const route = decideRoute("warp", url, readyWarp, { noProxy: "" })
      expect(route).toMatchObject({ route: "direct", reason: "private", needsTunnel: false })
    }
    expect(decideRoute("warp", "https://172.32.0.1/", readyWarp, { noProxy: "" }).route).toBe("warp")
    expect(decideRoute("warp", "https://example.com/", readyWarp, { noProxy: "example.com" })).toMatchObject({
      route: "direct",
      reason: "no_proxy",
    })
  })

  test("WARP tunnels opencode.ai and every other external host once ready", () => {
    expect(decideRoute("warp", "https://opencode.ai/api", readyWarp, { noProxy: "" })).toMatchObject({
      route: "warp",
      reason: "selected",
      needsTunnel: true,
    })
    expect(decideRoute("warp", "https://models.example.com/v1", readyWarp, { noProxy: "" })).toMatchObject({
      route: "warp",
      reason: "selected",
      needsTunnel: true,
    })
    expect(decideRoute("warp", "https://opencode.ai/api", { ...readyWarp, phase: "active" }, { noProxy: "" }).reason).toBe(
      "selected",
    )
  })

  test("WARP fails closed for external hosts before ready", () => {
    for (const phase of ["off", "starting", "rotating", "failed", "stopping"] as const) {
      expect(decideRoute("warp", "https://opencode.ai/api", { mode: "warp", phase }, { noProxy: "" })).toMatchObject({
        route: "warp",
        reason: "not-ready",
        needsTunnel: true,
      })
    }
    expect(
      decideRoute("warp", "https://opencode.ai/api", { mode: "tor", phase: "ready" }, { noProxy: "" }).reason,
    ).toBe("not-ready")
  })

  test("Tor tunnels only opencode.ai hosts and passes others direct", () => {
    expect(decideRoute("tor", "https://opencode.ai/api", readyTor, { noProxy: "" })).toMatchObject({
      route: "tor",
      reason: "tor-host",
      needsTunnel: true,
    })
    expect(decideRoute("tor", "https://api.opencode.ai/v1", readyTor, { noProxy: "" }).route).toBe("tor")
    expect(decideRoute("tor", "https://example.com/", readyTor, { noProxy: "" })).toMatchObject({
      route: "direct",
      reason: "not-tor-host",
      needsTunnel: false,
    })
    expect(decideRoute("tor", "https://opencode.ai.evil.com/", readyTor, { noProxy: "" })).toMatchObject({
      route: "direct",
      reason: "not-tor-host",
    })
    expect(decideRoute("tor", "https://opencode.ai/api", { mode: "tor", phase: "starting" }, { noProxy: "" })).toMatchObject({
      route: "tor",
      reason: "not-ready",
      needsTunnel: true,
    })
  })

  test("isOpencodeHost matches exact host and subdomains, ignoring case and trailing dot", () => {
    expect(isOpencodeHost("opencode.ai")).toBe(true)
    expect(isOpencodeHost("api.opencode.ai")).toBe(true)
    expect(isOpencodeHost("API.OPENCODE.AI.")).toBe(true)
    expect(isOpencodeHost("notopencode.ai")).toBe(false)
    expect(isOpencodeHost("opencode.ai.evil.com")).toBe(false)
    expect(isOpencodeHost("opencode.ai.")).toBe(true)
    expect(normalizeHost("[::1]")).toBe("::1")
  })

  test("matchesNoProxy supports domains, wildcards, ports, schemes and CIDR", () => {
    expect(matchesNoProxy("localhost", "80", "localhost")).toBe(true)
    expect(matchesNoProxy("api.example.com", "443", "example.com")).toBe(true)
    expect(matchesNoProxy("badexample.com", "443", "example.com")).toBe(false)
    expect(matchesNoProxy("api.example.com", "443", "*.example.com")).toBe(true)
    expect(matchesNoProxy("example.com", "443", "*.example.com")).toBe(true)
    expect(matchesNoProxy("api.example.com", "443", ".example.com")).toBe(true)
    expect(matchesNoProxy("api.example.com", "80", "example.com:443")).toBe(false)
    expect(matchesNoProxy("api.example.com", "443", "example.com:443")).toBe(true)
    expect(matchesNoProxy("api.example.com", "443", "https://example.com")).toBe(true)
    expect(matchesNoProxy("10.1.2.3", "443", "10.0.0.0/8")).toBe(true)
    expect(matchesNoProxy("11.1.2.3", "443", "10.0.0.0/8")).toBe(false)
    expect(matchesNoProxy("anything.example", "443", "*")).toBe(true)
    expect(matchesNoProxy("api.example.com", "443", "foo.test, example.com")).toBe(true)
    expect(matchesNoProxy("api.example.com", "443", "")).toBe(false)
  })

  test("selectTransport fails closed when the route is not ready", () => {
    const snapshot: EgressSnapshot = { mode: "warp", phase: "starting", step: "Starting WARP", error: "Handshaking" }
    const decision = decideRoute("warp", "https://opencode.ai/api", snapshot, { noProxy: "" })
    expect(() => selectTransport(decision, snapshot)).toThrow(EgressNotReadyError)
    try {
      selectTransport(decision, snapshot)
    } catch (error) {
      expect(error).toBeInstanceOf(EgressNotReadyError)
      const notReady = error as EgressNotReadyError
      expect(notReady.mode).toBe("warp")
      expect(notReady.phase).toBe("starting")
      expect(notReady.message).toContain("WARP is not ready")
      expect(notReady.message).toContain("Starting WARP")
      expect(notReady.retryable).toBe(true)
    }
    expect(selectTransport(decideRoute("warp", "https://opencode.ai/api", readyWarp, { noProxy: "" }), readyWarp)).toBe(
      "bun-proxy",
    )
  })

  test("classifyHost separates loopback and private ranges", () => {
    expect(classifyHost("localhost")).toBe("loopback")
    expect(classifyHost("::1")).toBe("loopback")
    expect(classifyHost("127.0.0.1")).toBe("loopback")
    expect(classifyHost("10.0.0.5")).toBe("private")
    expect(classifyHost("nas.local")).toBe("private")
    expect(classifyHost("8.8.8.8")).toBeUndefined()
  })

  test("public projections strip proxy credentials while client projection keeps loopback URLs", () => {
    const publicState = publicEgressState(readyWarp)
    expect(publicState.warp).toEqual({ host: "127.0.0.1", httpPort: 40001, socksPort: 40002, ready: true })
    expect(JSON.stringify(publicState)).not.toContain("secret")
    expect(JSON.stringify(publicEgressState(readyTor))).not.toContain("secret")
    expect(safeEndpoint("http://user:secret@127.0.0.1:40001")).toBe("127.0.0.1:40001")
  })

  test("certified proxy support is Bun-only and custom fetch is rejected under tunnel mode", () => {
    expect(supportsCertifiedProxy({ Bun: {} })).toBe(true)
    expect(supportsCertifiedProxy({})).toBe(false)
    const custom = (async () => new Response("ok")) as unknown as typeof fetch
    const direct: EgressSnapshot = { mode: "direct", phase: "off" }
    expect(() => assertCustomFetchUsable(custom, direct)).not.toThrow()
    expect(() => assertCustomFetchUsable(custom, readyWarp)).toThrow(/cannot use WARP/)
    expect(() => assertCustomFetchUsable(custom, readyTor)).toThrow(/cannot use Tor/)
    expect(() => assertCustomFetchUsable(markRoutedFetch(custom), readyWarp)).not.toThrow()
  })

  test("certified fetch carries the explicit loopback proxy under Bun", async () => {
    const seen: Array<RequestInit | undefined> = []
    const certified = {
      fetch: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        seen.push(init)
        return new Response("ok")
      }) as typeof fetch,
    }
    await routeCertifiedFetch(certified, "https://opencode.ai/api", undefined, readyWarp)
    expect((seen[0] as { proxy?: string } | undefined)?.proxy).toBe("http://user:secret@127.0.0.1:40001")
  })
})
