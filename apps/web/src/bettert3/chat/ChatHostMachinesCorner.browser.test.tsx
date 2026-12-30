import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryFleetSnapshot, type FactoryMachineSummary } from "@t3tools/contracts/factory";
import { type OrchestrationV2ThreadHandoff } from "@t3tools/contracts/orchestrationV2";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ChatCanvasContext } from "~/components/chat/ChatCanvasContext";
import {
  resolveChatCanvasLayout,
  type ChatCanvasPreview,
} from "~/components/chat/chatCanvasLayout";
import type { FactoryFleetState } from "~/state/factory";
import { render } from "../../../test/render";
import { ChatHostMachinesCornerView } from "./ChatHostMachinesCorner";
import type { HostEnvironmentCandidate } from "./ChatHostMachinesCorner.logic";

const localEnvId = EnvironmentId.make("env-local");
const leasewebEnvId = EnvironmentId.make("env-leaseweb");
const threadId = ThreadId.make("thread-1");

const environmentCandidates = new Map<EnvironmentId, HostEnvironmentCandidate>([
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
    leasewebEnvId,
    {
      environmentId: leasewebEnvId,
      label: "Leaseweb",
      displayUrl: "http://100.70.99.84:3773",
      isPrimary: false,
      os: "linux",
      arch: "x64",
    },
  ],
]);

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
      hostname: overrides.name.toLowerCase(),
      os: "linux",
      osLabel: "Ubuntu 24.04.5 LTS",
      arch: "x86_64",
      cores: 6,
      model: null,
      version: "0.3.0",
    },
    uptime: 1000,
    capabilities: ["linux"],
    maxLocalSlots: 4,
    admissionBlockedReason: null,
    chats: { running: 1, queued: 0, waiting: 0, serverRunning: true },
    cpu: { percent: 20, cores: 6 },
    ram: {
      total: 16_000_000_000,
      used: 4_000_000_000,
      percent: 25,
      headroom: 75,
      pressure: "Normal",
      swap: 0,
      swapTotal: 0,
    },
    disk: {
      total: 200_000_000_000,
      used: 40_000_000_000,
      free: 160_000_000_000,
      percent: 20,
    },
    activeRuns: [],
    ...overrides,
  };
}

function Harness({
  container = { width: 1200, height: 800 },
  preview = null,
  environmentId = localEnvId,
  handoff = null,
  fleet,
}: {
  readonly container?: { readonly width: number; readonly height: number };
  readonly preview?: ChatCanvasPreview | null;
  readonly environmentId?: EnvironmentId;
  readonly handoff?: OrchestrationV2ThreadHandoff | null;
  readonly fleet: FactoryFleetState | null;
}) {
  return (
    <ChatCanvasContext
      value={{
        container,
        lane: { padding: 48, minChatWidth: 640 },
        layout: resolveChatCanvasLayout({ container, preview }),
        previewKey: preview?.key ?? null,
        measureDetailsCard: () => {},
        detailsCardTopInset: 0,
        preferredDetailsCard: null,
        detailsCardPlacement: null,
      }}
    >
      <div className="relative h-screen w-screen">
        <ChatHostMachinesCornerView
          environmentId={environmentId}
          threadId={threadId}
          handoff={handoff}
          environmentCandidates={environmentCandidates}
          fleet={fleet}
        />
      </div>
    </ChatCanvasContext>
  );
}

