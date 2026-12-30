import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryMachineStatus } from "@t3tools/contracts/factory";
import type { OrchestrationV2ThreadHandoff } from "@t3tools/contracts/orchestrationV2";
import { Plural, T, useGT, Var } from "gt-react";
import { AlertTriangleIcon, ArrowRightIcon, ArrowUpRightIcon } from "lucide-react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { useChatCanvas } from "~/components/chat/ChatCanvasContext";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { cn } from "~/lib/utils";
import { useEnvironments } from "~/state/environments";
import { factoryFleet, type FactoryFleetState } from "~/state/factory";
import {
  resolveChatHostMachinesCornerLayout,
  resolveChatHostMachinesCornerModel,
  type HostCornerTone,
  type HostEnvironmentCandidate,
  type HostMachineCornerItem,
  type HostTargetMatchReason,
  type HostTelemetryMetricId,
  type HostTelemetryRingMetric,
  type HostTelemetryRings,
} from "./ChatHostMachinesCorner.logic";

export interface ChatHostMachinesCornerProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly handoff?: OrchestrationV2ThreadHandoff | null | undefined;
}

function ringStrokeClassName(metricId: HostTelemetryMetricId, tone: HostCornerTone): string {
  if (tone === "error") return "text-error";
  if (tone === "warning") return "text-warning";
  if (metricId === "ram") return "text-sky-500 dark:text-sky-400";
  if (metricId === "cpu") return "text-emerald-500 dark:text-emerald-400";
  return "text-violet-500 dark:text-violet-400";
}

function ringTrackClassName(metricId: HostTelemetryMetricId, tone: HostCornerTone): string {
  if (tone === "error") return "text-error/30 dark:text-error/25";
  if (tone === "warning") return "text-warning/30 dark:text-warning/25";
  if (metricId === "ram") return "text-sky-500/30 dark:text-sky-400/25";
  if (metricId === "cpu") return "text-emerald-500/30 dark:text-emerald-400/25";
  return "text-violet-500/30 dark:text-violet-400/25";
}

function metricTextClassName(metricId: HostTelemetryMetricId, tone: HostCornerTone): string {
  if (tone === "error") return "text-error-foreground";
  if (tone === "warning") return "text-warning-foreground";
  if (metricId === "ram") return "text-sky-600 dark:text-sky-400";
  if (metricId === "cpu") return "text-emerald-600 dark:text-emerald-400";
  return "text-violet-600 dark:text-violet-400";
}

function metricFillBgClassName(metricId: HostTelemetryMetricId, tone: HostCornerTone): string {
  if (tone === "error") return "bg-error";
  if (tone === "warning") return "bg-warning";
  if (metricId === "ram") return "bg-sky-500 dark:bg-sky-400";
  if (metricId === "cpu") return "bg-emerald-500 dark:bg-emerald-400";
  return "bg-violet-500 dark:bg-violet-400";
}

function toneTextClassName(tone: HostCornerTone, emphasized = false): string {
  if (tone === "error") return "text-error-foreground";
  if (tone === "warning") return "text-warning-foreground";
  return emphasized ? "text-foreground" : "text-foreground/80";
}

function statusDotClassName(status: FactoryMachineStatus): string {
  if (status === "offline") return "bg-error";
  if (status === "draining") return "bg-warning";
  return "bg-emerald-500";
}

function ConcentricHostRingArc({
  metric,
  position,
  radius,
  strokeWidth,
}: {
  readonly metric: HostTelemetryRingMetric;
  readonly position: "outer" | "middle" | "inner";
  readonly radius: number;
  readonly strokeWidth: number;
}) {
  const center = 18;
  const clampedFill = Math.max(0, Math.min(100, metric.percent));
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clampedFill / 100);

  return (
    <g data-host-ring={position} data-metric-id={metric.id}>
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        className={ringTrackClassName(metric.id, metric.tone)}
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
          className={ringStrokeClassName(metric.id, metric.tone)}
        />
      ) : null}
    </g>
  );
}

