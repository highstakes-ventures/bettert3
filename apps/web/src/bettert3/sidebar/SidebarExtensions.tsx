import type { DragOverEvent } from "@dnd-kit/core";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  groupThreadsBySection,
  resolveThreadSectionDrop,
} from "@t3tools/client-runtime/state/thread-sections";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuItem,
  type ContextMenuSource,
  type EnvironmentId,
  type ResolvedKeybindingsConfig,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useEffect, useState, type MouseEventHandler, type ReactNode, type RefObject } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { type createSidebarCollisionDetection } from "~/components/Sidebar.drag";
import { threadShortcutContext } from "~/components/Sidebar.logic";
import { useSidebarShelves } from "~/components/Sidebar.shelves";
import type { SnoozePreset } from "~/components/Sidebar.snooze";
import { SnoozeMenu } from "~/components/SnoozeMenu";
import { AutomaticChatsSection } from "~/components/sidebar/AutomaticChatsSection";
import { SidebarSectionHeader } from "~/components/sidebar/SidebarListMarkers";
import { SidebarThreadUndoNotice } from "~/components/sidebar/SidebarThreadUndoNotice";
import {
  SectionViewMenu,
  renderThreadSectionItems,
  threadSectionMenuItems,
  useSidebarThreadSections,
} from "~/components/sidebar/ThreadSections";
import { TooltipProvider } from "~/components/ui/tooltip";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "~/shortcuts/dispatcher";
import { timerThreadKeysAtom } from "~/state/presentation";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { todoThreadKeysAtom } from "~/state/todos";
import { resolveSidebarCategoryTarget } from "./sidebarDragExtensions";

export { SectionViewMenu };

export function SidebarHoverBoundary({
  onMouseLeave,
  children,
}: {
  onMouseLeave: MouseEventHandler<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <div className="contents" onMouseLeave={onMouseLeave}>
      <TooltipProvider delay={150} closeDelay={0} timeout={400}>
        {children}
      </TooltipProvider>
    </div>
  );
}

export interface SidebarBetterT3ThreadsInput {
  readonly partition: {
    readonly timerThreadKeys: ReadonlySet<string>;
    readonly todoThreadKeys: ReadonlySet<string>;
    readonly sectionFilter: string | null;
    readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
    readonly primaryEnvironmentId: EnvironmentId | null;
  };
  readonly shelves: {
    readonly settledShelfExpanded: boolean;
    readonly snoozedShelfExpanded: boolean;
    readonly workingShelfExpanded: boolean;
    readonly timerShelfExpanded: boolean;
    readonly toggleSettledShelf: () => void;
    readonly toggleSnoozedShelf: () => void;
    readonly toggleWorkingShelf: () => void;
    readonly toggleTimerShelf: () => void;
  };
}

export function useSidebarBetterT3State(input: {
  isMobile: boolean;
  projects: readonly EnvironmentProject[];
  scopedProjectKeys: ReadonlySet<string> | null;
  projectByKey: ReadonlyMap<string, EnvironmentProject>;
  primaryEnvironmentId: EnvironmentId | null;
}) {
  const timerThreadKeys = useAtomValue(timerThreadKeysAtom);
  const todoThreadKeys = useAtomValue(todoThreadKeysAtom);
  const { expandedShelf, toggleShelf, onThreadOpen, onMouseLeave } = useSidebarShelves(
    input.isMobile,
  );
  const {
    sectionGrouping,
    sectionFilter,
    collapsedThreadSections,
    sectionProjects,
    assignThreadSection,
  } = useSidebarThreadSections(input.projects, input.scopedProjectKeys);
  const shelves = {
    settledShelfExpanded: expandedShelf === "settled",
    snoozedShelfExpanded: expandedShelf === "snoozed",
    workingShelfExpanded: expandedShelf === "working",
    timerShelfExpanded: expandedShelf === "timer",
    toggleSettledShelf: () => toggleShelf("settled"),
    toggleSnoozedShelf: () => toggleShelf("snoozed"),
    toggleWorkingShelf: () => toggleShelf("working"),
    toggleTimerShelf: () => toggleShelf("timer"),
  };
  const threadsInput: SidebarBetterT3ThreadsInput = {
    partition: {
      timerThreadKeys,
      todoThreadKeys,
      sectionFilter,
      projectByKey: input.projectByKey,
      primaryEnvironmentId: input.primaryEnvironmentId,
    },
    shelves,
  };
  return {
    threadsInput,
    shelves,
    onThreadOpen,
    onMouseLeave,
    automaticShelfOpen: expandedShelf === "automatic",
    toggleAutomaticShelf: () => toggleShelf("automatic"),
    sectionGrouping,
    isSectionGrouped: sectionGrouping === "section",
    sectionFilter,
    collapsedThreadSections,
    sectionProjects,
    assignThreadSection,
  };
}

