import * as Schema from "effect/Schema";

export const FactoryMachineStatus = Schema.Literals(["online", "offline", "draining"]);
export type FactoryMachineStatus = typeof FactoryMachineStatus.Type;

export const FactoryMachineRole = Schema.Literals(["master+worker", "worker"]);
export type FactoryMachineRole = typeof FactoryMachineRole.Type;

export const FactoryHostMeta = Schema.Struct({
  hostname: Schema.String,
  os: Schema.String,
  osLabel: Schema.String,
  arch: Schema.String,
  cores: Schema.Number,
  model: Schema.NullOr(Schema.String),
  version: Schema.String,
});
export type FactoryHostMeta = typeof FactoryHostMeta.Type;

export const FactoryCpuSample = Schema.Struct({
  percent: Schema.NullOr(Schema.Number),
  cores: Schema.Number,
});
export type FactoryCpuSample = typeof FactoryCpuSample.Type;

export const FactoryRamSample = Schema.Struct({
  total: Schema.NullOr(Schema.Number),
  used: Schema.NullOr(Schema.Number),
  percent: Schema.NullOr(Schema.Number),
  headroom: Schema.NullOr(Schema.Number),
  pressure: Schema.NullOr(Schema.String),
  swap: Schema.NullOr(Schema.Number),
  swapTotal: Schema.NullOr(Schema.Number),
});
export type FactoryRamSample = typeof FactoryRamSample.Type;

export const FactoryDiskSample = Schema.Struct({
  total: Schema.NullOr(Schema.Number),
  used: Schema.NullOr(Schema.Number),
  free: Schema.NullOr(Schema.Number),
  percent: Schema.NullOr(Schema.Number),
});
export type FactoryDiskSample = typeof FactoryDiskSample.Type;

export const FactoryChatCounts = Schema.Struct({
  running: Schema.Number,
  queued: Schema.Number,
  waiting: Schema.Number,
  serverRunning: Schema.Boolean,
});
export type FactoryChatCounts = typeof FactoryChatCounts.Type;

export const FactoryResourceThresholds = Schema.Struct({
  maxRamPercent: Schema.Number,
  maxCpuPercent: Schema.Number,
  pauseOnBattery: Schema.Boolean,
});
export type FactoryResourceThresholds = typeof FactoryResourceThresholds.Type;

export const FactoryActiveRun = Schema.Struct({
  id: Schema.String,
  ticketId: Schema.NullOr(Schema.String),
  pool: Schema.String,
  machineId: Schema.String,
  machineName: Schema.String,
  threadId: Schema.String,
  threadUrl: Schema.NullOr(Schema.String),
  title: Schema.String,
  model: Schema.String,
  provider: Schema.String,
  status: Schema.String,
  startedAt: Schema.String,
  updatedAt: Schema.String,
  branch: Schema.NullOr(Schema.String),
});
export type FactoryActiveRun = typeof FactoryActiveRun.Type;

export const FactoryMachineSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: FactoryMachineRole,
  isLocal: Schema.Boolean,
  status: FactoryMachineStatus,
  draining: Schema.Boolean,
  tailscaleIp: Schema.NullOr(Schema.String),
  lastSeen: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
  meta: FactoryHostMeta,
  uptime: Schema.NullOr(Schema.Number),
  capabilities: Schema.Array(Schema.String),
  maxLocalSlots: Schema.Number,
  resourceThresholds: Schema.optionalKey(FactoryResourceThresholds),
  admissionBlockedReason: Schema.NullOr(Schema.String),
  chats: Schema.NullOr(FactoryChatCounts),
  cpu: Schema.NullOr(FactoryCpuSample),
  ram: Schema.NullOr(FactoryRamSample),
  disk: Schema.NullOr(FactoryDiskSample),
  activeRuns: Schema.Array(FactoryActiveRun),
});
export type FactoryMachineSummary = typeof FactoryMachineSummary.Type;

export const FactoryPoolStatus = Schema.Struct({
  kind: Schema.String,
  label: Schema.String,
  maxConcurrent: Schema.Number,
  activeCount: Schema.Number,
  queuedCount: Schema.Number,
  exemptFromBuilderCap: Schema.Boolean,
  paused: Schema.Boolean,
});
export type FactoryPoolStatus = typeof FactoryPoolStatus.Type;

export const FactoryOverviewSummary = Schema.Struct({
  totalMachines: Schema.Number,
  onlineMachines: Schema.Number,
  totalActiveChats: Schema.Number,
  activeBuilderRuns: Schema.Number,
  builderCap: Schema.Number,
  readyQueueCount: Schema.Number,
  needsAttentionCount: Schema.Number,
});
export type FactoryOverviewSummary = typeof FactoryOverviewSummary.Type;

export const FactoryFleetSnapshot = Schema.Struct({
  generatedAt: Schema.Number,
  masterNodeId: Schema.String,
  summary: FactoryOverviewSummary,
  pools: Schema.Array(FactoryPoolStatus),
  machines: Schema.Array(FactoryMachineSummary),
  activeRuns: Schema.Array(FactoryActiveRun),
  warnings: Schema.Array(Schema.String),
});
export type FactoryFleetSnapshot = typeof FactoryFleetSnapshot.Type;

export const FactoryFleetResponse = Schema.Struct({
  available: Schema.Boolean,
  dashboardUrl: Schema.String,
  serverHostname: Schema.String,
  overview: Schema.NullOr(FactoryFleetSnapshot),
});
export type FactoryFleetResponse = typeof FactoryFleetResponse.Type;
