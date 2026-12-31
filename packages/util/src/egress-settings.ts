import fs from "node:fs"
import path from "node:path"
import { roots } from "#global-roots"

// Persistent egress switches. Environment variables win when set, so launch
// scripts keep working; otherwise the file lets the server/TUI change behavior
// without a restart. Missing file means the defaults below.
function filePath() {
  return path.join(roots("cheapcode").data, "egress", "settings.json")
}

export type Egress = "direct" | "warp" | "tor"
export type WarpProtocol = "wireguard" | "masque"
export type Key =
  | "autoRotate"
  | "autoRotateMaxPerHour"
  | "egress"
  | "autoReset"
  | "warpProtocol"
  | "resumeAfterRotation"
  | "egressIdentity"
export type Source = "env" | "file" | "default"

export type Stored = {
  autoRotate?: boolean
  autoRotateMaxPerHour?: number
  egress?: Egress
  autoReset?: boolean
  warpProtocol?: WarpProtocol
  resumeAfterRotation?: boolean
  egressIdentity?: boolean
}

export type Resolved = {
  autoRotate: boolean
  autoRotateMaxPerHour: number
  egress: Egress
  autoReset: boolean
  warpProtocol: WarpProtocol
  resumeAfterRotation: boolean
  egressIdentity: boolean
}

export type Patch = Partial<Resolved>

export const Defaults: Resolved = {
  autoRotate: true,
  autoRotateMaxPerHour: 30,
  egress: "direct",
  autoReset: true,
  warpProtocol: "masque",
  resumeAfterRotation: true,
  egressIdentity: false,
}

export function filePathForSettings(): string {
  return filePath()
}

function read(): Stored {
  try {
    const value = JSON.parse(fs.readFileSync(filePath(), "utf8")) as unknown
    return value && typeof value === "object" ? (value as Stored) : {}
  } catch {
    return {}
  }
}

function write(state: Stored) {
  const file = filePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), "utf8")
  fs.renameSync(temp, file)
}

function envBool(name: string): boolean | undefined {
  const value = process.env[name]?.trim().toLowerCase()
  if (!value) return undefined
  if (["1", "true", "yes", "on"].includes(value)) return true
  if (["0", "false", "no", "off"].includes(value)) return false
  return undefined
}

function envNumber(name: string): number | undefined {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined
}

function isEgress(value: unknown): value is Egress {
  return value === "direct" || value === "warp" || value === "tor"
}

function envEgress(name: string): Egress | undefined {
  const value = process.env[name]?.trim().toLowerCase()
  return isEgress(value) ? value : undefined
}

function isWarpProtocol(value: unknown): value is WarpProtocol {
  return value === "wireguard" || value === "masque"
}

function envWarpProtocol(name: string): WarpProtocol | undefined {
  const value = process.env[name]?.trim().toLowerCase()
  return isWarpProtocol(value) ? value : undefined
}

function storedWarpProtocol(value: unknown): WarpProtocol | undefined {
  return isWarpProtocol(value) ? value : undefined
}

function storedBool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function storedNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined
}

function storedEgress(value: unknown): Egress | undefined {
  return isEgress(value) ? value : undefined
}

export function resolved(): Resolved {
  const state = read()
  return {
    autoRotate: envBool("OPENCODE_EGRESS_AUTO_ROTATE") ?? storedBool(state.autoRotate) ?? Defaults.autoRotate,
    autoRotateMaxPerHour:
      envNumber("OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR") ??
      storedNumber(state.autoRotateMaxPerHour) ??
      Defaults.autoRotateMaxPerHour,
    egress: envEgress("OPENCODE_EGRESS") ?? storedEgress(state.egress) ?? Defaults.egress,
    autoReset: envBool("OPENCODE_EGRESS_AUTO_RESET") ?? storedBool(state.autoReset) ?? Defaults.autoReset,
    warpProtocol:
      envWarpProtocol("OPENCODE_EGRESS_WARP_PROTOCOL") ?? storedWarpProtocol(state.warpProtocol) ?? Defaults.warpProtocol,
    resumeAfterRotation:
      envBool("OPENCODE_EGRESS_RESUME_AFTER_ROTATION") ??
      storedBool(state.resumeAfterRotation) ??
      Defaults.resumeAfterRotation,
    egressIdentity:
      envBool("OPENCODE_EGRESS_IDENTITY") ?? storedBool(state.egressIdentity) ?? Defaults.egressIdentity,
  }
}

