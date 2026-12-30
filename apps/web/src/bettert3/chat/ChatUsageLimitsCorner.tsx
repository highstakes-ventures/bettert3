import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import { paceRemainingPercent, remainingPercent } from "@t3tools/shared/usageLimits";
import {
  cursorUsageWindowDetails,
  formatDuration,
  formatResetsIn,
} from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { part, plural, Plural, T, useGT, useMessages, Var } from "gt-react";
import { AlertTriangleIcon, ArrowUpRightIcon, GaugeIcon } from "lucide-react";
import { useStore } from "zustand";

import { useChatCanvas } from "~/components/chat/ChatCanvasContext";
import { createChatCanvasStore, type ChatCanvasStore } from "~/components/chat/canvasStore";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { selectThreadPanelOpen, useRightPanelStore } from "~/rightPanelStore";
import { environmentPresentations } from "~/state/presentation";
import {
  cornerUsageTone,
  resolveChatUsageLimitsCornerLayout,
  resolveChatUsageLimitsCornerModel,
  type ConcentricRingWindows,
  type CornerUsageTone,
  type HoverPoolWindowSummary,
  type HoverProviderPoolSummary,
  type RestingUsageWindow,
} from "./ChatUsageLimitsCorner.logic";

const EMPTY_CANVAS_STORE = createChatCanvasStore();

export interface ChatUsageLimitsCornerProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly canvasStore?: ChatCanvasStore;
  readonly rightPanelOverlayOpen?: boolean;
}

function ringStrokeClassName(tone: CornerUsageTone, position: "outer" | "inner"): string {
  if (tone === "error") return "text-error";
  if (tone === "warning") return "text-warning";
  return position === "outer" ? "text-foreground/85" : "text-foreground/55";
}