it("shows the resolved host at rest with concentric rings and opens the full fleet popover", async () => {
  const macbook = makeMachine({
    id: "mac-1",
    name: "MacBook Pro",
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
    cpu: { percent: 38.4, cores: 14 },
    ram: {
      total: 48_000_000_000,
      used: 41_280_000_000,
      percent: 86.2,
      headroom: 14,
      pressure: "Warning",
      swap: 0,
      swapTotal: 0,
    },
    disk: {
      total: 1_000_000_000_000,
      used: 540_000_000_000,
      free: 460_000_000_000,
      percent: 54.0,
    },
    chats: { running: 5, queued: 0, waiting: 0, serverRunning: true },
    admissionBlockedReason: "RAM 86% > 85% limit",
  });

  const leaseweb = makeMachine({
    id: "leaseweb-1",
    name: "Leaseweb",
    role: "master+worker",
    isLocal: true,
    tailscaleIp: "100.70.99.84",
    draining: true,
    status: "draining",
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
    chats: { running: 1, queued: 0, waiting: 0, serverRunning: true },
  });

  const overview: FactoryFleetSnapshot = {
    generatedAt: 1797447941000,
    masterNodeId: "leaseweb-1",
    summary: {
      totalMachines: 2,
      onlineMachines: 2,
      totalActiveChats: 6,
      activeBuilderRuns: 0,
      builderCap: 2,
      readyQueueCount: 0,
      needsAttentionCount: 0,
    },
    pools: [],
    machines: [leaseweb, macbook],
    activeRuns: [],
    warnings: [],
  };

  const fleet: FactoryFleetState = {
    sourceEnvironmentId: localEnvId,
    response: {
      available: true,
      dashboardUrl: "http://factory.localhost:4380",
      serverHostname: "Mac.home",
      overview,
    },
  };

  await using screen = await render(<Harness fleet={fleet} />);

  const trigger = screen.getByRole("button", { name: /Host machine MacBook Pro/i });
  await expect.element(trigger).toBeVisible();
  await expect.element(trigger).toHaveTextContent("MacBook Pro86%·38%·54%");
  expect(trigger.element().getAttribute("data-tone")).toBe("warning");

  const svg = trigger.element().querySelector("svg[data-concentric-host-rings]");
  expect(svg).not.toBeNull();
  expect(svg?.querySelector("[data-host-ring='outer']")?.getAttribute("data-metric-id")).toBe(
    "ram",
  );
  expect(svg?.querySelector("[data-host-ring='middle']")?.getAttribute("data-metric-id")).toBe(
    "cpu",
  );
  expect(svg?.querySelector("[data-host-ring='inner']")?.getAttribute("data-metric-id")).toBe(
    "disk",
  );

  await userEvent.click(trigger);

  const dialog = page.getByLabelText("Host machines");
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByText("2/2 online", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("This chat", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("RAM 86% > 85% limit", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("5 active chats", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("1 active chat", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Draining", { exact: true })).toBeVisible();

  const sections = dialog.element().querySelectorAll("section[data-factory-machine-id]");
  expect(sections).toHaveLength(2);
  expect(sections[0]?.getAttribute("data-factory-machine-id")).toBe("mac-1");
  expect(sections[0]?.getAttribute("data-target-machine")).toBe("true");
  expect(sections[1]?.getAttribute("data-factory-machine-id")).toBe("leaseweb-1");

  const factoryLink = dialog.getByRole("link", { name: "Open Factory" });
  await expect.element(factoryLink).toBeVisible();
  expect(factoryLink.element().getAttribute("href")).toBe("http://factory.localhost:4380");
});

it("hides when left gutter is narrow, collides with a bottom-left preview, or Factory is offline", async () => {
  const macbook = makeMachine({
    id: "mac-1",
    name: "MacBook Pro",
    meta: {
      hostname: "Mac.home",
      os: "darwin",
      osLabel: "macOS 15.7.3",
      arch: "arm64",
      cores: 14,
      model: "Mac16,7",
      version: "0.3.0",
    },
  });

  const onlineFleet: FactoryFleetState = {
    sourceEnvironmentId: localEnvId,
    response: {
      available: true,
      dashboardUrl: "http://factory.localhost:4380",
      serverHostname: "Mac.home",
      overview: {
        generatedAt: 1797447941000,
        masterNodeId: "mac-1",
        summary: {
          totalMachines: 1,
          onlineMachines: 1,
          totalActiveChats: 1,
          activeBuilderRuns: 0,
          builderCap: 2,
          readyQueueCount: 0,
          needsAttentionCount: 0,
        },
        pools: [],
        machines: [macbook],
        activeRuns: [],
        warnings: [],
      },
    },
  };

  await using screen = await render(
    <Harness container={{ width: 1000, height: 800 }} fleet={onlineFleet} />,
  );
  await expect
    .element(screen.getByRole("button", { name: /Host machine/i }))
    .not.toBeInTheDocument();

  // Bottom-left preview mini-player collision hides the corner pill.
  await screen.rerender(
    <Harness
      container={{ width: 1200, height: 800 }}
      preview={{
        key: "preview-1",
        width: 240,
        position: { x: 12, y: 630 },
        source: { width: 1280, height: 800 },
      }}
      fleet={onlineFleet}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: /Host machine/i }))
    .not.toBeInTheDocument();

  // Offline / unavailable Factory returns null cleanly without throwing.
  const offlineFleet: FactoryFleetState = {
    sourceEnvironmentId: localEnvId,
    response: {
      available: false,
      dashboardUrl: "http://factory.localhost:4380",
      serverHostname: "Mac.home",
      overview: null,
    },
  };
  await screen.rerender(<Harness container={{ width: 1200, height: 800 }} fleet={offlineFleet} />);
  await expect
    .element(screen.getByRole("button", { name: /Host machine/i }))
    .not.toBeInTheDocument();
});
