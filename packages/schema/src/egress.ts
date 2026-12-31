export * as Egress from "./egress.js"

import { Schema } from "effect"
import { NonNegativeInt, optional, PositiveInt } from "./schema.js"

export const Mode = Schema.Literals(["direct", "warp", "tor"]).annotate({ identifier: "Egress.Mode" })
export type Mode = typeof Mode.Type

export const Phase = Schema.Literals([
  "off",
  "starting",
  "ready",
  "active",
  "rotating",
  "failed",
  "stopping",
]).annotate({ identifier: "Egress.Phase" })
export type Phase = typeof Phase.Type

export const WarpProtocol = Schema.Literals(["wireguard", "masque"]).annotate({ identifier: "Egress.WarpProtocol" })
export type WarpProtocol = typeof WarpProtocol.Type

export const RouteReason = Schema.Literals([
  "selected",
  "loopback",
  "private",
  "no_proxy",
  "tor-host",
  "not-tor-host",
  "not-ready",
]).annotate({ identifier: "Egress.RouteReason" })
export type RouteReason = typeof RouteReason.Type

export const SettingsKey = Schema.Literals([
  "autoRotate",
  "autoRotateMaxPerHour",
  "egress",
  "autoReset",
  "warpProtocol",
  "resumeAfterRotation",
  "egressIdentity",
]).annotate({ identifier: "Egress.SettingsKey" })
export type SettingsKey = typeof SettingsKey.Type

export const Source = Schema.Literals(["env", "file", "default"]).annotate({ identifier: "Egress.Source" })
export type Source = typeof Source.Type

export const RotationStatus = Schema.Literals(["rotated", "same_ip", "unverified", "failed"]).annotate({
  identifier: "Egress.RotationStatus",
})
export type RotationStatus = typeof RotationStatus.Type

export const ReadinessItemID = Schema.Literals([
  "mode",
  "dependencies",
  "tunnel",
  "verified",
  "autoRotate",
]).annotate({ identifier: "Egress.ReadinessItemID" })
export type ReadinessItemID = typeof ReadinessItemID.Type

export const ReadinessFix = Schema.Literals(["setup", "test", "mode"]).annotate({
  identifier: "Egress.ReadinessFix",
})
export type ReadinessFix = typeof ReadinessFix.Type

export const DependencyID = Schema.Literals(["wireproxy", "wgcf", "usque", "tor", "impersonate"]).annotate({
  identifier: "Egress.DependencyID",
})
export type DependencyID = typeof DependencyID.Type

export const Time = NonNegativeInt.annotate({
  description: "Milliseconds since the Unix epoch",
})

export const RotationHistoryEntry = Schema.Struct({
  at: Time,
  mode: Schema.String,
  status: Schema.String,
  ipBefore: Schema.NullOr(Schema.String),
  ipAfter: Schema.NullOr(Schema.String),
  step: optional(Schema.String),
  error: optional(Schema.String),
  retryAfterMs: optional(NonNegativeInt),
}).annotate({ identifier: "Egress.RotationHistoryEntry" })
export interface RotationHistoryEntry extends Schema.Schema.Type<typeof RotationHistoryEntry> {}

export const BurnedIpEntry = Schema.Struct({
  ip: Schema.String,
  at: Time,
  reason: Schema.String,
  mode: optional(Schema.String),
}).annotate({ identifier: "Egress.BurnedIpEntry" })
export interface BurnedIpEntry extends Schema.Schema.Type<typeof BurnedIpEntry> {}

export const IpUsageEntry = Schema.Struct({
  ip: Schema.String,
  requests: NonNegativeInt,
  tokens: NonNegativeInt,
  firstAt: Time,
  lastAt: Time,
  burnedAt: optional(Time),
}).annotate({ identifier: "Egress.IpUsageEntry" })
export interface IpUsageEntry extends Schema.Schema.Type<typeof IpUsageEntry> {}

export const RequestLogEntry = Schema.Struct({
  at: Time,
  host: Schema.String,
  route: Mode,
  reason: RouteReason,
  status: optional(Schema.Int),
  durationMs: optional(NonNegativeInt),
  providerID: optional(Schema.String),
  modelID: optional(Schema.String),
  ip: optional(Schema.String),
}).annotate({ identifier: "Egress.RequestLogEntry" })
export interface RequestLogEntry extends Schema.Schema.Type<typeof RequestLogEntry> {}

