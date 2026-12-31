import { afterEach, describe, expect, test } from "bun:test"
import { createPrivateKey, createPublicKey } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { noteRegistrationBackoff } from "../src/egress-warp-pool.js"
import { writePidRecord, type SupervisorSpec } from "../src/egress-supervisor.js"
import {
  KEY_ROTATION_TIMEOUT_MS,
  MAX_IN_PLACE_KEY_ROTATIONS,
  ROTATION_ENDPOINT_ATTEMPTS,
  WGCF_API_URL,
  WGCF_API_VERSION,
  WGCF_CLIENT_VERSION,
  WGCF_USER_AGENT,
  generateWireGuardKeyPair,
  parseWgcfAccount,
  rotateWarp,
  rotateWgcfAccountKey,
  updateWgcfAccountPrivateKey,
  type WarpCommandResult,
  type WarpTestSeams,
} from "../src/egress-warp.js"

const ipBefore = "203.0.113.55"
const endpoint = "162.159.192.1:2408"

const accountToml = [
  "# saved account",
  'device_id = "device-123"',
  'access_token = "token-abc"',
  'private_key = "old-private-key"',
  "",
].join("\r\n")

const oldProfile = [
  "[Interface]",
  "PrivateKey = old-private-key",
  "Address = 172.16.0.2/32",
  "MTU = 1280",
  "",
  "[Peer]",
  "PublicKey = peer-key",
  "Endpoint = 162.159.192.1:2408",
  "AllowedIPs = 0.0.0.0/0",
  "",
].join("\n")

const tempRoots: string[] = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function profileFromKey(privateKey: string): string {
  return [
    "[Interface]",
    `PrivateKey = ${privateKey}`,
    "Address = 172.16.0.2/32",
    "",
    "[Peer]",
    "PublicKey = peer-key",
    "Endpoint = engage.cloudflareclient.com:2408",
    "AllowedIPs = 0.0.0.0/0",
    "",
  ].join("\n")
}

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/json" } })
}

function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

function argValue(args: ReadonlyArray<string>, flag: string): string | undefined {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

const okCommand: WarpCommandResult = { code: 0, stdout: "", stderr: "" }

function failCommand(stderr: string): WarpCommandResult {
  return { code: 1, stdout: "", stderr }
}

type RunCall = { readonly binary: string; readonly args: ReadonlyArray<string>; readonly timeoutMs?: number }

type RunState = {
  readonly calls: RunCall[]
  registerCount: number
  generateCount: number
  readonly generatedKeys: string[]
}

type RunScript = {
  readonly failRegister?: (index: number) => boolean
  readonly failGenerate?: (index: number, args: ReadonlyArray<string>) => boolean
}

function freshAccount(index: number): string {
  return [
    `# fresh account ${index}`,
    `device_id = "fresh-device-${index}"`,
    `access_token = "fresh-token-${index}"`,
    `private_key = "fresh-private-${index}"`,
    "",
  ].join("\r\n")
}

function makeRun(script: RunScript = {}): { run: NonNullable<WarpTestSeams["run"]>; state: RunState } {
  const state: RunState = { calls: [], registerCount: 0, generateCount: 0, generatedKeys: [] }
  const run: NonNullable<WarpTestSeams["run"]> = async (binary, args, timeoutMs) => {
    state.calls.push({ binary, args: [...args], timeoutMs })
    if (binary.includes("wireproxy")) return okCommand
    if (args[0] === "register") {
      state.registerCount += 1
      if (script.failRegister?.(state.registerCount)) return failCommand("register failed")
      const configPath = argValue(args, "--config")
      if (!configPath) return failCommand("missing --config")
      fs.writeFileSync(configPath, freshAccount(state.registerCount), "utf8")
      return okCommand
    }
    if (args[0] === "generate") {
      state.generateCount += 1
      if (script.failGenerate?.(state.generateCount, args)) return failCommand("generate failed")
      const configPath = argValue(args, "--config")
      const profilePath = argValue(args, "--profile")
      if (!configPath || !profilePath) return failCommand("missing generate paths")
      const account = parseWgcfAccount(fs.readFileSync(configPath, "utf8"))
      if (!account) return failCommand("bad account")
      state.generatedKeys.push(account.privateKey)
      fs.writeFileSync(profilePath, profileFromKey(account.privateKey), "utf8")
      return okCommand
    }
    return failCommand(`unexpected command ${binary} ${args.join(" ")}`)
  }
  return { run, state }
}

type TraceResult = {
  readonly ip?: string
  readonly warp?: string
  readonly status?: number
}

type TraceSnapshot = {
  readonly realAccount: string | undefined
  readonly realProfile: string | undefined
  readonly activeProfile: string | undefined
}

type ProbeState = { readyCalls: number; traceCalls: number; urls: string[] }

function makeProbe(
  dir: string,
  options: {
    readonly traces: ReadonlyArray<TraceResult>
    readonly onTrace?: (snapshot: TraceSnapshot) => void
  },
): { probeFetch: typeof fetch; state: ProbeState } {
  const state: ProbeState = { readyCalls: 0, traceCalls: 0, urls: [] }
  const probeFetch = (async (input: string | URL | Request) => {
    const url = String(input)
    state.urls.push(url)
    if (url.includes("/readyz")) {
      state.readyCalls += 1
      return new Response("ok", { status: 200 })
    }
    if (url.includes("/cdn-cgi/trace")) {
      state.traceCalls += 1
      const realAccount = readText(path.join(dir, "wgcf-account.toml"))
      const realProfile = readText(path.join(dir, "wgcf-profile.conf"))
      const activeProfile = readText(path.join(dir, "wgcf-profile.active.conf"))
      options.onTrace?.({ realAccount, realProfile, activeProfile })
      const trace = options.traces[state.traceCalls - 1] ?? options.traces[options.traces.length - 1]
      if (!trace) return new Response("trace error", { status: 500 })
      if (trace.status !== undefined && trace.status !== 200) return new Response("trace error", { status: trace.status })
      const ip = trace.ip ?? "198.51.100.20"
      const warp = trace.warp ?? "on"
      return new Response(`fl=test\nip=${ip}\nwarp=${warp}\n`, { status: 200 })
    }
    throw new Error(`unexpected probe url ${url}`)
  }) as unknown as typeof fetch
  return { probeFetch, state }
}

type KeyRotateCall = { readonly url: string; readonly init?: RequestInit }

function makeKeyRotateFetch(
  respond: (call: KeyRotateCall, index: number) => Response | Promise<Response>,
): { keyRotateFetch: typeof fetch; calls: KeyRotateCall[] } {
  const calls: KeyRotateCall[] = []
  const keyRotateFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: KeyRotateCall = { url: String(input), ...(init ? { init } : {}) }
    calls.push(call)
    return respond(call, calls.length)
  }) as unknown as typeof fetch
  return { keyRotateFetch, calls }
}

