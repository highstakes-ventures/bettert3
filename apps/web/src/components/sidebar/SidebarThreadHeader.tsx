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
  const showScopeGap = showProjectScope && (!searchExpanded || hasActiveProjectScope);
  const newThreadLabel = scopedProjectName
    ? newThreadShortcutLabel
      ? gt`New thread in ${{ project: scopedProjectName }} (${{ shortcut: newThreadShortcutLabel }})`
      : gt`New thread in ${{ project: scopedProjectName }}`
    : newThreadShortcutLabel
      ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
      : gt`New thread`;

  return (
    <div className="isolate flex items-center gap-1">
      <div className="flex min-w-0 flex-1 items-center">
        <SharedTooltipTrigger
          label={gt`Search threads`}
          disabled={searchExpanded}
          render={
            <div
              onBlur={onSearchBlur}
              className={cn(
                "relative flex h-7 min-w-0 basis-7 items-center overflow-hidden rounded-md py-1 pl-1.5 text-sm font-medium text-sidebar-muted-foreground transition-[flex-grow,background-color,color,box-shadow] duration-300 ease-drawer motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70",
                searchExpanded ? "grow gap-1.5 pr-2" : "grow-0 shrink-0 cursor-pointer pr-1.5",
              )}
            />
          }
        >
          <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
          <span
            className={cn(
              "flex min-w-0 items-center transition-opacity duration-200 ease-out motion-reduce:transition-none",
              searchExpanded
                ? "flex-1 opacity-100"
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
        {showProjectScope ? (
          <div
            className={cn(
              "flex min-w-0 shrink items-center transition-[margin] duration-300 ease-drawer motion-reduce:transition-none",
              showScopeGap ? "ml-1" : "ml-0",
            )}
          >
            {projectScope}
          </div>
        ) : null}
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
