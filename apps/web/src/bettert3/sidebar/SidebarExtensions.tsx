import type { DragOverEvent } from "@dnd-kit/core";
import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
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
  type EnvironmentId,
  type ResolvedKeybindingsConfig,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import {
  useState,
  type Dispatch,
  type MouseEventHandler,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";

import {
  createSidebarCollisionDetection,
  resolveSidebarCategoryTarget,
} from "~/components/Sidebar.drag";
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
import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { threadShortcutContext } from "~/components/Sidebar.logic";
import { shortcutLabelForCommand } from "~/keybindings";
import { timerThreadKeysAtom } from "~/state/presentation";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { todoThreadKeysAtom } from "~/state/todos";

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

export function useSidebarBetterT3State(input: {
  isMobile: boolean;
  projects: readonly EnvironmentProject[];
  scopedProjectKeys: ReadonlySet<string> | null;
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
  return {
    timerThreadKeys,
    todoThreadKeys,
    expandedShelf,
    toggleShelf,
    onThreadOpen,
    onMouseLeave,
    automaticShelfOpen: expandedShelf === "automatic",
    toggleAutomaticShelf: () => toggleShelf("automatic"),
    sectionGrouping,
    sectionFilter,
    collapsedThreadSections,
    sectionProjects,
    assignThreadSection,
  };
}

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
  const [keyboardSnoozeThread, setKeyboardSnoozeThread] = useState<ScopedThreadRef | null>(null);
  const canOperateRouteThread = useEnvironmentScope(
    input.routeThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const snoozeRouteThread = input.routeThreadRef
    ? input.readThreadShell(input.routeThreadRef)
    : null;
  const canSnoozeRouteThread = Boolean(
    input.routeThreadRef &&
    snoozeRouteThread &&
    canOperateRouteThread &&
    input.serverConfigs.get(input.routeThreadRef.environmentId)?.environment.capabilities
      .threadSnooze === true &&
    canSnooze(snoozeRouteThread, { now: input.snoozeNow }),
  );
  if (
    keyboardSnoozeThread !== null &&
    (!canSnoozeRouteThread || scopedThreadKey(keyboardSnoozeThread) !== input.routeThreadKey)
  ) {
    setKeyboardSnoozeThread(null);
  }
  const snoozeShortcutLabel =
    canSnoozeRouteThread &&
    !threadShortcutContext(input.routeThreadRef).terminalFocus &&
    keyboardSnoozeThread === null &&
    !isCommandPaletteOpen() &&
    !isModelPickerOpen() &&
    input.showJumpHints
      ? shortcutLabelForCommand(input.keybindings, "thread.snooze", {
          platform: navigator.platform,
          context: threadShortcutContext(input.routeThreadRef),
        })
      : null;

  return {
    canSnoozeRouteThread,
    snoozeShortcutLabel,
    openKeyboardSnooze: setKeyboardSnoozeThread,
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

interface SidebarCategoryDragState {
  readonly activeKey: string;
  readonly targetCategoryKey: string | null;
  readonly expandedCategoryKeys: readonly string[];
}

export function createSidebarCategoryDragControls<
  TDragState extends SidebarCategoryDragState,
>(input: {
  sectionProjects: readonly EnvironmentProject[];
  activeThreads: readonly EnvironmentThreadShell[];
  sectionGrouping: string;
  sectionFilter: string | null;
  collapsedThreadSections: readonly string[];
  dragState: TDragState | null;
  isContextDrag: boolean;
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  checkThreadOperations: (threads: readonly EnvironmentThreadShell[]) => boolean;
  assignThreadSection: (threadRef: ScopedThreadRef, sectionId: string | null) => void;
  setDragState: Dispatch<SetStateAction<TDragState | null>>;
}) {
  const categoryGroups = groupThreadsBySection(input.sectionProjects, input.activeThreads, {
    includeEmpty: true,
  });

  const resolveCategoryAtPoint = (
    point: { x: number; y: number },
    context: {
      list: HTMLUListElement | null;
      source: EnvironmentThreadShell | undefined;
    },
  ) => {
    const { list, source } = context;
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

  const dropCategoryAtPoint = (
    point: { x: number; y: number },
    context: {
      list: HTMLUListElement | null;
      source: EnvironmentThreadShell | undefined;
    },
  ): boolean => {
    if (input.sectionGrouping !== "section") return false;
    const target = resolveCategoryAtPoint(point, context);
    if (context.source && target && input.checkThreadOperations([context.source])) {
      input.assignThreadSection(
        scopeThreadRef(context.source.environmentId, context.source.id),
        target.section?.id ?? null,
      );
    }
    return true;
  };

  const categoryDrag =
    input.sectionGrouping === "section" && input.dragState !== null && !input.isContextDrag;
  // Heading targets share the sortable context so the lifted chat keeps its
  // normal pointer transform while hovering a category instead of a chat.
  const sortableCategoryIds =
    input.sectionGrouping === "section"
      ? categoryGroups.map((group) => `category:${group.key}`)
      : [];
  const categoryDropTarget = (() => {
    if (!categoryDrag || input.dragState === null || input.dragState.targetCategoryKey === null) {
      return null;
    }
    const source = input.threadByKey.get(input.dragState.activeKey);
    const target = categoryGroups.find((group) => group.key === input.dragState?.targetCategoryKey);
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

  const handleCategoryDragOver = (event: DragOverEvent): boolean => {
    if (input.sectionGrouping !== "section") return false;
    const target = event.over ? categoryTargets.get(String(event.over.id)) : undefined;
    input.setDragState((current) => {
      if (current === null || current.activeKey !== String(event.active.id)) return current;
      const targetCategoryKey = target?.key ?? null;
      return current.targetCategoryKey === targetCategoryKey
        ? current
        : {
            ...current,
            targetCategoryKey,
            // Do not collapse earlier targets under a stationary pointer.
            expandedCategoryKeys:
              targetCategoryKey !== null &&
              !current.expandedCategoryKeys.includes(targetCategoryKey)
                ? [...current.expandedCategoryKeys, targetCategoryKey]
                : current.expandedCategoryKeys,
          };
    });
    return true;
  };

  const detectCategoryCollision = (
    args: Parameters<ReturnType<typeof createSidebarCollisionDetection>>[0],
    context: {
      list: HTMLUListElement | null;
      source: EnvironmentThreadShell | undefined;
    },
  ) => {
    const target = args.pointerCoordinates
      ? resolveCategoryAtPoint(args.pointerCoordinates, context)
      : null;
    // Keep the card following the pointer in gaps and over invalid targets.
    // The source is a no-op drop target and never shows an insertion line.
    return [{ id: target ? `category:${target.key}` : args.active.id }];
  };

  const renderCategorySectionItems = (handlers: {
    handleNewThread: (
      projectRef: ScopedProjectRef,
      options?: { sectionId?: string | null },
    ) => Promise<unknown>;
    renderThread: (thread: EnvironmentThreadShell) => ReactNode;
  }): ReactNode[] =>
    renderThreadSectionItems({
      groups: categoryGroups,
      filter: input.sectionFilter,
      collapsedKeys: input.collapsedThreadSections,
      showProject: input.sectionProjects.length > 1,
      drag:
        categoryDrag && input.dragState !== null
          ? {
              source: input.threadByKey.get(input.dragState.activeKey),
              expandedKeys: input.dragState.expandedCategoryKeys,
              targetKey: categoryDropTarget?.key ?? null,
            }
          : null,
      onNewThread: (project, sectionId) => {
        void handlers.handleNewThread(scopeProjectRef(project.environmentId, project.id), {
          sectionId,
        });
      },
      renderThread: handlers.renderThread,
    });

  return {
    dropCategoryAtPoint,
    sortableCategoryIds,
    handleCategoryDragOver,
    detectCategoryCollision,
    renderCategorySectionItems,
  };
}

export function resolveSidebarSectionContextMenuItems(
  project: EnvironmentProject | undefined,
  thread: EnvironmentThreadShell,
) {
  return threadSectionMenuItems(
    project,
    thread,
    readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

export function tryHandleSidebarSectionContextMenuAction(input: {
  action: string;
  thread: EnvironmentThreadShell;
  threadRef: ScopedThreadRef;
  checkThreadOperations: (threads: readonly EnvironmentThreadShell[]) => boolean;
  assignThreadSection: (threadRef: ScopedThreadRef, sectionId: string | null) => void;
}): boolean {
  if (input.action !== "clear-section" && !input.action.startsWith("assign-section:")) {
    return false;
  }
  if (!input.checkThreadOperations([input.thread])) return true;
  input.assignThreadSection(
    input.threadRef,
    input.action === "clear-section" ? null : input.action.slice("assign-section:".length),
  );
  return true;
}

export function SidebarTimerShelfHeader({
  count,
  expanded,
  onToggle,
}: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <SidebarSectionHeader
      marker="timer-header"
      count={count}
      className="mt-auto"
      label={expanded ? gt`Waiting` : gt`Waiting (${{ count }})`}
      toggle={{
        expanded,
        onToggle,
      }}
    />
  );
}

export function SidebarListFooterExtensions({
  automaticShelfOpen,
  toggleAutomaticShelf,
  onAutomaticLayoutChange,
  onThreadOpen,
}: {
  automaticShelfOpen: boolean;
  toggleAutomaticShelf: () => void;
  onAutomaticLayoutChange: () => void;
  onThreadOpen: () => void;
}) {
  return (
    <>
      <li className="list-none empty:hidden">
        <SidebarThreadUndoNotice />
      </li>
      <AutomaticChatsSection
        expanded={automaticShelfOpen}
        onToggle={toggleAutomaticShelf}
        onLayoutChange={onAutomaticLayoutChange}
        onThreadOpen={onThreadOpen}
      />
    </>
  );
}
