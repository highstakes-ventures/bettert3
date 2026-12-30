import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryActiveRun,
  type FactoryFleetSnapshot,
  type FactoryMachineSummary,
} from "@t3tools/contracts/factory";
import { type OrchestrationV2ThreadHandoff } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import type { FactoryFleetState } from "~/state/factory";
import {
  hostCpuTone,
  hostDiskTone,
  hostRamTone,
  resolveChatHostMachinesCornerLayout,
  resolveChatHostMachinesCornerModel,
  resolveFactoryMachineKind,
  resolveHostTelemetryRings,
  type HostEnvironmentCandidate,
} from "./ChatHostMachinesCorner.logic";

const localEnvId = EnvironmentId.make("env-local");
const remoteEnvId = EnvironmentId.make("env-leaseweb");
const threadId = ThreadId.make("thread-1");

function makeMachine(
  overrides: Partial<FactoryMachineSummary> & {
    readonly id: string;
    readonly name: string;
  },
): FactoryMachineSummary {
  return {
    role: "worker",
    isLocal: false,
    status: "online",
    draining: false,
    tailscaleIp: null,
    lastSeen: 1797447941,
    meta: {
      hostname: overrides.name.toLowerCase().replace(/\s+/g, "-"),
      os: "linux",
      osLabel: "Ubuntu 24.04.5 LTS",
      arch: "x86_64",
      cores: 6,
      model: null,
      version: "0.3.0",
    },
    uptime: 10_000,
    capabilities: ["linux"],
    maxLocalSlots: 4,
    resourceThresholds: {
      maxRamPercent: 85,
      maxCpuPercent: 90,
      pauseOnBattery: false,
    },
    admissionBlockedReason: null,
    chats: {
      running: 1,
      queued: 0,
      waiting: 0,
      serverRunning: true,
    },
    cpu: { percent: 24.2, cores: 6 },
    ram: {
      total: 16_000_000_000,
      used: 4_800_000_000,
      percent: 30.4,
      headroom: 70,
      pressure: "Normal",
      swap: 0,
      swapTotal: 0,
    },
    disk: {
      total: 200_000_000_000,
      used: 50_000_000_000,
      free: 150_000_000_000,
      percent: 25.0,
    },
    activeRuns: [],
    ...overrides,
  };
}

function makeFleet(
  machines: readonly FactoryMachineSummary[],
  options?: {
    readonly activeRuns?: readonly FactoryActiveRun[];
    readonly serverHostname?: string;
    readonly sourceEnvironmentId?: EnvironmentId;
    readonly available?: boolean;
    readonly warnings?: readonly string[];
  },
): FactoryFleetState {
  const overview: FactoryFleetSnapshot | null =
    options?.available === false
      ? null
      : {
          generatedAt: 1797447941000,
          masterNodeId: machines[0]?.id ?? "master",
          summary: {
            totalMachines: machines.length,
            onlineMachines: machines.filter((m) => m.status !== "offline").length,
            totalActiveChats: machines.reduce((sum, m) => sum + (m.chats?.running ?? 0), 0),
            activeBuilderRuns: 0,
            builderCap: 2,
            readyQueueCount: 0,
            needsAttentionCount: 0,
          },
          pools: [],
          machines: [...machines],
          activeRuns: [...(options?.activeRuns ?? [])],
          warnings: [...(options?.warnings ?? [])],
        };

  return {
    sourceEnvironmentId: options?.sourceEnvironmentId ?? localEnvId,
    response: {
      available: options?.available ?? true,
      dashboardUrl: "http://factory.localhost:4380",
      serverHostname: options?.serverHostname ?? "Mac.home",
      overview,
    },
  };
}

const leasewebMachine = makeMachine({
  id: "leaseweb-1",
  name: "Leaseweb",
  role: "master+worker",
  isLocal: true,
  tailscaleIp: "100.70.99.84",
  meta: {
    hostname: "VM-f4d9e4b2",
    os: "linux",
    osLabel: "Ubuntu 24.04.5 LTS",
    arch: "x86_64",
    cores: 6,
    model: null,
    version: "0.3.0",
  },
  cpu: { percent: 15.3, cores: 6 },
  ram: {
    total: 16_000_000_000,
    used: 2_900_000_000,
    percent: 18.3,
    headroom: 82,
    pressure: "Normal",
    swap: 0,
    swapTotal: 0,
  },
  disk: {
    total: 211_000_000_000,
    used: 45_500_000_000,
    free: 157_000_000_000,
    percent: 21.6,
  },
});