function ConcentricHostRings({ rings }: { readonly rings: HostTelemetryRings }) {
  const ringCount = 1 + (rings.middle !== null ? 1 : 0) + (rings.inner !== null ? 1 : 0);
  const strokeWidth = ringCount === 3 ? 3.1 : ringCount === 2 ? 3.3 : 3.5;
  const outerRadius = ringCount === 3 ? 15.2 : ringCount === 2 ? 14.6 : 14;
  const middleRadius = ringCount === 3 ? 10.55 : 9.4;

  return (
    <svg aria-hidden viewBox="0 0 36 36" className="size-9 shrink-0" data-concentric-host-rings>
      <ConcentricHostRingArc
        metric={rings.outer}
        position="outer"
        radius={outerRadius}
        strokeWidth={strokeWidth}
      />
      {rings.middle !== null ? (
        <ConcentricHostRingArc
          metric={rings.middle}
          position="middle"
          radius={middleRadius}
          strokeWidth={strokeWidth}
        />
      ) : null}
      {rings.inner !== null ? (
        <ConcentricHostRingArc
          metric={rings.inner}
          position="inner"
          radius={5.9}
          strokeWidth={strokeWidth}
        />
      ) : null}
    </svg>
  );
}

function MetricHairlineBar({
  metricId,
  percent,
  tone,
}: {
  readonly metricId: HostTelemetryMetricId;
  readonly percent: number | null;
  readonly tone: HostCornerTone;
}) {
  return (
    <span
      aria-hidden
      className="relative h-1 w-full rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20"
    >
      {percent !== null && percent > 0 ? (
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full",
            metricFillBgClassName(metricId, tone),
          )}
          style={{ width: `max(${percent}%, 4px)` }}
        />
      ) : null}
    </span>
  );
}

function MachineMetricCell({
  metricId,
  label,
  percent,
  tone,
}: {
  readonly metricId: HostTelemetryMetricId;
  readonly label: string;
  readonly percent: number | null;
  readonly tone: HostCornerTone;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-baseline justify-between gap-1 text-3xs leading-none">
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <span
            aria-hidden
            className={cn("size-2 shrink-0 rounded-full", metricFillBgClassName(metricId, tone))}
          />
          {label}
        </span>
        <span className={cn("font-medium tabular-nums", toneTextClassName(tone))}>
          {percent === null ? "-" : `${percent}%`}
        </span>
      </div>
      <MetricHairlineBar metricId={metricId} percent={percent} tone={tone} />
    </div>
  );
}

function MachineStatusLabel({ status }: { readonly status: FactoryMachineStatus }) {
  if (status === "offline") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-3xs font-medium text-error-foreground">
        <span aria-hidden className={cn("size-1.5 rounded-full", statusDotClassName(status))} />
        <T context="host machine status">Offline</T>
      </span>
    );
  }
  if (status === "draining") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 text-3xs font-medium text-warning-foreground">
        <span aria-hidden className={cn("size-1.5 rounded-full", statusDotClassName(status))} />
        <T context="host machine status">Draining</T>
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-3xs text-muted-foreground">
      <span aria-hidden className={cn("size-1.5 rounded-full", statusDotClassName(status))} />
      <T context="host machine status">Online</T>
    </span>
  );
}

function TargetBadge({
  matchReason,
  handoffState,
}: {
  readonly matchReason: HostTargetMatchReason;
  readonly handoffState: "pending" | "departing" | "departed" | null;
}) {
  return (
    <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-3xs leading-none font-medium text-accent-foreground">
      {matchReason === "handoff" && handoffState !== "departed" ? (
        <T context="host machine pending handoff target badge">Target</T>
      ) : matchReason === "active-run" ? (
        <T context="host machine active run badge">Running</T>
      ) : (
        <T context="host machine current thread host badge">This chat</T>
      )}
    </span>
  );
}