export function sources(): Record<Key, Source> {
  const state = read()
  const source = (env: string, value: unknown): Source =>
    envBool(env) !== undefined ? "env" : storedBool(value) !== undefined ? "file" : "default"
  const egressSource: Source =
    envEgress("OPENCODE_EGRESS") !== undefined
      ? "env"
      : storedEgress(state.egress) !== undefined
        ? "file"
        : "default"
  const warpProtocolSource: Source =
    envWarpProtocol("OPENCODE_EGRESS_WARP_PROTOCOL") !== undefined
      ? "env"
      : storedWarpProtocol(state.warpProtocol) !== undefined
        ? "file"
        : "default"
  const autoRotateMaxPerHourSource: Source =
    envNumber("OPENCODE_EGRESS_AUTO_ROTATE_MAX_PER_HOUR") !== undefined
      ? "env"
      : storedNumber(state.autoRotateMaxPerHour) !== undefined
        ? "file"
        : "default"
  return {
    autoRotate: source("OPENCODE_EGRESS_AUTO_ROTATE", state.autoRotate),
    autoRotateMaxPerHour: autoRotateMaxPerHourSource,
    egress: egressSource,
    autoReset: source("OPENCODE_EGRESS_AUTO_RESET", state.autoReset),
    warpProtocol: warpProtocolSource,
    resumeAfterRotation: source("OPENCODE_EGRESS_RESUME_AFTER_ROTATION", state.resumeAfterRotation),
    egressIdentity: source("OPENCODE_EGRESS_IDENTITY", state.egressIdentity),
  }
}

export function set(patch: Patch): Resolved {
  const current = read()
  // Copy only recognized fields so stale or removed keys disappear from the
  // file on the next write.
  const next: Stored = {
    autoRotate: storedBool(current.autoRotate),
    autoRotateMaxPerHour: storedNumber(current.autoRotateMaxPerHour),
    egress: storedEgress(current.egress),
    autoReset: storedBool(current.autoReset),
    warpProtocol: storedWarpProtocol(current.warpProtocol),
    resumeAfterRotation: storedBool(current.resumeAfterRotation),
    egressIdentity: storedBool(current.egressIdentity),
  }
  if (patch.autoRotate !== undefined) {
    if (typeof patch.autoRotate !== "boolean") throw new Error("autoRotate must be a boolean")
    next.autoRotate = patch.autoRotate
  }
  if (patch.resumeAfterRotation !== undefined) {
    if (typeof patch.resumeAfterRotation !== "boolean") throw new Error("resumeAfterRotation must be a boolean")
    next.resumeAfterRotation = patch.resumeAfterRotation
  }
  if (patch.egressIdentity !== undefined) {
    if (typeof patch.egressIdentity !== "boolean") throw new Error("egressIdentity must be a boolean")
    next.egressIdentity = patch.egressIdentity
  }
  if (patch.autoReset !== undefined) {
    if (typeof patch.autoReset !== "boolean") throw new Error("autoReset must be a boolean")
    next.autoReset = patch.autoReset
  }
  if (patch.egress !== undefined) {
    if (!isEgress(patch.egress)) throw new Error("egress must be direct, warp, or tor")
    next.egress = patch.egress
  }
  if (patch.warpProtocol !== undefined) {
    if (!isWarpProtocol(patch.warpProtocol)) throw new Error("warpProtocol must be wireguard or masque")
    next.warpProtocol = patch.warpProtocol
  }
  if (patch.autoRotateMaxPerHour !== undefined) {
    if (typeof patch.autoRotateMaxPerHour !== "number")
      throw new Error("autoRotateMaxPerHour must be a number")
    if (!Number.isFinite(patch.autoRotateMaxPerHour) || patch.autoRotateMaxPerHour < 1)
      throw new Error("autoRotateMaxPerHour must be at least 1")
    next.autoRotateMaxPerHour = Math.floor(patch.autoRotateMaxPerHour)
  }
  write(next)
  return resolved()
}
