import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg } from "gt-react";
import { ChartNoAxesColumnIcon, SquarePenIcon } from "lucide-react";
import { createElement } from "react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "~/components/CommandPalette.logic";
import { isSidebarHiddenThread } from "~/components/Sidebar.logic";
import { requestTodoCapture } from "~/components/TodoCaptureDialog";
import { requestWorkflowAction } from "~/components/workflows/workflowActions";

export function filterBetterT3SearchableThreads<T extends EnvironmentThreadShell>(
  threads: readonly T[],
): T[] {
  return threads.filter((thread) => !isSidebarHiddenThread(thread));
}

export function buildBetterT3LeadingActionItems(
  hasActiveThread: boolean,
): CommandPaletteActionItem[] {
  const items: CommandPaletteActionItem[] = [
    {
      kind: "action",
      value: "action:todo-capture",
      title: msg("Add a personal todo"),
      searchTerms: ["todo", "personal", "capture", "remember"],
      shortcutCommand: "todo.capture",
      icon: createElement(SquarePenIcon, { className: ITEM_ICON_CLASS }),
      run: async () => {
        requestTodoCapture();
      },
    },
  ];
  if (hasActiveThread) {
    items.push({
      kind: "action",
      value: "action:workflow-ticket",
      title: msg("Add a ticket"),
      searchTerms: ["linear", "workflow", "ticket", "factory"],
      icon: createElement(SquarePenIcon, { className: ITEM_ICON_CLASS }),
      shortcutCommand: "workflow.ticket",
      run: async () => requestWorkflowAction("ticket"),
    });
  }
  return items;
}

export function buildBetterT3TrailingActionItems(
  navigateToMation: () => Promise<void>,
): CommandPaletteActionItem[] {
  return [
    {
      kind: "action",
      value: "action:mation",
      searchTerms: ["mation", "automations", "schedule", "email", "runs"],
      title: msg("Open Mation"),
      icon: createElement(ChartNoAxesColumnIcon, { className: ITEM_ICON_CLASS }),
      shortcutCommand: "mation.open",
      run: navigateToMation,
    },
  ];
}