type WarpState = {
  readonly root: string
  readonly dir: string
  readonly accountPath: string
  readonly profilePath: string
  readonly cachedProfilePath: string
  readonly pidFile: string
}

function setupWarpState(
  options: { readonly account?: string | null; readonly profile?: string | null; readonly live?: boolean } = {},
): WarpState {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-egress-warp-"))
  tempRoots.push(root)
  const dir = path.join(root, "warp")
  fs.mkdirSync(dir, { recursive: true })
  const accountPath = path.join(dir, "wgcf-account.toml")
  const profilePath = path.join(dir, "wgcf-profile.conf")
  const cachedProfilePath = path.join(dir, "wgcf-profile.last-good.conf")
  const pidFile = path.join(dir, "wireproxy.pid")
  if (options.account !== null) fs.writeFileSync(accountPath, options.account ?? accountToml, "utf8")
  if (options.profile !== null) fs.writeFileSync(profilePath, options.profile ?? oldProfile, "utf8")
  if (options.live) {
    writePidRecord(pidFile, {
      childPid: process.pid,
      kind: "warp",
      command: "wireproxy",
      configPath: path.join(dir, "wireproxy.conf"),
    })
  }
  return { root, dir, accountPath, profilePath, cachedProfilePath, pidFile }
}

function makeSeams(input: {
  readonly dir: string
  readonly run: NonNullable<WarpTestSeams["run"]>
  readonly spawnSupervisor?: WarpTestSeams["spawnSupervisor"]
  readonly stopSupervisedPid?: WarpTestSeams["stopSupervisedPid"]
  readonly acquireRegistrationLock?: WarpTestSeams["acquireRegistrationLock"]
  readonly isBurnedIp?: WarpTestSeams["isBurnedIp"]
  readonly keyRotateTimeoutMs?: number
}): { seams: WarpTestSeams; spawns: SupervisorSpec[]; stops: string[] } {
  const spawns: SupervisorSpec[] = []
  const stops: string[] = []
  const spawnSupervisor: NonNullable<WarpTestSeams["spawnSupervisor"]> = (spec) => {
    spawns.push(spec)
    fs.writeFileSync(spec.logPath, "Received handshake response\n", "utf8")
    writePidRecord(spec.pidFile, {
      childPid: process.pid,
      kind: spec.kind,
      command: spec.binary,
      configPath: spec.configPath,
    })
    return {}
  }
  const stopSupervisedPid: NonNullable<WarpTestSeams["stopSupervisedPid"]> = async (pidFile, timeoutMs) => {
    stops.push(pidFile)
    return input.stopSupervisedPid ? input.stopSupervisedPid(pidFile, timeoutMs) : { stopped: true }
  }
  const seams: WarpTestSeams = {
    stateDir: input.dir,
    deps: { wireproxy: "wireproxy", wgcf: "wgcf" },
    run: input.run,
    spawnSupervisor: input.spawnSupervisor ?? spawnSupervisor,
    stopSupervisedPid,
    pickPorts: async (count) => [41001, 41002, 41003].slice(0, count),
    ...(input.acquireRegistrationLock ? { acquireRegistrationLock: input.acquireRegistrationLock } : {}),
    isBurnedIp: input.isBurnedIp ?? (() => false),
    ...(input.keyRotateTimeoutMs !== undefined ? { keyRotateTimeoutMs: input.keyRotateTimeoutMs } : {}),
  }
  return { seams, spawns, stops }
}

