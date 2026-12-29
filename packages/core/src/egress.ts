// OpenCode egress facade. The server-owned EgressService is the only tunnel
// owner; this module keeps the stable import path used by server handlers.

export { resetEgressHistory } from "@opencode/util/egress-history"
export { resetRotationLimit } from "@opencode/util/egress-rotation-limit"
export { resetAutoRotateState } from "./plugin/egress-auto-rotate.js"
export {
  applyEgressMode,
  burnCurrentEgressIp,
  burnEgressIp,
  clearBurnedEgressIps,
  egressOwner,
  getBurnedIps,
  getClientDescriptor,
  getEgressState,
  getIpUsage,
  getRotationHistory,
  previewEgressRoute,
  probeEgressTarget,
  readinessEgress,
  rotateEgress,
  setupEgress,
  shutdownEgressService,
  startEgressService,
  stopEgress,
  testEgress,
  waitEgressReady,
  type EgressOperationResult,
  type EgressProbeResult,
  type EgressReadiness,
  type ReadinessItem,
  type RotateEgressOptions,
  type RotationOutcome,
  type RoutePreview,
} from "./egress-service.js"
