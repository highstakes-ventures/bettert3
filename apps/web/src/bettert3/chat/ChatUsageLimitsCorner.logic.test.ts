import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { type ServerProvider } from "@t3tools/contracts/server";
import {
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshot,
} from "@t3tools/contracts/providerUsageLimits";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import {
  cornerUsageTone,
  resolveChatUsageLimitsCornerLayout,
  resolveChatUsageLimitsCornerModel,
  resolveConcentricRingWindows,
  selectActiveModelWindows,
  type RestingUsageWindow,
} from "./ChatUsageLimitsCorner.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const envId = EnvironmentId.make("env-local");
const antigravity = ProviderDriverKind.make("antigravity");
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const cursor = ProviderDriverKind.make("cursor");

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

function makeLimits(windows: readonly ServerProviderUsageWindow[]): ServerProviderUsageLimits {
  return { checkedAt, windows };
}

function makePresentations(
  providers: readonly ServerProvider[],
  usageLimitSources: readonly UsageLimitSourceSnapshot[] = [],
): LimitPresentations {
  return new Map([
    [
      envId,
      {
        entry: { target: { label: "Local" } },
        serverConfig: { providers, usageLimitSources },
      },
    ],
  ]);
}

describe("resolveChatUsageLimitsCornerLayout", () => {
  it("renders only when the right gutter is at least 160px and clears collisions", () => {
    expect(
      resolveChatUsageLimitsCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: null,
      }),
    ).toEqual({ maxWidth: 192, rightGutter: 216 });

    expect(
      resolveChatUsageLimitsCornerLayout({
        container: { width: 1080, height: 800 },
        chat: { left: 156, width: 768 },
        previewFrame: null,
      }),
    ).toBeNull();

    // Collides with a preview mini-player parked in the bottom-right corner.
    expect(
      resolveChatUsageLimitsCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: { x: 868, y: 468, width: 320, height: 320 },
      }),
    ).toBeNull();

    // Renders when the preview mini-player is dragged to the top-left away from bottom-right.
    expect(
      resolveChatUsageLimitsCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: { x: 12, y: 12, width: 320, height: 220 },
      }),
    ).toEqual({ maxWidth: 192, rightGutter: 216 });

    // Hides when a right-side overlay sheet is open or the inline details card reaches the corner.
    expect(
      resolveChatUsageLimitsCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: null,
        rightPanelOverlayOpen: true,
      }),
    ).toBeNull();

    expect(
      resolveChatUsageLimitsCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: null,
        detailsCardBottom: 740,
      }),
    ).toBeNull();

    expect(
      resolveChatUsageLimitsCornerLayout({
        container: { width: 1200, height: 800 },
        chat: { left: 216, width: 768 },
        previewFrame: null,
        detailsCardBottom: 500,
      }),
    ).toEqual({ maxWidth: 192, rightGutter: 216 });
  });
});

describe("cornerUsageTone", () => {
  it("uses error at <=10%, warning at <=20%, and null otherwise", () => {
    expect(cornerUsageTone(10)).toBe("error");
    expect(cornerUsageTone(0)).toBe("error");
    expect(cornerUsageTone(11)).toBe("warning");
    expect(cornerUsageTone(20)).toBe("warning");
    expect(cornerUsageTone(21)).toBeNull();
  });
});

describe("resolveConcentricRingWindows", () => {
  const win = (
    id: string,
    kind: RestingUsageWindow["kind"],
    label: string,
    remainingPercent: number,
    windowDurationMins?: number,
  ): RestingUsageWindow => ({
    key: `${kind}:${id}`,
    id,
    kind,
    label,
    remainingPercent,
    paceRemainingPercent: null,
    windowDurationMins,
    tone: cornerUsageTone(remainingPercent),
  });

  it("places daily/session on the outer ring and weekly on the inner ring regardless of input order", () => {
    const weekly = win("seven_day", "weekly", "Weekly", 62, 7 * 24 * 60);
    const daily = win("five_hour", "session", "Session", 75, 5 * 60);
    const rings = resolveConcentricRingWindows([weekly, daily]);
    expect(rings?.outer.id).toBe("five_hour");
    expect(rings?.inner?.id).toBe("seven_day");
  });

  it("picks the most constraining weekly window for the inner ring when multiple weekly windows apply", () => {
    const session = win("five_hour", "session", "Session", 80, 300);
    const weekly = win("seven_day", "weekly", "Weekly", 55, 7 * 24 * 60);
    const opusWeekly = win("seven_day_opus", "weekly", "Weekly · Opus", 15, 7 * 24 * 60);
    const rings = resolveConcentricRingWindows([session, weekly, opusWeekly]);
    expect(rings?.outer.id).toBe("five_hour");
    expect(rings?.inner?.id).toBe("seven_day_opus");
  });

  it("uses only the outer ring when there is a single active window", () => {
    const only = win("five_hour", "session", "Session", 75, 300);
    const rings = resolveConcentricRingWindows([only]);
    expect(rings?.outer.id).toBe("five_hour");
    expect(rings?.inner).toBeNull();
  });
});