function PopoverMachineRow({
  machine,
  matchReason,
  handoffState,
  first,
}: {
  readonly machine: HostMachineCornerItem;
  readonly matchReason: HostTargetMatchReason;
  readonly handoffState: "pending" | "departing" | "departed" | null;
  readonly first: boolean;
}) {
  const gt = useGT();
  const cpuLabel = gt({ context: "short metric label for CPU usage" })`CPU`;
  const ramLabel = gt({ context: "short metric label for RAM usage" })`RAM`;
  const diskLabel = gt({ context: "short metric label for disk usage" })`Disk`;

  return (
    <section
      data-factory-machine-id={machine.id}
      data-target-machine={machine.isTarget || undefined}
      data-machine-status={machine.status}
      className={cn(
        "flex flex-col gap-1.5 rounded-md px-1.5 py-1.5",
        machine.isTarget && "bg-accent/65 ring-1 ring-inset ring-border/70",
        !first && !machine.isTarget && "border-t border-border/50",
      )}
    >
      <div className="flex items-center gap-1.5 text-xs">
        <EnvironmentMachineIcon
          kind={machine.machineKind}
          className="size-3.5 shrink-0 text-foreground/85"
          aria-hidden
        />
        <span className="truncate font-medium text-foreground">{machine.name}</span>
        {machine.isTarget ? (
          <TargetBadge matchReason={matchReason} handoffState={handoffState} />
        ) : null}
        <span className="ms-auto">
          <MachineStatusLabel status={machine.status} />
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <MachineMetricCell
          metricId="cpu"
          label={cpuLabel}
          percent={machine.cpuPercent}
          tone={machine.cpuTone}
        />
        <MachineMetricCell
          metricId="ram"
          label={ramLabel}
          percent={machine.ramPercent}
          tone={machine.ramTone}
        />
        <MachineMetricCell
          metricId="disk"
          label={diskLabel}
          percent={machine.diskPercent}
          tone={machine.diskTone}
        />
      </div>

      <div className="flex items-center justify-between gap-2 text-3xs text-muted-foreground tabular-nums">
        <span className="truncate">
          <Plural
            n={machine.activeCount}
            zero={<T>No active chats</T>}
            one={
              <T>
                <Var>{machine.activeCount}</Var> active chat
              </T>
            }
          >
            <T>
              <Var>{machine.activeCount}</Var> active chats
            </T>
          </Plural>
          {machine.queuedCount > 0 ? (
            <>
              {" · "}
              <T>
                <Var>{machine.queuedCount}</Var> queued
              </T>
            </>
          ) : null}
        </span>
        {machine.osLabel ? <span className="shrink-0 truncate">{machine.osLabel}</span> : null}
      </div>

      {machine.admissionBlockedReason !== null ? (
        <div className="flex items-start gap-1.5 text-2xs text-warning-foreground">
          <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{machine.admissionBlockedReason}</span>
        </div>
      ) : null}
    </section>
  );
}

export interface ChatHostMachinesCornerViewProps extends ChatHostMachinesCornerProps {
  readonly environmentCandidates: ReadonlyMap<EnvironmentId, HostEnvironmentCandidate>;
  readonly fleet: FactoryFleetState | null;
}

