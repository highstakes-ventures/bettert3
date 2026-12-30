import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  scheduledTaskKeepsThreadWaiting,
  type ScheduledTask,
} from "@t3tools/contracts/scheduledTask";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import type * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadSettlementService from "./ThreadSettlementService.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

type SettlementShell = OrchestrationV2ThreadShell &
  Pick<
    ProjectionStore.ProjectionSettlementCandidate,
    "latestUserAuthoredMessageAt" | "latestResumingMessageAt"
  >;

function shell(overrides: Partial<SettlementShell> = {}): SettlementShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: overrides.latestUserMessageAt ?? null,
    latestResumingMessageAt: overrides.latestUserMessageAt ?? null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

function persistedLink(
  state: "open" | "merged" | null,
  linkedAt: DateTime.Utc,
): NonNullable<SettlementShell["pullRequests"]>[number] {
  return {
    host: "example.test",
    repository: "owner/repository",
    number: 42,
    url: "https://example.test/owner/repository/pull/42",
    source: "manual",
    linkedAt: DateTime.formatIso(linkedAt),
    snapshot:
      state === null
        ? null
        : {
            state,
            title: "Pull request",
            headBranch: "feature",
            baseBranch: "main",
            isDraft: false,
            updatedAt: DateTime.formatIso(linkedAt),
            syncedAt: DateTime.formatIso(linkedAt),
            ...(state === "merged" && { mergedAt: DateTime.formatIso(at(-1_000)) }),
          },
    stack: null,
  };
}