export const LastRequest = Schema.Struct({
  at: Time,
  host: Schema.String,
  route: Mode,
  reason: RouteReason,
  status: optional(Schema.Int),
  durationMs: optional(NonNegativeInt),
  providerID: optional(Schema.String),
  modelID: optional(Schema.String),
}).annotate({ identifier: "Egress.LastRequest" })
export interface LastRequest extends Schema.Schema.Type<typeof LastRequest> {}

export const LastRotation = Schema.Struct({
  status: Schema.String,
  ipBefore: Schema.NullOr(Schema.String),
  ipAfter: Schema.NullOr(Schema.String),
  at: Time,
}).annotate({ identifier: "Egress.LastRotation" })
export interface LastRotation extends Schema.Schema.Type<typeof LastRotation> {}

export const Installing = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
}).annotate({ identifier: "Egress.Installing" })
export interface Installing extends Schema.Schema.Type<typeof Installing> {}

export const PublicWarp = Schema.Struct({
  host: Schema.String,
  httpPort: optional(NonNegativeInt),
  socksPort: optional(NonNegativeInt),
  ready: Schema.Boolean,
}).annotate({ identifier: "Egress.PublicWarp" })
export interface PublicWarp extends Schema.Schema.Type<typeof PublicWarp> {}

export const PublicTor = Schema.Struct({
  host: Schema.String,
  socksPort: optional(NonNegativeInt),
  httpPort: optional(NonNegativeInt),
  controlPort: optional(NonNegativeInt),
  ready: Schema.Boolean,
}).annotate({ identifier: "Egress.PublicTor" })
export interface PublicTor extends Schema.Schema.Type<typeof PublicTor> {}

export const PublicEgressState = Schema.Struct({
  mode: Mode,
  phase: Phase,
  step: optional(Schema.String),
  error: optional(Schema.String),
  retryable: optional(Schema.Boolean),
  exitIp: optional(Schema.String),
  verifiedAt: optional(Time),
  activeAt: optional(Time),
  rotatedAt: optional(Time),
  lastRotation: optional(LastRotation),
  lastRequest: optional(LastRequest),
  history: optional(Schema.Array(RotationHistoryEntry)),
  requestLog: optional(Schema.Array(RequestLogEntry)),
  ipUsage: optional(Schema.Array(IpUsageEntry)),
  installing: optional(Installing),
  warp: optional(PublicWarp),
  tor: optional(PublicTor),
}).annotate({ identifier: "Egress.PublicEgressState" })
export interface PublicEgressState extends Schema.Schema.Type<typeof PublicEgressState> {}

export const ClientWarp = Schema.Struct({
  httpUrl: Schema.String,
  socksUrl: optional(Schema.String),
  healthPort: optional(NonNegativeInt),
}).annotate({ identifier: "Egress.ClientWarp" })
export interface ClientWarp extends Schema.Schema.Type<typeof ClientWarp> {}

export const ClientTor = Schema.Struct({
  socksUrl: Schema.String,
  httpUrl: Schema.String,
  httpPort: optional(NonNegativeInt),
  controlPort: optional(NonNegativeInt),
}).annotate({ identifier: "Egress.ClientTor" })
export interface ClientTor extends Schema.Schema.Type<typeof ClientTor> {}

export const ClientDescriptor = Schema.Struct({
  mode: Mode,
  phase: Phase,
  ready: Schema.Boolean,
  exitIp: optional(Schema.String),
  step: optional(Schema.String),
  error: optional(Schema.String),
  warp: optional(ClientWarp),
  tor: optional(ClientTor),
  lastRequest: optional(LastRequest),
}).annotate({ identifier: "Egress.ClientDescriptor" })
export interface ClientDescriptor extends Schema.Schema.Type<typeof ClientDescriptor> {}

export const ClientResponse = Schema.Struct({
  ok: Schema.Literal(true),
  ...ClientDescriptor.fields,
}).annotate({ identifier: "Egress.ClientResponse" })
export interface ClientResponse extends Schema.Schema.Type<typeof ClientResponse> {}

export const Dependency = Schema.Struct({
  id: DependencyID,
  name: Schema.String,
  version: optional(Schema.String),
  installed: Schema.Boolean,
  path: optional(Schema.String),
  detail: Schema.String,
  hint: Schema.String,
}).annotate({ identifier: "Egress.Dependency" })
export interface Dependency extends Schema.Schema.Type<typeof Dependency> {}