const macbookMachine = makeMachine({
  id: "mac-1",
  name: "MacBook Pro",
  role: "worker",
  isLocal: false,
  tailscaleIp: "100.84.150.123",
  meta: {
    hostname: "Mac.home",
    os: "darwin",
    osLabel: "macOS 15.7.3",
    arch: "arm64",
    cores: 14,
    model: "Mac16,7",
    version: "0.3.0",
  },
  cpu: { percent: 42.6, cores: 14 },
  ram: {
    total: 48_000_000_000,
    used: 31_200_000_000,
    percent: 65.1,
    headroom: 35,
    pressure: "Normal",
    swap: 0,
    swapTotal: 0,
  },
  disk: {
    total: 1_000_000_000_000,
    used: 540_000_000_000,
    free: 460_000_000_000,
    percent: 54.0,
  },
});

const environments = new Map<EnvironmentId, HostEnvironmentCandidate>([
  [
    localEnvId,
    {
      environmentId: localEnvId,
      label: "Local",
      displayUrl: "http://127.0.0.1:3773",
      isPrimary: true,
      os: "darwin",
      arch: "arm64",
    },
  ],
  [
    remoteEnvId,
    {
      environmentId: remoteEnvId,
      label: "Leaseweb",
      displayUrl: "http://100.70.99.84:3773",
      isPrimary: false,
      os: "linux",
      arch: "x64",
    },
  ],
]);

describe("resolveChatHostMachinesCornerLayout", () => {
  it("renders only when the left gutter is at least 160px and clears preview mini-player collisions", () => {
    expect(
      resolveChatHostMachinesCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: null,
      }),
    ).toEqual({ maxWidth: 192, leftGutter: 216 });

    expect(
      resolveChatHostMachinesCornerLayout({
        container: { width: 1080, height: 800 },
        chat: { left: 156, width: 768 },
        previewFrame: null,
      }),
    ).toBeNull();

    // Collides with a preview mini-player dragged to the bottom-left corner.
    expect(
      resolveChatHostMachinesCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: { x: 12, y: 468, width: 320, height: 320 },
      }),
    ).toBeNull();

    // Renders when the preview mini-player stays in the bottom-right corner.
    expect(
      resolveChatHostMachinesCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: { x: 868, y: 468, width: 320, height: 320 },
      }),
    ).toEqual({ maxWidth: 192, leftGutter: 216 });
  });
});

describe("host resource tones and rings", () => {
  it("maps RAM, CPU, and disk thresholds to warning/error tones", () => {
    expect(hostRamTone(79, "Normal")).toBeNull();
    expect(hostRamTone(80, "Normal")).toBe("warning");
    expect(hostRamTone(90, "Normal")).toBe("error");
    expect(hostRamTone(60, "Warning")).toBe("warning");
    expect(hostRamTone(60, "Critical")).toBe("error");

    expect(hostCpuTone(79)).toBeNull();
    expect(hostCpuTone(80)).toBe("warning");
    expect(hostCpuTone(92)).toBe("error");

    expect(hostDiskTone(84)).toBeNull();
    expect(hostDiskTone(85)).toBe("warning");
    expect(hostDiskTone(92)).toBe("error");
  });

  it("places RAM on the outer ring and CPU on the inner ring, and omits rings when offline", () => {
    expect(
      resolveHostTelemetryRings({
        status: "online",
        ramPercent: 65,
        ramTone: null,
        cpuPercent: 43,
        cpuTone: null,
        diskPercent: 54,
        diskTone: null,
      }),
    ).toEqual({
      outer: { id: "ram", percent: 65, tone: null },
      middle: { id: "cpu", percent: 43, tone: null },
      inner: { id: "disk", percent: 54, tone: null },
    });

    expect(
      resolveHostTelemetryRings({
        status: "online",
        ramPercent: 65,
        ramTone: null,
        cpuPercent: 43,
        cpuTone: null,
      }),
    ).toEqual({
      outer: { id: "ram", percent: 65, tone: null },
      middle: { id: "cpu", percent: 43, tone: null },
      inner: null,
    });

    expect(
      resolveHostTelemetryRings({
        status: "offline",
        ramPercent: 65,
        ramTone: null,
        cpuPercent: 43,
        cpuTone: null,
        diskPercent: 54,
        diskTone: null,
      }),
    ).toBeNull();
  });

  it("infers machine icon kinds from host metadata", () => {
    expect(resolveFactoryMachineKind(macbookMachine)).toBe("laptop");
    expect(resolveFactoryMachineKind(leasewebMachine)).toBe("server");
  });
});

