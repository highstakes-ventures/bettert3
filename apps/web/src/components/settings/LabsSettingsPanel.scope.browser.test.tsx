import { RegistryProvider } from "@effect/atom-react";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import "../../index.css";
import { ensureClientSettingsHydrated, persistClientSettingsPatch } from "../../hooks/useSettings";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import type { EnvironmentPresentation } from "../../state/environments";
import type { Project } from "../../types";

const environmentId = EnvironmentId.make("labs-settings");
const config = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Desk",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "1.0.0",
    orchestrationProtocolVersion: 2,
    capabilities: {},
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "t3_session",
  },
  cwd: "/workspace/labs",
  keybindingsConfigPath: "/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/workspace/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: {},
});
const environments: EnvironmentPresentation[] = [
  {
    environmentId,
    label: "Desk",
    displayUrl: "http://localhost:12345",
    relayManaged: false,
    pinned: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Desk",
        httpBaseUrl: "http://localhost:12345",
        wsBaseUrl: "ws://localhost:12345/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: config,
  },
];
const projects: Project[] = [
  {
    id: ProjectId.make("labs-project"),
    environmentId,
    title: "Labs project",
    workspaceRoot: "/workspace/labs",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-11-14T00:00:00.000Z",
    updatedAt: "2026-11-14T00:00:00.000Z",
  },
];

const ownership = vi.hoisted(() => ({ mation: false }));
function currentEnvironments() {
  return environments.map((environment) => ({
    ...environment,
    serverConfig: {
      ...config,
      settings: { ...config.settings, workflowsEnabled: true },
      environment: {
        ...config.environment,
        capabilities: {
          ...config.environment.capabilities,
          scheduledTaskOwner: ownership.mation ? ("mation" as const) : ("t3" as const),
        },
      },
    },
  }));
}

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments: currentEnvironments(),
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => environmentId,
  useConnectedEnvironmentIds: () => [environmentId],
  usePrimaryEnvironment: () => currentEnvironments()[0]!,
  readEnvironment: () => currentEnvironments()[0]!,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => projects,
  useServerConfigs: () => new Map([[environmentId, currentEnvironments()[0]!.serverConfig]]),
}));
vi.mock(import("../../state/presentation"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      connectedEnvironmentIdsAtom: Atom.make(() => [environmentId]),
    },
    environmentPresentations: {
      ...actual.environmentPresentations,
      serverConfigsAtom: Atom.make(
        () => new Map([[environmentId, currentEnvironments()[0]!.serverConfig]]),
      ),
    },
  };
});

import { LabsSettingsPanel } from "./LabsSettingsPanel";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";

const [group] = buildSidebarProjectSnapshots({
  projects,
  settings: DEFAULT_CLIENT_SETTINGS,
  primaryEnvironmentId: environmentId,
  resolveEnvironmentLabel: () => "Desk",
});

it("shows Boring sidebar device preferences read-only while a project is selected", async () => {
  await ensureClientSettingsHydrated();
  await persistClientSettingsPatch(
    { boringSidebarEnabled: true, boringSidebarMultilineRows: false },
    async () => {},
  );
  await using screen = await render(
    <SettingsScopeProvider search={{ project: group!.projectKey }} onChange={() => {}}>
      <LabsSettingsPanel />
    </SettingsScopeProvider>,
    { router: "/settings/labs" },
  );

  for (const name of ["Boring sidebar (group by project)", "Two-line folder rows"]) {
    expect(screen.getByRole("switch", { name }).element().closest("[inert]")).not.toBeNull();
  }
});

function WorkflowAvailability() {
  const ids = useWorkflowEnvironmentIds();
  return <output aria-label="Workflow environments">{ids.join(",")}</output>;
}

it.each([false, true])(
  "offers the workflow editor and Labs switch only to the schedule owner, Mation=%s",
  async (mation) => {
    ownership.mation = mation;
    try {
      await using screen = await render(
        <RegistryProvider>
          <SettingsScopeProvider search={{ machine: environmentId }} onChange={() => {}}>
            <LabsSettingsPanel />
            <WorkflowAvailability />
          </SettingsScopeProvider>
        </RegistryProvider>,
        { router: "/settings/labs" },
      );
      if (mation) {
        await expect
          .element(screen.getByRole("switch", { name: "Workflows", exact: true }))
          .not.toBeInTheDocument();
        await expect
          .element(screen.getByRole("link", { name: "Open Mation", exact: true }))
          .toHaveAttribute("href", "/mation");
        await expect
          .element(screen.getByRole("status", { name: "Workflow environments" }))
          .toHaveTextContent("");
      } else {
        await expect
          .element(screen.getByRole("switch", { name: "Workflows", exact: true }))
          .toBeChecked();
        await expect
          .element(screen.getByRole("status", { name: "Workflow environments" }))
          .toHaveTextContent(environmentId);
      }
    } finally {
      ownership.mation = false;
    }
  },
);
