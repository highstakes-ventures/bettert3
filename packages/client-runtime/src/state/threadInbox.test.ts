import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ScheduledTask,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { adjacentGroupMembers } from "./threadGroups.ts";
import {
  createInboxReturnTracker,
  createTimerThreadKeysAtom,
  resolveInboxThreadSection,
  isThreadWorking,
  sortInboxThreadsByReturn,
} from "./threadInbox.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

const environmentId = EnvironmentId.make("environment-1");

it("tracks enabled timed schedules per environment and removes paused or deleted timers", () => {
  const otherEnvironmentId = EnvironmentId.make("environment-2");
  const sharedThreadId = ThreadId.make("shared");
  const timer = {
    threadId: sharedThreadId,
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    nextRunAt: "2026-10-31T14:04:08.930Z",
    lastRunStatus: "never",
  } as const;
  type Tasks = {
    readonly tasks: ReadonlyArray<
      Pick<
        ScheduledTask,
        | "threadId"
        | "enabled"
        | "schedule"
        | "nextRunAt"
        | "lastRunStatus"
        | "pendingDispatchThreadIds"
      >
    >;
  };
  const tasks = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<AsyncResult.AsyncResult<Tasks, string>>(AsyncResult.success<Tasks>({ tasks: [] })),
  );
  const environments = Atom.make<ReadonlyArray<EnvironmentId>>([environmentId, otherEnvironmentId]);
  const timers = createTimerThreadKeysAtom({
    environmentIdsAtom: environments,
    getTasksAtom: tasks,
  });
  const registry = AtomRegistry.make();
  const unmount = registry.mount(timers);
  try {
    registry.set(
      tasks(environmentId),
      AsyncResult.success({
        tasks: [
          timer,
          timer,
          { ...timer, threadId: ThreadId.make("paused"), enabled: false },
          {
            ...timer,
            threadId: ThreadId.make("webhook"),
            schedule: { type: "webhook", signature: null },
          },
          { ...timer, threadId: null },
        ],
      }),
    );
    registry.set(
      tasks(otherEnvironmentId),
      AsyncResult.success({
        tasks: [{ ...timer, schedule: { type: "fixed_time", timeOfDay: "09:00" } }],
      }),
    );
    expect([...registry.get(timers)]).toEqual([
      `${environmentId}:shared`,
      `${otherEnvironmentId}:shared`,
    ]);

    const pending: Tasks = {
      tasks: [
        {
          ...timer,
          schedule: { type: "once", at: timer.nextRunAt },
          nextRunAt: null,
          lastRunStatus: "running",
          pendingDispatchThreadIds: [sharedThreadId],
        },
      ],
    };
    registry.set(tasks(environmentId), AsyncResult.success(pending));
    expect(registry.get(timers).has(`${environmentId}:shared`)).toBe(true);
    registry.set(
      tasks(environmentId),
      AsyncResult.success({
        tasks: [{ ...pending.tasks[0]!, threadId: ThreadId.make("new-target") }],
      }),
    );
    expect(registry.get(timers).has(`${environmentId}:shared`)).toBe(true);
    expect(registry.get(timers).has(`${environmentId}:new-target`)).toBe(false);
    registry.set(
      tasks(environmentId),
      AsyncResult.failWithPrevious("Mation disconnected", {
        previous: Option.some(AsyncResult.success(pending)),
      }),
    );
    expect(registry.get(timers).has(`${environmentId}:shared`)).toBe(true);
    registry.set(
      tasks(environmentId),
      AsyncResult.success({
        tasks: [{ ...pending.tasks[0]!, lastRunStatus: "succeeded", pendingDispatchThreadIds: [] }],
      }),
    );
    expect([...registry.get(timers)]).toEqual([`${otherEnvironmentId}:shared`]);

    registry.set(
      tasks(environmentId),
      AsyncResult.success({ tasks: [{ ...timer, enabled: false }] }),
    );
    expect([...registry.get(timers)]).toEqual([`${otherEnvironmentId}:shared`]);
    registry.set(tasks(otherEnvironmentId), AsyncResult.success({ tasks: [] }));
    expect(registry.get(timers).size).toBe(0);
    registry.set(tasks(environmentId), AsyncResult.success({ tasks: [timer] }));
    registry.set(environments, [otherEnvironmentId]);
    expect(registry.get(timers).size).toBe(0);
  } finally {
    unmount();
    registry.dispose();
  }
});

function thread(id: string, working: boolean) {
  return {
    id: ThreadId.make(id),
    environmentId,
    createdAt: "2026-06-01T00:00:00.000Z",
    unsettledAt: null,
    latestRun: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: working
      ? {
          status: "running" as const,
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "Codex",
          lastError: null,
          updatedAt: "2026-06-01T00:00:00.000Z",
        }
      : null,
  };
}

