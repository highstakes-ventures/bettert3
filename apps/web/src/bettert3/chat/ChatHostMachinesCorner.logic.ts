import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type {
  FactoryActiveRun,
  FactoryMachineStatus,
  FactoryMachineSummary,
} from "@t3tools/contracts/factory";
import type { OrchestrationV2ThreadHandoff } from "@t3tools/contracts/orchestrationV2";

import type { PreviewMiniPlayerFrame } from "~/components/preview/previewMiniPlayerLayout";
import type { FactoryFleetState } from "~/state/factory";

const CHAT_HOST_MACHINES_MIN_LEFT_GUTTER = 160;
const CHAT_HOST_MACHINES_CORNER_GAP = 12;
const CHAT_HOST_MACHINES_BOTTOM_INSET = 16;
const CHAT_HOST_MACHINES_MAX_WIDTH = 268;
const CHAT_HOST_MACHINES_RESERVED_HEIGHT = 64;

const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "stopped"]);

export type HostCornerTone = "error" | "warning" | null;
export type HostTargetMatchReason = "handoff" | "active-run" | "environment" | "fallback";

export interface ChatHostMachinesCornerLayoutInput {
  readonly container: { readonly width: number; readonly height: number };
  readonly chat: { readonly left: number; readonly width: number };
  readonly previewFrame: PreviewMiniPlayerFrame | null;
}

export interface ChatHostMachinesCornerLayout {
  readonly maxWidth: number;
  readonly leftGutter: number;
}

export function resolveChatHostMachinesCornerLayout(
  input: ChatHostMachinesCornerLayoutInput,
): ChatHostMachinesCornerLayout | null {
  const { container, chat, previewFrame } = input;
  if (container.width <= 0 || container.height <= 0) return null;
  const leftGutter = chat.left;
  if (leftGutter < CHAT_HOST_MACHINES_MIN_LEFT_GUTTER) return null;

  const maxWidth = Math.min(
    CHAT_HOST_MACHINES_MAX_WIDTH,
    Math.floor(leftGutter - CHAT_HOST_MACHINES_CORNER_GAP * 2),
  );
  if (maxWidth <= 0) return null;

  const left = CHAT_HOST_MACHINES_CORNER_GAP;
  const right = left + maxWidth;
  const bottom = container.height - CHAT_HOST_MACHINES_BOTTOM_INSET;
  const top = bottom - CHAT_HOST_MACHINES_RESERVED_HEIGHT;
  if (top < CHAT_HOST_MACHINES_CORNER_GAP) return null;

  if (
    previewFrame !== null &&
    previewFrame.x < right + CHAT_HOST_MACHINES_CORNER_GAP &&
    previewFrame.x + previewFrame.width > left - CHAT_HOST_MACHINES_CORNER_GAP &&
    previewFrame.y < bottom + CHAT_HOST_MACHINES_CORNER_GAP &&
    previewFrame.y + previewFrame.height > top - CHAT_HOST_MACHINES_CORNER_GAP
  ) {
    return null;
  }

  return { maxWidth, leftGutter };
}

export interface HostEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly displayUrl: string | null;
  readonly isPrimary: boolean;
  readonly os: string | null;
  readonly arch: string | null;
}

export type HostTelemetryMetricId = "ram" | "cpu" | "disk";

export interface HostTelemetryRingMetric {
  readonly id: HostTelemetryMetricId;
  readonly percent: number;
  readonly tone: HostCornerTone;
}

export interface HostTelemetryRings {
  readonly outer: HostTelemetryRingMetric;
  readonly middle: HostTelemetryRingMetric | null;
  readonly inner: HostTelemetryRingMetric | null;
}

export interface HostMachineCornerItem {
  readonly id: string;
  readonly name: string;
  readonly status: FactoryMachineStatus;
  readonly isTarget: boolean;
  readonly machineKind: EnvironmentMachineKind;
  readonly tone: HostCornerTone;
  readonly cpuPercent: number | null;
  readonly ramPercent: number | null;
  readonly diskPercent: number | null;
  readonly cpuTone: HostCornerTone;
  readonly ramTone: HostCornerTone;
  readonly diskTone: HostCornerTone;
  readonly activeCount: number;
  readonly queuedCount: number;
  readonly admissionBlockedReason: string | null;
  readonly osLabel: string;
  readonly cores: number;
  readonly tailscaleIp: string | null;
  readonly rings: HostTelemetryRings | null;
}

export interface ChatHostMachinesCornerModel {
  readonly target: HostMachineCornerItem;
  readonly matchReason: HostTargetMatchReason;
  readonly handoffState: "pending" | "departing" | "departed" | null;
  readonly machines: readonly HostMachineCornerItem[];
  readonly onlineCount: number;
  readonly totalCount: number;
  readonly warnings: readonly string[];
  readonly dashboardUrl: string;
}

