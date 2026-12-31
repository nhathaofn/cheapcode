import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MAX_IN_PLACE_KEY_ROTATIONS,
  ROTATION_ENDPOINT_ATTEMPTS,
  _masqueTestHooks,
  attemptLimit,
  isUsqueConfigKeyRotatable,
  masqueConfigPath,
  masqueEndpointCandidates,
  parseMasqueEndpoint,
  regenerateUsqueDeviceKey,
  rewriteMasqueConfig,
  rotateMasque,
  setupMasque,
  startProxyAcrossEndpointsWithReconnect,
  usqueConfigFields,
  usqueEnrollArgs,
  usqueListenerReady,
  usqueProxyArgs,
  usqueRegisterArgs,
  type MasqueTestHooks,
} from "../src/egress-masque.js"
import { setRawFetch } from "../src/egress-state.js"
import { writePidRecord } from "../src/egress-supervisor.js"
import { warpIdentityRejection } from "../src/egress-warp.js"
import { noteRegistrationBackoff, registrationBackoffRemaining } from "../src/egress-warp-pool.js"

const tempConfigPattern = /^usque-config\.(?:rotate|attempt|fresh|backup|previous)\.json$/
const oldConfig = JSON.stringify(
  {
    id: "device-id",
    access_token: "access-token",
    private_key: "old-private-key",
    endpoint_v4: "162.159.198.2",
    endpoint_v6: "2606:4700:103::2",
  },
  null,
  2,
)
const freshConfig = JSON.stringify(
  {
    id: "fresh-id",
    access_token: "fresh-token",
    private_key: "fresh-private-key",
    endpoint_v4: "162.159.198.3",
  },
  null,
  2,
)
const rotatableConfig = JSON.stringify({
  id: "device-id",
  access_token: "access-token",
  private_key: "old-private-key",
  endpoint_v4: "162.159.198.2",
})

const dirs: string[] = []

function makeTestDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-egress-masque-test-"))
  dirs.push(dir)
  return dir
}

function seedConfig(dir: string, text = oldConfig): string {
  fs.mkdirSync(dir, { recursive: true })
  const configPath = path.join(dir, "usque-config.json")
  fs.writeFileSync(configPath, text)
  return configPath
}

function tempConfigFiles(dir: string): string[] {
  return fs.readdirSync(dir).filter((name) => tempConfigPattern.test(name))
}

function resetHooks(): void {
  delete _masqueTestHooks.stateDir
  delete _masqueTestHooks.findUsque
  delete _masqueTestHooks.runCommand
  delete _masqueTestHooks.spawnSupervisor
  delete _masqueTestHooks.stopSupervisedPid
  delete _masqueTestHooks.pickFreePort
  delete _masqueTestHooks.waitForWarpTrace
  delete _masqueTestHooks.isAlive
  delete _masqueTestHooks.sleep
  delete _masqueTestHooks.now
  delete _masqueTestHooks.acquireRegistrationLock
}

function configureOfflineHooks(dir: string, overrides: Partial<MasqueTestHooks> = {}): void {
  resetHooks()
  _masqueTestHooks.stateDir = () => dir
  _masqueTestHooks.findUsque = () => "usque"
  _masqueTestHooks.runCommand = async () => ({ code: 1, stdout: "", stderr: "unexpected command" })
  _masqueTestHooks.spawnSupervisor = (spec) => {
    fs.appendFileSync(spec.logPath, "2026/01/01 00:00:00 L4 HTTP proxy listening on 127.0.0.1:43111\n")
  }
  _masqueTestHooks.stopSupervisedPid = async (pidFile) => {
    fs.rmSync(pidFile, { force: true })
    return { stopped: true }
  }
  _masqueTestHooks.pickFreePort = async () => 43111
  _masqueTestHooks.waitForWarpTrace = async () => ({ ok: true, ip: "203.0.113.44", warpOn: true })
  _masqueTestHooks.isAlive = () => false
  _masqueTestHooks.sleep = async () => {}
  Object.assign(_masqueTestHooks, overrides)
}

const originalWarpEndpoints = process.env.OPENCODE_EGRESS_WARP_ENDPOINTS

function directTraceResponse(body: string, status = 200): typeof fetch {
  return (async () => new Response(body, { status })) as unknown as typeof fetch
}

beforeEach(() => {
  resetHooks()
  delete process.env.OPENCODE_EGRESS_WARP_ENDPOINTS
  setRawFetch(directTraceResponse("ip=198.51.100.250\nwarp=off\n"))
})

