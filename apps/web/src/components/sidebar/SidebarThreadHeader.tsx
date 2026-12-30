import { useGT } from "gt-react";
import { FolderPlusIcon, SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import {
  type ComponentProps,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { textDirection } from "~/textDirection";
import {
  activeSearchResultIndex,
  searchResultElementId,
  type SearchHighlight,
} from "./SidebarSearchResults";

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  hasProjectScope: boolean;
  hasActiveProjectScope: boolean;
  projectScope: ReactNode;
  activeProjectScope?: ReactNode;
  scopedProjectName?: string | null | undefined;
  onNewProject: () => void;
  onNewThread: (event: ReactMouseEvent) => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchFocus: () => void;
  onSearchBlur: (event: ReactFocusEvent<HTMLDivElement>) => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearchFocused: boolean;
  isSearching: boolean;
  searchResultKeys: ReadonlyArray<string>;
  searchHighlight: SearchHighlight;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  hasProjects,
  hasProjectScope,
  hasActiveProjectScope,
  projectScope,
  activeProjectScope,
  scopedProjectName,
  onNewProject,
  onNewThread,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchFocus,
  onSearchBlur,
  onSearchKeyDown,
  isSearchFocused,
  isSearching,
  searchResultKeys,
  searchHighlight,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const showProjectScope = hasProjects && hasProjectScope;
  const searchExpanded = isSearchFocused || isSearching || !showProjectScope;
  const newThreadLabel = scopedProjectName
    ? newThreadShortcutLabel
      ? gt`New thread in ${{ project: scopedProjectName }} (${{ shortcut: newThreadShortcutLabel }})`
      : gt`New thread in ${{ project: scopedProjectName }}`
    : newThreadShortcutLabel
      ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
      : gt`New thread`;

  return (
    <div className="isolate flex items-center gap-1">
      <div className="relative flex h-7 min-w-0 flex-1 items-center">
        {showProjectScope ? (
          <div
            className={cn(
              "absolute inset-y-0 right-0 left-8 flex min-w-0 items-center transition-[opacity,transform] motion-reduce:transition-none",
              searchExpanded
                ? "pointer-events-none translate-x-1 opacity-0 duration-100 ease-out"
                : "pointer-events-auto translate-x-0 opacity-100 duration-150 delay-75 ease-out",
            )}
          >
            {projectScope}
          </div>
        ) : null}
        <div className="pointer-events-none relative z-10 flex h-7 w-full min-w-0 items-center gap-1">
          <SharedTooltipTrigger
            label={gt`Search threads`}
            disabled={searchExpanded}
            render={
              <div
                onBlur={onSearchBlur}
                className={cn(
                  "pointer-events-auto relative flex h-7 min-w-0 basis-7 items-center overflow-hidden rounded-md py-1 pl-1.5 text-sm font-medium ring-1 ring-inset transition-[flex-grow,background-color,box-shadow,color] duration-200 ease-drawer motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  searchExpanded
                    ? "grow gap-1.5 bg-sidebar-row-hover pr-2 text-sidebar-foreground ring-ring/70"
                    : "grow-0 shrink-0 cursor-pointer pr-1.5 text-sidebar-muted-foreground ring-transparent",
                )}
              />
            }
          >
            <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
            <span
              className={cn(
                "flex min-w-0 items-center motion-reduce:transition-none",
                searchExpanded
                  ? "flex-1 opacity-100 transition-opacity duration-150 delay-75 ease-out"
                  : "absolute inset-0 opacity-0 [&_[data-slot=input]]:size-full [&_[data-slot=input]]:cursor-pointer",
              )}
            >
              <SidebarSearchInput
                inputRef={searchInputRef}
                query={searchQuery}
                onQueryChange={onSearchQueryChange}
                onFocus={onSearchFocus}
                onKeyDown={onSearchKeyDown}
                isSearching={isSearching}
                resultKeys={searchResultKeys}
                highlight={searchHighlight}
              />
            </span>
            {searchExpanded && isSearching ? (
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                className="shrink-0"
                aria-label={gt`Clear thread search`}
                onClick={() => {
                  onClearSearch();
                  searchInputRef.current?.focus();
                }}
              >
                <XIcon className="size-3" />
              </Button>
            ) : null}
          </SharedTooltipTrigger>
          {showProjectScope && hasActiveProjectScope ? (
            <div
              className={cn(
                "ml-auto flex shrink-0 items-center transition-[opacity,transform] motion-reduce:transition-none",
                searchExpanded
                  ? "pointer-events-auto scale-100 opacity-100 duration-150 delay-75 ease-out"
                  : "pointer-events-none scale-95 opacity-0 duration-100 ease-out",
              )}
            >
              {activeProjectScope}
            </div>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center">
        {hasProjects ? (
          <SidebarHeaderIconButton label={gt`Add project`} onClick={onNewProject}>
            <FolderPlusIcon />
          </SidebarHeaderIconButton>
        ) : null}
        <SidebarHeaderIconButton
          label={gt`New thread`}
          tooltip={
            showNewThreadInProjectHint ? (
              <span className="flex flex-col gap-0.5">
                <span>{newThreadLabel}</span>
                <span className="text-muted-foreground">
                  {newThreadInProjectShortcutLabel
                    ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                    : gt`New thread in current project: Shift+click`}
                </span>
              </span>
            ) : (
              newThreadLabel
            )
          }
          disabled={newThreadDisabled}
          onClick={onNewThread}
        >
          <SquarePenIcon />
        </SidebarHeaderIconButton>
      </div>
    </div>
  );
}

/** The part of the header that follows the highlighted result. */
function SidebarSearchInput({
  inputRef,
  ...props
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  onFocus: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  resultKeys: ReadonlyArray<string>;
  highlight: SearchHighlight;
}) {
  const gt = useGT();
  const activeIndex = useStore(props.highlight, ({ key }) =>
    activeSearchResultIndex(props.resultKeys, key, !props.isSearching),
  );
  const resultsVisible = props.resultKeys.length > 0;
  return (
    <SidebarInput
      ref={inputRef}
      nativeInput
      type="search"
      dir={textDirection(props.query) ?? "auto"}
      value={props.query}
      onChange={(event) => props.onQueryChange(event.currentTarget.value)}
      onFocus={props.onFocus}
      onKeyDown={props.onKeyDown}
      placeholder={gt({ context: "search field placeholder" })`Search`}
      aria-label={gt`Search threads`}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={resultsVisible}
      aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
      aria-activedescendant={
        resultsVisible && activeIndex >= 0 ? searchResultElementId(activeIndex) : undefined
      }
      className="min-w-0 flex-1"
    />
  );
}

function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-7 shrink-0 not-pointer-fine:overflow-visible", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 -z-10 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
