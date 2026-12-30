import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { scopeThreadShell } from "../state/models.ts";
import { mergeAutomaticChatFeeds } from "./automaticChats.ts";

function makeShell(id: string, updatedAt: string): OrchestrationV2ThreadShell {
  const ts = DateTime.makeUnsafe(updatedAt);
  const threadId = ThreadId.make(id);
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    id: threadId,
    projectId: ProjectId.make("project-1"),
    title: id,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "system",
    creationSource: "server",
    automationOrigin: "external",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "completed",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: ts,
    latestUserMessageAt: null,
    createdAt: ts,
    updatedAt: ts,
    archivedAt: null,
    settledOverride: "settled",
    settledAt: ts,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
  };
}

describe("mergeAutomaticChatFeeds", () => {
  it("merges multi-environment feeds, preserves totals beyond page size, and falls back for older servers", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const envLegacy = EnvironmentId.make("env-legacy");

    const result = mergeAutomaticChatFeeds({
      feeds: [
        {
          environmentId: envA,
          data: {
            snapshotSequence: 12,
            threads: [makeShell("auto-a", "2026-12-26T10:02:00.000Z")],
            nextCursor: {
              updatedAt: "2026-12-26T10:02:00.000Z",
              threadId: ThreadId.make("auto-a"),
            },
            summary: { total: 10, running: 2, unopened: 4 },
          },
        },
        {
          environmentId: envB,
          data: {
            snapshotSequence: 5,
            threads: [makeShell("auto-b", "2026-12-26T10:03:00.000Z")],
            nextCursor: null,
            summary: { total: 1, running: 0, unopened: 1 },
          },
        },
      ],
      fallbackRows: [
        // Ignored because envA is served by the dedicated feed
        scopeThreadShell(envA, makeShell("auto-a-stale", "2026-12-26T10:05:00.000Z")),
        // Kept because envLegacy does not advertise automaticChatsFeed
        scopeThreadShell(envLegacy, makeShell("legacy-1", "2026-12-26T10:01:00.000Z")),
      ],
    });

    expect(result.rows.map((row) => `${row.environmentId}:${row.id}`)).toEqual([
      "env-b:auto-b",
      "env-a:auto-a",
      "env-legacy:legacy-1",
    ]);
    expect(result.totalCount).toBe(12);
    expect(result.feedRunningCount).toBe(2);
    expect(result.hasAnyFeedData).toBe(true);
    expect(result.allFeedReady).toBe(true);
  });
});