afterEach(() => {
  resetHooks()
  setRawFetch(undefined)
  if (originalWarpEndpoints === undefined) delete process.env.OPENCODE_EGRESS_WARP_ENDPOINTS
  else process.env.OPENCODE_EGRESS_WARP_ENDPOINTS = originalWarpEndpoints
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe("usque arguments and endpoint helpers", () => {
  test("uses enroll --regen-key and accepts only configs with identity fields", () => {
    const dir = makeTestDir()
    const configPath = path.join(dir, "rotate.json")
    expect(usqueEnrollArgs("/state/usque-config.json")).toEqual([
      "enroll",
      "--regen-key",
      "--config",
      "/state/usque-config.json",
    ])
    expect(usqueRegisterArgs("/state/usque-config.json")).toEqual([
      "register",
      "--accept-tos",
      "--config",
      "/state/usque-config.json",
    ])
    expect(
      usqueProxyArgs({
        configPath,
        port: 43111,
        username: "u",
        password: "p",
        connectPort: 8443,
      }),
    ).toEqual([
      "l4-http-proxy",
      "--config",
      configPath,
      "--bind",
      "127.0.0.1",
      "--port",
      "43111",
      "--username",
      "u",
      "--password",
      "p",
      "--connect-port",
      "8443",
    ])
    expect(usqueProxyArgs({ configPath, port: 43111, username: "u", password: "p" })).not.toContain(
      "--connect-port",
    )
    expect(usqueListenerReady("2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111")).toBe(true)
    expect(usqueListenerReady("starting registration")).toBe(false)
    expect(usqueConfigFields(rotatableConfig)).toEqual({
      id: "device-id",
      accessToken: "access-token",
      privateKey: "old-private-key",
    })
    expect(isUsqueConfigKeyRotatable(rotatableConfig)).toBe(true)
    expect(isUsqueConfigKeyRotatable(JSON.stringify({ id: "only", access_token: "tok" }))).toBe(false)
    expect(isUsqueConfigKeyRotatable(JSON.stringify({ ...JSON.parse(rotatableConfig), private_key: "" }))).toBe(false)
    expect(isUsqueConfigKeyRotatable("[]")).toBe(false)
    expect(isUsqueConfigKeyRotatable("not json")).toBe(false)
  })

  test("parses endpoints and rewrites only the endpoint fields for IP literals", () => {
    expect(parseMasqueEndpoint("162.159.192.1:2408")).toEqual({
      host: "162.159.192.1",
      port: 2408,
      family: "v4",
    })
    expect(parseMasqueEndpoint("[2606:4700:103::2]:8443")).toEqual({
      host: "2606:4700:103::2",
      port: 8443,
      family: "v6",
    })
    expect(parseMasqueEndpoint("engage.cloudflareclient.com:2408")).toEqual({
      host: "engage.cloudflareclient.com",
      port: 2408,
      family: "host",
    })
    expect(parseMasqueEndpoint("162.159.192.1")).toBeUndefined()
    expect(parseMasqueEndpoint("999.1.1.1:2408")).toBeUndefined()
    expect(parseMasqueEndpoint("host:99999")).toBeUndefined()

    const v4 = rewriteMasqueConfig(rotatableConfig, "162.159.192.1:2408")
    expect(JSON.parse(v4!)).toEqual({
      ...JSON.parse(rotatableConfig),
      endpoint_v4: "162.159.192.1",
      endpoint_h2_v4: "162.159.192.1",
      endpoint_v6: "",
      endpoint_h2_v6: "",
    })
    const v6 = rewriteMasqueConfig(rotatableConfig, "[2606:4700:103::3]:443")
    expect(JSON.parse(v6!)).toEqual({
      ...JSON.parse(rotatableConfig),
      endpoint_v6: "2606:4700:103::3",
      endpoint_h2_v6: "2606:4700:103::3",
      endpoint_v4: "",
      endpoint_h2_v4: "",
    })
    expect(rewriteMasqueConfig(rotatableConfig, "engage.cloudflareclient.com:2408")).toBeUndefined()
    expect(rewriteMasqueConfig("not json", "162.159.192.1:2408")).toBeUndefined()
  })

  test("orders, dedupes, filters hostnames, and caps MASQUE endpoint candidates at 8", () => {
    const pool = [
      "162.159.192.1:2408",
      "162.159.192.1:2408",
      "engage.cloudflareclient.com:443",
      "162.159.192.1:4198",
      "162.159.192.1:1701",
      "188.114.97.1:4500",
      "162.159.192.1:4500",
      "162.159.193.1:2408",
      "188.114.96.1:2408",
      "162.159.192.1:500",
      "162.159.193.1:500",
      "162.159.193.1:4500",
      "162.159.192.1:854",
      "[2606:4700:103::2]:8443",
    ]
    const candidates = masqueEndpointCandidates({ endpoint: "203.0.113.9:8443" }, pool)
    expect(ROTATION_ENDPOINT_ATTEMPTS).toBe(8)
    expect(candidates).toHaveLength(8)
    expect(candidates[0]).toBe("203.0.113.9:8443")
    expect(candidates[1]).toBe("162.159.192.1:2408")
    expect(new Set(candidates).size).toBe(candidates.length)
    expect(candidates).not.toContain("engage.cloudflareclient.com:443")
    expect(attemptLimit({}, ROTATION_ENDPOINT_ATTEMPTS)).toBe(8)
    expect(attemptLimit({ maxEndpointAttempts: 3 }, ROTATION_ENDPOINT_ATTEMPTS)).toBe(3)
    expect(
      masqueEndpointCandidates({ endpoint: "203.0.113.9:8443", maxEndpointAttempts: 2 }, pool),
    ).toEqual(["203.0.113.9:8443", "162.159.192.1:2408"])
    expect(masqueEndpointCandidates({}, ["[2606:4700:103::2]:8443"])).toEqual([
      "[2606:4700:103::2]:8443",
    ])
  })

  test("regenerateUsqueDeviceKey verifies private_key changes and handles failures offline", async () => {
    const dir = makeTestDir()
    const configPath = path.join(dir, "usque-config.rotate.json")
    fs.writeFileSync(configPath, rotatableConfig)
    const calls: Array<{ binary: string; args: ReadonlyArray<string>; timeoutMs?: number }> = []
    const rotatedConfig = JSON.stringify({
      ...JSON.parse(rotatableConfig),
      private_key: "new-private-key",
    })
    const result = await regenerateUsqueDeviceKey("usque-bin", configPath, () => {}, {
      runCommand: async (binary, args, timeoutMs) => {
        calls.push({ binary, args, timeoutMs })
        fs.writeFileSync(configPath, rotatedConfig)
        return { code: 0, stdout: "", stderr: "" }
      },
    })
    expect(result).toEqual({ ok: true, configText: rotatedConfig })
    expect(calls).toEqual([
      {
        binary: "usque-bin",
        args: ["enroll", "--regen-key", "--config", configPath],
        timeoutMs: 45_000,
      },
    ])

    const missing = await regenerateUsqueDeviceKey("usque-bin", path.join(dir, "missing.json"), () => {}, {
      runCommand: async () => {
        throw new Error("should not run without a saved config")
      },
    })
    expect(missing).toMatchObject({ ok: false, step: "key-rotate" })

    const nonzero = await regenerateUsqueDeviceKey("usque-bin", configPath, () => {}, {
      runCommand: async () => ({ code: 1, stdout: "", stderr: "enroll rejected" }),
    })
    expect(nonzero).toMatchObject({ ok: false, step: "key-rotate" })
    if (!nonzero.ok) expect(nonzero.error).toContain("enroll rejected")

    fs.writeFileSync(configPath, rotatableConfig)
    const unchanged = await regenerateUsqueDeviceKey("usque-bin", configPath, () => {}, {
      runCommand: async () => {
        fs.writeFileSync(configPath, rotatableConfig)
        return { code: 0, stdout: "", stderr: "" }
      },
    })
    expect(unchanged).toMatchObject({ ok: false, step: "key-rotate" })
    if (!unchanged.ok) expect(unchanged.error).toContain("unchanged")

    const cancelled = await regenerateUsqueDeviceKey("usque-bin", configPath, () => {}, {
      runCommand: async () => ({ code: 1, stdout: "", stderr: "", cancelled: true }),
    })
    expect(cancelled).toMatchObject({ ok: false, step: "cancelled", retryable: true })

    let ran = false
    const preCancelled = await regenerateUsqueDeviceKey("usque-bin", configPath, () => {}, {
      cancelled: () => true,
      runCommand: async () => {
        ran = true
        return { code: 0, stdout: "", stderr: "" }
      },
    })
    expect(preCancelled).toMatchObject({ ok: false, step: "cancelled" })
    expect(ran).toBe(false)
  })
})

describe("rotateMasque in-place key rotation and fallback", () => {
  test("enroll --regen-key promotes the rotated config without calling usque register", async () => {
    const dir = makeTestDir()
    const savedPath = seedConfig(dir)
    const commands: Array<ReadonlyArray<string>> = []
    const spawned: Array<{ args: ReadonlyArray<string>; configText: string; configPath: string }> = []
    configureOfflineHooks(dir, {
      runCommand: async (_binary, args) => {
        commands.push(args)
        if (args[0] === "enroll") {
          const target = args[args.length - 1]
          const config = JSON.parse(fs.readFileSync(target, "utf8"))
          fs.writeFileSync(target, JSON.stringify({ ...config, private_key: "new-private-key" }, null, 2))
          return { code: 0, stdout: "", stderr: "" }
        }
        if (args[0] === "register") {
          return { code: 0, stdout: "", stderr: "" }
        }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
      spawnSupervisor: (spec) => {
        const configText = fs.readFileSync(spec.configPath, "utf8")
        spawned.push({ args: spec.args, configText, configPath: spec.configPath })
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
    })

    const outcome = await rotateMasque({
      owner: "in-place",
      skipDependencies: true,
      endpoint: "203.0.113.5:8443",
      ipBefore: "198.51.100.10",
      log: () => {},
    })

    expect(outcome.status).toBe("rotated")
    if (outcome.status === "rotated") expect(outcome.ip_after).toBe("203.0.113.44")
    expect(commands.filter((args) => args[0] === "enroll")).toHaveLength(1)
    expect(commands.filter((args) => args[0] === "register")).toHaveLength(0)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.args.slice(-2)).toEqual(["--connect-port", "8443"])
    expect(JSON.parse(spawned[0]!.configText)).toMatchObject({
      private_key: "new-private-key",
      endpoint_v4: "203.0.113.5",
      endpoint_h2_v4: "203.0.113.5",
      endpoint_v6: "",
      endpoint_h2_v6: "",
    })
    expect(spawned[0]!.configPath).not.toBe(savedPath)
    const promoted = JSON.parse(fs.readFileSync(savedPath, "utf8"))
    expect(promoted).toMatchObject({
      id: "device-id",
      access_token: "access-token",
      private_key: "new-private-key",
    })
    const cached = JSON.parse(fs.readFileSync(path.join(dir, "usque-config.last-good.json"), "utf8"))
    expect(cached.private_key).toBe("new-private-key")
    expect(fs.existsSync(path.join(dir, "register.lock"))).toBe(false)
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test("busy registration lock skips in-place key rotation and falls back to fresh register", async () => {
    const dir = makeTestDir()
    const savedPath = seedConfig(dir)
    let enrollCalls = 0
    let registerCalls = 0
    let releaseCalls = 0
    const lockDirs: string[] = []
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async (lockDir) => {
        lockDirs.push(lockDir)
        if (lockDirs.length === 1) {
          return { ok: false, error: "Another WARP registration is already running (pid 999)" }
        }
        return {
          ok: true,
          path: path.join(lockDir, "register.lock"),
          release: () => {
            releaseCalls++
          },
        }
      },
      runCommand: async (_binary, args) => {
        if (args[0] === "enroll") {
          enrollCalls++
          return { code: 0, stdout: "", stderr: "" }
        }
        if (args[0] === "register") {
          registerCalls++
          fs.writeFileSync(args[args.length - 1], freshConfig)
          return { code: 0, stdout: "", stderr: "" }
        }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
    })

    const outcome = await rotateMasque({
      owner: "lock-busy",
      skipDependencies: true,
      ipBefore: "198.51.100.10",
      log: () => {},
    })

    expect(outcome.status).toBe("rotated")
    expect(enrollCalls).toBe(0)
    expect(registerCalls).toBe(1)
    expect(lockDirs).toEqual([dir, dir])
    expect(releaseCalls).toBe(1)
    expect(outcome.steps).toContain(
      "device key rotation skipped step=register error=Another WARP registration is already running (pid 999)",
    )
    expect(outcome.steps).toContain("register fresh usque identity")
    const promoted = JSON.parse(fs.readFileSync(savedPath, "utf8"))
    expect(promoted).toMatchObject({ id: "fresh-id", private_key: "fresh-private-key" })
    expect(tempConfigFiles(dir)).toEqual([])
  })

  for (const failure of ["nonzero", "unchanged"] as const) {
    test(`falls back to usque register when enroll exits ${failure}`, async () => {
      const dir = makeTestDir()
      const savedPath = seedConfig(dir)
      let enrollCalls = 0
      let registerCalls = 0
      configureOfflineHooks(dir, {
        runCommand: async (_binary, args) => {
          if (args[0] === "enroll") {
            enrollCalls++
            if (failure === "nonzero") return { code: 1, stdout: "", stderr: "enroll rejected" }
            return { code: 0, stdout: "", stderr: "" }
          }
          if (args[0] === "register") {
            registerCalls++
            fs.writeFileSync(args[args.length - 1], freshConfig)
            return { code: 0, stdout: "", stderr: "" }
          }
          return { code: 1, stdout: "", stderr: "unexpected command" }
        },
      })

      const outcome = await rotateMasque({
        owner: `fallback-${failure}`,
        skipDependencies: true,
        ipBefore: "198.51.100.10",
        log: () => {},
      })

      expect(outcome.status).toBe("rotated")
      expect(enrollCalls).toBe(1)
      expect(registerCalls).toBe(1)
      const promoted = JSON.parse(fs.readFileSync(savedPath, "utf8"))
      expect(promoted).toMatchObject({ id: "fresh-id", private_key: "fresh-private-key" })
      const cached = JSON.parse(fs.readFileSync(path.join(dir, "usque-config.last-good.json"), "utf8"))
      expect(cached.id).toBe("fresh-id")
      expect(tempConfigFiles(dir)).toEqual([])
    })
  }

  test("does not promote a rotated config when trace verification fails", async () => {
    const dir = makeTestDir()
    const savedPath = seedConfig(dir)
    configureOfflineHooks(dir, {
      runCommand: async (_binary, args) => {
        if (args[0] === "enroll") {
          const target = args[args.length - 1]
          const config = JSON.parse(fs.readFileSync(target, "utf8"))
          fs.writeFileSync(target, JSON.stringify({ ...config, private_key: "new-private-key" }, null, 2))
          return { code: 0, stdout: "", stderr: "" }
        }
        return { code: 1, stdout: "", stderr: "register denied" }
      },
      waitForWarpTrace: async () => ({ ok: false, error: "trace timed out" }),
    })

    const outcome = await rotateMasque({
      owner: "verify-fail",
      skipDependencies: true,
      ipBefore: "198.51.100.10",
      log: () => {},
    })

    expect(outcome.status).toBe("failed")
    expect(JSON.parse(fs.readFileSync(savedPath, "utf8")).private_key).toBe("old-private-key")
    expect(fs.existsSync(path.join(dir, "usque-config.last-good.json"))).toBe(false)
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test(`caps in-place rotations at ${MAX_IN_PLACE_KEY_ROTATIONS} before falling back to fresh register`, async () => {
    const dir = makeTestDir()
    const savedPath = seedConfig(dir)
    let enrollCalls = 0
    let registerCalls = 0
    let activeId = ""
    const rotatedKeys: string[] = []
    configureOfflineHooks(dir, {
      runCommand: async (_binary, args) => {
        if (args[0] === "enroll") {
          enrollCalls++
          const target = args[args.length - 1]
          const config = JSON.parse(fs.readFileSync(target, "utf8"))
          const privateKey = `rotated-key-${enrollCalls}`
          rotatedKeys.push(privateKey)
          fs.writeFileSync(target, JSON.stringify({ ...config, private_key: privateKey }, null, 2))
          return { code: 0, stdout: "", stderr: "" }
        }
        if (args[0] === "register") {
          registerCalls++
          fs.writeFileSync(args[args.length - 1], freshConfig)
          return { code: 0, stdout: "", stderr: "" }
        }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
      spawnSupervisor: (spec) => {
        activeId = JSON.parse(fs.readFileSync(spec.configPath, "utf8")).id
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () =>
        activeId === "device-id"
          ? { ok: true, ip: "198.51.100.10", warpOn: true }
          : { ok: true, ip: "203.0.113.44", warpOn: true },
    })

    const outcome = await rotateMasque({
      owner: "max-attempts",
      skipDependencies: true,
      ipBefore: "198.51.100.10",
      log: () => {},
    })

    expect(MAX_IN_PLACE_KEY_ROTATIONS).toBe(2)
    expect(enrollCalls).toBe(2)
    expect(registerCalls).toBe(1)
    expect(rotatedKeys).toEqual(["rotated-key-1", "rotated-key-2"])
    expect(outcome.status).toBe("rotated")
    const promoted = JSON.parse(fs.readFileSync(savedPath, "utf8"))
    expect(promoted).toMatchObject({ id: "fresh-id", private_key: "fresh-private-key" })
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test("cancel during enrollment keeps the previous live tunnel and config", async () => {
    const dir = makeTestDir()
    const savedPath = seedConfig(dir)
    const pidFile = path.join(dir, "usque.pid")
    writePidRecord(pidFile, {
      kind: "masque",
      childPid: 7777,
      command: "usque",
      configPath: savedPath,
    })
    let cancelled = false
    const stopped: string[] = []
    let spawnCalls = 0
    configureOfflineHooks(dir, {
      isAlive: (pid) => pid === 7777,
      stopSupervisedPid: async (file) => {
        stopped.push(file)
        fs.rmSync(file, { force: true })
        return { stopped: true }
      },
      spawnSupervisor: () => {
        spawnCalls++
      },
      runCommand: async () => {
        cancelled = true
        return { code: 1, stdout: "", stderr: "", cancelled: true }
      },
    })

    const outcome = await rotateMasque({
      owner: "cancelled",
      skipDependencies: true,
      ipBefore: "198.51.100.10",
      cancelled: () => cancelled,
      log: () => {},
    })

    expect(outcome).toMatchObject({ status: "failed", step: "cancelled", keptPrevious: true })
    expect(stopped).toEqual([])
    expect(spawnCalls).toBe(0)
    expect(fs.existsSync(pidFile)).toBe(true)
    expect(JSON.parse(fs.readFileSync(savedPath, "utf8")).private_key).toBe("old-private-key")
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test("restores the previous identity and cleans temp files when fresh and backup fail", async () => {
    const dir = makeTestDir()
    const savedPath = seedConfig(dir)
    let registerCalls = 0
    let activeId = ""
    configureOfflineHooks(dir, {
      runCommand: async (_binary, args) => {
        if (args[0] === "register") {
          registerCalls++
          if (registerCalls === 1) {
            fs.writeFileSync(args[args.length - 1], freshConfig)
            return { code: 0, stdout: "", stderr: "" }
          }
          return { code: 1, stdout: "", stderr: "rate limited" }
        }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
      spawnSupervisor: (spec) => {
        activeId = JSON.parse(fs.readFileSync(spec.configPath, "utf8")).id
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () =>
        activeId === "fresh-id"
          ? { ok: true, ip: "198.51.100.10", warpOn: true }
          : { ok: true, ip: "203.0.113.44", warpOn: true },
    })

    const outcome = await rotateMasque({
      owner: "restore",
      skipDependencies: true,
      ipBefore: "198.51.100.10",
      log: () => {},
    })

    expect(outcome.status).toBe("rotated")
    if (outcome.status === "rotated") expect(outcome.steps).toContain("previous restored ip=203.0.113.44")
    expect(registerCalls).toBe(2)
    expect(JSON.parse(fs.readFileSync(savedPath, "utf8")).private_key).toBe("old-private-key")
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test("restores and promotes the latest rotated config after rekey when fresh and backup fail", async () => {
    const dir = makeTestDir()
    const savedPath = seedConfig(dir)
    let registerCalls = 0
    let newKeySpawns = 0
    const spawnedKeys: string[] = []
    const logs: string[] = []
    configureOfflineHooks(dir, {
      runCommand: async (_binary, args) => {
        if (args[0] === "enroll") {
          const target = args[args.length - 1]
          const config = JSON.parse(fs.readFileSync(target, "utf8"))
          fs.writeFileSync(target, JSON.stringify({ ...config, private_key: "new-private-key" }, null, 2))
          return { code: 0, stdout: "", stderr: "" }
        }
        if (args[0] === "register") {
          registerCalls++
          if (registerCalls === 1) {
            fs.writeFileSync(args[args.length - 1], freshConfig)
            return { code: 0, stdout: "", stderr: "" }
          }
          return { code: 1, stdout: "", stderr: "rate limited" }
        }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
      spawnSupervisor: (spec) => {
        const config = JSON.parse(fs.readFileSync(spec.configPath, "utf8"))
        spawnedKeys.push(config.private_key)
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () => {
        const key = spawnedKeys[spawnedKeys.length - 1]
        if (key === "fresh-private-key") return { ok: false, error: "trace failed" }
        if (key === "new-private-key") {
          newKeySpawns++
          if (newKeySpawns === 1) return { ok: false, error: "trace failed" }
          return { ok: true, ip: "203.0.113.44", warpOn: true }
        }
        return { ok: true, ip: "203.0.113.44", warpOn: true }
      },
    })

    const outcome = await rotateMasque({
      owner: "restore-rotated",
      skipDependencies: true,
      endpoint: "203.0.113.5:8443",
      maxEndpointAttempts: 1,
      ipBefore: "198.51.100.10",
      log: (line) => logs.push(line),
    })

    expect(outcome.status).toBe("rotated")
    expect(outcome.steps).toContain("restore rotated identity")
    expect(spawnedKeys).toEqual(["new-private-key", "fresh-private-key", "new-private-key"])
    expect(registerCalls).toBe(2)
    expect(logs).toContain("[masque] start identity=rotated-key port=43111")
    const promoted = JSON.parse(fs.readFileSync(savedPath, "utf8"))
    expect(promoted).toMatchObject({
      id: "device-id",
      access_token: "access-token",
      private_key: "new-private-key",
    })
    const cached = JSON.parse(fs.readFileSync(path.join(dir, "usque-config.last-good.json"), "utf8"))
    expect(cached.private_key).toBe("new-private-key")
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test("masqueConfigPath respects the configured state directory", () => {
    const dir = makeTestDir()
    configureOfflineHooks(dir)
    expect(masqueConfigPath("owner")).toBe(path.join(dir, "usque-config.json"))
  })
})

describe("MASQUE registration lock", () => {
  test("busy lock fails setupMasque fresh registration without running usque", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let registerCalls = 0
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async () => ({ ok: false, error: "locked by pid 123" }),
      runCommand: async () => {
        registerCalls += 1
        return { code: 0, stdout: "", stderr: "" }
      },
    })

    const result = await setupMasque({
      owner: "lock-busy-setup",
      skipDependencies: true,
      freshIdentity: true,
      log: (line) => logs.push(line),
    })

    expect(result).toMatchObject({ ok: false, step: "register" })
    if (result.ok) throw new Error("expected setup failure")
    expect(result.error).toContain("locked by pid 123")
    expect(registerCalls).toBe(0)
    expect(logs).toContain("[masque] registration lock busy: locked by pid 123")
  })

  test("busy lock fails rotateMasque fresh registration without running usque", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let registerCalls = 0
    let spawnCalls = 0
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async () => ({ ok: false, error: "locked by pid 123" }),
      runCommand: async () => {
        registerCalls += 1
        return { code: 0, stdout: "", stderr: "" }
      },
      spawnSupervisor: () => {
        spawnCalls += 1
      },
    })

    const outcome = await rotateMasque({
      owner: "lock-busy-rotate",
      skipDependencies: true,
      ipBefore: "198.51.100.10",
      log: (line) => logs.push(line),
    })

    expect(outcome).toMatchObject({ status: "failed", step: "register" })
    if (outcome.status !== "failed") throw new Error("expected failed outcome")
    expect(outcome.error).toContain("locked by pid 123")
    expect(registerCalls).toBe(0)
    expect(spawnCalls).toBe(0)
    expect(logs).toContain("[masque] registration lock busy: locked by pid 123")
  })

  test("releases the registration lock once after successful registration and promotes the config", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let releaseCalls = 0
    const lockDirs: string[] = []
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async (lockDir) => {
        lockDirs.push(lockDir)
        return {
          ok: true,
          path: path.join(lockDir, "register.lock"),
          release: () => {
            releaseCalls += 1
          },
        }
      },
      runCommand: async (_binary, args) => {
        if (args[0] === "register") {
          fs.writeFileSync(args[args.length - 1], freshConfig)
          return { code: 0, stdout: "", stderr: "" }
        }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
    })

    const result = await setupMasque({
      owner: "lock-ok",
      skipDependencies: true,
      freshIdentity: true,
      log: (line) => logs.push(line),
    })

    expect(result.ok).toBe(true)
    expect(lockDirs).toEqual([dir])
    expect(releaseCalls).toBe(1)
    expect(logs).toContain("[masque] usque register")
    expect(JSON.parse(fs.readFileSync(path.join(dir, "usque-config.json"), "utf8"))).toMatchObject({
      id: "fresh-id",
      private_key: "fresh-private-key",
    })
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test("releases the registration lock once when usque register exits nonzero and notes rate-limit backoff", async () => {
    const dir = makeTestDir()
    let releaseCalls = 0
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async (lockDir) => ({
        ok: true,
        path: path.join(lockDir, "register.lock"),
        release: () => {
          releaseCalls += 1
        },
      }),
      runCommand: async (_binary, args) => {
        if (args[0] === "register") return { code: 1, stdout: "", stderr: "429 Too Many Requests" }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
    })

    const result = await setupMasque({
      owner: "register-fail",
      skipDependencies: true,
      freshIdentity: true,
    })

    expect(result).toMatchObject({ ok: false, step: "register" })
    if (result.ok) throw new Error("expected setup failure")
    expect(result.retryAfterMs).toBeGreaterThan(0)
    expect(releaseCalls).toBe(1)
    expect(registrationBackoffRemaining(dir)).toBeGreaterThan(0)
  })

  test("releases the registration lock once when usque register exits zero without a config", async () => {
    const dir = makeTestDir()
    let releaseCalls = 0
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async (lockDir) => ({
        ok: true,
        path: path.join(lockDir, "register.lock"),
        release: () => {
          releaseCalls += 1
        },
      }),
      runCommand: async (_binary, args) => {
        if (args[0] === "register") return { code: 0, stdout: "", stderr: "" }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
    })

    const result = await setupMasque({
      owner: "register-no-config",
      skipDependencies: true,
      freshIdentity: true,
    })

    expect(result).toMatchObject({ ok: false, step: "register" })
    expect(releaseCalls).toBe(1)
  })

  test("releases the registration lock once when registration is in backoff and skips usque", async () => {
    const dir = makeTestDir()
    noteRegistrationBackoff(dir, Date.now(), 60_000, "rate limited")
    let releaseCalls = 0
    let registerCalls = 0
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async (lockDir) => ({
        ok: true,
        path: path.join(lockDir, "register.lock"),
        release: () => {
          releaseCalls += 1
        },
      }),
      runCommand: async () => {
        registerCalls += 1
        return { code: 0, stdout: "", stderr: "" }
      },
    })

    const result = await setupMasque({
      owner: "register-backoff",
      skipDependencies: true,
      freshIdentity: true,
    })

    expect(result).toMatchObject({ ok: false, step: "register" })
    if (result.ok) throw new Error("expected setup failure")
    expect(result.retryAfterMs).toBeGreaterThan(0)
    expect(registerCalls).toBe(0)
    expect(releaseCalls).toBe(1)
  })

  test("cancellation before acquire does not acquire or release the lock", async () => {
    const dir = makeTestDir()
    let acquires = 0
    let releaseCalls = 0
    let registerCalls = 0
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async (lockDir) => {
        acquires += 1
        return {
          ok: true,
          path: path.join(lockDir, "register.lock"),
          release: () => {
            releaseCalls += 1
          },
        }
      },
      runCommand: async () => {
        registerCalls += 1
        return { code: 0, stdout: "", stderr: "" }
      },
    })

    const result = await setupMasque({
      owner: "cancel-before",
      skipDependencies: true,
      freshIdentity: true,
      cancelled: () => true,
    })

    expect(result).toMatchObject({ ok: false, step: "cancelled" })
    expect(acquires).toBe(0)
    expect(releaseCalls).toBe(0)
    expect(registerCalls).toBe(0)
  })

  test("cancellation after acquire releases the lock without running usque", async () => {
    const dir = makeTestDir()
    let cancelled = false
    let releaseCalls = 0
    let registerCalls = 0
    configureOfflineHooks(dir, {
      acquireRegistrationLock: async (lockDir) => {
        cancelled = true
        return {
          ok: true,
          path: path.join(lockDir, "register.lock"),
          release: () => {
            releaseCalls += 1
          },
        }
      },
      runCommand: async () => {
        registerCalls += 1
        return { code: 0, stdout: "", stderr: "" }
      },
    })

    const result = await setupMasque({
      owner: "cancel-after",
      skipDependencies: true,
      freshIdentity: true,
      cancelled: () => cancelled,
    })

    expect(result).toMatchObject({ ok: false, step: "cancelled" })
    expect(releaseCalls).toBe(1)
    expect(registerCalls).toBe(0)
  })
})

describe("MASQUE route check and reconnect", () => {
  function startFromConfig(
    dir: string,
    logs: string[],
    options: {
      readonly cancelled?: () => boolean
      readonly reject?: Parameters<typeof startProxyAcrossEndpointsWithReconnect>[6]
      readonly label?: string
      readonly maxEndpointAttempts?: number
    } = {},
  ) {
    const configPath = seedConfig(dir)
    return startProxyAcrossEndpointsWithReconnect(
      "usque",
      {
        owner: "route-test",
        skipDependencies: true,
        maxEndpointAttempts: options.maxEndpointAttempts ?? 1,
        ...(options.cancelled ? { cancelled: options.cancelled } : {}),
      },
      dir,
      configPath,
      options.label ?? "test",
      (line) => logs.push(line),
      options.reject,
    )
  }

  test("fails startProxy with step route and stops the tunnel on a wrong direct route", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let spawnCalls = 0
    let directCalls = 0
    let stopCalls = 0
    configureOfflineHooks(dir, {
      spawnSupervisor: (spec) => {
        spawnCalls += 1
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      stopSupervisedPid: async (pidFile) => {
        stopCalls += 1
        fs.rmSync(pidFile, { force: true })
        return { stopped: true }
      },
      waitForWarpTrace: async () => ({ ok: true, ip: "203.0.113.9", warpOn: true }),
    })
    setRawFetch(
      (async () => {
        directCalls += 1
        return new Response("ip=104.28.211.10\nwarp=on\n", { status: 200 })
      }) as unknown as typeof fetch,
    )

    const result = await startFromConfig(dir, logs)

    expect(result).toMatchObject({ ok: false, step: "route", retryable: true })
    if (result.ok) throw new Error("expected route failure")
    expect(result.error).toContain("CheapCode")
    expect(result.error).not.toContain("LarpCode")
    expect(result.error).not.toContain("larpcode")
    expect(directCalls).toBe(1)
    expect(spawnCalls).toBe(1)
    expect(stopCalls).toBeGreaterThan(0)
    expect(logs).toContain("[masque] wrong route ip=203.0.113.9 kind=warp-app")
    expect(logs.some((line) => line.includes("[route] wrong-exit kind=warp-app"))).toBe(true)
  })

  test("stops endpoint iteration on route failure without trying the next endpoint", async () => {
    const dir = makeTestDir()
    process.env.OPENCODE_EGRESS_WARP_ENDPOINTS = "203.0.113.5:8443,203.0.113.6:8443"
    const logs: string[] = []
    let spawnCalls = 0
    let traceCalls = 0
    configureOfflineHooks(dir, {
      spawnSupervisor: (spec) => {
        spawnCalls += 1
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () => {
        traceCalls += 1
        return { ok: true, ip: "203.0.113.9", warpOn: true }
      },
    })
    setRawFetch(directTraceResponse("ip=104.28.211.10\nwarp=on\n"))

    const result = await startFromConfig(dir, logs, { maxEndpointAttempts: 2 })

    expect(result).toMatchObject({ ok: false, step: "route" })
    expect(spawnCalls).toBe(1)
    expect(traceCalls).toBe(1)
    expect(logs).toContain("[masque] endpoint=203.0.113.5:8443 attempt=1/2 identity=test")
    expect(logs.some((line) => line.includes("attempt=2/2"))).toBe(false)
    expect(logs.some((line) => line.includes("reconnect"))).toBe(false)
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test("cancellation during the route check stops the tunnel without rejecting", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let cancelled = false
    let directCalls = 0
    let stopCalls = 0
    let rejectCalls = 0
    configureOfflineHooks(dir, {
      spawnSupervisor: (spec) => {
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      stopSupervisedPid: async (pidFile) => {
        stopCalls += 1
        fs.rmSync(pidFile, { force: true })
        return { stopped: true }
      },
      waitForWarpTrace: async () => ({ ok: true, ip: "203.0.113.44", warpOn: true }),
    })
    setRawFetch(
      (async () => {
        directCalls += 1
        cancelled = true
        return new Response("ip=198.51.100.250\nwarp=off\n", { status: 200 })
      }) as unknown as typeof fetch,
    )

    const result = await startFromConfig(dir, logs, {
      cancelled: () => cancelled,
      reject: () => {
        rejectCalls += 1
        return undefined
      },
    })

    expect(result).toMatchObject({ ok: false, step: "cancelled", retryable: true })
    expect(directCalls).toBe(1)
    expect(rejectCalls).toBe(0)
    expect(stopCalls).toBeGreaterThan(0)
  })

  test("reconnect retries a same-ip rejection and succeeds on attempt 2", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let spawnCalls = 0
    const traceIps = ["203.0.113.9", "203.0.113.44"]
    configureOfflineHooks(dir, {
      spawnSupervisor: (spec) => {
        spawnCalls += 1
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () => ({ ok: true, ip: traceIps.shift() ?? "203.0.113.44", warpOn: true }),
    })

    const result = await startFromConfig(dir, logs, {
      reject: (ip) => warpIdentityRejection("203.0.113.9", ip),
    })

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("expected reconnect to succeed")
    expect(result.tunnel.exitIp).toBe("203.0.113.44")
    expect(spawnCalls).toBe(2)
    expect(logs).toContain("[masque] reconnect identity=test attempt=2/2")
    expect(logs.some((line) => line.includes("[masque] rejected ip=203.0.113.9 step=same-ip"))).toBe(true)
  })

  test("reconnect retries a burned identity rejection", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let spawnCalls = 0
    const traceIps = ["203.0.113.9", "203.0.113.44"]
    configureOfflineHooks(dir, {
      spawnSupervisor: (spec) => {
        spawnCalls += 1
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () => ({ ok: true, ip: traceIps.shift() ?? "203.0.113.44", warpOn: true }),
    })

    const result = await startFromConfig(dir, logs, {
      reject: (ip) => warpIdentityRejection("198.51.100.10", ip, { rejectIdentities: ["203.0.113.9"] }),
    })

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("expected reconnect to succeed")
    expect(result.tunnel.exitIp).toBe("203.0.113.44")
    expect(spawnCalls).toBe(2)
    expect(logs).toContain("[masque] reconnect identity=test attempt=2/2")
    expect(logs.some((line) => line.includes("[masque] rejected ip=203.0.113.9 step=burned"))).toBe(true)
  })

  test("does not reconnect on trace failure and never runs the direct route probe", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let spawnCalls = 0
    let traceCalls = 0
    let directCalls = 0
    configureOfflineHooks(dir, {
      spawnSupervisor: (spec) => {
        spawnCalls += 1
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () => {
        traceCalls += 1
        return { ok: false, error: "trace timed out" }
      },
    })
    setRawFetch(
      (async () => {
        directCalls += 1
        return new Response("ip=198.51.100.250\nwarp=off\n", { status: 200 })
      }) as unknown as typeof fetch,
    )

    const result = await startFromConfig(dir, logs)

    expect(result).toMatchObject({ ok: false, step: "trace" })
    expect(spawnCalls).toBe(1)
    expect(traceCalls).toBe(1)
    expect(directCalls).toBe(0)
    expect(logs.some((line) => line.includes("reconnect"))).toBe(false)
  })

  test("does not reconnect when cancelled before the first attempt", async () => {
    const dir = makeTestDir()
    let spawnCalls = 0
    configureOfflineHooks(dir, {
      spawnSupervisor: () => {
        spawnCalls += 1
      },
    })

    const result = await startFromConfig(dir, [], { cancelled: () => true })

    expect(result).toMatchObject({ ok: false, step: "cancelled", retryable: true })
    expect(spawnCalls).toBe(0)
  })

  test("does not reconnect on start, ready, or setup failures", async () => {
    const startDir = makeTestDir()
    let startSpawns = 0
    configureOfflineHooks(startDir, {
      spawnSupervisor: () => {
        startSpawns += 1
        throw new Error("spawn denied")
      },
    })
    const startResult = await startFromConfig(startDir, [])
    expect(startResult).toMatchObject({ ok: false, step: "start" })
    expect(startSpawns).toBe(1)

    const readyDir = makeTestDir()
    let readySpawns = 0
    let readyClock = 0
    let readyTraceCalls = 0
    configureOfflineHooks(readyDir, {
      now: () => {
        readyClock += 1000
        return readyClock
      },
      spawnSupervisor: (spec) => {
        readySpawns += 1
        fs.appendFileSync(spec.logPath, "booting\n")
      },
      waitForWarpTrace: async () => {
        readyTraceCalls += 1
        return { ok: true, ip: "203.0.113.44", warpOn: true }
      },
    })
    const readyResult = await startFromConfig(readyDir, [])
    expect(readyResult).toMatchObject({ ok: false, step: "ready" })
    expect(readySpawns).toBe(1)
    expect(readyTraceCalls).toBe(0)

    const setupDir = makeTestDir()
    let portCalls = 0
    let setupSpawns = 0
    configureOfflineHooks(setupDir, {
      pickFreePort: async () => {
        portCalls += 1
        throw new Error("no free port")
      },
      spawnSupervisor: () => {
        setupSpawns += 1
      },
    })
    const setupResult = await startFromConfig(setupDir, [])
    expect(setupResult).toMatchObject({ ok: false, step: "setup" })
    expect(portCalls).toBe(1)
    expect(setupSpawns).toBe(0)
  })

  test("setupMasque returns the route failure from startProxy", async () => {
    const dir = makeTestDir()
    const logs: string[] = []
    let spawnCalls = 0
    configureOfflineHooks(dir, {
      runCommand: async (_binary, args) => {
        if (args[0] === "register") {
          fs.writeFileSync(args[args.length - 1], freshConfig)
          return { code: 0, stdout: "", stderr: "" }
        }
        return { code: 1, stdout: "", stderr: "unexpected command" }
      },
      spawnSupervisor: (spec) => {
        spawnCalls += 1
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () => ({ ok: true, ip: "203.0.113.9", warpOn: true }),
    })
    setRawFetch(directTraceResponse("ip=104.28.211.10\nwarp=on\n"))

    const result = await setupMasque({
      owner: "setup-route",
      skipDependencies: true,
      freshIdentity: true,
      log: (line) => logs.push(line),
    })

    expect(result).toMatchObject({ ok: false, step: "route" })
    if (result.ok) throw new Error("expected route failure")
    expect(result.error).toContain("CheapCode")
    expect(result.error).not.toContain("LarpCode")
    expect(spawnCalls).toBe(1)
    expect(logs).toContain("[masque] wrong route ip=203.0.113.9 kind=warp-app")
  })

  test("rotateMasque retries a rotated-key identity through reconnect and promotes after verify", async () => {
    const dir = makeTestDir()
    const savedPath = seedConfig(dir, rotatableConfig)
    const logs: string[] = []
    let spawnCalls = 0
    let traceCalls = 0
    configureOfflineHooks(dir, {
      runCommand: async (_binary, args) => {
        if (args[0] === "enroll") {
          const target = args[args.length - 1]
          const config = JSON.parse(fs.readFileSync(target, "utf8"))
          fs.writeFileSync(target, JSON.stringify({ ...config, private_key: "new-private-key" }, null, 2))
          return { code: 0, stdout: "", stderr: "" }
        }
        return { code: 1, stdout: "", stderr: "register denied" }
      },
      spawnSupervisor: (spec) => {
        spawnCalls += 1
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () => {
        traceCalls += 1
        return { ok: true, ip: traceCalls === 1 ? "198.51.100.10" : "203.0.113.44", warpOn: true }
      },
    })

    const outcome = await rotateMasque({
      owner: "rotate-reconnect",
      skipDependencies: true,
      maxEndpointAttempts: 1,
      ipBefore: "198.51.100.10",
      log: (line) => logs.push(line),
    })

    expect(outcome.status).toBe("rotated")
    if (outcome.status === "rotated") expect(outcome.ip_after).toBe("203.0.113.44")
    expect(spawnCalls).toBe(2)
    expect(traceCalls).toBe(2)
    expect(logs).toContain("[masque] reconnect identity=rotated-key attempt=2/2")
    const promoted = JSON.parse(fs.readFileSync(savedPath, "utf8"))
    expect(promoted).toMatchObject({ id: "device-id", private_key: "new-private-key" })
    expect(tempConfigFiles(dir)).toEqual([])
  })

  test("tries the saved config on usque's default port before pool endpoints", async () => {
    const dir = makeTestDir()
    const configPath = seedConfig(dir)
    const logs: string[] = []
    const spawned: Array<{ args: ReadonlyArray<string>; configPath: string; configText: string }> = []
    configureOfflineHooks(dir, {
      spawnSupervisor: (spec) => {
        spawned.push({
          args: spec.args,
          configPath: spec.configPath,
          configText: fs.readFileSync(spec.configPath, "utf8"),
        })
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
    })

    const result = await startFromConfig(dir, logs, { maxEndpointAttempts: 2 })

    expect(result.ok).toBe(true)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.configPath).toBe(configPath)
    expect(spawned[0]!.configText).toBe(oldConfig)
    expect(spawned[0]!.args).not.toContain("--connect-port")
    expect(logs).toContain("[masque] endpoint=config attempt=1/2 identity=test")
  })

  test("falls back to pool endpoints when the saved config endpoint fails", async () => {
    const dir = makeTestDir()
    const configPath = seedConfig(dir)
    const logs: string[] = []
    const spawned: Array<{ args: ReadonlyArray<string>; configPath: string; configText: string }> = []
    let traceCalls = 0
    configureOfflineHooks(dir, {
      spawnSupervisor: (spec) => {
        spawned.push({
          args: spec.args,
          configPath: spec.configPath,
          configText: fs.readFileSync(spec.configPath, "utf8"),
        })
        fs.appendFileSync(spec.logPath, "2026/01/01 L4 HTTP proxy listening on 127.0.0.1:43111\n")
      },
      waitForWarpTrace: async () => {
        traceCalls += 1
        if (traceCalls === 1) return { ok: false, error: "trace probe timed out" }
        return { ok: true, ip: "203.0.113.44", warpOn: true }
      },
    })

    const result = await startFromConfig(dir, logs, { maxEndpointAttempts: 2 })

    expect(result.ok).toBe(true)
    expect(spawned).toHaveLength(2)
    expect(spawned[0]!.configPath).toBe(configPath)
    expect(spawned[0]!.configText).toBe(oldConfig)
    expect(spawned[0]!.args).not.toContain("--connect-port")
    expect(spawned[1]!.args.slice(-2)).toEqual(["--connect-port", "2408"])
    expect(JSON.parse(spawned[1]!.configText)).toMatchObject({
      endpoint_v4: "162.159.192.1",
      endpoint_h2_v4: "162.159.192.1",
      endpoint_v6: "",
      endpoint_h2_v6: "",
    })
    expect(logs).toContain("[masque] endpoint=config attempt=1/2 identity=test")
    expect(logs).toContain("[masque] endpoint=162.159.192.1:2408 attempt=2/2 identity=test")
    expect(tempConfigFiles(dir)).toEqual([])
  })
})