describe("isAutoSettlementCandidate", () => {
  it("settles a thread whose only background work is a command left running", () => {
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({
          pendingBackgroundTasks: [
            { taskId: "dev", kind: "command", description: "vp run dev --share" },
          ],
        }),
        NOW_MS,
      ),
    ).toBe(true);
    // A pull request watch whose checks finished holds nothing, yet still keeps the thread.
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({
          pendingBackgroundTasks: [
            { taskId: "pull-request-watch:github.com/acme/app#1", kind: "monitor" },
          ],
        }),
        NOW_MS,
      ),
    ).toBe(false);
  });

  it("skips threads with active externalAttention", () => {
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(shell({ externalAttention: true }), NOW_MS),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutoSettlementCandidate(
        shell({ externalAttention: false }),
        NOW_MS,
      ),
    ).toBe(true);
  });

  it("readies completed automatic chats only after the idle grace period and keeps attention-needing ones open", () => {
    const automatic = shell({
      createdBy: "system",
      automationOrigin: "external",
      status: "completed",
      latestRunId: RunId.make("run-1"),
      latestRunCompletedAt: at(-ThreadSettlementService.AUTOMATIC_AUTO_SETTLE_GRACE_MS),
    });
    expect(ThreadSettlementService.isAutomaticThreadReadyToSettle(automatic, NOW_MS)).toBe(true);
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(
        { ...automatic, automationOrigin: "t3" },
        NOW_MS,
      ),
    ).toBe(true);
    // Multi-turn automations keep their worktree during the brief post-run grace period.
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(
        {
          ...automatic,
          latestRunCompletedAt: at(-ThreadSettlementService.AUTOMATIC_AUTO_SETTLE_GRACE_MS + 1_000),
        },
        NOW_MS,
      ),
    ).toBe(false);
    // Fresh automatic threads with no finished run do not settle before their first turn.
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(
        { ...automatic, status: "idle", latestRunId: null, latestRunCompletedAt: null },
        NOW_MS,
      ),
    ).toBe(false);
    // Human chats and attention-needing or explicitly active automatic chats stay unsettled.
    for (const kept of [
      { ...automatic, createdBy: "user" as const, automationOrigin: undefined },
      { ...automatic, status: "failed" as const },
      { ...automatic, hasEmailReview: true },
      { ...automatic, externalAttention: true },
      {
        ...automatic,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "user_input" as const,
          createdAt: at(-DAY_MS),
        },
      },
      { ...automatic, settledOverride: "active" as const },
      { ...automatic, snoozedAt: at(-DAY_MS), snoozedUntil: at(60_000) },
      {
        ...automatic,
        lastSnoozeWakeAt: at(-ThreadSettlementService.AUTOMATIC_AUTO_SETTLE_GRACE_MS + 1_000),
      },
    ]) {
      expect(ThreadSettlementService.isAutomaticThreadReadyToSettle(kept, NOW_MS)).toBe(false);
    }

    // Explicit lifecycle: settle-on-complete settles immediately without waiting for the 5-min grace.
    const justCompleted = { ...automatic, latestRunCompletedAt: at(-1_000) };
    expect(ThreadSettlementService.isAutomaticThreadReadyToSettle(justCompleted, NOW_MS)).toBe(
      false,
    );
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(justCompleted, NOW_MS, {
        mode: "settle-on-complete",
        leaseUntilMs: null,
        finishedAtMs: null,
        settleOnFinish: true,
      }),
    ).toBe(true);

    // Explicit lifecycle: an active managed lease holds settlement even past the 5-min idle grace.
    const longIdle = { ...automatic, latestRunCompletedAt: at(-60 * 60 * 1_000) };
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(longIdle, NOW_MS, {
        mode: "managed",
        leaseUntilMs: NOW_MS + 60_000,
        finishedAtMs: null,
        settleOnFinish: true,
      }),
    ).toBe(false);

    // Once finished with settleOnFinish, it settles immediately even if just completed.
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(justCompleted, NOW_MS, {
        mode: "managed",
        leaseUntilMs: NOW_MS + 60_000,
        finishedAtMs: NOW_MS - 500,
        settleOnFinish: true,
      }),
    ).toBe(true);

    // An expired managed lease falls back to the 5-minute idle grace.
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(justCompleted, NOW_MS, {
        mode: "managed",
        leaseUntilMs: NOW_MS - 1_000,
        finishedAtMs: null,
        settleOnFinish: true,
      }),
    ).toBe(false);
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(automatic, NOW_MS, {
        mode: "managed",
        leaseUntilMs: NOW_MS - 1_000,
        finishedAtMs: null,
        settleOnFinish: true,
      }),
    ).toBe(true);

    // Automatic chats with open, unsynced, or legacy linked PRs must not settle before merge/close.
    const openPr = persistedLink("open", at(-60 * 60 * 1_000));
    const mergedPr = persistedLink("merged", at(-60 * 60 * 1_000));
    const unsyncedPr = persistedLink(null, at(-60 * 60 * 1_000));
    for (const heldPrThread of [
      { ...automatic, pullRequests: [openPr] },
      { ...automatic, pullRequests: [mergedPr, openPr] },
      { ...automatic, pullRequests: [unsyncedPr] },
      {
        ...automatic,
        linkedPullRequest: {
          projectId: automatic.projectId,
          repository: "acme/repo",
          number: 42,
          url: "https://example.test/acme/repo/pull/42",
        },
      },
    ]) {
      expect(
        ThreadSettlementService.isAutomaticThreadReadyToSettle(heldPrThread, NOW_MS, {
          mode: "settle-on-complete",
          leaseUntilMs: null,
          finishedAtMs: null,
          settleOnFinish: true,
        }),
      ).toBe(false);
    }
    // Once all linked PRs are merged/closed, the automatic chat is ready to settle.
    expect(
      ThreadSettlementService.isAutomaticThreadReadyToSettle(
        { ...automatic, pullRequests: [mergedPr] },
        NOW_MS,
      ),
    ).toBe(true);
  });

  it("keeps snoozed threads snoozed until a fresh failure or timer wake", () => {
    const snoozed = shell({
      snoozedUntil: at(60 * 60 * 1_000),
      snoozedAt: at(-60 * 60 * 1_000),
    });
    expect(ThreadSettlementService.isSnoozed(snoozed, NOW_MS)).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, status: "failed", latestRunCompletedAt: at(-30 * 60 * 1_000) }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, status: "failed", latestRunCompletedAt: at(-2 * 60 * 60 * 1_000) }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, status: "failed", latestRunCompletedAt: snoozed.snoozedAt }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, status: "failed", latestRunCompletedAt: null }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(shell({ ...snoozed, snoozedUntil: at(-1) }), NOW_MS),
    ).toBe(false);
  });
});

