import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useEffect, useState, type MouseEventHandler, type ReactNode, type RefObject } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { threadShortcutContext } from "~/components/Sidebar.logic";
import { useSidebarShelves } from "~/components/Sidebar.shelves";
import type { SnoozePreset } from "~/components/Sidebar.snooze";
import { SnoozeMenu } from "~/components/SnoozeMenu";
import { AutomaticChatsSection } from "~/components/sidebar/AutomaticChatsSection";
import { SidebarSectionHeader } from "~/components/sidebar/SidebarListMarkers";
import { SidebarThreadUndoNotice } from "~/components/sidebar/SidebarThreadUndoNotice";
import { TooltipProvider } from "~/components/ui/tooltip";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "~/shortcuts/dispatcher";
import { timerThreadKeysAtom } from "~/state/presentation";
import { useEnvironmentScope } from "~/state/session";
import { todoThreadKeysAtom } from "~/state/todos";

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
  primaryEnvironmentId: EnvironmentId | null;
}) {
  const timerThreadKeys = useAtomValue(timerThreadKeysAtom);
  const todoThreadKeys = useAtomValue(todoThreadKeysAtom);
  const { expandedShelf, toggleShelf, onThreadOpen, onMouseLeave } = useSidebarShelves(
    input.isMobile,
  );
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
      <SidebarThreadUndoNotice />
      <AutomaticChatsSection
        expanded={betterT3.automaticShelfOpen}
        onToggle={betterT3.toggleAutomaticShelf}
        onLayoutChange={onAutomaticLayoutChange}
        onThreadOpen={betterT3.onThreadOpen}
      />
    </>
  );
}
