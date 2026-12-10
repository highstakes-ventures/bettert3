import {
  scheduledTaskKeepsThreadWaiting,
  type EnvironmentId,
  type ScheduledTask,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { threadRuntimeIsActive, type EnvironmentThreadShell } from "../state/models.ts";

type ScheduledThreadWait = Pick<
  ScheduledTask,
  "threadId" | "enabled" | "schedule" | "nextRunAt" | "pendingDispatchThreadIds"
>;

/** Follows existing schedule subscriptions, including changes while shelves are collapsed. */
export function createTimerThreadKeysAtom<E>(input: {
  readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly getTasksAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<
    AsyncResult.AsyncResult<{ readonly tasks: ReadonlyArray<ScheduledThreadWait> }, E>
  >;
}) {
  return Atom.make((get): ReadonlySet<string> => {
    const keys = new Set<string>();
    for (const environmentId of get(input.environmentIdsAtom)) {
      const tasks = Option.getOrNull(AsyncResult.value(get(input.getTasksAtom(environmentId))));
      for (const task of tasks?.tasks ?? []) {
        for (const threadId of new Set([task.threadId, ...(task.pendingDispatchThreadIds ?? [])])) {
          if (scheduledTaskKeepsThreadWaiting(task, threadId))
            keys.add(`${environmentId}:${threadId}`);
        }
      }
    }
    return keys;
  });
}

type InboxSectionThreadInput = Pick<
  EnvironmentThreadShell,
  | "hasActionableProposedPlan"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "interactionMode"
  | "latestRun"
  | "runtime"
  | "remoteWorking"
> & { readonly blockedOnThreadWait?: boolean | undefined };

/** The existing timer shelf is labelled Waiting; retain its key for saved expansion state. */
export function resolveBetterT3InboxThreadSection(
  thread: InboxSectionThreadInput,
  options: {
    readonly hasTimer: boolean;
    readonly workingShelfEnabled: boolean;
    readonly isWorking: boolean;
  },
): "active" | "timer" | "working" {
  const waiting =
    thread.runtime?.status === "idle" ||
    (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true);
  if (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    thread.runtime?.status === "failed" ||
    (thread.interactionMode === "plan" &&
      thread.hasActionableProposedPlan &&
      (waiting || !threadRuntimeIsActive(thread.runtime)))
  ) {
    return "active";
  }
  if (options.isWorking) {
    if (waiting) return "timer";
    return options.workingShelfEnabled ? "working" : "active";
  }
  return options.hasTimer ? "timer" : "active";
}
