import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ServerProvider } from "@t3tools/contracts/server";
import { type UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  presentationsAtom: null as unknown,
}));

vi.mock(import("~/state/presentation"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      get presentationsWithProvidersAtom() {
        return state.presentationsAtom as typeof actual.environmentPresentations.presentationsWithProvidersAtom;
      },
    },
  };
});

import { ChatCanvasContext } from "~/components/chat/ChatCanvasContext";
import {
  resolveChatCanvasLayout,
  type ChatCanvasPreview,
} from "~/components/chat/chatCanvasLayout";
import { useRightPanelStore } from "~/rightPanelStore";
import { render } from "../../../test/render";
import { ChatUsageLimitsCorner } from "./ChatUsageLimitsCorner";

const checkedAt = "2026-10-30T11:59:00.000Z";
const envId = EnvironmentId.make("env-local");
const threadRef: ScopedThreadRef = {
  environmentId: envId,
  threadId: ThreadId.make("thread-1"),
};
const antigravity = ProviderDriverKind.make("antigravity");
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");

function setup(presentations: LimitPresentations) {
  state.presentationsAtom = Atom.make(presentations);
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
}

function makeProvider(
  driver: ProviderDriverKind,
  overrides: Partial<ServerProvider> & { readonly instanceId: ProviderInstanceId },
): ServerProvider {
  return {
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function Harness({
  container = { width: 1200, height: 800 },
  preview = null,
  providerInstanceId,
  model,
  providers,
  sources = [],
}: {
  readonly container?: { readonly width: number; readonly height: number };
  readonly preview?: ChatCanvasPreview | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources?: readonly UsageLimitSourceSnapshot[];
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
        <ChatUsageLimitsCorner
          environmentId={envId}
          threadRef={threadRef}
          providerInstanceId={providerInstanceId}
          model={model}
          providers={providers}
          sources={sources}
        />
      </div>
    </ChatCanvasContext>
  );
}

it("shows active model limits at rest, all providers on hover, and navigates to /usage on click", async () => {
  const agId = ProviderInstanceId.make("antigravity");
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const providers = [
    makeProvider(antigravity, {
      instanceId: agId,
      displayName: "Antigravity",
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5h",
            usedPercent: 25,
            windowDurationMins: 300,
          },
          {
            id: "gemini-7d",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 40,
            windowDurationMins: 7 * 24 * 60,
          },
          { id: "3p-5h", kind: "session", label: "Claude/GPT · 5h", usedPercent: 92 },
        ],
      },
    }),
    makeProvider(claude, {
      instanceId: claudeId,
      displayName: "Claude Code",
      usageLimits: {
        checkedAt,
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 40 }],
      },
    }),
  ];
  const hubSource: UsageLimitSourceSnapshot = {
    id: UsageLimitSourceId.make("cliproxy-local"),
    kind: "cliproxy",
    label: "Local CLIProxyAPI",
    origin: "http://127.0.0.1:8317",
    checkedAt,
    accounts: [
      {
        id: "codex-1.json",
        driver: codex,
        email: "a@example.com",
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "Session",
              usedPercent: 80,
              windowDurationMins: 300,
              resetsAt: "2099-10-30T13:00:00.000Z",
            },
          ],
        },
      },
      {
        id: "codex-2.json",
        driver: codex,
        email: "b@example.com",
        usageLimits: {
          checkedAt,
          windows: [
            {
              id: "primary",
              kind: "session",
              label: "Session",
              usedPercent: 20,
              windowDurationMins: 300,
              resetsAt: "2099-10-30T15:00:00.000Z",
            },
          ],
        },
      },
    ],
  };

  setup(
    new Map([
      [
        envId,
        {
          entry: { target: { label: "Local" } },
          serverConfig: { providers, usageLimitSources: [hubSource] },
        },
      ],
    ]),
  );

  await using screen = await render(
    <Harness
      providerInstanceId={agId}
      model="gemini-4-neon"
      providers={providers}
      sources={[hubSource]}
    />,
    { router: "/threads/1" },
  );

  const trigger = screen.getByRole("link", { name: /Antigravity usage limits/ });
  await expect.element(trigger).toBeVisible();
  await expect.element(trigger).toHaveTextContent("75%·60%");
  const svg = trigger.element().querySelector("svg[data-concentric-usage-rings]");
  expect(svg).not.toBeNull();
  expect(svg?.querySelector("[data-usage-ring='outer']")?.getAttribute("data-window-id")).toBe(
    "gemini-5h",
  );
  expect(svg?.querySelector("[data-usage-ring='inner']")?.getAttribute("data-window-id")).toBe(
    "gemini-7d",
  );

  await userEvent.hover(trigger);

  const dialog = page.getByLabelText("All usage limits");
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByText("Antigravity", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Claude/GPT · 5h", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Claude", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Codex", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("2 accounts", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText(/\+40% in /)).toBeVisible();
  await expect.element(dialog.getByText(/Local CLIProxyAPI/)).toBeVisible();

  const sections = dialog.element().querySelectorAll("section[data-provider-driver]");
  expect(sections[0]?.getAttribute("data-provider-driver")).toBe("antigravity");
  const activeRows = dialog.element().querySelectorAll("[data-active-model-window='true']");
  expect(activeRows).toHaveLength(2);
  expect(activeRows[0]?.textContent).toContain("Gemini · 5h");
  expect(activeRows[1]?.textContent).toContain("Gemini · Weekly");

  await userEvent.click(trigger);
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe("/usage");
  });
});