describe("selectActiveModelWindows", () => {
  it("filters Antigravity gemini-* vs 3p-* windows including aliases", () => {
    const agProvider = makeProvider(antigravity, {
      instanceId: ProviderInstanceId.make("antigravity"),
      models: [
        {
          slug: "gemini-4-neon",
          name: "Gemini 4 Neon",
          aliases: ["antigravity-default"],
          isCustom: false,
          capabilities: null,
        },
      ],
    });
    const windows: ServerProviderUsageWindow[] = [
      { id: "gemini-5h", kind: "session", label: "Gemini · 5h", usedPercent: 25 },
      { id: "gemini-7d", kind: "weekly", label: "Gemini · Weekly", usedPercent: 40 },
      { id: "3p-5h", kind: "session", label: "Claude/GPT · 5h", usedPercent: 85 },
    ];
    expect(
      selectActiveModelWindows(antigravity, "antigravity-default", agProvider, windows).map(
        (window) => window.id,
      ),
    ).toEqual(["gemini-5h", "gemini-7d"]);
    expect(
      selectActiveModelWindows(antigravity, "claude-opus-5-5", agProvider, windows).map(
        (window) => window.id,
      ),
    ).toEqual(["3p-5h"]);
  });

  it("filters Claude model-scoped weekly windows while keeping shared windows", () => {
    const windows: ServerProviderUsageWindow[] = [
      { id: "five_hour", kind: "session", label: "Session", usedPercent: 18 },
      { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 52 },
      { id: "seven_day_opus", kind: "weekly", label: "Weekly · Opus", usedPercent: 84 },
      { id: "seven_day_sonnet", kind: "weekly", label: "Weekly · Sonnet", usedPercent: 12 },
    ];
    expect(
      selectActiveModelWindows(claude, "claude-opus-4-6[1m]", undefined, windows).map(
        (window) => window.id,
      ),
    ).toEqual(["five_hour", "seven_day", "seven_day_opus"]);
    expect(
      selectActiveModelWindows(claude, "claude-sonnet-4-6", undefined, windows).map(
        (window) => window.id,
      ),
    ).toEqual(["five_hour", "seven_day", "seven_day_sonnet"]);
  });

  it("filters Cursor auto vs api windows by active model", () => {
    const windows: ServerProviderUsageWindow[] = [
      { id: "autoPercentUsed", kind: "monthly", label: "Cursor Models", usedPercent: 30 },
      { id: "apiPercentUsed", kind: "monthly", label: "Other Models", usedPercent: 92 },
    ];
    expect(
      selectActiveModelWindows(cursor, "composer-2.5", undefined, windows).map((w) => w.id),
    ).toEqual(["autoPercentUsed"]);
    expect(
      selectActiveModelWindows(cursor, "claude-opus-4-6", undefined, windows).map((w) => w.id),
    ).toEqual(["apiPercentUsed"]);
  });
});

