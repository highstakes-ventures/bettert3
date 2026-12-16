import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { adjacentGroupMembers, threadGroupRows } from "@t3tools/client-runtime/state/thread-groups";
import {
  isThreadWorking,
  resolveInboxThreadSection,
  sortInboxThreadsByReturn,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import { threadListPlacement } from "@t3tools/client-runtime/state/thread-list-policy";
import { sortActiveThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import { isAutomaticThread, threadNeedsUserAttention } from "@t3tools/shared/threadAttention";

export interface ThreadListV2TimerShelfItem {
  readonly type: "v2-timer-shelf";
  readonly key: "v2-timer-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export type BetterT3ThreadListV2ListItem = ThreadListV2TimerShelfItem;

export interface BetterT3ThreadListV2LayoutFields {
  readonly timerCount: number;
  readonly timerShelfHeaderIndex: number | null;
}

export function isBetterT3ThreadListV2ListItem(value: {
  readonly type: string;
}): value is BetterT3ThreadListV2ListItem {
  return value.type === "v2-timer-shelf";
}

export function betterT3ThreadListV2ItemsAreEqual(
  previous: { readonly type: string },
  item: BetterT3ThreadListV2ListItem,
): boolean {
  if (!isBetterT3ThreadListV2ListItem(previous) || previous.type !== item.type) {
    return false;
  }
  return (
    previous.count === item.count &&
    previous.expanded === item.expanded &&
    previous.disabled === item.disabled
  );
}

export function filterBetterT3VisibleThreads<T extends Pick<EnvironmentThreadShell, "source">>(
  threads: readonly T[],
): T[] {
  return threads.filter(
    (thread) =>
      !(
        thread.source.backgroundWorkflowId !== undefined && !threadNeedsUserAttention(thread.source)
      ) && !isAutomaticThread(thread.source),
  );
}

export function buildBetterT3TimerShelfListItems<TEntry>(
  threadItems: readonly TEntry[],
  input: {
    readonly timerCount?: number;
    readonly timerShelfHeaderIndex?: number | null;
    readonly timerEnd: number;
    readonly timerShelfExpanded?: boolean;
    readonly disabled: boolean;
  },
): Array<TEntry | ThreadListV2TimerShelfItem> {
  const timerCount = input.timerCount ?? 0;
  const timerShelfHeaderIndex = input.timerShelfHeaderIndex ?? null;
  if (timerShelfHeaderIndex === null || timerCount <= 0) {
    return [];
  }
  return [
    {
      type: "v2-timer-shelf",
      key: "v2-timer-shelf",
      count: timerCount,
      expanded: input.timerShelfExpanded === true,
      disabled: input.disabled,
    },
    ...threadItems.slice(timerShelfHeaderIndex, input.timerEnd),
  ];
}

export function partitionBetterT3TimerThreads(input: {
  readonly activeThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly workingThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly timerThreadKeys?: ReadonlySet<string>;
  readonly timerShelfExpanded?: boolean;
  readonly workingShelfEnabled: boolean;
  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;
  readonly inboxReturnAt?: (thread: EnvironmentThreadShell) => number | undefined;
  readonly selectedThreadKey: string | null;
}): {
  readonly activeThreads: EnvironmentThreadShell[];
  readonly workingThreads: EnvironmentThreadShell[];
  readonly timerCount: number;
  readonly visibleTimerThreads: EnvironmentThreadShell[];
} {
  const timerThreads: EnvironmentThreadShell[] = [];
  const activeThreads: EnvironmentThreadShell[] = [];
  const workingThreads: EnvironmentThreadShell[] = [];
  const checkWorking = input.isWorking ?? isThreadWorking;
  for (const thread of input.activeThreads) {
    const section = resolveInboxThreadSection(thread, {
      hasTimer: threadListPlacement(thread, input).hasTimer,
      workingShelfEnabled: input.workingShelfEnabled,
      isWorking: checkWorking(thread),
    });
    if (section === "timer") timerThreads.push(thread);
    else activeThreads.push(thread);
  }
  let promotedToActive = false;
  for (const thread of input.workingThreads) {
    const section = resolveInboxThreadSection(thread, {
      hasTimer: threadListPlacement(thread, input).hasTimer,
      workingShelfEnabled: input.workingShelfEnabled,
      isWorking: checkWorking(thread),
    });
    if (section === "timer") timerThreads.push(thread);
    else if (section === "active") {
      activeThreads.push(thread);
      promotedToActive = true;
    } else workingThreads.push(thread);
  }
  const orderedActive = promotedToActive
    ? [
        ...adjacentGroupMembers(
          input.workingShelfEnabled
            ? sortInboxThreadsByReturn(activeThreads, input.inboxReturnAt)
            : sortActiveThreadsByOrderKey(activeThreads),
          true,
        ),
      ]
    : activeThreads;
  const orderedTimer = [...adjacentGroupMembers(sortWorkingThreadsBySend(timerThreads), true)];
  const visibleTimerThreads =
    input.timerShelfExpanded === true
      ? orderedTimer
      : orderedTimer.filter(
          (thread) => `${thread.environmentId}:${thread.id}` === input.selectedThreadKey,
        );
  return {
    activeThreads: orderedActive,
    workingThreads,
    timerCount: orderedTimer.length,
    visibleTimerThreads,
  };
}

export function buildBetterT3TimerItems(
  visibleTimerThreads: ReadonlyArray<EnvironmentThreadShell>,
  resolveWokeAt: (thread: EnvironmentThreadShell) => string | null,
) {
  const outlines = threadGroupRows(visibleTimerThreads);
  return visibleTimerThreads.map((thread) => ({
    thread,
    outline: outlines.get(thread),
    variant: "card" as const,
    snoozed: false,
    pinned: false,
    wokeAt: resolveWokeAt(thread),
    isLast: false,
  }));
}