function clampPercent(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function worstTone(...tones: readonly HostCornerTone[]): HostCornerTone {
  if (tones.includes("error")) return "error";
  if (tones.includes("warning")) return "warning";
  return null;
}

export function hostRamTone(
  percent: number | null,
  pressure: string | null,
  maxRamPercent = 85,
): HostCornerTone {
  const lowerPressure = pressure?.trim().toLowerCase() ?? "";
  if (lowerPressure === "critical") return "error";
  if (percent !== null && percent >= 90) return "error";
  if (lowerPressure === "warning") return "warning";
  if (percent !== null && percent >= Math.min(80, maxRamPercent)) return "warning";
  return null;
}

export function hostCpuTone(percent: number | null, maxCpuPercent = 90): HostCornerTone {
  if (percent === null) return null;
  if (percent >= 92) return "error";
  if (percent >= Math.min(80, maxCpuPercent)) return "warning";
  return null;
}

export function hostDiskTone(percent: number | null): HostCornerTone {
  if (percent === null) return null;
  if (percent >= 92) return "error";
  if (percent >= 85) return "warning";
  return null;
}

function resolveEffectiveMachineStatus(
  machine: Pick<FactoryMachineSummary, "status" | "draining">,
): FactoryMachineStatus {
  if (machine.status === "offline") return "offline";
  if (machine.status === "draining" || machine.draining) return "draining";
  return "online";
}

export function resolveFactoryMachineKind(
  machine: Pick<FactoryMachineSummary, "name" | "meta">,
): EnvironmentMachineKind {
  const os = machine.meta.os.toLowerCase();
  const osLabel = machine.meta.osLabel.toLowerCase();
  const name = machine.name.toLowerCase();
  const model = machine.meta.model?.toLowerCase() ?? "";

  if (os === "darwin" || osLabel.includes("macos")) {
    if (name.includes("mac mini") || model.includes("macmini")) return "mac-mini";
    if (name.includes("mac studio") || model.includes("macstudio")) return "mac-studio";
    if (name.includes("imac") || name.includes("desktop")) return "desktop";
    return "laptop";
  }

  if (os === "linux") {
    return "server";
  }

  return "desktop";
}

export function resolveHostTelemetryRings(input: {
  readonly status: FactoryMachineStatus;
  readonly ramPercent: number | null;
  readonly ramTone: HostCornerTone;
  readonly cpuPercent: number | null;
  readonly cpuTone: HostCornerTone;
  readonly diskPercent?: number | null;
  readonly diskTone?: HostCornerTone;
}): HostTelemetryRings | null {
  if (input.status === "offline") return null;
  const metrics: HostTelemetryRingMetric[] = [];
  if (input.ramPercent !== null) {
    metrics.push({ id: "ram", percent: input.ramPercent, tone: input.ramTone });
  }
  if (input.cpuPercent !== null) {
    metrics.push({ id: "cpu", percent: input.cpuPercent, tone: input.cpuTone });
  }
  if (input.diskPercent !== undefined && input.diskPercent !== null) {
    metrics.push({ id: "disk", percent: input.diskPercent, tone: input.diskTone ?? null });
  }
  const outer = metrics[0];
  if (!outer) return null;
  return {
    outer,
    middle: metrics[1] ?? null,
    inner: metrics[2] ?? null,
  };
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeHost(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

function shortHost(value: string): string {
  return normalizeHost(value).split(".")[0] ?? "";
}

function isLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]";
}

function extractUrlHost(displayUrl: string | null): string | null {
  if (!displayUrl) return null;
  const trimmed = displayUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed.includes("://") ? trimmed : `http://${trimmed}`);
    return parsed.hostname ? normalizeHost(parsed.hostname) : null;
  } catch {
    return null;
  }
}

function normalizeOs(os: string | null): string | null {
  if (!os) return null;
  const lower = os.trim().toLowerCase();
  if (lower === "darwin" || lower.includes("mac")) return "darwin";
  if (lower === "linux") return "linux";
  if (lower === "windows" || lower === "win32") return "windows";
  return null;
}

function normalizeArch(arch: string | null): string | null {
  if (!arch) return null;
  const lower = arch.trim().toLowerCase();
  if (lower === "arm64" || lower === "aarch64") return "arm64";
  if (lower === "x64" || lower === "x86_64" || lower === "amd64") return "x64";
  return null;
}

