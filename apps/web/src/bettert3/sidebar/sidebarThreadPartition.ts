import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isThreadWorking,
  type createInboxReturnTracker,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  createMemoizedSettledThreadSorter,
  partitionThreadList,
} from "@t3tools/client-runtime/state/thread-list";
import { threadListVisibility } from "@t3tools/client-runtime/state/thread-list-policy";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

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
  readonly todoThreadKeys: ReadonlySet<string>;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlySet<EnvironmentId>;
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
  const sortSettled = createMemoizedSettledThreadSorter<EnvironmentThreadShell>();
  return (input: BetterT3SidebarThreadPartitionInput) => {
    const now = new Date().toISOString();
    const observation = inboxReturns.observe(input.workingShelfEnabled ? input.threads : null);
    const optimisticDrop = input.optimisticDrop;
    const partition = partitionThreadList({
      threads: input.threads,
      now,
      sortSettled,
      scopedProjectKeys: input.scopedProjectKeys,
      delegatedUnderParent: input.delegatedUnderParent,
      visibility: (thread) =>
        threadListVisibility(thread, {
          todoThreadKeys: input.todoThreadKeys,
        }),
      workingShelfEnabled: input.workingShelfEnabled,
      sortActiveBySend: input.sortActiveBySend,
      isWorking: observation.isWorking,
      inboxReturnAt: observation.returnedAt,
      overrideThread: (thread, threadKey) => {
        if (optimisticDrop?.key !== threadKey) {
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
              : input.workingShelfEnabled && isThreadWorking(projected)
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
          ? partition.activeThreads
          : orderItemsByPreferredIds({
              items: partition.activeThreads,
              preferredIds: optimisticDrop.order,
              getId: threadShellKey,
            }),
      draggableThreadKeys,
      snoozeNow: now,
      inboxReturnAt: observation.returnedAt,
    };
  };
}
