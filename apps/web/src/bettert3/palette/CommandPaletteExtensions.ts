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
  return threads.filter(
    (thread) => thread.source.backgroundWorkflowId === undefined && !isSidebarHiddenThread(thread),
  );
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
    for (const action of ["ticket", "refine", "refresh"] as const) {
      items.push({
        kind: "action",
        value: `action:workflow-${action}`,
        title:
          action === "ticket"
            ? msg("Add a ticket")
            : action === "refine"
              ? msg("Refine tickets")
              : msg("Refresh Linear tickets"),
        searchTerms: ["linear", "workflow", "ticket", "refinement", "refresh", "sync"],
        icon: createElement(SquarePenIcon, { className: ITEM_ICON_CLASS }),
        ...(action === "refresh"
          ? {}
          : { shortcutCommand: action === "ticket" ? "workflow.ticket" : "workflow.refine" }),
        run: async () => requestWorkflowAction(action),
      });
    }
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
