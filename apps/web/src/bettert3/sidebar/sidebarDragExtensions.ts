import type { SidebarListItem, SidebarSection } from "~/components/Sidebar.logic";

type ThreadItem = Extract<SidebarListItem, { kind: "thread" }>;

/** A category owns the space below its heading up to the next heading or shelf. */
export function resolveSidebarCategoryTarget(
  point: { x: number; y: number },
  headings: readonly { key: string; top: number }[],
  bounds: { left: number; right: number; top: number; bottom: number },
) {
  if (
    point.x < bounds.left ||
    point.x > bounds.right ||
    point.y < bounds.top ||
    point.y >= bounds.bottom
  )
    return null;
  return headings.findLast((heading) => point.y >= heading.top)?.key ?? null;
}

export function isSidebarCardSection(section: SidebarSection): boolean {
  return (
    section === "pinned" || section === "active" || section === "timer" || section === "working"
  );
}

export function appendSidebarTimerShelf(
  items: readonly SidebarListItem[],
  timerGroup: readonly ThreadItem[],
  projected: SidebarListItem[],
): void {
  if (items.some((item) => item.kind === "marker" && item.marker === "timer-header")) {
    projected.push({ kind: "marker", marker: "timer-header" }, ...timerGroup);
  }
}
