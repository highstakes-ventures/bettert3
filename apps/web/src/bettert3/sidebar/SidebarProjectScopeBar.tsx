import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";

export interface SidebarProjectScopeBarProps {
  readonly groups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  readonly activeOnly?: boolean;
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onToggleProjectScopeKey: (key: string) => void;
  readonly onAfterActiveOnlyRemove?: () => void;
  readonly onProjectContextMenu?: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}

const SCOPE_ITEM_TRANSITION =
  "transition-[width,margin,opacity,transform] duration-300 ease-drawer motion-reduce:transition-none";

export function SidebarProjectScopeBar({
  groups,
  projectScopeKeys,
  activeOnly = false,
  onSetProjectScopeKeys,
  onToggleProjectScopeKey,
  onAfterActiveOnlyRemove,
  onProjectContextMenu,
}: SidebarProjectScopeBarProps) {
  const gt = useGT();
  if (groups.length === 0) return null;

  const selectedSet = new Set(projectScopeKeys);
  const hasActiveFilter = projectScopeKeys.length > 0;
  const firstVisibleKey = activeOnly
    ? groups.find((group) => selectedSet.has(group.projectKey))?.projectKey
    : groups[0]?.projectKey;

  const handleProjectClick = (
    event: ReactMouseEvent<HTMLButtonElement>,
    group: SidebarProjectSnapshot,
  ) => {
    if (activeOnly) {
      onToggleProjectScopeKey(group.projectKey);
      if (event.detail === 0) onAfterActiveOnlyRemove?.();
      return;
    }
    if (event.shiftKey) {
      onToggleProjectScopeKey(group.projectKey);
      return;
    }
    if (projectScopeKeys.length === 1 && projectScopeKeys[0] === group.projectKey) {
      onSetProjectScopeKeys([]);
      return;
    }
    onSetProjectScopeKeys([group.projectKey]);
  };

  return (
    <div
      role="toolbar"
      aria-label={gt`Filter by project`}
      data-sidebar-search-scope={activeOnly ? "" : undefined}
      className="flex w-fit max-w-full min-w-0 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {groups.map((group) => {
        const isSelected = selectedSet.has(group.projectKey);
        const isHidden = activeOnly && !isSelected;
        const isFirstVisible = group.projectKey === firstVisibleKey;
        const isSoleSelection = isSelected && projectScopeKeys.length === 1;
        const label = isSoleSelection
          ? gt`${{ project: group.displayName }} (click to show all)`
          : group.displayName;
        return (
          <span
            key={group.projectKey}
            aria-hidden={isHidden || undefined}
            className={cn(
              "inline-flex shrink-0 overflow-hidden",
              SCOPE_ITEM_TRANSITION,
              isHidden
                ? "pointer-events-none ml-0 w-0 scale-90 opacity-0"
                : cn("w-6 scale-100 opacity-100", isFirstVisible ? "ml-0" : "ml-0.5"),
            )}
          >
            <SharedTooltipTrigger
              label={label}
              disabled={isHidden}
              render={
                <button
                  type="button"
                  tabIndex={isHidden ? -1 : undefined}
                  aria-label={group.displayName}
                  aria-pressed={isSelected}
                  data-active={isSelected}
                  data-project-filter-key={group.projectKey}
                  className={cn(
                    "group/project-scope relative inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md outline-hidden ring-ring transition-colors focus-visible:ring-2 focus-visible:ring-inset not-pointer-fine:overflow-visible",
                    isSelected
                      ? "bg-sidebar-row-selected ring-1 ring-inset ring-sidebar-border/80"
                      : "hover:bg-sidebar-row-hover active:bg-sidebar-row-active",
                  )}
                  onPointerDown={activeOnly ? (event) => event.preventDefault() : undefined}
                  onClick={(event) => handleProjectClick(event, group)}
                  onContextMenu={
                    !activeOnly && onProjectContextMenu
                      ? (event) => {
                          event.preventDefault();
                          onProjectContextMenu(
                            group,
                            { x: event.clientX, y: event.clientY },
                            "mouse",
                          );
                        }
                      : undefined
                  }
                />
              }
            >
              <span
                className={cn(
                  "flex shrink-0 transition-opacity",
                  hasActiveFilter &&
                    !isSelected &&
                    "opacity-45 group-hover/project-scope:opacity-100",
                )}
              >
                <ProjectFavicon
                  project={group}
                  fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                  className="size-4"
                />
              </span>
              <span
                aria-hidden
                className="absolute left-1/2 top-1/2 -z-10 size-[max(100%,2.75rem)] -translate-1/2 pointer-fine:hidden"
              />
            </SharedTooltipTrigger>
          </span>
        );
      })}
      {projectScopeKeys.length > 1 ? (
        <span
          aria-hidden={activeOnly || undefined}
          className={cn(
            "inline-flex shrink-0 overflow-hidden",
            SCOPE_ITEM_TRANSITION,
            activeOnly
              ? "pointer-events-none ml-0 w-0 scale-90 opacity-0"
              : "ml-0.5 w-6 scale-100 opacity-100",
          )}
        >
          <SharedTooltipTrigger
            label={<T>Show all projects</T>}
            disabled={activeOnly}
            render={
              <button
                type="button"
                tabIndex={activeOnly ? -1 : undefined}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset"
                onClick={() => onSetProjectScopeKeys([])}
              />
            }
          >
            <span className="sr-only">
              <T>Show all projects</T>
            </span>
            <XIcon className="size-3.5" aria-hidden />
          </SharedTooltipTrigger>
        </span>
      ) : null}
    </div>
  );
}
