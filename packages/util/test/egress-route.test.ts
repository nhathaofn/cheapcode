import { describe, expect, test } from "bun:test"
import {
  CLOUDFLARE_TRACE_URL,
  checkWarpRoute,
  detectWarpRouteProblem,
  probeDirectTrace,
  proxyEnvNames,
} from "../src/egress-route.js"

describe("direct-route trace probe", () => {
  test("requests Cloudflare trace with proxy disabled and parses ip/warp", async () => {
    const calls: Array<{ url: string; init: Record<string, unknown> }> = []
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init: init as Record<string, unknown> })
      return new Response("fl=123\nip=198.51.100.20\nwarp=off\n", { status: 200 })
    }) as unknown as typeof fetch

    expect(await probeDirectTrace(500, fetchImpl)).toEqual({ ok: true, ip: "198.51.100.20", warp: "off" })
    expect(calls[0]?.url).toBe(CLOUDFLARE_TRACE_URL)
    expect(calls[0]?.init).toMatchObject({ proxy: false, redirect: "follow" })
  })

  test("reports HTTP failures, missing exit IPs, and network errors as unverifiable", async () => {
    expect(
      await probeDirectTrace(500, (async () => new Response("error", { status: 502 })) as unknown as typeof fetch),
    ).toEqual({ ok: false, error: "direct trace returned HTTP 502" })
    expect(
      await probeDirectTrace(
        500,
        (async () => new Response("warp=on\n", { status: 200 })) as unknown as typeof fetch,
      ),
    ).toEqual({ ok: false, error: "direct trace did not report an exit IP", warp: "on" })
    expect(
      await probeDirectTrace(500, (async () => {
        throw new Error("ECONNREFUSED")
      }) as unknown as typeof fetch),
    ).toEqual({ ok: false, error: "direct trace failed: ECONNREFUSED" })
  })
})

describe("wrong-route verdict", () => {
  test("flags another WARP client when the direct trace reports warp=on", () => {
    const problem = detectWarpRouteProblem(
      "2a09:bac5:50a:36e6::578:6",
      { ok: true, ip: "104.28.211.10", warp: "on" },
      { interfaces: ["CloudflareWARP", "tun0"], proxyEnv: ["HTTPS_PROXY"] },
    )
    expect(problem).toBeDefined()
    expect(problem?.kind).toBe("warp-app")
    expect(problem?.logLine).toContain("[route] wrong-exit kind=warp-app")
    expect(problem?.logLine).toContain("expected=2a09:bac5:50a:36e6::578:6")
    expect(problem?.logLine).toContain("observed=104.28.211.10")
    expect(problem?.logLine).toContain("directWarp=on")
    expect(problem?.logLine).toContain("interfaces=CloudflareWARP,tun0")
    expect(problem?.logLine).toContain("proxyEnv=HTTPS_PROXY")
    expect(problem?.error).toContain("Cloudflare One / WARP")
    expect(problem?.error).toContain("CheapCode's own WARP tunnel exit is 2a09:bac5:50a:36e6::578:6")
    expect(problem?.error).toContain("Active tunnel interfaces: CloudflareWARP, tun0.")
    expect(problem?.error).toContain("Proxy environment set: HTTPS_PROXY.")
    expect(problem?.error).toContain("OPENCODE_EGRESS_DIAG=1")
    expect(problem?.error).toContain("egress-diag.log")
    expect(problem?.error).not.toContain("LarpCode")
    expect(problem?.error).not.toContain("larpcode")
    expect(problem?.logLine).not.toContain("LarpCode")
    expect(problem?.logLine).not.toContain("larpcode")
  })

  test("flags same-exit when direct and tunnel exit IPs match without warp=on", () => {
    const problem = detectWarpRouteProblem("203.0.113.9", { ok: true, ip: "203.0.113.9", warp: "off" })
    expect(problem?.kind).toBe("same-exit")
    expect(problem?.error).toContain("same exit IP (203.0.113.9)")
    expect(problem?.error).toContain("Another VPN, proxy, or Cloudflare WARP client")
    expect(problem?.error).toContain("CheapCode")
    expect(problem?.error).not.toContain("LarpCode")
    expect(problem?.error).not.toContain("larpcode")
    expect(problem?.logLine).not.toContain("LarpCode")
    expect(problem?.logLine).not.toContain("larpcode")
  })

  test("returns no problem for unrelated direct exits and unverifiable probes", () => {
    expect(
      detectWarpRouteProblem("203.0.113.9", { ok: true, ip: "198.51.100.5", warp: "off" }),
    ).toBeUndefined()
    expect(detectWarpRouteProblem("203.0.113.9", { ok: false, error: "offline" })).toBeUndefined()
    expect(detectWarpRouteProblem("", { ok: true, ip: "203.0.113.9", warp: "on" })).toBeUndefined()
    expect(detectWarpRouteProblem("203.0.113.9", { ok: true, ip: undefined, warp: "on" })).toBeUndefined()
  })

  test("logs names only for non-empty proxy variables", () => {
    expect(
      proxyEnvNames({
        HTTPS_PROXY: "http://user:pass@127.0.0.1:8080",
        http_proxy: "",
        ALL_PROXY: "socks5://127.0.0.1:1080",
        PATH: "C:/bin",
      }),
    ).toEqual(["ALL_PROXY", "HTTPS_PROXY"])
  })
})