type SidebarBetterT3State = ReturnType<typeof useSidebarBetterT3State>;

export function isSidebarSnoozeMenuOpenInDom(): boolean {
  return Boolean(document.querySelector("[data-snooze-menu]"));
}

export function useSidebarKeyboardSnooze(input: {
  routeThreadRef: ScopedThreadRef | null;
  routeThreadKey: string | null;
  readThreadShell: (threadRef: ScopedThreadRef) => EnvironmentThreadShell | null;
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  snoozeNow: string;
  keybindings: ResolvedKeybindingsConfig;
  showJumpHints: boolean;
  attemptSnooze: (threadRef: ScopedThreadRef, preset: Pick<SnoozePreset, "snoozedUntil">) => void;
}) {
  const { routeThreadRef, keybindings } = input;
  const [keyboardSnoozeThread, setKeyboardSnoozeThread] = useState<ScopedThreadRef | null>(null);
  const canOperateRouteThread = useEnvironmentScope(
    routeThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const snoozeRouteThread = routeThreadRef ? input.readThreadShell(routeThreadRef) : null;
  const canSnoozeRouteThread = Boolean(
    routeThreadRef &&
    snoozeRouteThread &&
    canOperateRouteThread &&
    input.serverConfigs.get(routeThreadRef.environmentId)?.environment.capabilities.threadSnooze ===
      true &&
    canSnooze(snoozeRouteThread, { now: input.snoozeNow }),
  );
  if (
    keyboardSnoozeThread !== null &&
    (!canSnoozeRouteThread || scopedThreadKey(keyboardSnoozeThread) !== input.routeThreadKey)
  ) {
    setKeyboardSnoozeThread(null);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for keyboard snooze shortcut
  useEffect(() => {
    const onBubbleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        isCommandPaletteOpen() ||
        isModelPickerOpen() ||
        isSidebarSnoozeMenuOpenInDom()
      ) {
        return;
      }
      if (isInsideKeybindingCapture(event.target)) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) => candidate === "thread.snooze",
        readContext: () => threadShortcutContext(routeThreadRef),
      });
      if (command !== "thread.snooze") return;
      if (blockConfirmationShortcut(event)) return;
      if (!routeThreadRef || !canSnoozeRouteThread) return;
      event.preventDefault();
      event.stopPropagation();
      setKeyboardSnoozeThread(routeThreadRef);
    };
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => window.removeEventListener("keydown", onBubbleKeyDown);
  }, [canSnoozeRouteThread, keybindings, routeThreadRef]);

  const snoozeShortcutLabel =
    canSnoozeRouteThread &&
    !threadShortcutContext(routeThreadRef).terminalFocus &&
    keyboardSnoozeThread === null &&
    !isCommandPaletteOpen() &&
    !isModelPickerOpen() &&
    input.showJumpHints
      ? shortcutLabelForCommand(keybindings, "thread.snooze", {
          platform: navigator.platform,
          context: threadShortcutContext(routeThreadRef),
        })
      : null;

  return {
    snoozeShortcutLabel,
    menuProps: {
      environmentId: keyboardSnoozeThread?.environmentId ?? null,
      open:
        keyboardSnoozeThread !== null &&
        scopedThreadKey(keyboardSnoozeThread) === input.routeThreadKey &&
        canSnoozeRouteThread,
      onOpenChange: (open: boolean) => {
        if (!open) setKeyboardSnoozeThread(null);
      },
      onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => {
        if (keyboardSnoozeThread) input.attemptSnooze(keyboardSnoozeThread, preset);
      },
    },
  };
}

export function SidebarKeyboardSnoozeMenu(props: {
  environmentId: EnvironmentId | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (preset: Pick<SnoozePreset, "snoozedUntil">) => void;
  timestampFormat: TimestampFormat;
  anchor: RefObject<HTMLElement | null>;
}) {
  return <SnoozeMenu {...props} />;
}