export function ChatHostMachinesCornerView({
  environmentId,
  threadId,
  handoff = null,
  environmentCandidates,
  fleet,
}: ChatHostMachinesCornerViewProps) {
  const canvas = useChatCanvas();
  const gt = useGT();

  const layout = canvas
    ? resolveChatHostMachinesCornerLayout({
        container: canvas.container,
        chat: canvas.layout.chat,
        previewFrame: canvas.layout.frame,
      })
    : null;

  if (layout === null) return null;

  const cornerModel = resolveChatHostMachinesCornerModel({
    environmentId,
    threadId,
    handoff,
    environments: environmentCandidates,
    fleet,
  });

  if (cornerModel === null) return null;

  const { target, matchReason, handoffState } = cornerModel;
  const isPendingHandoff = matchReason === "handoff" && handoffState !== "departed";
  const restingPercent = target.ramPercent ?? target.cpuPercent;
  const restingMetrics: HostTelemetryRingMetric[] = target.rings
    ? [
        target.rings.outer,
        ...(target.rings.middle !== null ? [target.rings.middle] : []),
        ...(target.rings.inner !== null ? [target.rings.inner] : []),
      ]
    : [];
  const triggerAriaLabel =
    target.status === "offline"
      ? gt`Host machine ${{ machine: target.name }} is offline. Show all host machines`
      : target.status === "draining"
        ? gt`Host machine ${{ machine: target.name }} is draining. Show all host machines`
        : restingPercent !== null
          ? gt`Host machine ${{ machine: target.name }} at ${{ percent: restingPercent }}% load. Show all host machines`
          : gt`Host machine ${{ machine: target.name }}. Show all host machines`;

  return (
    <div
      className="pointer-events-none absolute left-3 bottom-[calc(env(safe-area-inset-bottom)+1rem)] z-20 flex justify-start sm:bottom-[calc(env(safe-area-inset-bottom)+1.25rem)]"
      style={{ maxWidth: layout.maxWidth }}
      data-chat-host-machines-corner
    >
      <Popover>
        <PopoverTrigger
          openOnHover
          delay={120}
          closeDelay={150}
          render={
            <button
              type="button"
              aria-label={triggerAriaLabel}
              data-tone={target.tone ?? undefined}
              data-machine-status={target.status}
              data-target-machine-id={target.id}
              className={cn(
                "pointer-events-auto group flex min-w-0 max-w-full items-center gap-2.5 rounded-2xl border border-border/70 bg-card/90 px-3 py-2 text-xs shadow-sm backdrop-blur-md transition-colors outline-none hover:border-border hover:bg-card focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:border-border data-popup-open:bg-card",
                target.tone === "error" && "border-error/45 bg-error/10 hover:border-error/65",
                target.tone === "warning" &&
                  "border-warning/45 bg-warning/10 hover:border-warning/65",
              )}
            />
          }
        >
          {target.rings !== null ? <ConcentricHostRings rings={target.rings} /> : null}

          <span className="flex min-w-0 flex-col gap-0.5 text-start leading-tight">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="relative flex size-4 shrink-0 items-center justify-center">
                <EnvironmentMachineIcon
                  kind={target.machineKind}
                  className="size-3.5 text-foreground/85"
                  aria-hidden
                />
                <span
                  aria-hidden
                  className={cn(
                    "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-1 ring-card",
                    statusDotClassName(target.status),
                  )}
                />
              </span>
              {isPendingHandoff ? (
                <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              ) : null}
              <span className="truncate font-semibold text-foreground">{target.name}</span>
            </span>

            {target.status === "offline" ? (
              <span className="text-2xs font-medium text-error-foreground">
                <T context="host machine compact offline status">Offline</T>
              </span>
            ) : target.status === "draining" ? (
              <span className="text-2xs font-medium text-warning-foreground">
                <T context="host machine compact draining status">Draining</T>
              </span>
            ) : restingMetrics.length > 0 ? (
              <span className="flex min-w-0 items-center gap-1 text-2xs font-medium tabular-nums">
                {restingMetrics.map((metric, index) => (
                  <span key={metric.id} className="inline-flex shrink-0 items-center gap-1">
                    {index > 0 ? (
                      <span aria-hidden className="text-muted-foreground/60">
                        ·
                      </span>
                    ) : null}
                    <span className={metricTextClassName(metric.id, metric.tone)}>
                      {metric.percent}%
                    </span>
                  </span>
                ))}
              </span>
            ) : null}
          </span>
        </PopoverTrigger>

        <PopoverPopup
          side="top"
          align="start"
          sideOffset={8}
          width="md"
          padding="compact"
          aria-label={gt`Host machines`}
        >
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 px-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="text-xs font-medium text-foreground">
                  <T>Host machines</T>
                </span>
                <span className="shrink-0 text-3xs text-muted-foreground tabular-nums">
                  <T context="online host machines ratio">
                    <Var>{cornerModel.onlineCount}</Var>/<Var>{cornerModel.totalCount}</Var> online
                  </T>
                </span>
              </div>
              <a
                href={cornerModel.dashboardUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <T>Open Factory</T>
                <ArrowUpRightIcon className="size-3" aria-hidden />
              </a>
            </div>

            <div className="flex flex-col gap-1">
              {cornerModel.machines.map((machine, index) => (
                <PopoverMachineRow
                  key={machine.id}
                  machine={machine}
                  matchReason={matchReason}
                  handoffState={handoffState}
                  first={index === 0}
                />
              ))}
            </div>

            {cornerModel.warnings.length > 0 ? (
              <div className="flex flex-col gap-1 border-t border-border/50 px-1.5 pt-2">
                {cornerModel.warnings.slice(0, 3).map((warning) => (
                  <div
                    key={warning}
                    className="flex items-start gap-1.5 text-2xs text-warning-foreground"
                  >
                    <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">{warning}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

export function ChatHostMachinesCorner({
  environmentId,
  threadId,
  handoff = null,
}: ChatHostMachinesCornerProps) {
  const { environments } = useEnvironments();
  const fleet = useAtomValue(factoryFleet.fleetAtom);
  const environmentCandidates = new Map<EnvironmentId, HostEnvironmentCandidate>(
    environments.map((environment) => [
      environment.environmentId,
      {
        environmentId: environment.environmentId,
        label: environment.label,
        displayUrl: environment.displayUrl,
        isPrimary: environment.entry.target._tag === "PrimaryConnectionTarget",
        os: environment.serverConfig?.environment.platform.os ?? null,
        arch: environment.serverConfig?.environment.platform.arch ?? null,
      },
    ]),
  );

  return (
    <ChatHostMachinesCornerView
      environmentId={environmentId}
      threadId={threadId}
      handoff={handoff}
      environmentCandidates={environmentCandidates}
      fleet={fleet}
    />
  );
}
