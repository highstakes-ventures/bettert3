import * as Schema from "effect/Schema";

import { IssueTrackerKind } from "./issue.ts";

export const FACTORY_ISSUE_TRACKER_KIND = IssueTrackerKind.make("factory");
export const FACTORY_ISSUE_HOST = "factory.localhost";
export const FACTORY_ISSUE_WORKSPACE = "factory";
export const FACTORY_ISSUE_DEFAULT_SCOPE = "factory";
export const DEFAULT_FACTORY_DASHBOARD_URL = "http://factory.localhost:4380";

const FACTORY_IDENTIFIER_RE = /^([A-Za-z][A-Za-z0-9]*)-([1-9]\d*)$/;
const FACTORY_API_TICKET_PATH_RE = /^\/api\/v1\/tickets\/([^/]+)\/?$/;
const FACTORY_SCREENSHOT_PATH_RE = /^\/api\/v1\/ticket-screenshots\/([a-f0-9-]+\.png)$/i;
const FACTORY_LINK_HINT_RE =
  /(?:factory\.localhost(?::\d*)?|(?:127\.0\.0\.1|localhost|\[::1\]):4380)\/(?:[^\s"'<>]*[?&]ticket=|api\/v1\/tickets\/)/i;

function isFactoryUrlHost(url: URL): boolean {
  const hostname = url.hostname.toLowerCase();
  if (hostname === FACTORY_ISSUE_HOST) return true;
  if (
    (hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]") &&
    url.port === "4380"
  ) {
    return true;
  }
  return false;
}

function normalizeFactoryTicketKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128 || /[\s/\\?#]/.test(trimmed)) return null;
  const standard = FACTORY_IDENTIFIER_RE.exec(trimmed);
  return standard ? `${standard[1]!.toUpperCase()}-${standard[2]!}` : trimmed;
}

export function parseFactoryIssueUrl(url: URL): {
  readonly host: string;
  readonly workspace: string;
  readonly scope: string;
  readonly key: string;
} | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!isFactoryUrlHost(url)) return null;
  const queryRef = url.searchParams.get("ticket");
  const pathMatch = queryRef === null ? FACTORY_API_TICKET_PATH_RE.exec(url.pathname) : null;
  const rawRef =
    queryRef !== null
      ? queryRef
      : pathMatch?.[1] !== undefined
        ? (() => {
            try {
              return decodeURIComponent(pathMatch[1]);
            } catch {
              return null;
            }
          })()
        : null;
  if (rawRef === null) return null;
  const key = normalizeFactoryTicketKey(rawRef);
  if (key === null) return null;
  return {
    host: FACTORY_ISSUE_HOST,
    workspace: FACTORY_ISSUE_WORKSPACE,
    scope: FACTORY_ISSUE_DEFAULT_SCOPE,
    key,
  };
}

export function formatFactoryIssueUrl(
  key: string,
  dashboardUrl: string = DEFAULT_FACTORY_DASHBOARD_URL,
): string {
  const base = dashboardUrl.trim().replace(/\/+$/, "") || DEFAULT_FACTORY_DASHBOARD_URL;
  return `${base}/tickets?ticket=${encodeURIComponent(key.trim())}`;
}

export function mayContainFactoryIssueLink(text: string): boolean {
  return FACTORY_LINK_HINT_RE.test(text);
}

export function parseFactoryScreenshotPath(
  raw: string,
): { readonly path: string; readonly fileName: string } | null {
  const trimmed = raw.trim();
  const match = FACTORY_SCREENSHOT_PATH_RE.exec(trimmed);
  if (!match?.[1]) return null;
  const fileName = match[1].toLowerCase();
  return {
    path: `/api/v1/ticket-screenshots/${fileName}`,
    fileName,
  };
}

export function parseFactoryScreenshotUrl(
  raw: string,
): { readonly path: string; readonly fileName: string } | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.search) return null;
  if (!isFactoryUrlHost(url)) return null;
  return parseFactoryScreenshotPath(url.pathname);
}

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