describe("resolveAutoSettlementAt", () => {
  it("keeps a planning thread active when the agent merges a PR from another checkout", () => {
    const link = { ...persistedLink("merged", at(-5 * 60_000)), source: "agent" as const };
    const thread = shell({
      branch: "planning",
      latestUserMessageAt: at(-6 * 60_000),
      latestRunCompletedAt: at(-100),
      pullRequests: [link],
    });
    const input = {
      thread,
      pullRequest: null,
      nowMs: NOW_MS,
      autoSettleAfterDays: 7,
      autoSettleOnMerge: true,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toBeNull();

    const review = { ...link, reviewTarget: true };
    const worktree = {
      ...thread,
      branch: "review/pr-42",
      worktreePath: "/reviews/pr-42",
      branchPullRequest: null,
    };
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: { ...worktree, pullRequests: [review] },
      }),
    ).toEqual(thread.latestRunCompletedAt);
    const open = { ...persistedLink("open", at(-60_000)), number: 43 };
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: { ...worktree, pullRequests: [review, open] },
      }),
    ).toBeNull();

    // A checked-out fork can have a different local branch name.
    const branchPullRequest = { ...link, projectId: thread.projectId };
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: { ...thread, branchPullRequest },
      }),
    ).toEqual(thread.latestRunCompletedAt);
  });

  it("keeps threads with a PR from inactivity settlement only when asked", () => {
    const input = {
      thread: shell({
        latestUserMessageAt: at(-4 * DAY_MS),
        linkedPullRequest: {
          projectId: ProjectId.make("project-1"),
          repository: "owner/repo",
          number: 1,
          url: "https://example.test/owner/repo/pull/1",
        },
      }),
      pullRequest: null,
      nowMs: NOW_MS,
      autoSettleAfterDays: 3,
      autoSettleOnMerge: true,
      autoSettleKeepPullRequests: true,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        autoSettleKeepPullRequests: false,
      }),
    ).toEqual(at(-4 * DAY_MS));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        pullRequest: { state: "merged", mergedAt: DateTime.formatIso(at(-1)) },
      }),
    ).toEqual(at(-4 * DAY_MS));
  });

  it("settles an idle thread with an open persisted link only while retention is off", () => {
    const input = {
      thread: shell({
        latestUserMessageAt: at(-4 * DAY_MS),
        pullRequests: [{ ...persistedLink("open", at(-5 * DAY_MS)), source: "agent" }],
      }),
      pullRequest: null,
      nowMs: NOW_MS,
      autoSettleAfterDays: 3,
      autoSettleOnMerge: true,
      autoSettleKeepPullRequests: false,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-4 * DAY_MS));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        autoSettleKeepPullRequests: true,
      }),
    ).toBeNull();
    // Even a PR from another checkout keeps the thread's own merge from settling it.
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        pullRequest: { state: "merged", mergedAt: DateTime.formatIso(at(-1)) },
        autoSettleAfterDays: null,
      }),
    ).toBeNull();
  });

  it("settles an idle thread whose link was never synced only while retention is off", () => {
    const input = {
      thread: shell({
        latestUserMessageAt: at(-4 * DAY_MS),
        pullRequests: [persistedLink(null, at(-5 * DAY_MS))],
      }),
      pullRequest: null,
      nowMs: NOW_MS,
      autoSettleAfterDays: 3,
      autoSettleOnMerge: true,
      autoSettleKeepPullRequests: false,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-4 * DAY_MS));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        autoSettleKeepPullRequests: true,
      }),
    ).toBeNull();
  });

  it("uses the latest activity time when the inactivity window elapses", () => {
    const idle = shell({
      latestUserMessageAt: at(-4 * DAY_MS),
      latestRunRequestedAt: at(-4 * DAY_MS),
      latestRunStartedAt: at(-4 * DAY_MS),
      latestRunCompletedAt: at(-3 * DAY_MS),
    });
    const input = {
      thread: idle,
      pullRequest: null,
      nowMs: NOW_MS,
      autoSettleAfterDays: 2,
      autoSettleOnMerge: true,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-3 * DAY_MS));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, autoSettleAfterDays: 5 }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, autoSettleAfterDays: null }),
    ).toBeNull();
  });

  it("anchors an empty thread's inactivity at its creation time", () => {
    const input = {
      thread: shell({ createdAt: at(-3 * DAY_MS) }),
      pullRequest: null,
      nowMs: NOW_MS,
      autoSettleAfterDays: 2,
      autoSettleOnMerge: false,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-3 * DAY_MS));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: shell({ createdAt: at(-DAY_MS) }),
      }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: { ...input.thread, lastSnoozeWakeAt: at(-DAY_MS) },
      }),
    ).toBeNull();
  });

  it.each(["manual", "timer"])("restarts inactivity on a %s snooze wake", (wake) => {
    const thread = {
      ...shell({ latestRunCompletedAt: at(-4 * DAY_MS) }),
      ...(wake === "manual"
        ? { lastSnoozeWakeAt: at(-1_000) }
        : { snoozedAt: at(-3 * DAY_MS), snoozedUntil: at(-1_000) }),
    };
    const input = {
      thread,
      pullRequest: null,
      nowMs: NOW_MS,
      autoSettleAfterDays: 1,
      autoSettleOnMerge: false,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, nowMs: NOW_MS + DAY_MS }),
    ).toEqual(at(-1_000));
  });

  it("settles on merge only after the user's last action and preserves the activity time", () => {
    const thread = shell({
      latestUserMessageAt: at(-2 * 60 * 60 * 1_000),
      latestRunCompletedAt: at(-90 * 60 * 1_000),
    });
    const input = {
      thread,
      pullRequest: {
        state: "merged" as const,
        mergedAt: DateTime.formatIso(at(-60 * 60 * 1_000)),
      },
      nowMs: NOW_MS,
      autoSettleAfterDays: null,
      autoSettleOnMerge: true,
    };
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-90 * 60 * 1_000));
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, autoSettleOnMerge: false }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        pullRequest: { state: "merged", mergedAt: DateTime.formatIso(at(-3 * 60 * 60 * 1_000)) },
      }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: shell(),
        pullRequest: { state: "closed", closedAt: DateTime.formatIso(at(-1)) },
        autoSettleOnMerge: false,
      }),
    ).toEqual(shell().createdAt);
  });
});