function matchMachineByHostname(
  machines: readonly FactoryMachineSummary[],
  hostname: string,
): FactoryMachineSummary | null {
  const targetFull = normalizeHost(hostname);
  if (!targetFull) return null;
  const exact = machines.find((machine) => normalizeHost(machine.meta.hostname) === targetFull);
  if (exact) return exact;
  const targetShort = shortHost(hostname);
  if (!targetShort) return null;
  const shortMatches = machines.filter(
    (machine) => shortHost(machine.meta.hostname) === targetShort,
  );
  return shortMatches.length === 1 ? (shortMatches[0] ?? null) : null;
}

function matchMachineForCandidate(
  machines: readonly FactoryMachineSummary[],
  candidate: HostEnvironmentCandidate,
  sourceEnvironmentId: EnvironmentId,
  serverHostname: string,
): FactoryMachineSummary | null {
  if (candidate.environmentId === sourceEnvironmentId && serverHostname.trim().length > 0) {
    const byServerHostname = matchMachineByHostname(machines, serverHostname);
    if (byServerHostname) return byServerHostname;
  }

  const urlHost = extractUrlHost(candidate.displayUrl);
  if (urlHost !== null && !isLoopbackHost(urlHost)) {
    const byTailscale = machines.find(
      (machine) => machine.tailscaleIp !== null && normalizeHost(machine.tailscaleIp) === urlHost,
    );
    if (byTailscale) return byTailscale;
    const byUrlHost = matchMachineByHostname(machines, urlHost);
    if (byUrlHost) return byUrlHost;
  }

  const normalizedLabel = normalizeToken(candidate.label);
  if (normalizedLabel.length > 0) {
    const exactLabel = machines.find(
      (machine) =>
        normalizeToken(machine.name) === normalizedLabel ||
        normalizeToken(machine.meta.hostname) === normalizedLabel,
    );
    if (exactLabel) return exactLabel;

    const partialLabelMatches = machines.filter((machine) => {
      const nameToken = normalizeToken(machine.name);
      return (
        nameToken.length > 0 &&
        (normalizedLabel.includes(nameToken) || nameToken.includes(normalizedLabel))
      );
    });
    if (partialLabelMatches.length === 1) return partialLabelMatches[0] ?? null;
  }

  const candidateOs = normalizeOs(candidate.os);
  if (candidateOs !== null) {
    const osMatches = machines.filter((machine) => normalizeOs(machine.meta.os) === candidateOs);
    if (osMatches.length === 1) return osMatches[0] ?? null;
    const candidateArch = normalizeArch(candidate.arch);
    if (osMatches.length > 1 && candidateArch !== null) {
      const archMatches = osMatches.filter(
        (machine) => normalizeArch(machine.meta.arch) === candidateArch,
      );
      if (archMatches.length === 1) return archMatches[0] ?? null;
    }
  }

  if (candidate.isPrimary || (urlHost !== null && isLoopbackHost(urlHost))) {
    const localMachine = machines.find((machine) => machine.isLocal);
    if (localMachine) return localMachine;
  }

  return null;
}

function findActiveRunForThread(
  machines: readonly FactoryMachineSummary[],
  activeRuns: readonly FactoryActiveRun[],
  threadId: string,
): FactoryActiveRun | null {
  const fromFleet = activeRuns.find(
    (run) => run.threadId === threadId && !TERMINAL_RUN_STATUSES.has(run.status),
  );
  if (fromFleet) return fromFleet;
  for (const machine of machines) {
    const fromMachine = machine.activeRuns.find(
      (run) => run.threadId === threadId && !TERMINAL_RUN_STATUSES.has(run.status),
    );
    if (fromMachine) return fromMachine;
  }
  return null;
}

function pickFallbackMachine(machines: readonly FactoryMachineSummary[]): FactoryMachineSummary {
  return (
    machines.find((machine) => resolveEffectiveMachineStatus(machine) === "online") ??
    machines.find((machine) => machine.status !== "offline") ??
    machines[0]!
  );
}