it("hides when the right gutter is narrower than 160px or collides with a preview mini-player", async () => {
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const providers = [
    makeProvider(claude, {
      instanceId: claudeId,
      displayName: "Claude Code",
      usageLimits: {
        checkedAt,
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 92 }],
      },
    }),
  ];
  setup(
    new Map([
      [
        envId,
        {
          entry: { target: { label: "Local" } },
          serverConfig: { providers, usageLimitSources: [] },
        },
      ],
    ]),
  );

  await using screen = await render(
    <Harness
      container={{ width: 1000, height: 800 }}
      providerInstanceId={claudeId}
      model="claude-opus-4-6"
      providers={providers}
    />,
  );
  await expect.element(screen.getByRole("link", { name: /usage limits/i })).not.toBeInTheDocument();

  await screen.rerender(
    <Harness
      container={{ width: 1200, height: 800 }}
      preview={{
        key: "preview-1",
        width: 320,
        position: null,
        source: { width: 1280, height: 800 },
      }}
      providerInstanceId={claudeId}
      model="claude-opus-4-6"
      providers={providers}
    />,
  );
  await expect.element(screen.getByRole("link", { name: /usage limits/i })).not.toBeInTheDocument();
});

it("offers a /settings/providers link on hover when the active provider uses a proxy without a connected hub", async () => {
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const providers = [
    makeProvider(claude, {
      instanceId: claudeId,
      displayName: "Claude Proxy",
      auth: {
        status: "authenticated",
        type: "customEndpoint",
        endpoint: "http://127.0.0.1:8317",
      },
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: { reason: "unsupported" },
      },
    }),
  ];
  setup(
    new Map([
      [
        envId,
        {
          entry: { target: { label: "Local" } },
          serverConfig: { providers, usageLimitSources: [] },
        },
      ],
    ]),
  );

  await using screen = await render(
    <Harness providerInstanceId={claudeId} model="claude-opus-4-6" providers={providers} />,
    { router: "/threads/1" },
  );

  const trigger = screen.getByRole("link", { name: /Usage limits/ });
  await expect.element(trigger).toBeVisible();
  await userEvent.hover(trigger);

  const connectLink = page.getByRole("link", { name: "Connect hub" });
  await expect.element(connectLink).toBeVisible();
  expect(connectLink.element().getAttribute("href")).toBe("/settings/providers");
});