export function useSidebarCategoryDrag(input: {
  betterT3: SidebarBetterT3State;
  activeThreads: readonly EnvironmentThreadShell[];
  dragState: { readonly activeKey: string } | null;
  isContextDrag: boolean;
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  checkThreadOperations: (threads: readonly EnvironmentThreadShell[]) => boolean;
  threadListRef: RefObject<HTMLUListElement | null>;
  threadByKeyRef: RefObject<ReadonlyMap<string, EnvironmentThreadShell>>;
  contextDragKeyRef: RefObject<string | null>;
}) {
  const { betterT3 } = input;
  const [categoryDragState, setCategoryDragState] = useState<{
    readonly activeKey: string;
    readonly targetCategoryKey: string | null;
    readonly expandedCategoryKeys: readonly string[];
  } | null>(null);
  if (input.dragState === null && categoryDragState !== null) {
    setCategoryDragState(null);
  }
  const activeCategoryState =
    input.dragState !== null && categoryDragState?.activeKey === input.dragState.activeKey
      ? categoryDragState
      : null;
  if (input.isContextDrag && activeCategoryState?.targetCategoryKey != null) {
    setCategoryDragState({ ...activeCategoryState, targetCategoryKey: null });
  }

  const categoryGroups = groupThreadsBySection(betterT3.sectionProjects, input.activeThreads, {
    includeEmpty: true,
  });

  const resolveCategoryAtPoint = (point: { x: number; y: number }) => {
    const list = input.threadListRef.current;
    const source = input.threadByKeyRef.current.get(input.contextDragKeyRef.current ?? "");
    if (!list || !source) return null;
    const listRect = list.getBoundingClientRect();
    const viewport = list.closest('[data-slot="scroll-area-viewport"]')?.getBoundingClientRect();
    const shelf = list
      .querySelector(
        '[data-testid="sidebar-timer-header"], [data-testid="sidebar-working-header"], [data-testid="sidebar-snoozed-header"], [data-testid="sidebar-settled-header"]',
      )
      ?.getBoundingClientRect();
    const headings = Array.from(
      list.querySelectorAll<HTMLElement>("[data-category-key]"),
      (node) => ({
        key: node.dataset.categoryKey!,
        top: node.getBoundingClientRect().top,
      }),
    );
    const key = resolveSidebarCategoryTarget(point, headings, {
      left: listRect.left,
      right: listRect.right,
      top: Math.max(listRect.top, viewport?.top ?? listRect.top),
      bottom: Math.min(shelf?.top ?? listRect.bottom, viewport?.bottom ?? listRect.bottom),
    });
    const target = categoryGroups.find((group) => group.key === key);
    return target && resolveThreadSectionDrop(source, target.project, target.section?.id ?? null)
      ? target
      : null;
  };

  const dropAtPoint = (point: { x: number; y: number }): boolean => {
    if (!betterT3.isSectionGrouped) return false;
    const source = input.threadByKeyRef.current.get(input.contextDragKeyRef.current ?? "");
    const target = resolveCategoryAtPoint(point);
    if (source && target && input.checkThreadOperations([source])) {
      betterT3.assignThreadSection(
        scopeThreadRef(source.environmentId, source.id),
        target.section?.id ?? null,
      );
    }
    return true;
  };

  const categoryDrag =
    betterT3.isSectionGrouped && input.dragState !== null && !input.isContextDrag;
  // Heading targets share the sortable context so the lifted chat keeps its
  // normal pointer transform while hovering a category instead of a chat.
  const sortableCategoryIds = betterT3.isSectionGrouped
    ? categoryGroups.map((group) => `category:${group.key}`)
    : [];
  const categoryDropTarget = (() => {
    const targetCategoryKey = activeCategoryState?.targetCategoryKey ?? null;
    if (!categoryDrag || input.dragState === null || targetCategoryKey === null) {
      return null;
    }
    const source = input.threadByKey.get(input.dragState.activeKey);
    const target = categoryGroups.find((group) => group.key === targetCategoryKey);
    if (!source || !target) return null;
    const assignment = resolveThreadSectionDrop(source, target.project, target.section?.id ?? null);
    return assignment ? target : null;
  })();
  const categoryTargets = (() => {
    const targets = new Map<string, (typeof categoryGroups)[number]>();
    for (const group of categoryGroups) {
      targets.set(`category:${group.key}`, group);
    }
    return targets;
  })();

  const handleDragOver = (event: DragOverEvent): boolean => {
    if (!betterT3.isSectionGrouped) return false;
    const activeKey = String(event.active.id);
    const target = event.over ? categoryTargets.get(String(event.over.id)) : undefined;
    setCategoryDragState((current) => {
      const base =
        current !== null && current.activeKey === activeKey
          ? current
          : { activeKey, targetCategoryKey: null, expandedCategoryKeys: [] };
      const targetCategoryKey = target?.key ?? null;
      return base.targetCategoryKey === targetCategoryKey
        ? base
        : {
            ...base,
            targetCategoryKey,
            // Do not collapse earlier targets under a stationary pointer.
            expandedCategoryKeys:
              targetCategoryKey !== null && !base.expandedCategoryKeys.includes(targetCategoryKey)
                ? [...base.expandedCategoryKeys, targetCategoryKey]
                : base.expandedCategoryKeys,
          };
    });
    return true;
  };

  const detectCollision = (
    args: Parameters<ReturnType<typeof createSidebarCollisionDetection>>[0],
  ) => {
    const target = args.pointerCoordinates ? resolveCategoryAtPoint(args.pointerCoordinates) : null;
    // Keep the card following the pointer in gaps and over invalid targets.
    // The source is a no-op drop target and never shows an insertion line.
    return [{ id: target ? `category:${target.key}` : args.active.id }];
  };

  const withSortableIds = (ids: string[]): string[] =>
    sortableCategoryIds.length === 0 ? ids : [...ids, ...sortableCategoryIds];

  const renderItems = (
    handleNewThread: (
      projectRef: ScopedProjectRef,
      options?: { sectionId?: string | null },
    ) => Promise<unknown>,
    renderThread: (thread: EnvironmentThreadShell) => ReactNode,
  ): ReactNode[] =>
    renderThreadSectionItems({
      groups: categoryGroups,
      filter: betterT3.sectionFilter,
      collapsedKeys: betterT3.collapsedThreadSections,
      showProject: betterT3.sectionProjects.length > 1,
      drag:
        categoryDrag && input.dragState !== null
          ? {
              source: input.threadByKey.get(input.dragState.activeKey),
              expandedKeys: activeCategoryState?.expandedCategoryKeys ?? [],
              targetKey: categoryDropTarget?.key ?? null,
            }
          : null,
      onNewThread: (project, sectionId) => {
        void handleNewThread(scopeProjectRef(project.environmentId, project.id), {
          sectionId,
        });
      },
      renderThread,
    });

  return {
    dropAtPoint,
    withSortableIds,
    handleDragOver,
    detectCollision,
    renderItems,
  };
}