function ConcentricRingArc({
  window,
  position,
  radius,
  strokeWidth,
}: {
  readonly window: RestingUsageWindow;
  readonly position: "outer" | "inner";
  readonly radius: number;
  readonly strokeWidth: number;
}) {
  const center = 12;
  const clampedFill = Math.max(0, Math.min(100, window.remainingPercent));
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clampedFill / 100);
  const tickAngle =
    window.paceRemainingPercent !== null
      ? ((Math.max(0, Math.min(100, window.paceRemainingPercent)) / 100) * 360 - 90) *
        (Math.PI / 180)
      : null;
  const tickHalfLength = strokeWidth * 0.75;

  return (
    <g data-usage-ring={position} data-window-id={window.id}>
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className="text-muted-foreground/25 dark:text-muted-foreground/20"
      />
      {clampedFill > 0 ? (
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${center} ${center})`}
          className={ringStrokeClassName(window.tone, position)}
        />
      ) : null}
      {tickAngle !== null ? (
        <line
          x1={center + (radius - tickHalfLength) * Math.cos(tickAngle)}
          y1={center + (radius - tickHalfLength) * Math.sin(tickAngle)}
          x2={center + (radius + tickHalfLength) * Math.cos(tickAngle)}
          y2={center + (radius + tickHalfLength) * Math.sin(tickAngle)}
          stroke="currentColor"
          strokeWidth={1}
          strokeLinecap="round"
          className="text-foreground/75"
        />
      ) : null}
    </g>
  );
}

function ConcentricUsageRings({ rings }: { readonly rings: ConcentricRingWindows }) {
  const hasInner = rings.inner !== null;
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-6 shrink-0" data-concentric-usage-rings>
      <ConcentricRingArc
        window={rings.outer}
        position="outer"
        radius={hasInner ? 9.75 : 9.25}
        strokeWidth={hasInner ? 2 : 2.25}
      />
      {rings.inner !== null ? (
        <ConcentricRingArc window={rings.inner} position="inner" radius={5.5} strokeWidth={2} />
      ) : null}
    </svg>
  );
}

function HairlineBar({
  fill,
  tick,
  tone,
  className,
}: {
  readonly fill: number;
  readonly tick: number | null;
  readonly tone: CornerUsageTone;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20",
        className,
      )}
    >
      {fill > 0 ? (
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full",
            tone === "error" ? "bg-error" : tone === "warning" ? "bg-warning" : "bg-foreground/80",
          )}
          style={{ width: `max(${fill}%, 4px)` }}
        />
      ) : null}
      {tick !== null ? (
        <span
          className="absolute -top-[3px] h-[9px] w-px -translate-x-1/2 bg-foreground/75"
          style={{ left: `clamp(0.5px, ${tick}%, calc(100% - 0.5px))` }}
        />
      ) : null}
    </span>
  );
}

function toneTextClassName(tone: CornerUsageTone, emphasized = false): string {
  if (tone === "error") return "text-error-foreground";
  if (tone === "warning") return "text-warning-foreground";
  return emphasized ? "text-foreground" : "text-foreground/80";
}

function PopoverPoolWindowRow({
  summary,
  label,
  poolAccountCount,
  now,
}: {
  readonly summary: HoverPoolWindowSummary;
  readonly label: string;
  readonly poolAccountCount: number;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    window,
    remainingPercent: left,
    paceRemainingPercent: tick,
    tone,
    isActiveModel,
  } = summary;
  const isPooled = summary.accountCount > 1;
  const nextRefill = summary.nextRefill;
  const singleReset =
    !isPooled && window.members[0] ? formatResetsIn(window.members[0].window, now, m) : null;
  const hubLabels = summary.sources.hubs;

  const metaParts: string[] = [];
  if (isPooled) {
    if (summary.accountCount !== poolAccountCount) {
      metaParts.push(
        gt`${plural(
          { count: summary.accountCount },
          {
            one: part`${{ count: summary.accountCount }} account`,
            other: part`${{ count: summary.accountCount }} accounts`,
          },
        )}`,
      );
    }
    if (nextRefill) {
      metaParts.push(
        gt`+${{ percent: nextRefill.restoresPercent }}% in ${{ duration: formatDuration(nextRefill.at - now, m) }}`,
      );
    }
    if (hubLabels.length > 0) {
      metaParts.push(hubLabels.join(", "));
    }
  } else if (singleReset) {
    metaParts.push(singleReset);
  }

  return (
    <div
      data-active-model-window={isActiveModel || undefined}
      className={cn(
        "flex flex-col gap-0.5 rounded-md px-1.5 py-1",
        isActiveModel && "bg-accent/65 ring-1 ring-inset ring-border/70",
      )}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_3.5rem_auto] items-center gap-2 text-xs">
        <span
          className={cn(
            "truncate",
            isActiveModel ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {label}
        </span>
        <HairlineBar fill={left} tick={tick} tone={tone} className="w-full" />
        <span
          className={cn(
            "min-w-8 text-end font-medium tabular-nums",
            toneTextClassName(tone, isActiveModel),
          )}
        >
          {left}%
        </span>
      </div>
      {metaParts.length > 0 ? (
        <span className="truncate text-3xs text-muted-foreground tabular-nums">
          {metaParts.join(" · ")}
        </span>
      ) : null}
    </div>
  );
}

function PopoverProviderSection({
  section,
  now,
  first,
}: {
  readonly section: HoverProviderPoolSummary;
  readonly now: number;
  readonly first: boolean;
}) {
  const m = useMessages();
  const providerLabel = providerClients.get(section.driver)?.label ?? String(section.driver);

  return (
    <section
      data-provider-driver={section.driver}
      data-active-provider={section.isActiveProvider || undefined}
      className={cn("flex flex-col gap-1", !first && "border-t border-border/50 pt-2")}
    >
      <div className="flex items-center gap-1.5 px-1.5 text-xs">
        <ProviderInstanceIcon
          driverKind={section.driver}
          displayName={providerLabel}
          size="compact"
          indicatorBackground="var(--popover)"
          className="size-4"
          iconClassName="size-3.5 text-foreground/85"
        />
        <span className="truncate font-medium text-foreground">{providerLabel}</span>
        {section.isActiveProvider ? (
          <span className="rounded-full bg-accent px-1.5 py-0.5 text-3xs leading-none font-medium text-accent-foreground">
            <T context="active provider badge in usage limits popover">Active</T>
          </span>
        ) : null}
        {section.accountCount > 1 ? (
          <span className="ms-auto shrink-0 text-3xs text-muted-foreground tabular-nums">
            <Plural
              n={section.accountCount}
              one={
                <T>
                  <Var>{section.accountCount}</Var> account
                </T>
              }
            >
              <T>
                <Var>{section.accountCount}</Var> accounts
              </T>
            </Plural>
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-0.5">
        {section.windows.map((summary) => {
          const cursorDetails =
            section.driver === "cursor"
              ? cursorUsageWindowDetails(summary.window.id, section.pool, m)
              : undefined;
          const label = cursorDetails?.label ?? summary.window.label;
          return (
            <PopoverPoolWindowRow
              key={summary.key}
              summary={summary}
              label={label}
              poolAccountCount={section.accountCount}
              now={now}
            />
          );
        })}
      </div>
    </section>
  );
}

export function ChatUsageLimitsCorner({
  environmentId,
  threadRef,
  providerInstanceId,
  model,
  providers,
  sources,
  canvasStore,
  rightPanelOverlayOpen = false,
}: ChatUsageLimitsCornerProps) {
  const canvas = useChatCanvas();
  const detailsCardMeasurement = useStore(
    canvasStore ?? EMPTY_CANVAS_STORE,
    (state) => state.detailsCardMeasurement,
  );
  const detailsCardInlineOpen = useRightPanelStore((state) =>
    threadRef === null
      ? false
      : selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, threadRef, "inline"),
  );
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const nowMinute = useNowMinute();
  const gt = useGT();
  const m = useMessages();

  const detailsCardBottom =
    canvas !== null &&
    canvas.detailsCardPlacement !== null &&
    detailsCardInlineOpen &&
    threadRef !== null &&
    detailsCardMeasurement !== null &&
    detailsCardMeasurement.threadRef.environmentId === threadRef.environmentId &&
    detailsCardMeasurement.threadRef.threadId === threadRef.threadId &&
    detailsCardMeasurement.width === canvas.preferredDetailsCard?.width
      ? canvas.detailsCardPlacement.y +
        Math.min(detailsCardMeasurement.fullContentHeight, canvas.detailsCardPlacement.height)
      : null;

  const layout = canvas
    ? resolveChatUsageLimitsCornerLayout({
        container: canvas.container,
        chat: canvas.layout.chat,
        previewFrame: canvas.layout.frame,
        rightPanelOverlayOpen,
        detailsCardBottom,
      })
    : null;

  if (layout === null) return null;

  const now = Date.parse(`${nowMinute}:00Z`);
  const cornerModel = resolveChatUsageLimitsCornerModel({
    environmentId,
    providerInstanceId,
    model,
    providers,
    sources,
    presentations,
    now,
    resolveMessage: m,
  });

  if (cornerModel === null) return null;

  const activeDriver = cornerModel.activeDriver;
  const activeProviderLabel =
    cornerModel.activeDisplayName ??
    (activeDriver !== null
      ? (providerClients.get(activeDriver)?.label ?? String(activeDriver))
      : null);
  const primary = cornerModel.primaryWindow;
  const restingWindows = cornerModel.restingWindows.slice(0, 3);
  const overallTone = primary?.tone ?? null;
  const triggerAriaLabel =
    restingWindows.length > 0 && activeProviderLabel
      ? gt`${{ provider: activeProviderLabel }} usage limits: ${{ summary: restingWindows.map((window) => `${window.label} ${window.remainingPercent}%`).join(", ") }}. Open usage`
      : gt`Usage limits. Open usage`;

  return (
    <div
      className="pointer-events-none absolute right-3 bottom-[calc(env(safe-area-inset-bottom)+1rem)] z-20 flex justify-end sm:bottom-[calc(env(safe-area-inset-bottom)+1.25rem)]"
      style={{ maxWidth: layout.maxWidth }}
      data-chat-usage-limits-corner
    >
      <Popover>
        <PopoverTrigger
          openOnHover
          nativeButton={false}
          delay={120}
          closeDelay={150}
          render={
            <Link
              to="/usage"
              role="link"
              aria-label={triggerAriaLabel}
              data-tone={overallTone ?? undefined}
              className={cn(
                "pointer-events-auto group flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border/70 bg-card/85 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur-md transition-colors outline-none hover:border-border hover:bg-card focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:border-border data-popup-open:bg-card",
                overallTone === "error" && "border-error/45 bg-error/10 hover:border-error/65",
                overallTone === "warning" &&
                  "border-warning/45 bg-warning/10 hover:border-warning/65",
              )}
            />
          }
        >
          {activeDriver !== null ? (
            <ProviderInstanceIcon
              driverKind={activeDriver}
              displayName={activeProviderLabel ?? String(activeDriver)}
              accentColor={cornerModel.activeAccentColor}
              size="compact"
              indicatorBackground="var(--card)"
              className="size-4"
              iconClassName="size-3.5 text-foreground/85"
            />
          ) : (
            <GaugeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          )}

          {cornerModel.rings !== null ? <ConcentricUsageRings rings={cornerModel.rings} /> : null}

          {restingWindows.length > 0 ? (
            <span className="flex min-w-0 items-center gap-1 overflow-hidden font-medium tabular-nums">
              {restingWindows.map((window, index) => (
                <span key={window.key} className="inline-flex shrink-0 items-center gap-1">
                  {index > 0 ? (
                    <span aria-hidden className="text-muted-foreground/70">
                      ·
                    </span>
                  ) : null}
                  <span className={toneTextClassName(window.tone)}>{window.remainingPercent}%</span>
                </span>
              ))}
            </span>
          ) : (
            <span className="truncate font-medium text-muted-foreground group-hover:text-foreground">
              <T context="usage limits corner fallback label">Limits</T>
            </span>
          )}
        </PopoverTrigger>

        <PopoverPopup
          side="top"
          align="end"
          sideOffset={8}
          width="md"
          padding="compact"
          aria-label={gt`All usage limits`}
        >
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 px-1.5">
              <span className="text-xs font-medium text-foreground">
                <T>Usage limits</T>
              </span>
              <Link
                to="/usage"
                className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <T>Open usage</T>
                <ArrowUpRightIcon className="size-3" aria-hidden />
              </Link>
            </div>

            {cornerModel.pools.map((section, index) => (
              <PopoverProviderSection
                key={section.driver}
                section={section}
                now={now}
                first={index === 0}
              />
            ))}

            {cornerModel.httpQuotaSources.map((source, sourceIndex) => (
              <section
                key={source.key}
                className={cn(
                  "flex flex-col gap-1",
                  (cornerModel.pools.length > 0 || sourceIndex > 0) &&
                    "border-t border-border/50 pt-2",
                )}
              >
                <span className="px-1.5 text-xs font-medium text-foreground">{source.label}</span>
                {source.quotaAccounts?.map((account) => (
                  <div key={account.id} className="flex flex-col gap-0.5">
                    <span className="px-1.5 text-3xs text-muted-foreground">{account.label}</span>
                    {account.windows.map((window) => {
                      const left = remainingPercent(window);
                      const tick = paceRemainingPercent(window, now);
                      const tone = cornerUsageTone(left);
                      const reset = formatResetsIn(window, now, m);
                      return (
                        <div
                          key={window.id}
                          className="flex flex-col gap-0.5 rounded-md px-1.5 py-1"
                        >
                          <div className="grid grid-cols-[minmax(0,1fr)_3.5rem_auto] items-center gap-2 text-xs">
                            <span className="truncate text-muted-foreground">{window.label}</span>
                            <HairlineBar fill={left} tick={tick} tone={tone} className="w-full" />
                            <span
                              className={cn(
                                "min-w-8 text-end font-medium tabular-nums",
                                toneTextClassName(tone),
                              )}
                            >
                              {left}%
                            </span>
                          </div>
                          {reset ? (
                            <span className="truncate text-3xs text-muted-foreground tabular-nums">
                              {reset}
                            </span>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </section>
            ))}

            {cornerModel.notices.length > 0 ? (
              <div className="flex flex-col gap-1 border-t border-border/50 px-1.5 pt-2">
                {cornerModel.notices.slice(0, 3).map((notice) => (
                  <div
                    key={notice}
                    className="flex items-start gap-1.5 text-2xs text-warning-foreground"
                  >
                    <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">{notice}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {cornerModel.showProxyHubSetupLink ? (
              <div className="flex items-center justify-between gap-2 border-t border-border/50 px-1.5 pt-2 text-2xs text-muted-foreground">
                <span>
                  <T>Proxy endpoint has no connected hub.</T>
                </span>
                <Link
                  to="/settings/providers"
                  className="shrink-0 font-medium text-foreground underline underline-offset-2 transition-colors hover:text-foreground/80"
                >
                  <T>Connect hub</T>
                </Link>
              </div>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