export const Proxy = Schema.Struct({
  configured: Schema.Boolean,
  value: optional(Schema.String),
}).annotate({ identifier: "Egress.Proxy" })
export interface Proxy extends Schema.Schema.Type<typeof Proxy> {}

export const Settings = Schema.Struct({
  autoRotate: Schema.Boolean,
  autoRotateMaxPerHour: PositiveInt,
  egress: Mode,
  autoReset: Schema.Boolean,
  warpProtocol: WarpProtocol,
  resumeAfterRotation: Schema.Boolean,
  egressIdentity: Schema.Boolean,
}).annotate({ identifier: "Egress.Settings" })
export interface Settings extends Schema.Schema.Type<typeof Settings> {}

export const SettingsPatch = Schema.Struct({
  autoRotate: optional(Schema.Boolean),
  autoRotateMaxPerHour: optional(PositiveInt),
  egress: optional(Mode),
  autoReset: optional(Schema.Boolean),
  warpProtocol: optional(WarpProtocol),
  resumeAfterRotation: optional(Schema.Boolean),
  egressIdentity: optional(Schema.Boolean),
}).annotate({ identifier: "Egress.SettingsPatch" })
export interface SettingsPatch extends Schema.Schema.Type<typeof SettingsPatch> {}

export const SettingsSources = Schema.Struct({
  autoRotate: Source,
  autoRotateMaxPerHour: Source,
  egress: Source,
  autoReset: Source,
  warpProtocol: Source,
  resumeAfterRotation: Source,
  egressIdentity: Source,
}).annotate({ identifier: "Egress.SettingsSources" })
export interface SettingsSources extends Schema.Schema.Type<typeof SettingsSources> {}

export const SettingsResponse = Schema.Struct({
  ok: Schema.Boolean,
  settings: Settings,
  sources: SettingsSources,
  settingsPath: Schema.String,
  egressState: PublicEgressState,
  dependencies: Schema.Array(Dependency),
  proxy: Proxy,
  missing: NonNegativeInt,
  error: optional(Schema.String),
}).annotate({ identifier: "Egress.SettingsResponse" })
export interface SettingsResponse extends Schema.Schema.Type<typeof SettingsResponse> {}

export const StatusResponse = Schema.Struct({
  ok: Schema.Literal(true),
  state: PublicEgressState,
}).annotate({ identifier: "Egress.StatusResponse" })
export interface StatusResponse extends Schema.Schema.Type<typeof StatusResponse> {}

export const ReadinessItem = Schema.Struct({
  id: ReadinessItemID,
  ok: Schema.Boolean,
  label: Schema.String,
  detail: Schema.String,
  hint: optional(Schema.String),
  fix: optional(ReadinessFix),
}).annotate({ identifier: "Egress.ReadinessItem" })
export interface ReadinessItem extends Schema.Schema.Type<typeof ReadinessItem> {}

export const ReadinessResponse = Schema.Struct({
  ok: Schema.Literal(true),
  ready: Schema.Boolean,
  mode: Mode,
  items: Schema.Array(ReadinessItem),
}).annotate({ identifier: "Egress.ReadinessResponse" })
export interface ReadinessResponse extends Schema.Schema.Type<typeof ReadinessResponse> {}

export const ProbeResult = Schema.Struct({
  url: Schema.String,
  ok: Schema.Boolean,
  status: optional(Schema.Int),
  durationMs: NonNegativeInt,
  error: optional(Schema.String),
  exitIp: optional(Schema.String),
}).annotate({ identifier: "Egress.ProbeResult" })
export interface ProbeResult extends Schema.Schema.Type<typeof ProbeResult> {}