describe("scheduledTaskKeepsThreadWaiting", () => {
  it("keeps timed follow-ups waiting until paused, deleted, or consumed", () => {
    const now = "2026-08-28T12:00:00.000Z";
    const nextRunAt = "2026-09-02T12:00:00.000Z";
    const projectId = ProjectId.make("settlement-project");
    const intervalId = ThreadId.make("interval");
    const fixedId = ThreadId.make("fixed");
    const pausedId = ThreadId.make("paused");
    const webhookId = ThreadId.make("webhook");
    const unboundId = ThreadId.make("unbound");
    const consumedId = ThreadId.make("consumed");
    const futureId = ThreadId.make("future");
    const pendingId = ThreadId.make("pending");
    const timer: ScheduledTask = {
      id: ScheduledTaskId.make("interval"),
      title: "Review setup once",
      prompt: "Check the completed setup tomorrow.",
      enabled: true,
      schedule: { type: "interval", everyMs: DAY_MS },
      projectId,
      threadId: intervalId,
      sendMode: "queue",
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
      createdAt: now,
      updatedAt: now,
      nextRunAt,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
    };
    const fixedTimer: ScheduledTask = {
      ...timer,
      id: ScheduledTaskId.make("fixed"),
      threadId: fixedId,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
    };
    const tasks: ReadonlyArray<ScheduledTask> = [
      timer,
      fixedTimer,
      { ...timer, id: ScheduledTaskId.make("paused"), threadId: pausedId, enabled: false },
      {
        ...timer,
        id: ScheduledTaskId.make("webhook"),
        threadId: webhookId,
        schedule: { type: "webhook", signature: null },
      },
      { ...timer, id: ScheduledTaskId.make("unbound"), threadId: null },
      {
        ...timer,
        id: ScheduledTaskId.make("consumed"),
        threadId: consumedId,
        schedule: { type: "once", at: now },
        nextRunAt: null,
      },
      {
        ...timer,
        id: ScheduledTaskId.make("future"),
        threadId: futureId,
        schedule: { type: "once", at: nextRunAt },
      },
      {
        ...timer,
        id: ScheduledTaskId.make("pending"),
        threadId: null,
        schedule: { type: "once", at: now },
        nextRunAt: null,
        pendingDispatchThreadIds: [pendingId],
      },
    ];
    const keptWaiting = (id: ThreadId) =>
      tasks.some((task) => scheduledTaskKeepsThreadWaiting(task, id));
    expect(keptWaiting(intervalId)).toBe(true);
    expect(keptWaiting(fixedId)).toBe(true);
    expect(keptWaiting(futureId)).toBe(true);
    expect(keptWaiting(pendingId)).toBe(true);
    expect(keptWaiting(pausedId)).toBe(false);
    expect(keptWaiting(webhookId)).toBe(false);
    expect(keptWaiting(unboundId)).toBe(false);
    expect(keptWaiting(consumedId)).toBe(false);
  });
});