describe("resolveChatHostMachinesCornerModel", () => {
  it("matches the local T3 server by serverHostname even when Factory master is remote (isLocal=true)", () => {
    const model = resolveChatHostMachinesCornerModel({
      environmentId: localEnvId,
      threadId,
      environments,
      fleet: makeFleet([leasewebMachine, macbookMachine], {
        sourceEnvironmentId: localEnvId,
        serverHostname: "Mac.home",
      }),
    });

    expect(model).not.toBeNull();
    expect(model?.target.id).toBe("mac-1");
    expect(model?.target.name).toBe("MacBook Pro");
    expect(model?.matchReason).toBe("environment");
    expect(model?.machines.map((m) => m.id)).toEqual(["mac-1", "leaseweb-1"]);
    expect(model?.machines[0]?.isTarget).toBe(true);
    expect(model?.machines[1]?.isTarget).toBe(false);
  });

  it("matches remote environments by Tailscale IP and places the target first", () => {
    const model = resolveChatHostMachinesCornerModel({
      environmentId: remoteEnvId,
      threadId,
      environments,
      fleet: makeFleet([macbookMachine, leasewebMachine]),
    });

    expect(model?.target.id).toBe("leaseweb-1");
    expect(model?.target.ramPercent).toBe(18);
    expect(model?.target.cpuPercent).toBe(15);
    expect(model?.target.diskPercent).toBe(22);
    expect(model?.machines.map((m) => m.id)).toEqual(["leaseweb-1", "mac-1"]);
  });

  it("prioritizes an exact active run match by threadId", () => {
    const activeRun: FactoryActiveRun = {
      id: "run-1",
      ticketId: null,
      pool: "interactive",
      machineId: "leaseweb-1",
      machineName: "Leaseweb",
      threadId,
      threadUrl: null,
      title: "Active chat",
      model: "gemini-4-neon",
      provider: "antigravity",
      status: "running",
      startedAt: "2026-12-16T18:00:00.000Z",
      updatedAt: "2026-12-16T18:05:00.000Z",
      branch: null,
    };

    const model = resolveChatHostMachinesCornerModel({
      environmentId: localEnvId,
      threadId,
      environments,
      fleet: makeFleet([macbookMachine, leasewebMachine], { activeRuns: [activeRun] }),
    });

    expect(model?.target.id).toBe("leaseweb-1");
    expect(model?.matchReason).toBe("active-run");
  });

  it("prioritizes a pending handoff target machine over the current environment", () => {
    const handoff: OrchestrationV2ThreadHandoff = {
      state: "pending",
      handoffId: "handoff-1",
      environmentId: remoteEnvId,
      label: "Leaseweb",
    };

    const model = resolveChatHostMachinesCornerModel({
      environmentId: localEnvId,
      threadId,
      handoff,
      environments,
      fleet: makeFleet([macbookMachine, leasewebMachine]),
    });

    expect(model?.target.id).toBe("leaseweb-1");
    expect(model?.matchReason).toBe("handoff");
    expect(model?.handoffState).toBe("pending");
  });

  it("returns null gracefully when Factory is unavailable or has no machines", () => {
    expect(
      resolveChatHostMachinesCornerModel({
        environmentId: localEnvId,
        threadId,
        environments,
        fleet: null,
      }),
    ).toBeNull();

    expect(
      resolveChatHostMachinesCornerModel({
        environmentId: localEnvId,
        threadId,
        environments,
        fleet: makeFleet([], { available: false }),
      }),
    ).toBeNull();

    expect(
      resolveChatHostMachinesCornerModel({
        environmentId: localEnvId,
        threadId,
        environments,
        fleet: makeFleet([]),
      }),
    ).toBeNull();
  });
});
