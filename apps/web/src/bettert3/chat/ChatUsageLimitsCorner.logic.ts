import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  instanceHubs,
  paceRemainingPercent,
  remainingPercent,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import { collectLimitNotices, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { mSource } from "gt-react";

import {
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "~/components/chat/ThreadDetailsUsage.logic";
import type { PreviewMiniPlayerFrame } from "~/components/preview/previewMiniPlayerLayout";
import type { MessageResolver } from "~/i18n/messages";

const CHAT_USAGE_LIMITS_MIN_RIGHT_GUTTER = 160;
const CHAT_USAGE_LIMITS_CORNER_GAP = 12;
const CHAT_USAGE_LIMITS_BOTTOM_INSET = 16;
const CHAT_USAGE_LIMITS_MAX_WIDTH = 248;
const CHAT_USAGE_LIMITS_RESERVED_HEIGHT = 56;

export type CornerUsageTone = "error" | "warning" | null;

export interface ChatUsageLimitsCornerLayoutInput {
  readonly container: { readonly width: number; readonly height: number };
  readonly chat: { readonly left: number; readonly width: number };
  readonly previewFrame: PreviewMiniPlayerFrame | null;
  readonly rightPanelOverlayOpen?: boolean;
  readonly detailsCardBottom?: number | null;
}

export interface ChatUsageLimitsCornerLayout {
  readonly maxWidth: number;
  readonly rightGutter: number;
}

export function resolveChatUsageLimitsCornerLayout(
  input: ChatUsageLimitsCornerLayoutInput,
): ChatUsageLimitsCornerLayout | null {
  if (input.rightPanelOverlayOpen) return null;
  const { container, chat, previewFrame, detailsCardBottom } = input;
  if (container.width <= 0 || container.height <= 0) return null;
  const rightGutter = container.width - (chat.left + chat.width);
  if (rightGutter < CHAT_USAGE_LIMITS_MIN_RIGHT_GUTTER) return null;

  const maxWidth = Math.min(
    CHAT_USAGE_LIMITS_MAX_WIDTH,
    Math.floor(rightGutter - CHAT_USAGE_LIMITS_CORNER_GAP * 2),
  );
  if (maxWidth <= 0) return null;

  const right = container.width - CHAT_USAGE_LIMITS_CORNER_GAP;
  const left = right - maxWidth;
  const bottom = container.height - CHAT_USAGE_LIMITS_BOTTOM_INSET;
  const top = bottom - CHAT_USAGE_LIMITS_RESERVED_HEIGHT;
  if (top < CHAT_USAGE_LIMITS_CORNER_GAP) return null;

  if (
    detailsCardBottom !== null &&
    detailsCardBottom !== undefined &&
    detailsCardBottom > top - CHAT_USAGE_LIMITS_CORNER_GAP
  ) {
    return null;
  }

  if (
    previewFrame !== null &&
    previewFrame.x < right + CHAT_USAGE_LIMITS_CORNER_GAP &&
    previewFrame.x + previewFrame.width > left - CHAT_USAGE_LIMITS_CORNER_GAP &&
    previewFrame.y < bottom + CHAT_USAGE_LIMITS_CORNER_GAP &&
    previewFrame.y + previewFrame.height > top - CHAT_USAGE_LIMITS_CORNER_GAP
  ) {
    return null;
  }

  return { maxWidth, rightGutter };
}

export function cornerUsageTone(leftPercent: number): CornerUsageTone {
  if (leftPercent <= 10) return "error";
  if (leftPercent <= 20) return "warning";
  return null;
}

export interface MatchableUsageWindow {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly modelIds?: ReadonlyArray<string> | undefined;
  readonly providerIds?: ReadonlyArray<string> | undefined;
}

const CLAUDE_SCOPED_PREFIX = "seven_day_";
const scopeToken = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "_");

function resolveNormalizedModel(
  model: string | null,
  provider: ServerProvider | undefined,
): string | null {
  if (model === null) return null;
  const stripped = model.replace(/\[1m\]$/i, "").trim();
  if (!stripped) return null;
  return provider?.models.find((entry) => entry.aliases?.includes(stripped))?.slug ?? stripped;
}

function antigravityWindowPool(
  window: Pick<MatchableUsageWindow, "id" | "label">,
): "gemini" | "3p" | null {
  const idMatch = window.id.match(/^(gemini|3p)-/i)?.[1]?.toLowerCase();
  if (idMatch === "gemini" || idMatch === "3p") return idMatch;
  const lowerLabel = window.label.toLowerCase();
  if (lowerLabel.startsWith("gemini")) return "gemini";
  if (lowerLabel.includes("claude") || lowerLabel.includes("gpt")) return "3p";
  return null;
}

function matchesActiveModelWindow(
  driver: ProviderDriverKind,
  model: string | null,
  provider: ServerProvider | undefined,
  window: MatchableUsageWindow,
  siblings: readonly MatchableUsageWindow[],
): boolean {
  const normalized = resolveNormalizedModel(model, provider);
  if (model !== null && window.modelIds !== undefined) {
    if (
      !window.modelIds.includes(model) &&
      (normalized === null || !window.modelIds.includes(normalized))
    ) {
      return false;
    }
  }
  if (model !== null && window.providerIds !== undefined) {
    const providerPrefix = model.split("/")[0] ?? "";
    if (!window.providerIds.includes(providerPrefix)) return false;
  }

  switch (driver) {
    case "antigravity": {
      if (normalized === null) return true;
      const family = normalized.match(/^(gemini|claude|gpt)-/i)?.[1]?.toLowerCase();
      const pool = antigravityWindowPool(window);
      if (family === undefined || pool === null) return true;
      return (pool === "gemini") === (family === "gemini");
    }
    case "claudeAgent": {
      if (!window.id.startsWith(CLAUDE_SCOPED_PREFIX)) return true;
      const suffix = window.id.slice(CLAUDE_SCOPED_PREFIX.length);
      return normalized !== null && scopeToken(normalized).includes(suffix);
    }
    case "cursor": {
      if (normalized === null) return true;
      const isAuto = /^(auto|default|grok|composer)/i.test(normalized);
      if (window.id === "autoPercentUsed") return isAuto;
      if (window.id === "apiPercentUsed") return !isAuto;
      return true;
    }
    case "opencode": {
      if (!window.id.startsWith("go_")) return true;
      return normalized !== null && normalized.startsWith("opencode-go/");
    }
    case "codex": {
      if (window.id !== "individual") return true;
      const hasPlanWindows = siblings.some(
        (candidate) =>
          candidate.id === "primary" ||
          candidate.id === "secondary" ||
          candidate.kind === "session" ||
          candidate.kind === "weekly",
      );
      return !hasPlanWindows;
    }
    default:
      return true;
  }
}

function poolWindowAsMatchable(window: LimitPoolWindow): MatchableUsageWindow {
  const allHaveModelIds =
    window.members.length > 0 && window.members.every((m) => m.window.modelIds !== undefined);
  const allHaveProviderIds =
    window.members.length > 0 && window.members.every((m) => m.window.providerIds !== undefined);
  return {
    id: window.id,
    kind: window.kind,
    label: window.label,
    ...(allHaveModelIds
      ? { modelIds: [...new Set(window.members.flatMap((m) => m.window.modelIds ?? []))] }
      : {}),
    ...(allHaveProviderIds
      ? { providerIds: [...new Set(window.members.flatMap((m) => m.window.providerIds ?? []))] }
      : {}),
  };
}

export function selectActiveModelWindows<T extends MatchableUsageWindow>(
  driver: ProviderDriverKind,
  model: string | null,
  provider: ServerProvider | undefined,
  windows: readonly T[],
): readonly T[] {
  if (windows.length === 0) return [];
  const matched = windows.filter((window) =>
    matchesActiveModelWindow(driver, model, provider, window, windows),
  );
  return matched.length > 0 ? matched : windows;
}

export interface RestingUsageWindow {
  readonly key: string;
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly remainingPercent: number;
  readonly paceRemainingPercent: number | null;
  readonly windowDurationMins?: number | undefined;
  readonly tone: CornerUsageTone;
}

export interface ConcentricRingWindows {
  /** Shorter-term window (e.g. daily / 5h session), or the sole active window. */
  readonly outer: RestingUsageWindow;
  /** Longer-term window (e.g. weekly / monthly), rendered inside the outer ring. */
  readonly inner: RestingUsageWindow | null;
}

export interface HoverPoolWindowSummary {
  readonly key: string;
  readonly window: LimitPoolWindow;
  readonly remainingPercent: number;
  readonly paceRemainingPercent: number | null;
  readonly tone: CornerUsageTone;
  readonly isActiveModel: boolean;
  readonly accountCount: number;
  readonly nextRefill: ReturnType<typeof nextPoolReset>;
  readonly sources: ReturnType<typeof poolSources>;
}

export interface HoverProviderPoolSummary {
  readonly driver: ProviderDriverKind;
  readonly pool: LimitPool;
  readonly isActiveProvider: boolean;
  readonly accountCount: number;
  readonly windows: readonly HoverPoolWindowSummary[];
}

export interface ChatUsageLimitsCornerModel {
  readonly activeDriver: ProviderDriverKind | null;
  readonly activeDisplayName: string | null;
  readonly activeAccentColor: string | undefined;
  readonly restingWindows: readonly RestingUsageWindow[];
  readonly primaryWindow: RestingUsageWindow | null;
  readonly rings: ConcentricRingWindows | null;
  readonly pools: readonly HoverProviderPoolSummary[];
  readonly httpQuotaSources: ReturnType<typeof collectHttpQuotaSources>;
  readonly notices: readonly string[];
  readonly showProxyHubSetupLink: boolean;
}

function isProxyWithoutConnectedHub(
  provider: ServerProvider | undefined,
  sources: UsageLimitSourceSnapshots,
): boolean {
  if (!provider) return false;
  const routesViaProxy =
    provider.auth.endpoint !== undefined || provider.auth.type === "customEndpoint";
  if (!routesViaProxy) return false;
  return instanceHubs(provider, sources).length === 0;
}

function resolveEffectivePresentations(input: {
  readonly environmentId: EnvironmentId;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly presentations: LimitPresentations;
}): LimitPresentations {
  if (input.presentations.size > 0) return input.presentations;
  if (input.providers.length === 0 && input.sources.length === 0) return input.presentations;
  return new Map([
    [
      input.environmentId,
      {
        entry: { target: { label: "" } },
        serverConfig: {
          providers: input.providers,
          usageLimitSources: input.sources,
        },
      },
    ],
  ]);
}

function toRestingWindowFromRaw(
  key: string,
  window: ServerProviderUsageWindow,
  now: number,
): RestingUsageWindow {
  const left = remainingPercent(window);
  return {
    key,
    id: window.id,
    kind: window.kind,
    label: window.label,
    remainingPercent: left,
    paceRemainingPercent: paceRemainingPercent(window, now),
    ...(window.windowDurationMins !== undefined
      ? { windowDurationMins: window.windowDurationMins }
      : {}),
    tone: cornerUsageTone(left),
  };
}

function toRestingWindowFromPool(window: LimitPoolWindow): RestingUsageWindow {
  const left = window.remainingPercent;
  const durationMins = window.members.find(
    (member) => member.window.windowDurationMins !== undefined,
  )?.window.windowDurationMins;
  return {
    key: `${window.kind}:${window.id}`,
    id: window.id,
    kind: window.kind,
    label: window.label,
    remainingPercent: left,
    paceRemainingPercent: window.paceRemainingPercent,
    ...(durationMins !== undefined ? { windowDurationMins: durationMins } : {}),
    tone: cornerUsageTone(left),
  };
}

const DAILY_DURATION_MAX_MINS = 24 * 60;

function windowTimeframeBucket(window: RestingUsageWindow): "short" | "long" {
  if (window.kind === "session") return "short";
  if (window.kind === "weekly" || window.kind === "monthly") return "long";
  if (window.windowDurationMins !== undefined) {
    return window.windowDurationMins <= DAILY_DURATION_MAX_MINS ? "short" : "long";
  }
  if (/\b(7d|week|weekly|month|monthly)\b/i.test(window.label)) return "long";
  return "short";
}

function pickLowestRemaining(windows: readonly RestingUsageWindow[]): RestingUsageWindow {
  let lowest = windows[0]!;
  for (const window of windows) {
    if (window.remainingPercent < lowest.remainingPercent) {
      lowest = window;
    }
  }
  return lowest;
}

/**
 * Maps active-model windows onto one concentric ring graphic:
 * daily/session sits on the outer ring and weekly/monthly sits on the inner ring.
 */
export function resolveConcentricRingWindows(
  windows: readonly RestingUsageWindow[],
): ConcentricRingWindows | null {
  if (windows.length === 0) return null;
  if (windows.length === 1) return { outer: windows[0]!, inner: null };

  const shortWindows = windows.filter((window) => windowTimeframeBucket(window) === "short");
  const longWindows = windows.filter((window) => windowTimeframeBucket(window) === "long");

  if (shortWindows.length > 0 && longWindows.length > 0) {
    return {
      outer: pickLowestRemaining(shortWindows),
      inner: pickLowestRemaining(longWindows),
    };
  }

  const ordered = [...windows].sort(
    (left, right) =>
      (left.windowDurationMins ?? Number.POSITIVE_INFINITY) -
      (right.windowDurationMins ?? Number.POSITIVE_INFINITY),
  );
  return { outer: ordered[0]!, inner: ordered[1] ?? null };
}

function pickPrimaryRestingWindow(
  windows: readonly RestingUsageWindow[],
): RestingUsageWindow | null {
  let primary: RestingUsageWindow | null = null;
  for (const window of windows) {
    if (primary === null || window.remainingPercent < primary.remainingPercent) {
      primary = window;
    }
  }
  return primary;
}

export function resolveChatUsageLimitsCornerModel(input: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly presentations: LimitPresentations;
  readonly now: number;
  readonly resolveMessage?: MessageResolver;
}): ChatUsageLimitsCornerModel | null {
  const {
    environmentId,
    providerInstanceId,
    model,
    providers,
    sources,
    presentations,
    now,
    resolveMessage = mSource,
  } = input;

  const activeProvider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const effectivePresentations = resolveEffectivePresentations({
    environmentId,
    providers,
    sources,
    presentations,
  });

  const allAccounts = collectLimitAccounts(effectivePresentations);
  const rawPools = collectLimitPools(allAccounts, now);
  const httpQuotaSources = collectHttpQuotaSources(effectivePresentations);
  const notices = collectLimitNotices(effectivePresentations, resolveMessage);

  const showProxyHubSetupLink = isProxyWithoutConnectedHub(activeProvider, sources);

  const threadResolved = resolveThreadDetailsLimits(
    providerInstanceId,
    model,
    providers,
    sources,
    now,
  );
  const threadHttpQuotas = resolveThreadHttpQuotas(providerInstanceId, sources);

  let effectiveDriver: ProviderDriverKind | null = activeProvider?.driver ?? null;
  let restingWindows: readonly RestingUsageWindow[] = [];

  if (threadResolved?.kind === "pool") {
    const routedDriver =
      threadResolved.windows[0]?.members[0]?.account.driver ?? activeProvider?.driver ?? null;
    effectiveDriver = routedDriver;
    if (routedDriver !== null) {
      const matchable = threadResolved.windows.map((window) => ({
        poolWindow: window,
        ...poolWindowAsMatchable(window),
      }));
      const matched = selectActiveModelWindows(routedDriver, model, activeProvider, matchable);
      restingWindows = matched.map((entry) => toRestingWindowFromPool(entry.poolWindow));
    }
  } else if (
    threadResolved?.kind === "instance" &&
    limitsNotice(threadResolved.limits) === null &&
    activeProvider !== undefined
  ) {
    const matched = selectActiveModelWindows(
      activeProvider.driver,
      model,
      activeProvider,
      threadResolved.limits.windows,
    );
    restingWindows = matched.map((window) => toRestingWindowFromRaw(window.id, window, now));
  }

  if (restingWindows.length === 0 && threadHttpQuotas.length > 0) {
    restingWindows = threadHttpQuotas.map((entry) =>
      toRestingWindowFromRaw(entry.key, entry.window, now),
    );
  }

  // Fallback to driver pool from configured hubs/accounts when direct instance limits are absent.
  if (restingWindows.length === 0 && activeProvider !== undefined) {
    const driverPool = rawPools.find((pool) => pool.driver === activeProvider.driver);
    if (driverPool !== undefined) {
      const displayWindows = displayLimitWindows(driverPool);
      const matchable = displayWindows.map((window) => ({
        poolWindow: window,
        ...poolWindowAsMatchable(window),
      }));
      const matched = selectActiveModelWindows(driverPool.driver, model, activeProvider, matchable);
      restingWindows = matched.map((entry) => toRestingWindowFromPool(entry.poolWindow));
    }
  }

  const orderedRawPools =
    effectiveDriver !== null
      ? [
          ...rawPools.filter((pool) => pool.driver === effectiveDriver),
          ...rawPools.filter((pool) => pool.driver !== effectiveDriver),
        ]
      : rawPools;

  const pools: readonly HoverProviderPoolSummary[] = orderedRawPools.flatMap((pool) => {
    const displayWindows = displayLimitWindows(pool);
    if (displayWindows.length === 0) return [];
    const isActiveProvider = effectiveDriver !== null && pool.driver === effectiveDriver;
    const activeWindowIds = isActiveProvider
      ? new Set(
          selectActiveModelWindows(
            pool.driver,
            model,
            activeProvider?.driver === pool.driver ? activeProvider : undefined,
            displayWindows.map(poolWindowAsMatchable),
          ).map((window) => `${window.kind}:${window.id}`),
        )
      : null;

    return [
      {
        driver: pool.driver,
        pool,
        isActiveProvider,
        accountCount: pool.accounts.length,
        windows: displayWindows.map((window) => {
          const key = `${window.kind}:${window.id}`;
          return {
            key,
            window,
            remainingPercent: window.remainingPercent,
            paceRemainingPercent: window.paceRemainingPercent,
            tone: cornerUsageTone(window.remainingPercent),
            isActiveModel: activeWindowIds?.has(key) ?? false,
            accountCount: window.members.length,
            nextRefill: nextPoolReset(window, now),
            sources: poolSources(window),
          };
        }),
      },
    ];
  });

  if (
    restingWindows.length === 0 &&
    pools.length === 0 &&
    httpQuotaSources.length === 0 &&
    notices.length === 0 &&
    !showProxyHubSetupLink
  ) {
    return null;
  }

  return {
    activeDriver: effectiveDriver,
    activeDisplayName: activeProvider?.displayName?.trim() || null,
    activeAccentColor: activeProvider?.accentColor,
    restingWindows,
    primaryWindow: pickPrimaryRestingWindow(restingWindows),
    rings: resolveConcentricRingWindows(restingWindows),
    pools,
    httpQuotaSources,
    notices,
    showProxyHubSetupLink,
  };
}