describe("isSnoozed", () => {
  const snoozed = { snoozedAt: at(-2 * DAY_MS), snoozedUntil: at(DAY_MS) };
  it("defers existing input while new questions and approvals wake the thread", () => {
    const request = {
      id: RuntimeRequestId.make("question"),
      kind: "user_input" as const,
      createdAt: snoozed.snoozedAt,
    };
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, pendingRuntimeRequest: request }),
        NOW_MS,
      ),
    ).toBe(true);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, pendingRuntimeRequest: { ...request, createdAt: at(-DAY_MS) } }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, pendingRuntimeRequest: { ...request, kind: "command" } }),
        NOW_MS,
      ),
    ).toBe(false);
    expect(
      ThreadSettlementService.isSnoozed(
        shell({ ...snoozed, snoozedAt: null, pendingRuntimeRequest: request }),
        NOW_MS,
      ),
    ).toBe(false);
  });
  it("keeps a run completed after snoozing parked until the timer or a merge", () => {
    const thread = shell({
      ...snoozed,
      status: "completed",
      latestRunRequestedAt: at(-2 * DAY_MS + 1),
      latestRunStartedAt: at(-DAY_MS - 1),
      latestRunCompletedAt: at(-DAY_MS),
    });

    const input = {
      thread,
      pullRequest: { state: "merged" as const, mergedAt: DateTime.formatIso(at(-1)) },
      nowMs: NOW_MS,
      autoSettleAfterDays: 0,
      autoSettleOnMerge: true,
    };
    expect(ThreadSettlementService.isSnoozed(thread, NOW_MS)).toBe(true);
    expect(ThreadSettlementService.resolveAutoSettlementAt(input)).toEqual(at(-DAY_MS));
    const reopened = { ...thread, settledOverride: "active" as const };
    expect(ThreadSettlementService.resolveAutoSettlementAt({ ...input, thread: reopened })).toEqual(
      at(-DAY_MS),
    );
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({
        ...input,
        thread: reopened,
        pullRequest: { state: "merged", mergedAt: DateTime.formatIso(at(-3 * DAY_MS)) },
      }),
    ).toBeNull();
    expect(
      ThreadSettlementService.resolveAutoSettlementAt({ ...input, pullRequest: null }),
    ).toBeNull();
  });
});

describe("worktreeUsedByOtherThread", () => {
  it("waits for the last open thread in the worktree, not for children of a thread there", () => {
    const settling = ThreadId.make("thread-1");
    const sibling = (id: string, overrides: Partial<SettlementShell> = {}) =>
      shell({ id: ThreadId.make(id), ...overrides });
    const childOf = (parentThreadId: ThreadId) =>
      sibling("child", {
        lineage: { rootThreadId: parentThreadId, parentThreadId, relationshipToParent: "subagent" },
      });
    const used = (
      others: ReadonlyArray<SettlementShell>,
      archivedThreads: ReadonlyArray<SettlementShell> = [],
    ) =>
      ThreadSettlementService.worktreeUsedByOtherThread(settling, {
        threads: [shell(), ...others],
        archivedThreads,
      });

    expect(used([sibling("open")])).toBe(true);
    expect(used([sibling("settled", { settledOverride: "settled" })])).toBe(false);
    expect(used([childOf(settling)])).toBe(false);
    const archivedParent = sibling("archived-parent", { archivedAt: at(-1) });
    expect(used([childOf(archivedParent.id)], [archivedParent])).toBe(false);
  });
});
