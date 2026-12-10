import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import { threadListVisibility } from "@t3tools/client-runtime/state/thread-list-policy";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import {
  isListedThreadLineage,
  scheduledTaskKeepsThreadWaiting,
  type ScheduledTask,
} from "@t3tools/contracts";
import { isAutomaticThread } from "@t3tools/shared/threadAttention";
import type { SidebarSection } from "~/components/Sidebar.logic";
import type { SidebarThreadSummary } from "~/types";

export function resolveSidebarThreadSection(input: {
  readonly hasOpenTodo?: boolean;
  readonly snoozed: boolean;
  readonly settled: boolean;
  readonly pinned: boolean;
}): SidebarSection {
  if (input.hasOpenTodo) return "active";
  if (input.snoozed) return "snoozed";
  if (input.settled) return "settled";
  if (input.pinned) return "pinned";
  return "active";
}

export function isSidebarHiddenThread(thread: Pick<SidebarThreadSummary, "lineage">): boolean {
  return !isListedThreadLineage(thread.lineage);
}

export function isAutomaticSidebarThread(thread: {
  readonly source?: SidebarThreadSummary["source"];
}): boolean {
  return isAutomaticThread(thread.source ?? {});
}

/**
 * `delegatedUnderParent` holds the tasks linked environments run for a thread
 * the sidebar lists, by thread key; they show under that thread, as subagents do.
 */
export function filterSidebarV2VisibleThreads<
  T extends Pick<SidebarThreadSummary, "archivedAt" | "environmentId" | "id" | "lineage"> & {
    projectId: string;
    id?: string;
    source?: SidebarThreadSummary["source"];
  },
>(
  threads: readonly T[],
  scopedProjectKeys: ReadonlySet<string> | null,
  delegatedUnderParent: ReadonlySet<string> = new Set(),
  automatic?: {
    readonly environmentId: string | null;
    readonly todoThreadKeys?: ReadonlySet<string>;
  },
): T[] {
  const context = {
    automaticEnvironmentId: automatic?.environmentId ?? null,
    todoThreadKeys: automatic?.todoThreadKeys,
  };
  return threads.filter((thread) => {
    const visibility = threadListVisibility(thread, context);
    return (
      (visibility === "keep" ||
        (visibility !== "hide" &&
          thread.archivedAt === null &&
          !isShownUnderParent(
            { environmentId: thread.environmentId, threadId: thread.id },
            thread.lineage,
            delegatedUnderParent,
          ))) &&
      (scopedProjectKeys === null ||
        scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`))
    );
  });
}

type SidebarThreadStatus =
  | "approval"
  | "input"
  | "request"
  | "preparing"
  | "working"
  | "waiting"
  | "failed"
  | "limited"
  | "ready";

export function shouldRecedeSidebarThread(input: {
  status: SidebarThreadStatus;
  isUnread: boolean;
  isWoke: boolean;
  isActive: boolean;
  isSelected: boolean;
}): boolean {
  if (
    input.isActive ||
    input.isSelected ||
    input.status === "input" ||
    input.status === "request"
  ) {
    return false;
  }
  if (input.status === "preparing" || input.status === "working" || input.status === "waiting") {
    return true;
  }
  if (input.status === "ready" || input.status === "approval") {
    return !input.isUnread && !input.isWoke;
  }
  return false;
}

type ThreadStatusInput = Pick<
  SidebarThreadSummary,
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "interactionMode"
  | "latestRun"
  | "runtime"
  | "connectionPhase"
  | "remoteWorking"
> & {
  lastVisitedAt?: string | null | undefined;
  pendingBackgroundTasks?: SidebarThreadSummary["pendingBackgroundTasks"] | undefined;
  blockedOnThreadWait?: boolean | undefined;
};

type SidebarThreadStatusInput = Pick<
  SidebarThreadSummary,
  | "id"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "runtime"
  | "blockedOnThreadWait"
>;

export function resolveSidebarThreadStatus(
  thread: SidebarThreadStatusInput,
  scheduledTasks: ReadonlyArray<
    Pick<
      ScheduledTask,
      "threadId" | "enabled" | "schedule" | "nextRunAt" | "pendingDispatchThreadIds"
    >
  > = [],
): SidebarThreadStatus {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return "approval";
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return "input";
  }
  // A guest is waiting on the owner; the agent's own requests come first.
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return "request";
  }
  if (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true) {
    return "waiting";
  }
  if (thread.runtime?.status === "preparing") {
    return "preparing";
  }
  if (
    thread.runtime !== null &&
    ["queued", "starting", "running", "waiting"].includes(thread.runtime.status)
  ) {
    return "working";
  }
  if (thread.runtime?.status === "idle") {
    return "waiting";
  }
  if (thread.runtime?.status === "failed") {
    return thread.runtime.lastErrorClass === "usage_limit" ? "limited" : "failed";
  }
  if (scheduledTasks.some((task) => scheduledTaskKeepsThreadWaiting(task, thread.id))) {
    return "waiting";
  }
  return "ready";
}

/** Sidebar row status: a failure the user has already opened settles to ready, like Done. */
export function resolveSidebarRowStatus(
  thread: ThreadStatusInput & SidebarThreadStatusInput,
  scheduledTasks: Parameters<typeof resolveSidebarThreadStatus>[1] = [],
): SidebarThreadStatus {
  const status = resolveSidebarThreadStatus(thread, scheduledTasks);
  // A runtime failure without a failed run has nothing to date it, so it stays.
  if (status !== "failed" || thread.latestRun?.status !== "failed") return status;
  return hasUnseenRunFailure(thread) ? status : "ready";
}

/**
 * The dot on a closed boring-sidebar folder: the most urgent state among its
 * hidden threads. Waiting threads stay quiet, like their rows.
 */
export function resolveSidebarFolderDot(
  threads: ReadonlyArray<ThreadStatusInput & SidebarThreadStatusInput>,
): "attention" | "failed" | "unread" | "working" | null {
  const statuses = new Set(threads.map((thread) => resolveSidebarThreadStatus(thread)));
  if (
    statuses.has("input") ||
    statuses.has("approval") ||
    statuses.has("request") ||
    statuses.has("limited")
  ) {
    return "attention";
  }
  if (statuses.has("failed")) return "failed";
  // Rows show Done only for ready threads, so the dot follows the same rule.
  const hasUnread = threads.some(
    (thread) => resolveSidebarRowStatus(thread) === "ready" && hasUnseenCompletion(thread),
  );
  if (hasUnread) return "unread";
  if (statuses.has("working") || statuses.has("preparing")) return "working";
  return null;
}