describe("inbox activity sections", () => {
  const options = { hasTimer: false, workingShelfEnabled: true };
  const running = thread("active", true);
  const waiting = { ...running, runtime: { ...running.runtime!, status: "idle" as const } };

  it("moves stopped background work and explicit thread waits to Waiting", () => {
    expect(resolveInboxThreadSection(running, options)).toBe("working");
    expect(resolveInboxThreadSection(waiting, options)).toBe("timer");
    expect(resolveInboxThreadSection({ ...running, blockedOnThreadWait: true }, options)).toBe(
      "timer",
    );
    expect(resolveInboxThreadSection(running, { ...options, workingShelfEnabled: false })).toBe(
      "active",
    );
    expect(resolveInboxThreadSection(waiting, { ...options, workingShelfEnabled: false })).toBe(
      "timer",
    );
    expect(resolveInboxThreadSection({ ...waiting, runtime: null }, options)).toBe("active");
    expect(
      resolveInboxThreadSection({ ...waiting, runtime: null }, { ...options, hasTimer: true }),
    ).toBe("timer");
  });

  it("keeps attention requests and errors in the inbox even with a timer", () => {
    for (const attention of [
      { ...waiting, hasPendingApprovals: true },
      { ...waiting, hasPendingUserInput: true },
      { ...waiting, pendingSubagentRequest: "user_input" as const },
      { ...waiting, interactionMode: "plan" as const, hasActionableProposedPlan: true },
      { ...waiting, runtime: { ...waiting.runtime, status: "failed" as const } },
    ]) {
      expect(resolveInboxThreadSection(attention, { ...options, hasTimer: true })).toBe("active");
    }
  });
});

