import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useGT } from "gt-react";
import { CalendarClockIcon, CalendarOffIcon, CircleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";

import { scheduleLabel } from "~/components/settings/scheduledTasksSettings.logic";
import { Button, type ButtonSize } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useClientSettings } from "~/hooks/useSettings";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";

export function useThreadAutomationsMationOwned(environmentId: EnvironmentId): boolean {
  const environment = useEnvironment(environmentId);
  return environment?.serverConfig?.environment.capabilities.scheduledTaskOwner === "mation";
}

export function isThreadAutomationReadOnly(task: ScheduledTask, mationOwned: boolean): boolean {
  return mationOwned || task.schedule.type === "once";
}

/** Keeps bound schedules reachable even when the thread details card is closed or compact. */
export function ThreadAutomationsIndicatorPopover({
  size = "icon-xs",
  environmentId,
  threadId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly size?: ButtonSize;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const tasks = (tasksQuery.data?.tasks ?? []).filter((task) => task.threadId === threadId);
  if (tasks.length === 0 && tasksQuery.error === null) return null;

  const activeCount = tasks.filter((task) => task.enabled).length;
  const task = tasks.length === 1 ? tasks[0] : undefined;
  const label =
    tasksQuery.error !== null
      ? "Could not load thread automations"
      : task
        ? `${task.title} · ${scheduleLabel(task.schedule, timestampFormat)}${
            !task.enabled
              ? " · paused"
              : task.nextRunAt !== null
                ? ` · next ${new Date(task.nextRunAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`
                : ""
          }`
        : `${tasks.length} automations · ${activeCount} active`;
  const Icon =
    tasksQuery.error !== null
      ? CircleAlertIcon
      : activeCount > 0
        ? CalendarClockIcon
        : CalendarOffIcon;

  return (
    <span
      className="inline-flex shrink-0"
      data-thread-automations-indicator
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <Popover>
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={<Button variant={activeCount > 0 ? "ghost" : "ghost-muted"} size={size} />}
                aria-label={gt`Show thread automations: ${{ label: label }}`}
              />
            }
          >
            <Icon
              aria-hidden
              className={
                size === "icon-micro" ? "size-3.5 text-sidebar-muted-foreground/70" : undefined
              }
            />
          </TooltipTrigger>
          <TooltipPopup>{label}</TooltipPopup>
        </Tooltip>
        <PopoverPopup width="md" padding="none" align="end" aria-label={gt`Thread automations`}>
          {children}
        </PopoverPopup>
      </Popover>
    </span>
  );
}