function rotateOptions(params: {
  readonly seams: WarpTestSeams
  readonly keyRotateFetch: typeof fetch
  readonly probeFetch: typeof fetch
  readonly logs?: string[]
  readonly cancelled?: () => boolean
  readonly rejectIdentities?: ReadonlyArray<string>
}) {
  return rotateWarp({
    ipBefore,
    endpoint,
    skipDependencies: true,
    log: (line) => params.logs?.push(line),
    keyRotateFetch: params.keyRotateFetch,
    probeFetch: params.probeFetch,
    readyTimeoutMs: 500,
    traceTimeoutMs: 50,
    maxEndpointAttempts: 1,
    ...(params.cancelled ? { cancelled: params.cancelled } : {}),
    ...(params.rejectIdentities ? { rejectIdentities: params.rejectIdentities } : {}),
    _test: params.seams,
  })
}

function expectNoTempFiles(dir: string): void {
  for (const name of [
    "wgcf-account.rotate.toml",
    "wgcf-profile.rotate.conf",
    "wgcf-account.fresh.toml",
    "wgcf-profile.fresh.conf",
    "wgcf-account.backup.toml",
    "wgcf-profile.backup.conf",
    "register.lock",
  ]) {
    expect(fs.existsSync(path.join(dir, name)), name).toBe(false)
  }
}

describe("WARP key rotation primitives", () => {
  test("exports the required rotation constants", () => {
    expect(MAX_IN_PLACE_KEY_ROTATIONS).toBe(2)
    expect(KEY_ROTATION_TIMEOUT_MS).toBe(12_000)
    expect(WGCF_API_VERSION).toBe("v0a5641")
    expect(WGCF_API_URL).toBe("https://api.cloudflareclient.com")
    expect(WGCF_USER_AGENT).toBe("1.1.1.1/6.38.9-5641 (Android 16.0.0)")
    expect(WGCF_CLIENT_VERSION).toBe("a-6.38.9-5641")
    expect(ROTATION_ENDPOINT_ATTEMPTS).toBe(8)
  })

  test("parses wgcf account fields from quoted and bare TOML values", () => {
    expect(parseWgcfAccount(accountToml)).toEqual({
      deviceId: "device-123",
      accessToken: "token-abc",
      privateKey: "old-private-key",
    })
    expect(parseWgcfAccount("device_id = bare-id\naccess_token = 'single-token'\nprivate_key = bare-key\n")).toEqual({
      deviceId: "bare-id",
      accessToken: "single-token",
      privateKey: "bare-key",
    })
    expect(parseWgcfAccount('device_id = "only-device"\n')).toBeUndefined()
    expect(parseWgcfAccount("")).toBeUndefined()
  })

  test("replaces only private_key while preserving CRLF, comments, and other values", () => {
    const updated = updateWgcfAccountPrivateKey(accountToml, "new-private-key")
    expect(updated).toBe(accountToml.replace('"old-private-key"', '"new-private-key"'))
    expect(updated).toContain("\r\n")
    expect(updated).toContain("# saved account")
    expect(parseWgcfAccount(updated!)?.deviceId).toBe("device-123")
    expect(updateWgcfAccountPrivateKey('device_id = "x"\r\n', "key")).toBeUndefined()
  })

  test("generates a valid X25519 key pair", () => {
    const pair = generateWireGuardKeyPair()
    expect(Buffer.from(pair.privateKey, "base64")).toHaveLength(32)
    expect(Buffer.from(pair.publicKey, "base64")).toHaveLength(32)
    const toBase64Url = (value: string) => value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    const priv = createPrivateKey({
      key: {
        kty: "OKP",
        crv: "X25519",
        d: toBase64Url(pair.privateKey),
        x: toBase64Url(pair.publicKey),
      },
      format: "jwk",
    })
    const pub = createPublicKey(priv).export({ format: "jwk" }) as { x?: string }
    expect(Buffer.from(pub.x ?? "", "base64url").toString("base64")).toBe(pair.publicKey)
    expect(generateWireGuardKeyPair().privateKey).not.toBe(pair.privateKey)
  })

  test("PATCHes the existing device registration and updates the saved account", async () => {
    const { keyRotateFetch, calls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true, result: {} })),
    )
    const logs: string[] = []
    const result = await rotateWgcfAccountKey(accountToml, {
      fetchImpl: keyRotateFetch,
      log: (line) => logs.push(line),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("expected rotation to succeed")
    expect(result.privateKey).not.toBe("old-private-key")
    expect(result.accountText).toBe(accountToml.replace('"old-private-key"', `"${result.privateKey}"`))
    expect(result.accountText).toContain("\r\n")
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(`${WGCF_API_URL}/${WGCF_API_VERSION}/reg/device-123`)
    expect(calls[0]!.init?.method).toBe("PATCH")
    const headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get("authorization")).toBe("Bearer token-abc")
    expect(headers.get("user-agent")).toBe(WGCF_USER_AGENT)
    expect(headers.get("cf-client-version")).toBe(WGCF_CLIENT_VERSION)
    expect(headers.get("content-type")).toBe("application/json")
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      key: result.publicKey,
      key_type: "curve25519",
      tunnel_type: "wireguard",
    })
    expect(logs.some((line) => line.includes("PATCH device key"))).toBe(true)
  })

  test("reports HTTP errors, JSON rejections, malformed accounts, and pre-cancelled calls", async () => {
    const httpFailure = makeKeyRotateFetch(() => jsonResponse("device not found", 404))
    const failed = await rotateWgcfAccountKey(accountToml, { fetchImpl: httpFailure.keyRotateFetch })
    expect(failed).toMatchObject({ ok: false, step: "key-rotate" })
    if (failed.ok) throw new Error("expected failure")
    expect(failed.error).toContain("HTTP 404")
    expect("accountText" in failed).toBe(false)

    const rejected = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: false, errors: [{ message: "bad key" }] })),
    )
    const rejectedResult = await rotateWgcfAccountKey(accountToml, { fetchImpl: rejected.keyRotateFetch })
    expect(rejectedResult).toMatchObject({ ok: false, step: "key-rotate" })
    if (!rejectedResult.ok) expect(rejectedResult.error).toContain("rejected")

    const unused = makeKeyRotateFetch(() => jsonResponse("{}"))
    const missing = await rotateWgcfAccountKey('device_id = "only"\r\n', { fetchImpl: unused.keyRotateFetch })
    expect(missing).toMatchObject({ ok: false, step: "key-rotate" })
    const cancelled = await rotateWgcfAccountKey(accountToml, {
      fetchImpl: unused.keyRotateFetch,
      cancelled: () => true,
    })
    expect(cancelled).toMatchObject({ ok: false, step: "cancelled", retryable: true })
    expect(unused.calls).toHaveLength(0)
  })

  test("times out a hanging PATCH request", async () => {
    const hanging = makeKeyRotateFetch(() => new Promise<Response>(() => {}))
    const result = await rotateWgcfAccountKey(accountToml, {
      fetchImpl: hanging.keyRotateFetch,
      timeoutMs: 10,
    })
    expect(result).toMatchObject({ ok: false, step: "key-rotate" })
    if (!result.ok) expect(result.error).toContain("timed out after 10ms")
    expect(hanging.calls).toHaveLength(1)
  })
})

