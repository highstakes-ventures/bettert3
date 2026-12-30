import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import { paiWidgetFromToolItem } from "@t3tools/shared/toolOutput";

import type { TimelineEntry } from "~/session-logic";

export interface PaiWidgetTimelineEntry {
  readonly id: string;
  readonly kind: "pai-widget";
  readonly createdAt: string;
  readonly runId: RunId | null;
  readonly paiWidget: { reportId: string };
}

export function overrideProviderRetryErrorLabel(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "error" }>,
  progress: string,
): string | null {
  if (item.status === "completed" && item.title === "Provider retry started") {
    return `${item.title} (${progress})`;
  }
  return null;
}

export function createPaiWidgetTimelineCollector() {
  const seenPaiReports = new Set<string>();
  return (
    item: OrchestrationV2TurnItem,
    createdAt: string,
    attemptMetadata: { readonly attempt?: TimelineEntry["attempt"] },
    entries: TimelineEntry[],
  ): boolean => {
    const paiWidget =
      item.type === "dynamic_tool" && item.status === "completed"
        ? paiWidgetFromToolItem(item)
        : undefined;
    if (paiWidget === undefined) return false;
    if (!seenPaiReports.has(paiWidget.reportId)) {
      seenPaiReports.add(paiWidget.reportId);
      entries.push({
        id: `pai-widget:${paiWidget.reportId}`,
        kind: "pai-widget",
        createdAt,
        runId: item.runId,
        paiWidget,
        ...(attemptMetadata.attempt !== undefined ? { attempt: attemptMetadata.attempt } : {}),
      });
    }
    return true;
  };
}
