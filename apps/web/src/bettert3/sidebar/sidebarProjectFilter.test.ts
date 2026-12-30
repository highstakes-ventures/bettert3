import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { describe, expect, it } from "vite-plus/test";

import { buildSidebarProjectSnapshots } from "~/sidebarProjectGrouping";
import type { Project } from "~/types";
import {
  collectLiveSidebarProjectKeys,
  resolveActiveSidebarScopedProjectRef,
  selectSidebarProjectFilterGroups,
  type LiveProjectThreadInput,
} from "./sidebarProjectFilter";

const LOCAL = EnvironmentId.make("local");

function makeProject(id: string, title: string, overrides: Partial<Project> = {}): Project {
  return {
    id: ProjectId.make(id),
    environmentId: LOCAL,
    title,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    ...overrides,
  };
}

function makeThread(
  id: string,
  projectId: string,
  overrides: Partial<LiveProjectThreadInput> = {},
): LiveProjectThreadInput {
  const threadId = ThreadId.make(id);
  return {
    id: threadId,
    environmentId: LOCAL,
    projectId: ProjectId.make(projectId),
    archivedAt: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    settledOverride: null,
    ...overrides,
  };
}

describe("sidebarProjectFilter", () => {
  it("orders platform, factory, and bettert3 first, followed by live projects only", () => {
    const projects = [
      makeProject("last-lantern", "Last Lantern"),
      makeProject("bettert3", "bettert3"),
      makeProject("dormant", "Dormant"),
      makeProject("factory", "factory.localhost", {
        repositoryIdentity: {
          canonicalKey: "github.com/highstakes-ventures/factory",
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: "https://github.com/highstakes-ventures/factory.git",
          },
          rootPath: "/projects/factory.localhost",
          displayName: "highstakes-ventures/factory",
          provider: SourceControlProviderKind.make("github"),
          owner: "highstakes-ventures",
          name: "factory",
        },
      }),
      makeProject("settled-only", "Settled Only"),
      makeProject("platform", "platform"),
      makeProject("product-releases", "Product releases", {
        workspaceRoot: "/projects/bettert3/.t3/product-releases",
      }),
    ];

    const scopeGroups = buildSidebarProjectSnapshots({
      projects,
      groupScratchProjects: true,
      settings: selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
      primaryEnvironmentId: LOCAL,
      resolveEnvironmentLabel: () => null,
    });

    const liveProjectKeys = collectLiveSidebarProjectKeys({
      threads: [
        makeThread("t-lantern", "last-lantern"),
        makeThread("t-settled", "settled-only", { settledOverride: "settled" }),
      ],
      delegatedUnderParent: new Set(),
      todoThreadKeys: new Set(),
    });

    const filtered = selectSidebarProjectFilterGroups({
      scopeGroups,
      liveProjectKeys,
      selectedScopeKeys: [],
    });

    expect(filtered.map((group) => group.displayName)).toEqual([
      "platform",
      "factory.localhost",
      "bettert3",
      "Last Lantern",
    ]);
  });

  it("keeps a currently selected non-live project visible so the filter remains reversible", () => {
    const projects = [makeProject("platform", "platform"), makeProject("dormant", "Dormant")];
    const scopeGroups = buildSidebarProjectSnapshots({
      projects,
      groupScratchProjects: true,
      settings: selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
      primaryEnvironmentId: LOCAL,
      resolveEnvironmentLabel: () => null,
    });
    const dormantKey = scopeGroups.find((g) => g.displayName === "Dormant")!.projectKey;

    const filtered = selectSidebarProjectFilterGroups({
      scopeGroups,
      liveProjectKeys: new Set(),
      selectedScopeKeys: [dormantKey],
    });

    expect(filtered.map((group) => group.displayName)).toEqual(["platform", "Dormant"]);
  });

  it("resolves the selected sidebar project as default for new threads even while viewing another project", () => {
    const projects = [makeProject("platform", "platform"), makeProject("bettert3", "bettert3")];
    const groups = buildSidebarProjectSnapshots({
      projects,
      groupScratchProjects: true,
      settings: selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
      primaryEnvironmentId: LOCAL,
      resolveEnvironmentLabel: () => null,
    });
    const platformKey = groups.find((g) => g.displayName === "platform")!.projectKey;

    expect(
      resolveActiveSidebarScopedProjectRef({
        groups,
        sidebarProjectScopeKeys: [platformKey],
        settings: selectProjectGroupingSettings(DEFAULT_CLIENT_SETTINGS),
        viewed: { environmentId: LOCAL, projectId: ProjectId.make("bettert3") },
      }),
    ).toEqual({
      environmentId: LOCAL,
      projectId: ProjectId.make("platform"),
    });
  });
});