describe("rotateWarp in-place key rotation", () => {
  test("promotes the rotated-key profile only after tunnel verification without registering", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true, result: {} })),
    )
    const snapshots: TraceSnapshot[] = []
    const { probeFetch, state: probeState } = makeProbe(state.dir, {
      traces: [{ ip: "198.51.100.20" }],
      onTrace: (snapshot) => snapshots.push(snapshot),
    })
    const logs: string[] = []
    const { seams, stops } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch, logs })

    expect(outcome.status).toBe("rotated")
    if (outcome.status !== "rotated") throw new Error("expected rotated outcome")
    expect(outcome.ip_before).toBe(ipBefore)
    expect(outcome.ip_after).toBe("198.51.100.20")
    expect(outcome.tunnel?.exitIp).toBe("198.51.100.20")
    expect(outcome.steps).toContain("rotate wgcf device key")
    expect(outcome.steps).toContain("stop current tunnel")
    expect(outcome.steps).not.toContain("register fresh wgcf identity")
    expect(runState.registerCount).toBe(0)
    expect(runState.generateCount).toBe(1)
    expect(probeState.traceCalls).toBe(1)
    expect(stops.length).toBeGreaterThanOrEqual(1)

    expect(keyCalls).toHaveLength(1)
    expect(keyCalls[0]!.url).toBe(`${WGCF_API_URL}/${WGCF_API_VERSION}/reg/device-123`)
    expect(keyCalls[0]!.init?.method).toBe("PATCH")
    const headers = new Headers(keyCalls[0]!.init?.headers)
    expect(headers.get("authorization")).toBe("Bearer token-abc")
    expect(headers.get("user-agent")).toBe(WGCF_USER_AGENT)
    expect(headers.get("cf-client-version")).toBe(WGCF_CLIENT_VERSION)
    const body = JSON.parse(String(keyCalls[0]!.init?.body)) as {
      key?: string
      key_type?: string
      tunnel_type?: string
    }
    expect(body.key_type).toBe("curve25519")
    expect(body.tunnel_type).toBe("wireguard")
    expect(Buffer.from(body.key ?? "", "base64")).toHaveLength(32)

    // During trace verification the saved files must still be the previous ones.
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]!.realAccount).toBe(accountToml)
    expect(snapshots[0]!.realProfile).toBe(oldProfile)

    const updatedAccountText = fs.readFileSync(state.accountPath, "utf8")
    const updated = parseWgcfAccount(updatedAccountText)
    expect(updated?.deviceId).toBe("device-123")
    expect(updated?.accessToken).toBe("token-abc")
    expect(updated?.privateKey).not.toBe("old-private-key")
    expect(Buffer.from(updated?.privateKey ?? "", "base64")).toHaveLength(32)
    expect(updatedAccountText).toBe(accountToml.replace('"old-private-key"', `"${updated?.privateKey}"`))
    expect(updatedAccountText).toContain("# saved account")
    expect(updatedAccountText).toContain("\r\n")
    expect(fs.readFileSync(state.profilePath, "utf8")).toContain(`PrivateKey = ${updated?.privateKey}`)
    expect(fs.readFileSync(state.cachedProfilePath, "utf8")).toContain(`PrivateKey = ${updated?.privateKey}`)
    expect(logs.some((line) => line.includes("profile=rotated-key"))).toBe(true)
    expectNoTempFiles(state.dir)
  })

  test("failed rotated-profile verification never promotes and falls back to fresh", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun({ failRegister: () => true })
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true })),
    )
    const { probeFetch } = makeProbe(state.dir, { traces: [{ warp: "off" }] })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") throw new Error("expected failed outcome")
    expect(outcome.step).toBe("register")
    expect(outcome.keptPrevious).toBeUndefined()
    expect(outcome.steps).toContain("rotate wgcf device key")
    expect(outcome.steps).toContain("stop current tunnel")
    expect(outcome.steps.some((line) => line.includes("rotated profile failed step=trace"))).toBe(true)
    expect(outcome.steps).toContain("register fresh wgcf identity")
    expect(outcome.steps.some((line) => line.includes("register failed step=register"))).toBe(true)
    expect(keyCalls).toHaveLength(1)
    expect(runState.registerCount).toBe(1)
    expect(fs.readFileSync(state.accountPath, "utf8")).toBe(accountToml)
    expect(fs.readFileSync(state.profilePath, "utf8")).toBe(oldProfile)
    expectNoTempFiles(state.dir)
  })

  test("rotated profile generation failure never promotes the rotated account", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun({
      failGenerate: (index) => index === 1,
      failRegister: () => true,
    })
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true })),
    )
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.20" }] })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") throw new Error("expected failed outcome")
    expect(outcome.step).toBe("register")
    expect(outcome.keptPrevious).toBe(true)
    expect(outcome.steps.some((line) => line.includes("rotated profile generation failed step=generate"))).toBe(true)
    expect(outcome.steps).not.toContain("stop current tunnel")
    expect(keyCalls).toHaveLength(1)
    expect(runState.generateCount).toBe(1)
    expect(runState.registerCount).toBe(1)
    expect(fs.readFileSync(state.accountPath, "utf8")).toBe(accountToml)
    expect(fs.readFileSync(state.profilePath, "utf8")).toBe(oldProfile)
    expectNoTempFiles(state.dir)
  })

  test("same-ip rekey attempt continues to a second rotation and succeeds", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true })),
    )
    const { probeFetch, state: probeState } = makeProbe(state.dir, {
      traces: [{ ip: ipBefore }, { ip: "198.51.100.20" }],
    })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("rotated")
    if (outcome.status !== "rotated") throw new Error("expected rotated outcome")
    expect(outcome.ip_after).toBe("198.51.100.20")
    expect(keyCalls).toHaveLength(2)
    expect(runState.registerCount).toBe(0)
    expect(runState.generateCount).toBe(2)
    expect(runState.generatedKeys).toHaveLength(2)
    expect(runState.generatedKeys[0]).not.toBe(runState.generatedKeys[1])
    expect(probeState.traceCalls).toBe(2)
    expect(outcome.steps).toContain("rotate wgcf device key")
    expect(outcome.steps).toContain("rotate wgcf device key attempt=2")
    expect(outcome.steps.some((line) => line.includes("rotated profile failed step=same-ip"))).toBe(true)
    const account = parseWgcfAccount(fs.readFileSync(state.accountPath, "utf8"))
    expect(account?.privateKey).toBe(runState.generatedKeys[1])
    expect(fs.readFileSync(state.profilePath, "utf8")).toContain(`PrivateKey = ${runState.generatedKeys[1]}`)
    expectNoTempFiles(state.dir)
  })

  test("burned rekey stops after two in-place attempts and falls back to fresh", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true })),
    )
    const burnedIps: string[] = []
    const { probeFetch } = makeProbe(state.dir, {
      traces: [{ ip: ipBefore }, { ip: "198.51.100.66" }, { ip: "198.51.100.77" }],
    })
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      isBurnedIp: (ip) => {
        burnedIps.push(ip)
        return ip === "198.51.100.66"
      },
    })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("rotated")
    if (outcome.status !== "rotated") throw new Error("expected rotated outcome")
    expect(outcome.ip_after).toBe("198.51.100.77")
    expect(keyCalls).toHaveLength(MAX_IN_PLACE_KEY_ROTATIONS)
    expect(runState.registerCount).toBe(1)
    expect(runState.generateCount).toBe(3)
    expect(burnedIps).toEqual(["198.51.100.66", "198.51.100.77"])
    expect(outcome.steps).toContain("rotate wgcf device key attempt=2")
    expect(outcome.steps).not.toContain("rotate wgcf device key attempt=3")
    expect(outcome.steps.some((line) => line.includes("rotated profile failed step=same-ip"))).toBe(true)
    expect(outcome.steps.some((line) => line.includes("rotated profile failed step=burned"))).toBe(true)
    expect(outcome.steps).toContain("register fresh wgcf identity")
    const account = parseWgcfAccount(fs.readFileSync(state.accountPath, "utf8"))
    expect(account?.deviceId).toBe("fresh-device-1")
    expect(fs.readFileSync(state.profilePath, "utf8")).toContain("PrivateKey = fresh-private-1")
    expectNoTempFiles(state.dir)
  })

  test("busy registration lock skips in-place rotation and falls back to fresh", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true })),
    )
    const { probeFetch, state: probeState } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.30" }] })
    const lockCalls: string[] = []
    let releaseCalls = 0
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      acquireRegistrationLock: async (dir) => {
        lockCalls.push(dir)
        if (lockCalls.length === 1) {
          return { ok: false, error: "Another WARP registration is already running (pid 999)" }
        }
        return { ok: true, path: path.join(dir, "register.lock"), release: () => { releaseCalls += 1 } }
      },
    })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("rotated")
    if (outcome.status !== "rotated") throw new Error("expected rotated outcome")
    expect(outcome.ip_after).toBe("198.51.100.30")
    expect(keyCalls).toHaveLength(0)
    expect(lockCalls).toEqual([state.dir, state.dir])
    expect(releaseCalls).toBe(1)
    expect(runState.registerCount).toBe(1)
    expect(probeState.traceCalls).toBe(1)
    expect(outcome.steps).toContain(
      "device key rotation skipped step=register error=Another WARP registration is already running (pid 999)",
    )
    expect(outcome.steps).toContain("register fresh wgcf identity")
    expect(outcome.steps).toContain("stop current tunnel")
    const account = parseWgcfAccount(fs.readFileSync(state.accountPath, "utf8"))
    expect(account?.privateKey).toBe("fresh-private-1")
    expect(fs.readFileSync(state.profilePath, "utf8")).toContain("PrivateKey = fresh-private-1")
    expect(fs.readFileSync(state.cachedProfilePath, "utf8")).toContain("PrivateKey = fresh-private-1")
    expectNoTempFiles(state.dir)
  })

  const patchFailures: ReadonlyArray<{
    readonly name: string
    readonly makeFetch: () => ReturnType<typeof makeKeyRotateFetch>
    readonly keyRotateTimeoutMs?: number
  }> = [
    {
      name: "HTTP 403",
      makeFetch: () => makeKeyRotateFetch(() => jsonResponse("forbidden", 403)),
    },
    {
      name: "HTTP 500",
      makeFetch: () => makeKeyRotateFetch(() => jsonResponse("server error", 500)),
    },
    {
      name: "network error",
      makeFetch: () =>
        makeKeyRotateFetch(() => {
          throw new Error("connection reset")
        }),
    },
    {
      name: "timeout",
      makeFetch: () => makeKeyRotateFetch(() => new Promise<Response>(() => {})),
      keyRotateTimeoutMs: 20,
    },
  ]

  for (const scenario of patchFailures) {
    test(`PATCH ${scenario.name} falls back to fresh registration without losing saved files`, async () => {
      const state = setupWarpState({ live: true })
      const { run, state: runState } = makeRun({ failRegister: () => true })
      const { keyRotateFetch, calls: keyCalls } = scenario.makeFetch()
      const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.20" }] })
      const { seams } = makeSeams({
        dir: state.dir,
        run,
        ...(scenario.keyRotateTimeoutMs !== undefined
          ? { keyRotateTimeoutMs: scenario.keyRotateTimeoutMs }
          : {}),
      })
      const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

      expect(outcome.status).toBe("failed")
      if (outcome.status !== "failed") throw new Error("expected failed outcome")
      expect(outcome.step).toBe("register")
      expect(outcome.keptPrevious).toBe(true)
      expect(keyCalls).toHaveLength(1)
      expect(runState.registerCount).toBe(1)
      expect(outcome.steps).toContain("rotate wgcf device key")
      expect(outcome.steps.some((line) => line.includes("device key rotation failed step=key-rotate"))).toBe(true)
      expect(outcome.steps).toContain("register fresh wgcf identity")
      expect(outcome.steps.some((line) => line.includes("register failed step=register"))).toBe(true)
      expect(fs.readFileSync(state.accountPath, "utf8")).toBe(accountToml)
      expect(fs.readFileSync(state.profilePath, "utf8")).toBe(oldProfile)
      expectNoTempFiles(state.dir)
    })
  }

  test("fresh fallback failure restores the previous profile", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun({ failRegister: (index) => index === 2 })
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() => jsonResponse("blocked", 403))
    const { probeFetch, state: probeState } = makeProbe(state.dir, {
      traces: [{ warp: "off" }, { ip: "198.51.100.99" }],
    })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("rotated")
    if (outcome.status !== "rotated") throw new Error("expected rotated outcome")
    expect(outcome.ip_after).toBe("198.51.100.99")
    expect(outcome.tunnel?.exitIp).toBe("198.51.100.99")
    expect(keyCalls).toHaveLength(1)
    expect(runState.registerCount).toBe(2)
    expect(runState.generateCount).toBe(1)
    expect(probeState.traceCalls).toBe(2)
    expect(outcome.steps).toContain("restore previous profile")
    expect(outcome.steps).toContain("previous restored ip=198.51.100.99")
    expect(outcome.steps).toContain("previous profile has a fresh identity")
    expect(outcome.steps.some((line) => line.includes("fresh profile failed step=trace"))).toBe(true)
    expect(outcome.steps.some((line) => line.includes("backup register failed step=register"))).toBe(true)
    expect(fs.readFileSync(state.accountPath, "utf8")).toBe(accountToml)
    expect(fs.readFileSync(state.profilePath, "utf8")).toContain("PrivateKey = old-private-key")
    expectNoTempFiles(state.dir)
  })

  test("fresh and backup failure restores the latest rotated profile after rekey", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun({ failRegister: (index) => index === 2 })
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true })),
    )
    const { probeFetch, state: probeState } = makeProbe(state.dir, {
      traces: [{ warp: "off" }, { warp: "off" }, { ip: "198.51.100.99" }],
    })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("rotated")
    if (outcome.status !== "rotated") throw new Error("expected rotated outcome")
    expect(outcome.ip_after).toBe("198.51.100.99")
    expect(keyCalls).toHaveLength(1)
    expect(runState.registerCount).toBe(2)
    expect(runState.generateCount).toBe(2)
    expect(probeState.traceCalls).toBe(3)
    expect(outcome.steps).toContain("restore rotated profile")
    expect(outcome.steps.some((line) => line.includes("fresh profile failed step=trace"))).toBe(true)
    expect(outcome.steps.some((line) => line.includes("backup register failed step=register"))).toBe(true)
    const rotatedKey = runState.generatedKeys[0]!
    expect(rotatedKey).not.toBe("old-private-key")
    expect(parseWgcfAccount(fs.readFileSync(state.accountPath, "utf8"))?.privateKey).toBe(rotatedKey)
    expect(fs.readFileSync(state.profilePath, "utf8")).toContain(`PrivateKey = ${rotatedKey}`)
    expect(fs.readFileSync(state.cachedProfilePath, "utf8")).toContain(`PrivateKey = ${rotatedKey}`)
    expectNoTempFiles(state.dir)
  })

  test("without a saved account the fresh path runs directly", async () => {
    const state = setupWarpState({ account: null, profile: null })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true })),
    )
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.40" }] })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("rotated")
    if (outcome.status !== "rotated") throw new Error("expected rotated outcome")
    expect(outcome.ip_after).toBe("198.51.100.40")
    expect(keyCalls).toHaveLength(0)
    expect(outcome.steps).not.toContain("rotate wgcf device key")
    expect(outcome.steps).toContain("register fresh wgcf identity")
    expect(runState.registerCount).toBe(1)
    expect(runState.generateCount).toBe(1)
    expect(parseWgcfAccount(fs.readFileSync(state.accountPath, "utf8"))?.deviceId).toBe("fresh-device-1")
    expect(fs.readFileSync(state.profilePath, "utf8")).toContain("PrivateKey = fresh-private-1")
    expectNoTempFiles(state.dir)
  })
})

