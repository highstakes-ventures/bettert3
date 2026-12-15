import type { SidebarListItem } from "~/components/Sidebar.logic";

export function appendSidebarTimerShelf(
  items: readonly SidebarListItem[],
  timerGroup: readonly SidebarListItem[],
  projected: SidebarListItem[],
): void {
  if (items.some((item) => item.kind === "marker" && item.marker === "timer-header")) {
    projected.push({ kind: "marker", marker: "timer-header" }, ...timerGroup);
  }
}
