import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isThreadWorking,
  resolveInboxThreadSection,
  sortInboxThreadsByReturn,
  sortWorkingThreadsBySend,
} from "@t3tools/client-runtime/state/thread-inbox";
import { threadListPlacement } from "@t3tools/client-runtime/state/thread-list-policy";
import { groupThreadsBySection } from "@t3tools/client-runtime/state/thread-sections";
import { sortActiveThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import type { ProjectSection } from "@t3tools/contracts";
import { isAutomaticThread, threadNeedsUserAttention } from "@t3tools/shared/threadAttention";

export interface ThreadListV2SectionItem {
  readonly type: "v2-section";
  readonly key: string;
  readonly project: EnvironmentProject;
  readonly section: ProjectSection | null;
  readonly count: number;
  readonly collapsed: boolean;
}

export interface ThreadListV2SectionViewItem {
  readonly type: "v2-section-view";
  readonly key: string;
  readonly grouped: boolean;
}

export interface ThreadListV2TimerShelfItem {
  readonly type: "v2-timer-shelf";
  readonly key: "v2-timer-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export type BetterT3ThreadListV2ListItem =
  | ThreadListV2SectionItem
  | ThreadListV2SectionViewItem
  | ThreadListV2TimerShelfItem;

export interface BetterT3ThreadListV2LayoutFields {
  readonly timerCount: number;
  readonly timerShelfHeaderIndex: number | null;
}

export function isBetterT3ThreadListV2ListItem(value: {
  readonly type: string;
}): value is BetterT3ThreadListV2ListItem {
  return (
    value.type === "v2-section" ||
    value.type === "v2-section-view" ||
    value.type === "v2-timer-shelf"
  );
}

export function betterT3ThreadListV2ItemsAreEqual(
  previous: { readonly type: string },
  item: BetterT3ThreadListV2ListItem,
): boolean {
  if (!isBetterT3ThreadListV2ListItem(previous) || previous.type !== item.type) {
    return false;
  }
  switch (item.type) {
    case "v2-section-view":
      return previous.type === "v2-section-view" && previous.grouped === item.grouped;
    case "v2-section":
      return (
        previous.type === "v2-section" &&
        previous.key === item.key &&
        previous.project === item.project &&
        previous.section === item.section &&
        previous.count === item.count &&
        previous.collapsed === item.collapsed
      );
    case "v2-timer-shelf":
      return (
        previous.type === "v2-timer-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
  }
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

type ThreadRowEntryLike = {
  readonly type: "v2-thread";
  readonly item: {
    readonly thread: EnvironmentThreadShell;
    readonly pinned: boolean;
    readonly outline?: unknown;
  };
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
};

function isThreadRowEntry<TEntry extends { readonly type: string }>(
  entry: TEntry,
): entry is Extract<TEntry, ThreadRowEntryLike> {
  return entry.type === "v2-thread";
}

export function buildBetterT3SectionActiveListItems<TEntry extends { readonly type: string }>(
  activeItems: readonly TEntry[],
  input: {
    readonly sectionProjects?: readonly EnvironmentProject[];
    readonly sectionGrouping?: boolean;
    readonly collapsedThreadSections?: readonly string[];
  },
): Array<TEntry | ThreadListV2SectionItem | ThreadListV2SectionViewItem> {
  const result: Array<TEntry | ThreadListV2SectionItem | ThreadListV2SectionViewItem> = [];
  if (input.sectionProjects?.some((project) => project.sections !== undefined)) {
    result.push({
      type: "v2-section-view",
      key: "v2-section-view",
      grouped: input.sectionGrouping === true,
    });
  }
  if (input.sectionGrouping && input.sectionProjects) {
    const activeRows = activeItems.filter(
      (entry): entry is Extract<TEntry, ThreadRowEntryLike> =>
        isThreadRowEntry(entry) && !entry.item.pinned && entry.item.outline === undefined,
    );
    const rowByThread = new Map(activeRows.map((entry) => [entry.item.thread, entry]));
    result.push(
      ...activeItems.filter(
        (entry) =>
          !isThreadRowEntry(entry) || entry.item.pinned || entry.item.outline !== undefined,
      ),
    );
    for (const group of groupThreadsBySection(
      input.sectionProjects,
      activeRows.map((entry) => entry.item.thread),
    )) {
      if (group.section === null && group.threads.length === 0) continue;
      const collapsed = input.collapsedThreadSections?.includes(group.key) === true;
      result.push({
        type: "v2-section",
        key: group.key,
        project: group.project,
        section: group.section,
        count: group.threads.length,
        collapsed,
      });
      if (!collapsed) {
        for (const thread of group.threads) {
          const entry = rowByThread.get(thread);
          if (entry) result.push({ ...entry, canMoveUp: false, canMoveDown: false });
        }
      }
    }
    const knownProjects = new Set(
      input.sectionProjects.map((project) => `${project.environmentId}:${project.id}`),
    );
    result.push(
      ...activeRows.filter(
        (entry) =>
          !knownProjects.has(`${entry.item.thread.environmentId}:${entry.item.thread.projectId}`),
      ),
    );
  } else {
    result.push(...activeItems);
  }
  return result;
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
    if (thread.group) {
      activeThreads.push(thread);
      continue;
    }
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
    if (thread.group) {
      activeThreads.push(thread);
      promotedToActive = true;
      continue;
    }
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
    ? input.workingShelfEnabled
      ? sortInboxThreadsByReturn(activeThreads, input.inboxReturnAt)
      : sortActiveThreadsByOrderKey(activeThreads)
    : activeThreads;
  const orderedTimer = sortWorkingThreadsBySend(timerThreads);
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
  return visibleTimerThreads.map((thread) => ({
    thread,
    variant: "card" as const,
    snoozed: false,
    pinned: false,
    wokeAt: resolveWokeAt(thread),
    isLast: false,
  }));
}
