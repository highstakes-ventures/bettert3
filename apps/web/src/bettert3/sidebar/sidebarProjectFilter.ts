import {
  filterVisibleThreadListThreads,
  type VisibleThreadListThread,
} from "@t3tools/client-runtime/state/thread-list";
import { threadListVisibility } from "@t3tools/client-runtime/state/thread-list-policy";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  pickableProjectGroups,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";

import { resolveScopedNewThreadProjectRef } from "~/components/Sidebar.logic";
import {
  resolveSidebarProjectScopeKeys,
  type SidebarProjectSnapshot,
} from "~/sidebarProjectGrouping";

const PRIORITY_SIDEBAR_PROJECTS = ["platform", "factory", "bettert3"] as const;

type ProjectNameCandidate = Pick<
  SidebarProjectSnapshot,
  "displayName" | "title" | "repositoryIdentity" | "memberProjects"
>;

function matchesPrioritySlug(value: string | null | undefined, slug: string): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === slug || normalized.startsWith(`${slug}.`);
}

function getPrioritySidebarProjectIndex(group: ProjectNameCandidate): number {
  for (let index = 0; index < PRIORITY_SIDEBAR_PROJECTS.length; index += 1) {
    const slug = PRIORITY_SIDEBAR_PROJECTS[index]!;
    if (
      matchesPrioritySlug(group.displayName, slug) ||
      matchesPrioritySlug(group.title, slug) ||
      matchesPrioritySlug(group.repositoryIdentity?.name, slug) ||
      group.memberProjects.some(
        (member) =>
          matchesPrioritySlug(member.title, slug) ||
          matchesPrioritySlug(member.repositoryIdentity?.name, slug),
      )
    ) {
      return index;
    }
  }
  return -1;
}

export type LiveProjectThreadInput = VisibleThreadListThread &
  Pick<EnvironmentThreadShell, "settledOverride"> & {
    readonly source?: Parameters<typeof threadListVisibility>[0]["source"];
  };

export function collectLiveSidebarProjectKeys(input: {
  readonly threads: readonly LiveProjectThreadInput[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly todoThreadKeys: ReadonlySet<string>;
  readonly routeDraftProjectKey?: string | null | undefined;
}): ReadonlySet<string> {
  const visibleThreads = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
    visibility: (thread) =>
      threadListVisibility(
        {
          environmentId: thread.environmentId,
          id: thread.id,
          ...(thread.source ? { source: thread.source } : {}),
        },
        { todoThreadKeys: input.todoThreadKeys },
      ),
  });
  const liveKeys = new Set<string>();
  for (const thread of visibleThreads) {
    if (thread.settledOverride === "settled") continue;
    liveKeys.add(`${thread.environmentId}:${thread.projectId}`);
  }
  if (input.routeDraftProjectKey) {
    liveKeys.add(input.routeDraftProjectKey);
  }
  return liveKeys;
}

export function selectSidebarProjectFilterGroups<
  TGroup extends Pick<
    SidebarProjectSnapshot,
    | "projectKey"
    | "displayName"
    | "title"
    | "repositoryIdentity"
    | "memberProjects"
    | "memberProjectRefs"
  >,
>(input: {
  readonly scopeGroups: readonly TGroup[];
  readonly liveProjectKeys: ReadonlySet<string>;
  readonly selectedScopeKeys: readonly string[];
}): TGroup[] {
  const selectedSet = new Set(input.selectedScopeKeys);
  const priorityMatches: Array<{
    readonly index: number;
    readonly order: number;
    readonly group: TGroup;
  }> = [];
  const otherLiveGroups: TGroup[] = [];

  for (let order = 0; order < input.scopeGroups.length; order += 1) {
    const group = input.scopeGroups[order]!;
    const priorityIndex = getPrioritySidebarProjectIndex(group);
    if (priorityIndex !== -1) {
      priorityMatches.push({ index: priorityIndex, order, group });
      continue;
    }
    const isSelected = selectedSet.has(group.projectKey);
    const hasLiveChat = group.memberProjectRefs.some((ref) =>
      input.liveProjectKeys.has(`${ref.environmentId}:${ref.projectId}`),
    );
    if (isSelected || hasLiveChat) {
      otherLiveGroups.push(group);
    }
  }

  priorityMatches.sort((left, right) => left.index - right.index || left.order - right.order);
  return [...priorityMatches.map((entry) => entry.group), ...otherLiveGroups];
}

export function resolveActiveSidebarScopedProjectRef(input: {
  readonly groups: readonly SidebarProjectSnapshot[];
  readonly sidebarProjectScopeKeys: readonly string[];
  readonly settings: ProjectGroupingSettings;
  readonly viewed:
    | { readonly environmentId: string; readonly projectId: string }
    | null
    | undefined;
}): ScopedProjectRef | null {
  const scopeKeys = resolveSidebarProjectScopeKeys({
    groups: input.groups,
    keys: input.sidebarProjectScopeKeys,
    settings: input.settings,
  });
  if (scopeKeys.length === 0) return null;
  const scopedGroups = pickableProjectGroups(input.groups).filter((group) =>
    scopeKeys.includes(group.projectKey),
  );
  return resolveScopedNewThreadProjectRef({
    shiftKey: false,
    scopedProjectGroups: scopedGroups,
    viewed: input.viewed,
  });
}
