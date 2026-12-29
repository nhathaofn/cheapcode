import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"
import {
  dependencyFailureNotice,
  isDependencyFailure,
  missingDependenciesFor,
  redactProxy,
  requiredDependencies,
  resolveDependency,
  type Report,
} from "../src/egress-dependencies.js"
import { extractTarGz, extractZip, installedAsset, managedPath, removeManagedStaging } from "../src/egress-deps-install.js"
import { withoutProxyEnv } from "../src/egress-env.js"
import { allAssets, dependencyEnv, missingAssetMessage, resolveAsset } from "../src/egress-manifest.js"

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0"
}

function tarHeader(name: string, size: number, type: string, prefix = ""): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, "utf8")
  header.write(octal(0o644, 8), 100, 8, "ascii")
  header.write(octal(0, 8), 108, 8, "ascii")
  header.write(octal(0, 8), 116, 8, "ascii")
  header.write(octal(size, 12), 124, 12, "ascii")
  header.write(octal(0, 12), 136, 12, "ascii")
  header.write("        ", 148, 8, "ascii")
  header.write(type, 156, 1, "ascii")
  header.write("ustar\0", 257, 6, "ascii")
  header.write("00", 263, 2, "ascii")
  header.write(prefix, 345, 155, "utf8")
  return header
}

function makeTar(entries: Array<{ name: string; data?: string | Buffer; type?: string; prefix?: string }>): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? "", "utf8")
    const type = entry.type ?? "0"
    chunks.push(tarHeader(entry.name, type === "0" ? data.length : 0, type, entry.prefix ?? ""))
    if (type === "0") {
      chunks.push(data)
      const pad = (512 - (data.length % 512)) % 512
      if (pad > 0) chunks.push(Buffer.alloc(pad))
    }
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

function makeZip(
  entries: Array<{ name: string; data?: string | Buffer; mode?: number; encrypted?: boolean; method?: number }>,
): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8")
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? "", "utf8")
    const flags = entry.encrypted ? 0x1 : 0
    const method = entry.method ?? 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    localParts.push(local, name, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, name)
    offset += local.length + name.length + data.length
  }
  const central = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(central.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([Buffer.concat(localParts), central, eocd])
}

describe("egress env isolation", () => {
  test("withoutProxyEnv strips every proxy spelling case-insensitively and keeps other vars", () => {
    const cleaned = withoutProxyEnv({
      HTTP_PROXY: "http://a",
      http_proxy: "http://b",
      HTTPS_PROXY: "http://c",
      Https_Proxy: "http://d",
      ALL_PROXY: "socks5://e",
      all_proxy: "socks5://f",
      NO_PROXY: "localhost",
      no_proxy: ".local",
      PATH: "/usr/bin",
      HOME: "/home/test",
      EMPTY: undefined,
    })
    expect(normalizeKeys(cleaned)).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/test",
    })
  })
})

function normalizeKeys(value: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
}