function toCornerItem(machine: FactoryMachineSummary, isTarget: boolean): HostMachineCornerItem {
  const status = resolveEffectiveMachineStatus(machine);
  const cpuPercent = clampPercent(machine.cpu?.percent);
  const ramPercent = clampPercent(machine.ram?.percent);
  const diskPercent = clampPercent(machine.disk?.percent);
  const ramTone = hostRamTone(
    ramPercent,
    machine.ram?.pressure ?? null,
    machine.resourceThresholds?.maxRamPercent,
  );
  const cpuTone = hostCpuTone(cpuPercent, machine.resourceThresholds?.maxCpuPercent);
  const diskTone = hostDiskTone(diskPercent);
  const statusTone: HostCornerTone =
    status === "offline"
      ? "error"
      : status === "draining" || machine.admissionBlockedReason !== null
        ? "warning"
        : null;
  const tone = status === "offline" ? "error" : worstTone(statusTone, ramTone, cpuTone, diskTone);

  return {
    id: machine.id,
    name: machine.name,
    status,
    isTarget,
    machineKind: resolveFactoryMachineKind(machine),
    tone,
    cpuPercent,
    ramPercent,
    diskPercent,
    cpuTone,
    ramTone,
    diskTone,
    activeCount: Math.max(machine.activeRuns.length, machine.chats?.running ?? 0),
    queuedCount: machine.chats?.queued ?? 0,
    admissionBlockedReason: machine.admissionBlockedReason,
    osLabel: machine.meta.osLabel,
    cores: machine.meta.cores,
    tailscaleIp: machine.tailscaleIp,
    rings: resolveHostTelemetryRings({
      status,
      ramPercent,
      ramTone,
      cpuPercent,
      cpuTone,
      diskPercent,
      diskTone,
    }),
  };
}

function statusSortRank(status: FactoryMachineStatus): number {
  if (status === "online") return 0;
  if (status === "draining") return 1;
  return 2;
}

export function resolveChatHostMachinesCornerModel(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly handoff?: OrchestrationV2ThreadHandoff | null | undefined;
  readonly environments: ReadonlyMap<EnvironmentId, HostEnvironmentCandidate>;
  readonly fleet: FactoryFleetState | null;
}): ChatHostMachinesCornerModel | null {
  const { environmentId, threadId, handoff, environments, fleet } = input;
  if (fleet === null || !fleet.response.available || fleet.response.overview === null) {
    return null;
  }

  const { overview, dashboardUrl, serverHostname } = fleet.response;
  const machines = overview.machines;
  if (machines.length === 0) return null;

  let matchedMachine: FactoryMachineSummary | null = null;
  let matchReason: HostTargetMatchReason = "fallback";
  let handoffState: "pending" | "departing" | "departed" | null = null;

  if (
    handoff !== null &&
    handoff !== undefined &&
    (handoff.state === "pending" || handoff.state === "departing" || handoff.state === "departed")
  ) {
    if (handoff.state === "departed") {
      const departedRun = findActiveRunForThread(machines, overview.activeRuns, handoff.threadId);
      if (departedRun) {
        matchedMachine = machines.find((machine) => machine.id === departedRun.machineId) ?? null;
      }
    }
    if (matchedMachine === null) {
      const existingCandidate = environments.get(handoff.environmentId);
      const handoffCandidate: HostEnvironmentCandidate = existingCandidate
        ? {
            ...existingCandidate,
            label: existingCandidate.label || handoff.label,
          }
        : {
            environmentId: handoff.environmentId,
            label: handoff.label,
            displayUrl: null,
            isPrimary: false,
            os: null,
            arch: null,
          };
      matchedMachine = matchMachineForCandidate(
        machines,
        handoffCandidate,
        fleet.sourceEnvironmentId,
        serverHostname,
      );
    }
    if (matchedMachine !== null) {
      matchReason = "handoff";
      handoffState = handoff.state;
    }
  }

  if (matchedMachine === null && threadId !== null) {
    const activeRun = findActiveRunForThread(machines, overview.activeRuns, threadId);
    if (activeRun !== null) {
      matchedMachine = machines.find((machine) => machine.id === activeRun.machineId) ?? null;
      if (matchedMachine !== null) {
        matchReason = "active-run";
      }
    }
  }

  if (matchedMachine === null) {
    const activeCandidate = environments.get(environmentId);
    if (activeCandidate !== undefined) {
      matchedMachine = matchMachineForCandidate(
        machines,
        activeCandidate,
        fleet.sourceEnvironmentId,
        serverHostname,
      );
      if (matchedMachine !== null) {
        matchReason = "environment";
      }
    }
  }

  if (matchedMachine === null) {
    matchedMachine = pickFallbackMachine(machines);
    matchReason = "fallback";
  }

  const targetId = matchedMachine.id;
  const items = machines
    .map((machine, index) => ({
      index,
      item: toCornerItem(machine, machine.id === targetId),
    }))
    .sort((left, right) => {
      if (left.item.isTarget !== right.item.isTarget) return left.item.isTarget ? -1 : 1;
      const rankDiff = statusSortRank(left.item.status) - statusSortRank(right.item.status);
      if (rankDiff !== 0) return rankDiff;
      return left.index - right.index;
    })
    .map((entry) => entry.item);

  const target = items[0]!;
  const onlineCount = items.filter((item) => item.status !== "offline").length;

  return {
    target,
    matchReason,
    handoffState,
    machines: items,
    onlineCount,
    totalCount: items.length,
    warnings: overview.warnings,
    dashboardUrl,
  };
}
