import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  isThreadWorking,
  resolveInboxThreadSection,
  sortInboxThreadsByReturn,
  sortWorkingThreadsBySend,
  type createInboxReturnTracker,
} from "@t3tools/client-runtime/state/thread-inbox";
import { threadListPlacement } from "@t3tools/client-runtime/state/thread-list-policy";
import { threadMatchesSection } from "@t3tools/client-runtime/state/thread-sections";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import {
  sortActiveThreadsByOrderKey as sortThreadsForSidebar,
  sortPinnedThreadsByOrderKey as sortPinnedThreadsForSidebar,
  sortSettledThreads,
} from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts";

import {
  applySidebarThreadDrop,
  orderItemsByPreferredIds,
  resolveSidebarReorderableThreadKeys,
  type SidebarSection,
} from "~/components/Sidebar.logic";
import {
  filterSidebarV2VisibleThreads,
  resolveSidebarThreadSection,
} from "./sidebarLogicExtensions";

interface BetterT3SidebarOptimisticDrop {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
}

interface BetterT3SidebarThreadPartitionInput {
  readonly timerThreadKeys: ReadonlySet<string>;
  readonly todoThreadKeys: ReadonlySet<string>;
  readonly sectionFilter: string | null;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly primaryEnvironmentId: EnvironmentId | null;

  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: BetterT3SidebarOptimisticDrop | null;
  readonly workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  readonly clockKey: string;
}

function firstValidTimestampMs(...candidates: ReadonlyArray<string | null | undefined>): number {
  for (const candidate of candidates) {
    if (candidate == null) continue;
    const parsed = Date.parse(candidate);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function threadShellKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function partitionBetterT3SidebarThreads(
  input: BetterT3SidebarThreadPartitionInput,
  inboxReturns: ReturnType<typeof createInboxReturnTracker>,
) {
  const {
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend,
  } = input;
  const preciseNow = new Date().toISOString();
  const visible = filterSidebarV2VisibleThreads(threads, scopedProjectKeys, delegatedUnderParent, {
    environmentId: input.primaryEnvironmentId,
    todoThreadKeys: input.todoThreadKeys,
  }).filter((thread) => threadMatchesSection(input.sectionFilter, input.projectByKey, thread));
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  const pinned: EnvironmentThreadShell[] = [];
  const active: EnvironmentThreadShell[] = [];
  const timer: EnvironmentThreadShell[] = [];
  const working: EnvironmentThreadShell[] = [];
  const sections = { active, timer, working };
  const inbox = (thread: EnvironmentThreadShell, hasTimer: boolean, manuallyMoved = false) =>
    sections[
      resolveInboxThreadSection(thread, {
        hasTimer,
        workingShelfEnabled,
        isWorking: manuallyMoved ? isThreadWorking(thread) : inboxObservation.isWorking(thread),
      })
    ];
  const snoozed: EnvironmentThreadShell[] = [];
  const settled: EnvironmentThreadShell[] = [];
  const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
    threads: visible,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  for (const thread of visible) {
    const { hasOpenTodo, hasTimer } = threadListPlacement(thread, input);
    const configLoaded = serverConfigs.has(thread.environmentId);
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (optimisticDrop?.key === threadKey) {
      const projected = applySidebarThreadDrop(
        thread,
        optimisticDrop.section,
        optimisticDrop.occurredAt,
        optimisticDrop.assignedKeys.get(threadKey),
      );
      (optimisticDrop.section === "pinned"
        ? pinned
        : optimisticDrop.section === "settled"
          ? settled
          : inbox(projected, hasTimer, true)
      ).push(
        optimisticDrop.clearsSnooze
          ? projected
          : { ...projected, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
      );
    } else {
      const section = resolveSidebarThreadSection({
        hasOpenTodo,
        snoozed: configLoaded && effectiveSnoozed(thread, { now: preciseNow }),
        settled: configLoaded && thread.settledOverride === "settled",
        pinned: thread.pinnedAt != null,
      });
      (section === "snoozed"
        ? snoozed
        : section === "settled"
          ? settled
          : section === "pinned"
            ? pinned
            : inbox(thread, hasTimer)
      ).push(thread);
    }
  }
  // Availability gates dragging only; sorting must stay consistent across clients.
  const sortedPinned = sortPinnedThreadsForSidebar(pinned);
  const sortedActive = sortActiveBySend
    ? sortWorkingThreadsBySend(active)
    : workingShelfEnabled
      ? sortInboxThreadsByReturn(active, inboxObservation.returnedAt)
      : sortThreadsForSidebar(active);
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? sortedPinned
        : orderItemsByPreferredIds({
            items: sortedPinned,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    draggableThreadKeys,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? sortedActive
        : orderItemsByPreferredIds({
            items: sortedActive,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    timerThreads: sortWorkingThreadsBySend(timer),
    workingThreads: sortWorkingThreadsBySend(working),
    snoozedThreads: snoozed.toSorted(
      (left, right) =>
        firstValidTimestampMs(left.snoozedUntil ?? null) -
        firstValidTimestampMs(right.snoozedUntil ?? null),
    ),
    settledThreads: sortSettledThreads(settled),
    visibleThreads: visible,
    snoozeNow: preciseNow,
    inboxReturnAt: inboxObservation.returnedAt,
  };
}

export function createBetterT3SidebarPartitioner(
  inboxReturns: ReturnType<typeof createInboxReturnTracker>,
) {
  return (input: BetterT3SidebarThreadPartitionInput) =>
    partitionBetterT3SidebarThreads(input, inboxReturns);
}