describe("egress dependency resolution", () => {
  test("env override resolves an existing file and fails closed otherwise", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-egress-deps-"))
    const file = path.join(root, "wireproxy.exe")
    fs.writeFileSync(file, "")
    const name = dependencyEnv.wireproxy
    const original = process.env[name]
    const originalPath = process.env.PATH
    try {
      process.env[name] = file
      expect(resolveDependency("wireproxy")).toEqual({ path: file, source: "env" })

      process.env[name] = path.join(root, "missing.exe")
      expect(resolveDependency("wireproxy")).toEqual({
        reason: "invalid-env",
        envValue: path.join(root, "missing.exe"),
      })

      const dir = path.join(root, "dir")
      fs.mkdirSync(dir)
      process.env[name] = dir
      expect(resolveDependency("wireproxy")).toMatchObject({ reason: "invalid-env" })
      process.env.PATH = ""
    } finally {
      if (original === undefined) delete process.env[name]
      else process.env[name] = original
      if (originalPath === undefined) delete process.env.PATH
      else process.env.PATH = originalPath
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test("curl-impersonate accepts explicit disable values and rejects invalid overrides", () => {
    const name = dependencyEnv.impersonate
    const original = process.env[name]
    const originalPath = process.env.PATH
    try {
      process.env.PATH = ""
      for (const value of ["", "0", "none", "NONE"]) {
        process.env[name] = value
        expect(resolveDependency("impersonate")).toMatchObject({ reason: "disabled" })
      }
      process.env[name] = "/definitely/missing/curl-impersonate"
      expect(resolveDependency("impersonate")).toMatchObject({ reason: "invalid-env" })
    } finally {
      if (original === undefined) delete process.env[name]
      else process.env[name] = original
      if (originalPath === undefined) delete process.env.PATH
      else process.env.PATH = originalPath
    }
  })

  test("redactProxy hides credentials and leaves invalid values untouched", () => {
    const redacted = redactProxy("http://alice:s3cret@proxy.example:8080/path")
    expect(redacted).toContain("***:***@proxy.example:8080")
    expect(redacted).not.toContain("alice")
    expect(redacted).not.toContain("s3cret")
    expect(redactProxy("not a url")).toBe("not a url")
  })

  test("requiredDependencies follows the selected mode and WARP protocol", () => {
    expect(requiredDependencies("direct")).toEqual([])
    expect(requiredDependencies("warp", "masque")).toEqual(["usque"])
    expect(requiredDependencies("warp", "wireguard")).toEqual(["wireproxy", "wgcf"])
    expect(requiredDependencies("tor")).toEqual(["tor"])
  })

  test("missingDependenciesFor and dependencyFailureNotice report only the required sidecars", () => {
    const report: Report = {
      dependencies: [
        { id: "wireproxy", name: "wireproxy", installed: false, detail: "", hint: "" },
        { id: "wgcf", name: "wgcf", installed: false, detail: "", hint: "" },
        { id: "usque", name: "usque", installed: true, detail: "", hint: "" },
        { id: "tor", name: "Tor", installed: false, detail: "", hint: "" },
        { id: "impersonate", name: "curl-impersonate", installed: false, detail: "", hint: "" },
      ],
      proxy: { configured: false },
      missing: 4,
    }
    expect(missingDependenciesFor("warp", report, "masque")).toEqual([])
    expect(missingDependenciesFor("warp", report, "wireguard").map((item) => item.id)).toEqual(["wireproxy", "wgcf"])
    expect(missingDependenciesFor("tor", report).map((item) => item.id)).toEqual(["tor"])
    expect(missingDependenciesFor("direct", report)).toEqual([])

    expect(isDependencyFailure({ step: "dependency" })).toBe(true)
    expect(isDependencyFailure({ step: "install-usque" })).toBe(true)
    expect(isDependencyFailure("wireproxy was not found")).toBe(true)
    expect(isDependencyFailure("HTTP 500 from gateway")).toBe(false)

    expect(dependencyFailureNotice({ error: "HTTP 500 from gateway" }, report)).toBeUndefined()
    const failed: Report = { ...report, dependencies: report.dependencies.map((item) => ({ ...item, installed: false })) }
    const warpNotice = dependencyFailureNotice({ step: "dependency", error: "usque was not found", mode: "warp", protocol: "masque" }, failed)
    expect(warpNotice).toMatchObject({ mode: "warp", ids: ["usque"], names: ["usque"] })
    expect(warpNotice?.hint).toContain("opencode egress setup")
    const torNotice = dependencyFailureNotice({ step: "install-tor", error: "Tor was not found" }, failed)
    expect(torNotice).toMatchObject({ mode: "tor", ids: ["tor"] })
  })
})

describe("egress dependency manifest", () => {
  test("every pinned asset has an HTTPS URL and a 64-character SHA-256", () => {
    const assets = allAssets()
    expect(assets.length).toBeGreaterThanOrEqual(20)
    for (const asset of assets) {
      expect(asset.url.startsWith("https://"), asset.id).toBe(true)
      expect(asset.sha256, `${asset.id} ${asset.platform}/${asset.arch}`).toMatch(/^[0-9a-f]{64}$/)
      expect(asset.version.length).toBeGreaterThan(0)
    }
    const ids = new Set(assets.map((asset) => asset.id))
    expect(ids).toEqual(new Set(["wireproxy", "wgcf", "usque", "tor", "impersonate"]))
  })

  test("resolveAsset picks platform binaries and reports unsupported platforms", () => {
    expect(resolveAsset("wgcf", "win32", "x64")).toMatchObject({ binary: "wgcf.exe", archive: "file", platform: "win32" })
    expect(resolveAsset("usque", "win32", "x64")).toMatchObject({ binary: "usque.exe", archive: "zip" })
    expect(resolveAsset("tor", "win32", "x64")).toMatchObject({ binary: "tor.exe", archive: "tar.gz" })
    expect(resolveAsset("wireproxy", "win32", "arm64")).toBeUndefined()
    expect(resolveAsset("usque", "win32", "arm64")).toBeUndefined()
    expect(missingAssetMessage("usque", "win32", "arm64")).toContain("Windows arm64")
    expect(missingAssetMessage("wireproxy", "win32", "arm64")).toContain("Windows arm64")
  })

  test("installedAsset requires a matching manifest marker", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-egress-managed-"))
    const asset = resolveAsset("wireproxy", "win32", "x64")
    expect(asset).toBeDefined()
    if (!asset) return
    try {
      const dir = managedPath(asset.id, asset.version, root)
      fs.mkdirSync(dir, { recursive: true })
      const binary = path.join(dir, asset.binary)
      fs.writeFileSync(binary, "bin")
      const marker = path.join(dir, "manifest.json")
      const valid = { id: asset.id, version: asset.version, sha256: asset.sha256 }
      fs.writeFileSync(marker, JSON.stringify(valid))
      expect(installedAsset(asset.id, asset, root)).toBe(binary)
      fs.writeFileSync(marker, JSON.stringify({ ...valid, sha256: "0".repeat(64) }))
      expect(installedAsset(asset.id, asset, root)).toBeUndefined()
      fs.writeFileSync(marker, JSON.stringify({ ...valid, version: "0.0.0" }))
      expect(installedAsset(asset.id, asset, root)).toBeUndefined()
      fs.rmSync(marker)
      expect(installedAsset(asset.id, asset, root)).toBeUndefined()
      fs.rmSync(binary)
      expect(installedAsset(asset.id, asset, root)).toBeUndefined()
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test("removeManagedStaging removes leftover temp directories only", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-egress-staging-"))
    try {
      const staging = path.join(root, "deps", "usque", ".tmp-1-abcd")
      const installed = path.join(root, "deps", "usque", "5.0.0")
      fs.mkdirSync(staging, { recursive: true })
      fs.mkdirSync(installed, { recursive: true })
      removeManagedStaging(root)
      expect(fs.existsSync(staging)).toBe(false)
      expect(fs.existsSync(installed)).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("egress archive extraction", () => {
  test("extractTarGz reads regular files and ignores directories", () => {
    const archive = makeTar([
      { name: "pkg/", type: "5" },
      { name: "pkg/wireproxy", data: "binary" },
      { name: "geoip", prefix: "pkg", data: "geo" },
    ])
    const entries = extractTarGz(archive)
    expect(entries.map((entry) => [entry.path, entry.data.toString()])).toEqual([
      ["pkg/wireproxy", "binary"],
      ["pkg/geoip", "geo"],
    ])
  })

  test("extractTarGz rejects traversal, absolute paths, links, devices, duplicates and truncation", () => {
    expect(() => extractTarGz(makeTar([{ name: "../evil", data: "x" }]))).toThrow(/escapes target/)
    expect(() => extractTarGz(makeTar([{ name: "pkg/../../evil", data: "x" }]))).toThrow(/escapes target/)
    expect(() => extractTarGz(makeTar([{ name: "/etc/passwd", data: "x" }]))).toThrow(/absolute/)
    expect(() => extractTarGz(makeTar([{ name: "C:\\evil", data: "x" }]))).toThrow(/absolute/)
    expect(() => extractTarGz(makeTar([{ name: "link", type: "2" }]))).toThrow(/unsupported entry type: 2/)
    expect(() => extractTarGz(makeTar([{ name: "hard", type: "1" }]))).toThrow(/unsupported entry type: 1/)
    expect(() => extractTarGz(makeTar([{ name: "dev", type: "3" }]))).toThrow(/unsupported entry type: 3/)
    expect(() => extractTarGz(makeTar([{ name: "a", data: "1" }, { name: "a", data: "2" }]))).toThrow(/duplicate entry/)
    const truncated = Buffer.from(gunzipSync(makeTar([{ name: "a", data: "hello" }])))
    truncated.write(octal(9999, 12), 124, 12, "ascii")
    expect(() => extractTarGz(gzipSync(truncated))).toThrow(/truncated/)
  })

  test("extractZip reads stored files and skips directory entries", () => {
    const entries = extractZip(
      makeZip([
        { name: "usque.exe", data: "binary" },
        { name: "docs/", mode: 0o040755 },
        { name: "nested/LICENSE", data: "mit" },
      ]),
    )
    expect(entries.map((entry) => [entry.path, entry.data.toString()])).toEqual([
      ["usque.exe", "binary"],
      ["nested/LICENSE", "mit"],
    ])
  })

  test("extractZip rejects traversal, absolute paths, symlinks, encryption, duplicates and compression methods", () => {
    expect(() => extractZip(makeZip([{ name: "../evil", data: "x" }]))).toThrow(/escapes target/)
    expect(() => extractZip(makeZip([{ name: "/abs", data: "x" }]))).toThrow(/absolute/)
    expect(() => extractZip(makeZip([{ name: "link", data: "target", mode: 0o120777 }]))).toThrow(/symlink/)
    expect(() => extractZip(makeZip([{ name: "secret", data: "x", encrypted: true }]))).toThrow(/encrypted/)
    expect(() => extractZip(makeZip([{ name: "a", data: "1" }, { name: "a", data: "2" }]))).toThrow(/duplicate entry/)
    expect(() => extractZip(makeZip([{ name: "compressed", data: "x", method: 12 }]))).toThrow(/unsupported compression/)
    expect(() => extractZip(Buffer.from("not a zip"))).toThrow(/not a valid zip/)
  })
})
