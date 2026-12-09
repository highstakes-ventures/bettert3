import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { resolveThreadSection } from "@t3tools/client-runtime/state/thread-sections";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import type {
  CodexCloudDestination,
  EnvironmentId,
  EnvironmentMachineKind,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, useGT, Var } from "gt-react";
import { ClockIcon } from "lucide-react";
import type { ReactNode } from "react";

import { resolveSidebarRowStatus } from "~/components/Sidebar.logic";
import type { SnoozePreset } from "~/components/Sidebar.snooze";
import { SnoozeMenu } from "~/components/SnoozeMenu";
import { ThreadExecutionIcon, executionLocationLabel } from "~/components/ThreadExecutionIcon";
import { ThreadRefinementIndicator } from "~/components/ThreadStatusIndicators";
import { ConvertChatToTodoButton } from "~/components/chat/ConvertChatToTodoButton";
import { ThreadAutomationsIndicator } from "~/components/chat/ThreadAutomationsPanel";
import { ThreadSectionPicker } from "~/components/sidebar/ThreadSections";
import { MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { todoThreadKeysAtom } from "~/state/todos";

export function ThreadShortcutHints(props: {
  jumpLabel: string | null;
  snoozeLabel: string | null;
}) {
  if (!props.jumpLabel && !props.snoozeLabel) return null;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute right-1.5 top-1/2 z-10 inline-flex h-5 -translate-y-1/2 items-center gap-2 rounded-full border border-border/80 bg-background/95 px-1.5 font-mono text-3xs font-medium tracking-tight text-foreground shadow-sm"
    >
      {props.jumpLabel}
      {props.snoozeLabel ? (
        <span>
          <T>
            Snooze <Var>{props.snoozeLabel}</Var>
          </T>
        </span>
      ) : null}
    </span>
  );
}

export function SidebarThreadExecutionLocationRow(props: {
  destination: CodexCloudDestination | null | undefined;
  machine: EnvironmentMachineKind;
  environmentLabel: string | null;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <ThreadExecutionIcon
        destination={props.destination}
        machine={props.machine}
        className="size-3 shrink-0 stroke-muted-foreground"
      />
      <div className="min-w-0 truncate text-foreground/75">
        {props.destination === undefined
          ? gt`Execution location unknown`
          : props.destination === null
            ? (props.environmentLabel ?? executionLocationLabel(null))
            : executionLocationLabel(props.destination)}
      </div>
    </div>
  );
}

export function SnoozeMenuButton(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  timestampFormat: TimestampFormat;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  return (
    <SnoozeMenu {...props}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`Snooze thread`}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  className="inline-flex h-full cursor-pointer items-center gap-0.5 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
                />
              }
            />
          }
        >
          <ClockIcon className="size-3" />
        </TooltipTrigger>
        <TooltipPopup>
          <T>Snooze thread</T>
        </TooltipPopup>
      </Tooltip>
    </SnoozeMenu>
  );
}

export function useSidebarThreadRowStatus(input: {
  thread: EnvironmentThreadShell;
  threadKey: string;
  lastVisitedAt: string | undefined;
  preview: boolean | undefined;
}) {
  const scheduledTasksQuery = useEnvironmentQuery(
    input.preview
      ? null
      : serverEnvironment.scheduledTasksLive({
          environmentId: input.thread.environmentId,
          input: {},
        }),
  );
  const todoThreadKeys = useAtomValue(todoThreadKeysAtom);
  const linkedTodo = todoThreadKeys.has(input.threadKey);
  const resolvedStatus = resolveSidebarRowStatus(
    { ...input.thread, lastVisitedAt: input.lastVisitedAt },
    scheduledTasksQuery.data?.tasks,
  );
  const connectivityStatus = resolveThreadListRowStatus({
    ...input.thread,
    lastVisitedAt: input.lastVisitedAt,
  });
  return connectivityStatus === "connecting" ||
    connectivityStatus === "reconnecting" ||
    connectivityStatus === "offline"
    ? connectivityStatus
    : linkedTodo && resolvedStatus === "ready"
      ? "waiting"
      : resolvedStatus;
}

export function SidebarDecoratedThreadTitle(props: {
  preview: boolean | undefined;
  thread: EnvironmentThreadShell;
  threadRef: ScopedThreadRef;
  currentEnvironmentId: string | null;
  environmentMachine: EnvironmentMachineKind;
  project: EnvironmentProject | null;
  onSectionChange: (threadRef: ScopedThreadRef, sectionId: string | null) => void;
  title: ReactNode;
}) {
  if (props.preview) return <>{props.title}</>;
  const executionDestination =
    props.thread.source.executionDestination === undefined
      ? props.thread.source.runDestination
      : props.thread.source.executionDestination;
  const remoteMachineIcon =
    props.thread.environmentId !== props.currentEnvironmentId || executionDestination != null ? (
      <ThreadExecutionIcon
        aria-hidden
        destination={executionDestination}
        machine={props.environmentMachine}
        className="size-3.5 shrink-0"
      />
    ) : null;
  return (
    <>
      <ThreadRefinementIndicator runId={props.thread.source.ticketWorkflowId} />
      {remoteMachineIcon}
      {props.title}
      <ThreadAutomationsIndicator
        environmentId={props.thread.environmentId}
        threadId={props.thread.id}
        size="icon-micro"
      />
      {props.project ? (
        <ThreadSectionPicker
          project={props.project}
          section={resolveThreadSection(props.project, props.thread)}
          onChange={(id) => props.onSectionChange(props.threadRef, id)}
        />
      ) : null}
    </>
  );
}

export function SidebarConvertChatToTodoAction({ threadRef }: { threadRef: ScopedThreadRef }) {
  return <ConvertChatToTodoButton threadRef={threadRef} compact />;
}