describe("resolveChatUsageLimitsCornerModel", () => {
  it("puts the active provider first, highlights active model windows, and picks lowest remaining % as primary", () => {
    const claudeId = ProviderInstanceId.make("claudeAgent");
    const agId = ProviderInstanceId.make("antigravity");
    const codexId = ProviderInstanceId.make("codex");

    const providers = [
      makeProvider(claude, {
        instanceId: claudeId,
        displayName: "Claude Code",
        usageLimits: makeLimits([
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 20,
            windowDurationMins: 300,
            resetsAt: "2026-10-30T14:30:00.000Z",
          },
          { id: "seven_day_opus", kind: "weekly", label: "Weekly · Opus", usedPercent: 85 },
          { id: "seven_day_sonnet", kind: "weekly", label: "Weekly · Sonnet", usedPercent: 10 },
        ]),
      }),
      makeProvider(antigravity, {
        instanceId: agId,
        displayName: "Antigravity",
        usageLimits: makeLimits([
          { id: "gemini-5h", kind: "session", label: "Gemini · 5h", usedPercent: 35 },
          { id: "3p-5h", kind: "session", label: "Claude/GPT · 5h", usedPercent: 95 },
        ]),
      }),
      makeProvider(codex, {
        instanceId: codexId,
        displayName: "Codex",
        usageLimits: makeLimits([
          { id: "primary", kind: "session", label: "Session", usedPercent: 40 },
        ]),
      }),
    ];

    const model = resolveChatUsageLimitsCornerModel({
      environmentId: envId,
      providerInstanceId: claudeId,
      model: "claude-opus-4-6",
      providers,
      sources: [],
      presentations: makePresentations(providers),
      now,
    });

    expect(model).not.toBeNull();
    expect(model!.restingWindows.map((w) => [w.id, w.remainingPercent, w.tone])).toEqual([
      ["five_hour", 80, null],
      ["seven_day_opus", 15, "warning"],
    ]);
    expect(model!.primaryWindow?.id).toBe("seven_day_opus");
    expect(model!.primaryWindow?.tone).toBe("warning");
    expect(model!.pools.map((pool) => pool.driver)).toEqual([claude, antigravity, codex]);
    expect(model!.pools[0]!.isActiveProvider).toBe(true);
    expect(
      model!.pools[0]!.windows.map((window) => [window.window.id, window.isActiveModel]),
    ).toEqual([
      ["five_hour", true],
      ["seven_day_opus", true],
      ["seven_day_sonnet", false],
    ]);
    expect(model!.pools[1]!.windows.every((window) => !window.isActiveModel)).toBe(true);
  });

  it("falls back to pooled CLIProxyAPI windows for the active driver and reports account counts and next refill", () => {
    const codexId = ProviderInstanceId.make("codex");
    const codexProvider = makeProvider(codex, {
      instanceId: codexId,
      displayName: "Codex",
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: { reason: "unsupported" },
      },
    });
    const hubSource: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("cliproxy-local"),
      kind: "cliproxy",
      label: "Local CLIProxyAPI",
      origin: "http://127.0.0.1:8317",
      checkedAt,
      accounts: [
        {
          id: "codex-a.json",
          driver: codex,
          email: "a@example.com",
          usageLimits: makeLimits([
            {
              id: "primary",
              kind: "session",
              label: "Session",
              usedPercent: 80,
              windowDurationMins: 300,
              resetsAt: "2026-10-30T13:00:00.000Z",
            },
          ]),
        },
        {
          id: "codex-b.json",
          driver: codex,
          email: "b@example.com",
          usageLimits: makeLimits([
            {
              id: "primary",
              kind: "session",
              label: "Session",
              usedPercent: 20,
              windowDurationMins: 300,
              resetsAt: "2026-10-30T15:00:00.000Z",
            },
          ]),
        },
      ],
    };

    const model = resolveChatUsageLimitsCornerModel({
      environmentId: envId,
      providerInstanceId: codexId,
      model: "gpt-5.4",
      providers: [codexProvider],
      sources: [hubSource],
      presentations: makePresentations([codexProvider], [hubSource]),
      now,
    });

    expect(model).not.toBeNull();
    expect(model!.restingWindows).toHaveLength(1);
    expect(model!.restingWindows[0]!.remainingPercent).toBe(50);
    expect(model!.pools[0]!.accountCount).toBe(2);
    expect(model!.pools[0]!.windows[0]!.accountCount).toBe(2);
    expect(model!.pools[0]!.windows[0]!.nextRefill).toMatchObject({
      at: Date.parse("2026-10-30T13:00:00.000Z"),
      restoresPercent: 40,
    });
    expect(model!.showProxyHubSetupLink).toBe(false);
  });

  it("flags showProxyHubSetupLink when active provider uses a proxy endpoint without a connected hub", () => {
    const claudeId = ProviderInstanceId.make("claudeAgent");
    const proxyProvider = makeProvider(claude, {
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
    });

    const disconnected = resolveChatUsageLimitsCornerModel({
      environmentId: envId,
      providerInstanceId: claudeId,
      model: "claude-opus-4-6",
      providers: [proxyProvider],
      sources: [],
      presentations: makePresentations([proxyProvider], []),
      now,
    });
    expect(disconnected?.showProxyHubSetupLink).toBe(true);

    const connectedHub: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("cliproxy-local"),
      kind: "cliproxy",
      label: "Local CLIProxyAPI",
      origin: "http://127.0.0.1:8317",
      checkedAt,
      accounts: [
        {
          id: "claude-a.json",
          driver: claude,
          usageLimits: makeLimits([
            { id: "five_hour", kind: "session", label: "Session", usedPercent: 30 },
          ]),
        },
      ],
    };
    const connected = resolveChatUsageLimitsCornerModel({
      environmentId: envId,
      providerInstanceId: claudeId,
      model: "claude-opus-4-6",
      providers: [proxyProvider],
      sources: [connectedHub],
      presentations: makePresentations([proxyProvider], [connectedHub]),
      now,
    });
    expect(connected?.showProxyHubSetupLink).toBe(false);
    expect(connected?.restingWindows[0]?.remainingPercent).toBe(70);
  });
});
