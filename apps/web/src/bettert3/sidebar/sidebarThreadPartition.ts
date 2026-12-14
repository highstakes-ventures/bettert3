import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  isThreadWorking,
  resolveInboxThreadSection,
  sortWorkingThreadsBySend,
  type createInboxReturnTracker,
} from "@t3tools/client-runtime/state/thread-inbox";
import { partitionThreadList } from "@t3tools/client-runtime/state/thread-list";
import {
  threadListPlacement,
  threadListVisibility,
} from "@t3tools/client-runtime/state/thread-list-policy";
import { threadMatchesSection } from "@t3tools/client-runtime/state/thread-sections";
import type { EnvironmentId, ThreadGroup } from "@t3tools/contracts";

import {
  applySidebarThreadDrop,
  orderItemsByPreferredIds,
  resolveSidebarReorderableThreadKeys,
  type SidebarSection,
} from "~/components/Sidebar.logic";

interface BetterT3SidebarOptimisticDrop {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
  readonly group?: { readonly from: string | null; readonly to: ThreadGroup | null };
}

interface BetterT3SidebarThreadPartitionInput {
  readonly timerThreadKeys: ReadonlySet<string>;
  readonly todoThreadKeys: ReadonlySet<string>;
  readonly sectionFilter: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: BetterT3SidebarOptimisticDrop | null;
  readonly workingShelfEnabled: boolean;
  readonly sortActiveBySend: boolean;
  readonly clockKey: string;
}

function threadShellKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function createBetterT3SidebarPartitioner(
  inboxReturns: ReturnType<typeof createInboxReturnTracker>,
) {
  return (input: BetterT3SidebarThreadPartitionInput) => {
    const now = new Date().toISOString();
    const observation = inboxReturns.observe(input.workingShelfEnabled ? input.threads : null);
    const optimisticDrop = input.optimisticDrop;
    const inboxSection = (
      thread: EnvironmentThreadShell,
      working = observation.isWorking(thread),
    ) =>
      resolveInboxThreadSection(thread, {
        hasTimer: threadListPlacement(thread, input).hasTimer,
        workingShelfEnabled: input.workingShelfEnabled,
        isWorking: working,
      });
    const partition = partitionThreadList({
      threads: input.threads,
      now,
      scopedProjectKeys: input.scopedProjectKeys,
      delegatedUnderParent: input.delegatedUnderParent,
      visibility: (thread) =>
        threadMatchesSection(input.sectionFilter, input.projectByKey, thread)
          ? threadListVisibility(thread, {
              automaticEnvironmentId: input.primaryEnvironmentId,
              todoThreadKeys: input.todoThreadKeys,
            })
          : "hide",
      snoozeEnvironmentIds: input.serverConfigs,
      settlementEnvironmentIds: input.serverConfigs,
      workingShelfEnabled: input.workingShelfEnabled,
      sortActiveBySend: input.sortActiveBySend,
      isWorking: (thread) => inboxSection(thread) === "working",
      inboxReturnAt: observation.returnedAt,
      overrideThread: (thread, threadKey) => {
        if (optimisticDrop?.key !== threadKey) {
          if (!thread.group && input.todoThreadKeys.has(threadKey)) {
            return { section: inboxSection(thread) === "working" ? "working" : "active", thread };
          }
          if (!optimisticDrop) return null;
          const orderKey = optimisticDrop.assignedKeys.get(threadKey);
          return optimisticDrop.section === "pinned" &&
            orderKey !== undefined &&
            thread.pinnedAt == null
            ? {
                section: "pinned" as const,
                thread: {
                  ...thread,
                  pinnedAt: optimisticDrop.occurredAt,
                  pinOrderKey: orderKey,
                },
              }
            : null;
        }
        const projected = applySidebarThreadDrop(
          thread,
          optimisticDrop.section,
          optimisticDrop.occurredAt,
          optimisticDrop.assignedKeys.get(threadKey),
        );
        const grouped = optimisticDrop.group
          ? { ...projected, group: optimisticDrop.group.to }
          : projected;
        const section =
          optimisticDrop.section === "pinned"
            ? "pinned"
            : optimisticDrop.section === "settled"
              ? "settled"
              : !grouped.group && inboxSection(grouped, isThreadWorking(projected)) === "working"
                ? "working"
                : "active";
        return {
          section,
          thread: optimisticDrop.clearsSnooze
            ? grouped
            : { ...grouped, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
        };
      },
    });
    const timerThreads: EnvironmentThreadShell[] = [];
    const activeThreads: EnvironmentThreadShell[] = [];
    for (const thread of partition.activeThreads) {
      if (!thread.group && inboxSection(thread) === "timer") timerThreads.push(thread);
      else activeThreads.push(thread);
    }
    const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
      threads: partition.visibleThreads,
      serverConfigs: input.serverConfigs,
      connectedEnvironmentIds: input.connectedEnvironmentIds,
    });
    return {
      ...partition,
      pinnedThreads:
        optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
          ? partition.pinnedThreads
          : orderItemsByPreferredIds({
              items: partition.pinnedThreads,
              preferredIds: optimisticDrop.order,
              getId: threadShellKey,
            }),
      activeThreads:
        optimisticDrop?.section !== "active" || optimisticDrop.order === null
          ? activeThreads
          : orderItemsByPreferredIds({
              items: activeThreads,
              preferredIds: optimisticDrop.order,
              getId: threadShellKey,
            }),
      timerThreads: sortWorkingThreadsBySend(timerThreads),
      draggableThreadKeys,
      snoozeNow: now,
      inboxReturnAt: observation.returnedAt,
    };
  };
}