describe("createInboxReturnTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  it("stamps a thread when it stops working, but never on the first observation", () => {
    const tracker = createInboxReturnTracker();
    const first = tracker.observe([thread("a", true), thread("b", false)]);
    expect(first.returnedAt(thread("a", true))).toBeUndefined();
    expect(first.returnedAt(thread("b", false))).toBeUndefined();

    const held = tracker.observe([thread("a", false), thread("b", false)]);
    vi.advanceTimersByTime(2_000);
    const second = tracker.observe([thread("a", false), thread("b", false)]);
    expect(second.returnedAt(thread("a", false))).toBeDefined();
    expect(second.returnedAt(thread("b", false))).toBeUndefined();
    expect(tracker.returnedAt(thread("a", false))).toBe(second.returnedAt(thread("a", false)));
    // An earlier observation keeps its answer, so lists built from it stay valid.
    expect(held.isWorking(thread("a", false))).toBe(true);
    expect(held.returnedAt(thread("a", false))).toBeUndefined();
  });

  it("holds only placement, then expires and notifies without another shell event", () => {
    const tracker = createInboxReturnTracker();
    const notify = vi.fn();
    const unsubscribe = tracker.subscribe(notify);
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    expect(isThreadWorking(thread("a", false))).toBe(false);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    vi.advanceTimersByTime(1_999);
    tracker.observe([thread("a", false)]);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    expect(tracker.returnedAt(thread("a", false))).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    expect(tracker.returnedAt(thread("a", false))).toBe(12_000);
    expect(notify).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("cancels a transient return on resume and grants a fresh grace after the next finish", () => {
    const tracker = createInboxReturnTracker();
    tracker.observe([thread("a", false)]);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    tracker.observe([thread("a", true)]);
    expect(tracker.isWorking(thread("a", true))).toBe(true);
    tracker.observe([thread("a", false)]);
    vi.advanceTimersByTime(1_500);
    tracker.observe([thread("a", true)]);
    vi.advanceTimersByTime(1_000);
    expect(tracker.returnedAt(thread("a", true))).toBeUndefined();
    tracker.observe([thread("a", false)]);
    vi.advanceTimersByTime(1_999);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tracker.returnedAt(thread("a", false))).toBe(14_500);
  });

  it.each([{ hasPendingApprovals: true }, { pinnedAt: "2026-06-01T00:00:01Z" }])(
    "ends a grace immediately for attention or manual placement: %j",
    (change) => {
      const tracker = createInboxReturnTracker();
      tracker.observe([thread("a", true)]);
      tracker.observe([thread("a", false)]);
      tracker.observe([{ ...thread("a", false), ...change }]);
      expect(tracker.isWorking(thread("a", false))).toBe(false);
      expect(tracker.returnedAt(thread("a", false))).toBe(10_000);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("keeps manual placement until the next return, even above a thread moved to the top", () => {
    const moved = {
      ...thread("moved", false),
      activeOrderKey: "t",
      activeOrderAt: "2026-06-02T00:00:00Z",
    };
    const top = { ...moved, id: ThreadId.make("top"), activeOrderKey: "0n" };
    const middle = thread("middle", false);
    expect(sortInboxThreadsByReturn([moved, middle, top])).toEqual([top, middle, moved]);

    const returned = {
      ...moved,
      latestRun: {
        runId: RunId.make("next"),
        status: "completed" as const,
        assistantMessageId: null,
        requestedAt: "2026-06-02T01:00:00Z",
        startedAt: "2026-06-02T01:00:00Z",
        completedAt: "2026-06-02T01:00:01Z",
      },
    };
    expect(sortInboxThreadsByReturn([middle, top, returned])).toEqual([returned, top, middle]);

    const tracker = createInboxReturnTracker();
    vi.setSystemTime(Date.parse(returned.latestRun.completedAt) + 100);
    tracker.observe([{ ...moved, ...thread("moved", true) }]);
    tracker.observe([returned]);
    vi.advanceTimersByTime(2_000);
    expect(tracker.returnedAt(returned)).toBe(Date.parse(returned.latestRun.completedAt));

    // A move after the return wins, even when its server stamp reads older than the return.
    tracker.observe([{ ...returned, activeOrderAt: "2026-06-02T01:00:00Z" }]);
    expect(tracker.returnedAt(returned)).toBeUndefined();
  });

  it("stamps only stable returns and sorts them in their actual return order", () => {
    const tracker = createInboxReturnTracker();
    const a = { ...thread("a", false), createdAt: "1970-01-01T00:00:00Z" };
    const b = { ...thread("b", false), createdAt: "1970-01-01T00:00:00Z" };
    tracker.observe([thread("a", true), thread("b", true)]);
    tracker.observe([a, thread("b", true)]);
    vi.advanceTimersByTime(500);
    tracker.observe([a, b]);
    vi.advanceTimersByTime(1_500);
    expect(tracker.returnedAt(a)).toBe(12_000);
    expect(tracker.returnedAt(b)).toBeUndefined();
    vi.advanceTimersByTime(500);
    expect(sortInboxThreadsByReturn([a, b], tracker.returnedAt).map((entry) => entry.id)).toEqual([
      "b",
      "a",
    ]);
  });
});

describe("sortInboxThreadsByReturn", () => {
  const at = (hour: number) => `2026-06-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const ran = (hour: number) => ({
    runId: RunId.make(`run-${hour}`),
    status: "completed" as const,
    assistantMessageId: null,
    requestedAt: at(hour),
    startedAt: at(hour),
    completedAt: at(hour),
  });
  const group = { id: "group", name: "Group" };

  it("orders a group by its latest active thread and lifts it when a member finishes", () => {
    // A move saved before the origin's last return no longer holds.
    const origin = {
      ...thread("origin", false),
      createdAt: at(9),
      latestRun: ran(11),
      activeOrderKey: "m",
      activeOrderAt: at(10),
      group,
    };
    const other = { ...thread("other", false), createdAt: at(10), group: null };
    const child = { ...thread("child", false), createdAt: at(12), group };
    const order = (threads: (typeof origin | typeof other | typeof child)[]) =>
      adjacentGroupMembers(sortInboxThreadsByReturn(threads)).map((entry) => entry.id);
    expect(order([origin, other, child])).toEqual(["child", "origin", "other"]);

    // When a member finishes a later run, it lifts the group above newer ungrouped rows.
    const newer = { ...thread("newer", false), createdAt: at(13), group: null };
    const finishedOrigin = { ...origin, latestRun: ran(14) };
    expect(order([finishedOrigin, other, child, newer])).toEqual([
      "origin",
      "child",
      "newer",
      "other",
    ]);

    // A manual group drag holds until a member returns after the drag.
    const draggedOrigin = { ...finishedOrigin, activeOrderKey: "ya", activeOrderAt: at(15) };
    const draggedChild = { ...child, activeOrderKey: "yb", activeOrderAt: at(15) };
    expect(order([draggedOrigin, other, draggedChild, newer])).toEqual([
      "newer",
      "other",
      "origin",
      "child",
    ]);
    expect(order([draggedOrigin, other, { ...draggedChild, latestRun: ran(16) }, newer])).toEqual([
      "child",
      "origin",
      "newer",
      "other",
    ]);
  });
});

describe("resolveThreadListStatus", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const idle = { hasPendingApprovals: false, hasPendingUserInput: false, runtime: null };

  it("prioritizes awaiting input over a running runtime, below approval", () => {
    expect(
      resolveThreadListStatus({
        ...idle,
        hasPendingUserInput: true,
        runtime,
        blockedOnThreadWait: true,
      }),
    ).toBe("input");
    expect(
      resolveThreadListStatus({
        ...idle,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        blockedOnThreadWait: true,
        runtime,
      }),
    ).toBe("approval");
  });

  it("reports worktree setup as preparing, and failed only while the latest run failed", () => {
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "preparing" as const },
      }),
    ).toBe("preparing");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe("failed");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "completed" as const, lastError: "persisted" },
      }),
    ).toBe("ready");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "idle" as const, lastError: "persisted" },
      }),
    ).toBe("waiting");
  });
});
