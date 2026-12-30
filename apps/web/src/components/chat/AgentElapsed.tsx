import {
  workflowMemberCachedLabel,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts/orchestrationV2";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { mSource, msg, useMessages } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { tickTextContent } from "~/lib/tickTextContent";

function formatElapsedSeconds(totalSeconds: number, resolve: MessageResolver): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) {
    return resolve(msg({ context: "elapsed time, seconds" })`${{ seconds }}s`);
  }
  const hours = Math.floor(minutes / 60);
  if (hours === 0) {
    return resolve(
      msg({
        context: "elapsed time, minutes and seconds",
      })`${{ minutes }}m ${{ seconds: String(seconds % 60).padStart(2, "0") }}s`,
    );
  }
  return resolve(
    msg({
      context: "elapsed time, hours and minutes",
    })`${{ hours }}h ${{ minutes: String(minutes % 60).padStart(2, "0") }}m`,
  );
}

export function formatCompactElapsedSeconds(
  totalSeconds: number,
  resolve: MessageResolver = mSource,
  decimal: Intl.NumberFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }),
): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return resolve(msg({ context: "elapsed time, seconds" })`${{ seconds }}s`);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return resolve(msg({ context: "elapsed time, minutes" })`${{ minutes }}m`);
  if (minutes >= 600) {
    return resolve(
      msg({ context: "elapsed time, hours" })`${{ hours: Math.floor(minutes / 60) }}h`,
    );
  }
  return resolve(
    msg({
      context: "elapsed time, hours",
    })`${{ hours: decimal.format(Math.floor(minutes / 6) / 10) }}h`,
  );
}

type Timing = Pick<RuntimeSubagent, "status" | "startedAt" | "completedAt">;

export function BackgroundWorkStatus({ label, timing }: { label: string; timing: Timing | null }) {
  const running = timing?.status === "running" && timing.startedAt;
  return (
    <span className="ms-auto flex shrink-0 items-baseline gap-2 text-xs text-muted-foreground">
      {running ? null : label}
      {timing?.startedAt ? (
        <span className="min-w-14 text-right">
          <AgentElapsed agent={timing} />
        </span>
      ) : null}
    </span>
  );
}

export function AgentElapsed({
  agent,
  compact = false,
  elapsedOffsetMs = 0,
}: {
  agent: Timing;
  compact?: boolean;
  elapsedOffsetMs?: number;
}) {
  const m = useMessages();
  const decimal = new Intl.NumberFormat(useFormattingLocale(), { maximumFractionDigits: 1 });
  const live = isOrchestrationV2WorkActive(agent.status);
  const { status, startedAt, completedAt } = agent;
  if (deriveSubagentElapsedMs(agent, 0) === null) {
    return null;
  }
  return (
    <span
      ref={tickTextContent((nowMs) => {
        const elapsedMs = deriveSubagentElapsedMs({ status, startedAt, completedAt }, nowMs);
        return elapsedMs === null
          ? ""
          : compact
            ? formatCompactElapsedSeconds((elapsedMs + elapsedOffsetMs) / 1000, m, decimal)
            : formatElapsedSeconds((elapsedMs + elapsedOffsetMs) / 1000, m);
      }, live)}
      className="tabular-nums"
    />
  );
}

/** A workflow member's duration, or that a resumed run reused its answer instead of running it. */
export function WorkflowMemberElapsed({
  member,
  compact = false,
}: {
  member: Pick<RuntimeSubagent, "status" | "startedAt" | "completedAt" | "cached">;
  compact?: boolean;
}) {
  const m = useMessages();
  return member.cached ? (
    <span>{workflowMemberCachedLabel(m)}</span>
  ) : (
    <AgentElapsed agent={member} compact={compact} />
  );
}