describe("WARP registration lock", () => {
  test("busy lock on the fresh path fails registration without running wgcf", async () => {
    const state = setupWarpState({ account: null, profile: null })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch } = makeKeyRotateFetch(() => jsonResponse(JSON.stringify({ success: true })))
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.40" }] })
    const logs: string[] = []
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      acquireRegistrationLock: async () => ({ ok: false, error: "locked by pid 123" }),
    })

    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch, logs })

    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") throw new Error("expected failed outcome")
    expect(outcome.step).toBe("register")
    expect(outcome.error).toContain("locked by pid 123")
    expect(runState.registerCount).toBe(0)
    expect(runState.generateCount).toBe(0)
    expect(logs).toContain("[warp] registration lock busy: locked by pid 123")
    expectNoTempFiles(state.dir)
  })

  test("releases the registration lock once after a successful register", async () => {
    const state = setupWarpState({ account: null, profile: null })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch } = makeKeyRotateFetch(() => jsonResponse(JSON.stringify({ success: true })))
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.40" }] })
    let releaseCalls = 0
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      acquireRegistrationLock: async (dir) => ({
        ok: true,
        path: path.join(dir, "register.lock"),
        release: () => {
          releaseCalls += 1
        },
      }),
    })

    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("rotated")
    expect(runState.registerCount).toBe(1)
    expect(runState.generateCount).toBe(1)
    expect(releaseCalls).toBe(1)
  })

  test("releases the registration lock once when wgcf register fails", async () => {
    const state = setupWarpState({ account: null, profile: null })
    const { run, state: runState } = makeRun({ failRegister: () => true })
    const { keyRotateFetch } = makeKeyRotateFetch(() => jsonResponse(JSON.stringify({ success: true })))
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.40" }] })
    let releaseCalls = 0
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      acquireRegistrationLock: async (dir) => ({
        ok: true,
        path: path.join(dir, "register.lock"),
        release: () => {
          releaseCalls += 1
        },
      }),
    })

    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") throw new Error("expected failed outcome")
    expect(outcome.step).toBe("register")
    expect(runState.registerCount).toBe(1)
    expect(releaseCalls).toBe(1)
  })

  test("cancellation before acquire does not acquire or release the lock", async () => {
    const state = setupWarpState({ account: null, profile: null })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch } = makeKeyRotateFetch(() => jsonResponse(JSON.stringify({ success: true })))
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.40" }] })
    let acquires = 0
    let releaseCalls = 0
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      acquireRegistrationLock: async (dir) => {
        acquires += 1
        return {
          ok: true,
          path: path.join(dir, "register.lock"),
          release: () => {
            releaseCalls += 1
          },
        }
      },
    })

    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch, cancelled: () => true })

    expect(outcome).toMatchObject({ status: "failed", step: "cancelled" })
    expect(acquires).toBe(0)
    expect(releaseCalls).toBe(0)
    expect(runState.registerCount).toBe(0)
  })

  test("cancellation after acquire releases the lock without running wgcf", async () => {
    const state = setupWarpState({ account: null, profile: null })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch } = makeKeyRotateFetch(() => jsonResponse(JSON.stringify({ success: true })))
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.40" }] })
    let cancelled = false
    let releaseCalls = 0
    let acquires = 0
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      acquireRegistrationLock: async (dir) => {
        acquires += 1
        cancelled = true
        return {
          ok: true,
          path: path.join(dir, "register.lock"),
          release: () => {
            releaseCalls += 1
          },
        }
      },
    })

    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch, cancelled: () => cancelled })

    expect(outcome).toMatchObject({ status: "failed", step: "cancelled" })
    expect(acquires).toBe(1)
    expect(releaseCalls).toBe(1)
    expect(runState.registerCount).toBe(0)
  })

  test("active registration backoff returns retryAfterMs, releases the lock, and skips wgcf", async () => {
    const state = setupWarpState({ account: null, profile: null })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch } = makeKeyRotateFetch(() => jsonResponse(JSON.stringify({ success: true })))
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.40" }] })
    noteRegistrationBackoff(state.dir, Date.now(), 60_000, "rate limited")
    let releaseCalls = 0
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      acquireRegistrationLock: async (dir) => ({
        ok: true,
        path: path.join(dir, "register.lock"),
        release: () => {
          releaseCalls += 1
        },
      }),
    })

    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch })

    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") throw new Error("expected failed outcome")
    expect(outcome.step).toBe("register")
    expect(outcome.retryAfterMs).toBeGreaterThan(0)
    expect(releaseCalls).toBe(1)
    expect(runState.registerCount).toBe(0)
  })
})

