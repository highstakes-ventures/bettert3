import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarMenuButton } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";

export interface SidebarProjectScopeBarProps {
  readonly groups: readonly SidebarProjectSnapshot[];
  readonly projectScopeKeys: readonly string[];
  readonly onSetProjectScopeKeys: (keys: readonly string[]) => void;
  readonly onToggleProjectScopeKey: (key: string) => void;
  readonly onProjectContextMenu?: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}

export function SidebarProjectScopeBar({
  groups,
  projectScopeKeys,
  onSetProjectScopeKeys,
  onToggleProjectScopeKey,
  onProjectContextMenu,
}: SidebarProjectScopeBarProps) {
  const gt = useGT();
  if (groups.length === 0) return null;

  const selectedSet = new Set(projectScopeKeys);
  const hasActiveFilter = projectScopeKeys.length > 0;

  const handleProjectClick = (
    event: ReactMouseEvent<HTMLButtonElement>,
    group: SidebarProjectSnapshot,
  ) => {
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
      className="flex w-fit max-w-full min-w-0 items-center gap-1 overflow-x-auto px-0.5 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {groups.map((group) => {
        const isSelected = selectedSet.has(group.projectKey);
        const isSoleSelection = isSelected && projectScopeKeys.length === 1;
        const label = isSoleSelection
          ? gt`${{ project: group.displayName }} (click to show all)`
          : group.displayName;
        return (
          <SharedTooltipTrigger
            key={group.projectKey}
            label={label}
            render={
              <SidebarMenuButton
                type="button"
                size="icon"
                variant={isSelected ? "outline" : "default"}
                isActive={isSelected}
                aria-label={group.displayName}
                aria-pressed={isSelected}
                data-project-filter-key={group.projectKey}
                className="group/project-scope relative size-7 shrink-0 not-pointer-fine:overflow-visible"
                onClick={(event) => handleProjectClick(event, group)}
                onContextMenu={
                  onProjectContextMenu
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
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}