type SidebarSectionMenuAction = "clear-section" | `assign-section:${string}`;

export function showSidebarThreadContextMenu<TAction extends string>(
  contextMenu: {
    show: <T extends string>(
      items: readonly ContextMenuItem<T>[],
      position?: { x: number; y: number },
      source?: ContextMenuSource,
    ) => Promise<T | null>;
  },
  project: EnvironmentProject | undefined,
  thread: EnvironmentThreadShell,
  items: readonly ContextMenuItem<TAction>[],
  position?: { x: number; y: number },
  source?: ContextMenuSource,
): Promise<TAction | SidebarSectionMenuAction | null> {
  const sectionItems = threadSectionMenuItems(
    project,
    thread,
    readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  ) as ReadonlyArray<ContextMenuItem<SidebarSectionMenuAction>>;
  return contextMenu.show<TAction | SidebarSectionMenuAction>(
    [...sectionItems, ...items],
    position,
    source,
  );
}

export function tryHandleSidebarSectionContextMenuAction(
  action: string,
  input: {
    thread: EnvironmentThreadShell;
    threadRef: ScopedThreadRef;
    checkThreadOperations: (threads: readonly EnvironmentThreadShell[]) => boolean;
    assignThreadSection: (threadRef: ScopedThreadRef, sectionId: string | null) => void;
  },
): action is SidebarSectionMenuAction {
  if (action !== "clear-section" && !action.startsWith("assign-section:")) {
    return false;
  }
  if (!input.checkThreadOperations([input.thread])) return true;
  input.assignThreadSection(
    input.threadRef,
    action === "clear-section" ? null : action.slice("assign-section:".length),
  );
  return true;
}

export function SidebarTimerShelfHeader({
  count,
  shelves,
}: {
  count: number;
  shelves: SidebarBetterT3ThreadsInput["shelves"];
}) {
  const gt = useGT();
  const expanded = shelves.timerShelfExpanded;
  return (
    <SidebarSectionHeader
      marker="timer-header"
      count={count}
      className="mt-auto"
      label={expanded ? gt`Waiting` : gt`Waiting (${{ count }})`}
      toggle={{
        expanded,
        onToggle: shelves.toggleTimerShelf,
      }}
    />
  );
}

export function SidebarListFooterExtensions({
  betterT3,
  onAutomaticLayoutChange,
}: {
  betterT3: SidebarBetterT3State;
  onAutomaticLayoutChange: () => void;
}) {
  return (
    <>
      <li className="list-none empty:hidden">
        <SidebarThreadUndoNotice />
      </li>
      <AutomaticChatsSection
        expanded={betterT3.automaticShelfOpen}
        onToggle={betterT3.toggleAutomaticShelf}
        onLayoutChange={onAutomaticLayoutChange}
        onThreadOpen={betterT3.onThreadOpen}
      />
    </>
  );
}