describe("rotateWarp cancellation", () => {
  test("cancelled before starting keeps the live tunnel without touching state", async () => {
    const state = setupWarpState({ live: true })
    const { run, state: runState } = makeRun()
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() =>
      jsonResponse(JSON.stringify({ success: true })),
    )
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.20" }] })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch, cancelled: () => true })

    expect(outcome).toMatchObject({
      status: "failed",
      step: "cancelled",
      error: "WARP rotation was cancelled",
      ip_before: ipBefore,
      keptPrevious: true,
    })
    expect(outcome.steps).toEqual([`ip_before=${ipBefore}`])
    expect(keyCalls).toHaveLength(0)
    expect(runState.calls).toHaveLength(0)
    expect(fs.readFileSync(state.accountPath, "utf8")).toBe(accountToml)
    expect(fs.readFileSync(state.profilePath, "utf8")).toBe(oldProfile)
    expectNoTempFiles(state.dir)
  })

  test("pre-cancelled rotation without a live tunnel omits keptPrevious", async () => {
    const state = setupWarpState()
    const { run } = makeRun()
    const { keyRotateFetch } = makeKeyRotateFetch(() => jsonResponse(JSON.stringify({ success: true })))
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.20" }] })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({ seams, keyRotateFetch, probeFetch, cancelled: () => true })

    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") throw new Error("expected failed outcome")
    expect(outcome.step).toBe("cancelled")
    expect(outcome.keptPrevious).toBeUndefined()
    expectNoTempFiles(state.dir)
  })

  test("cancelled during in-place PATCH returns cancelled with keptPrevious", async () => {
    const state = setupWarpState({ live: true })
    let cancelled = false
    const { run, state: runState } = makeRun()
    const { keyRotateFetch, calls: keyCalls } = makeKeyRotateFetch(() => {
      cancelled = true
      return jsonResponse(JSON.stringify({ success: true }))
    })
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.20" }] })
    const { seams } = makeSeams({ dir: state.dir, run })
    const outcome = await rotateOptions({
      seams,
      keyRotateFetch,
      probeFetch,
      cancelled: () => cancelled,
    })

    expect(outcome).toMatchObject({
      status: "failed",
      step: "cancelled",
      error: "WARP rotation was cancelled",
      ip_before: ipBefore,
      keptPrevious: true,
    })
    expect(keyCalls).toHaveLength(1)
    expect(runState.calls).toHaveLength(0)
    expect(outcome.steps).toContain("rotate wgcf device key")
    expect(fs.readFileSync(state.accountPath, "utf8")).toBe(accountToml)
    expect(fs.readFileSync(state.profilePath, "utf8")).toBe(oldProfile)
    expectNoTempFiles(state.dir)
  })

  test("cancelled after stopping the current tunnel omits keptPrevious", async () => {
    const state = setupWarpState({ live: true })
    let cancelled = false
    const { run } = makeRun()
    const { keyRotateFetch } = makeKeyRotateFetch(() => jsonResponse(JSON.stringify({ success: true })))
    const { probeFetch } = makeProbe(state.dir, { traces: [{ ip: "198.51.100.20" }] })
    const { seams } = makeSeams({
      dir: state.dir,
      run,
      stopSupervisedPid: async () => {
        cancelled = true
        return { stopped: true }
      },
    })
    const outcome = await rotateOptions({
      seams,
      keyRotateFetch,
      probeFetch,
      cancelled: () => cancelled,
    })

    expect(outcome.status).toBe("failed")
    if (outcome.status !== "failed") throw new Error("expected failed outcome")
    expect(outcome.step).toBe("cancelled")
    expect(outcome.error).toBe("WARP rotation was cancelled")
    expect(outcome.keptPrevious).toBeUndefined()
    expect(outcome.steps).toContain("stop current tunnel")
    expect(fs.readFileSync(state.accountPath, "utf8")).toBe(accountToml)
    expect(fs.readFileSync(state.profilePath, "utf8")).toBe(oldProfile)
    expectNoTempFiles(state.dir)
  })
})