describe("checkWarpRoute", () => {
  test("logs wrong-exit and fails on a wrong route", async () => {
    const lines: string[] = []
    const result = await checkWarpRoute("203.0.113.9", {
      fetchImpl: (async () =>
        new Response("ip=104.28.211.10\nwarp=on\n", { status: 200 })) as unknown as typeof fetch,
      log: (line) => lines.push(line),
      interfaces: [],
      proxyEnv: [],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.problem.kind).toBe("warp-app")
      expect(result.problem.error).not.toContain("LarpCode")
      expect(result.problem.error).not.toContain("larpcode")
    }
    expect(lines).toEqual([
      expect.stringContaining("[route] wrong-exit kind=warp-app expected=203.0.113.9 observed=104.28.211.10"),
    ])
    expect(lines[0]).not.toContain("LarpCode")
    expect(lines[0]).not.toContain("larpcode")
  })

  test("treats an unreachable direct probe as unverifiable and logs it", async () => {
    const lines: string[] = []
    const result = await checkWarpRoute("203.0.113.9", {
      fetchImpl: (async () => {
        throw new Error("offline")
      }) as unknown as typeof fetch,
      log: (line) => lines.push(line),
      interfaces: [],
      proxyEnv: [],
    })
    expect(result).toMatchObject({ ok: true })
    expect(lines[0]).toContain("[route] direct probe unavailable: direct trace failed: offline")
  })

  test("logs ok when the direct route has a separate non-WARP exit", async () => {
    const lines: string[] = []
    const result = await checkWarpRoute("203.0.113.9", {
      fetchImpl: (async () =>
        new Response("ip=198.51.100.7\nwarp=off\n", { status: 200 })) as unknown as typeof fetch,
      log: (line) => lines.push(line),
      interfaces: [],
      proxyEnv: [],
    })
    expect(result.ok).toBe(true)
    expect(lines[0]).toBe("[route] ok expected=203.0.113.9 direct=198.51.100.7 directWarp=off")
  })

  test("skips the direct probe when the expected IP is missing or blank", async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response("ip=198.51.100.7\nwarp=off\n", { status: 200 })
    }) as unknown as typeof fetch
    expect(await checkWarpRoute(undefined, { fetchImpl })).toEqual({ ok: true })
    expect(await checkWarpRoute("   ", { fetchImpl })).toEqual({ ok: true })
    expect(calls).toBe(0)
  })
})