export const RotationOutcome = Schema.Struct({
  status: RotationStatus,
  mode: Mode,
  ip_before: Schema.NullOr(Schema.String),
  ip_after: Schema.NullOr(Schema.String),
  steps: Schema.Array(Schema.String),
  step: optional(Schema.String),
  error: optional(Schema.String),
  retryAfterMs: optional(NonNegativeInt),
  logTail: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Egress.RotationOutcome" })
export interface RotationOutcome extends Schema.Schema.Type<typeof RotationOutcome> {}

export const OperationResult = Schema.Struct({
  ok: Schema.Boolean,
  state: PublicEgressState,
  error: optional(Schema.String),
  outcome: optional(RotationOutcome),
  probe: optional(ProbeResult),
}).annotate({ identifier: "Egress.OperationResult" })
export interface OperationResult extends Schema.Schema.Type<typeof OperationResult> {}

export const RotateResponse = Schema.Struct({
  ok: Schema.Boolean,
  state: PublicEgressState,
  outcome: RotationOutcome,
  error: optional(Schema.String),
}).annotate({ identifier: "Egress.RotateResponse" })
export interface RotateResponse extends Schema.Schema.Type<typeof RotateResponse> {}

export const RoutePreview = Schema.Struct({
  ok: Schema.Boolean,
  url: Schema.String,
  host: optional(Schema.String),
  mode: Mode,
  route: optional(Mode),
  reason: optional(RouteReason),
  needsTunnel: optional(Schema.Boolean),
  transport: optional(Schema.String),
  ready: Schema.Boolean,
  error: optional(Schema.String),
}).annotate({ identifier: "Egress.RoutePreview" })
export interface RoutePreview extends Schema.Schema.Type<typeof RoutePreview> {}

export const HistoryResponse = Schema.Struct({
  ok: Schema.Literal(true),
  rotations: Schema.Array(RotationHistoryEntry),
  burned: Schema.Array(BurnedIpEntry),
  usage: Schema.Array(IpUsageEntry),
}).annotate({ identifier: "Egress.HistoryResponse" })
export interface HistoryResponse extends Schema.Schema.Type<typeof HistoryResponse> {}

export const LogResponse = Schema.Struct({
  ok: Schema.Literal(true),
  entries: Schema.Array(RequestLogEntry),
}).annotate({ identifier: "Egress.LogResponse" })
export interface LogResponse extends Schema.Schema.Type<typeof LogResponse> {}

export const BurnedClearResponse = Schema.Struct({
  ok: Schema.Literal(true),
  state: PublicEgressState,
  burned: Schema.Array(BurnedIpEntry),
}).annotate({ identifier: "Egress.BurnedClearResponse" })
export interface BurnedClearResponse extends Schema.Schema.Type<typeof BurnedClearResponse> {}

export const ResetLimitsResponse = Schema.Struct({
  ok: Schema.Literal(true),
  deep: Schema.Literal(false),
  egress: optional(RotationOutcome),
  warp: optional(RotationOutcome),
}).annotate({ identifier: "Egress.ResetLimitsResponse" })
export interface ResetLimitsResponse extends Schema.Schema.Type<typeof ResetLimitsResponse> {}

export const ResetLimitsQuery = Schema.Struct({
  mode: optional(Schema.Literals(["rotate"])).annotate({
    description: "Set to rotate to reset limits and immediately rotate the exit IP.",
  }),
}).annotate({ identifier: "Egress.ResetLimitsQuery" })
export interface ResetLimitsQuery extends Schema.Schema.Type<typeof ResetLimitsQuery> {}

export const PreviewPayload = Schema.Struct({
  url: Schema.String,
}).annotate({ identifier: "Egress.PreviewPayload" })
export interface PreviewPayload extends Schema.Schema.Type<typeof PreviewPayload> {}

export const ProbePayload = Schema.Struct({
  url: Schema.String,
}).annotate({ identifier: "Egress.ProbePayload" })
export interface ProbePayload extends Schema.Schema.Type<typeof ProbePayload> {}

export const TestPayload = Schema.Struct({
  url: optional(Schema.String),
}).annotate({ identifier: "Egress.TestPayload" })
export interface TestPayload extends Schema.Schema.Type<typeof TestPayload> {}

export const ModePayload = Schema.Struct({
  mode: Mode,
  warpProtocol: optional(WarpProtocol),
}).annotate({ identifier: "Egress.ModePayload" })
export interface ModePayload extends Schema.Schema.Type<typeof ModePayload> {}

export const ProbeResponse = Schema.Struct({
  ok: Schema.Boolean,
  state: PublicEgressState,
  probe: optional(ProbeResult),
  error: optional(Schema.String),
}).annotate({ identifier: "Egress.ProbeResponse" })
export interface ProbeResponse extends Schema.Schema.Type<typeof ProbeResponse> {}
