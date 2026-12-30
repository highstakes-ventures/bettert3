import { CommandId, IsoDateTime, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ScheduledTask,
  scheduledTaskKeepsThreadWaiting,
} from "@t3tools/contracts/scheduledTask";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";

type ScheduledTaskApi = ScheduledTaskService.ScheduledTaskService["Service"];
export type ScheduledTaskSnoozePort = Pick<
  ScheduledTaskApi,
  "list" | "find" | "upsert" | "setEnabled" | "delete" | "deleteForThread"
>;
type ThreadSnoozePort = Pick<
  ThreadManagementService.ThreadManagementService["Service"],
  "getThreadRecords" | "dispatch"
>;
type UuidPort = Pick<SecureRandom.SecureRandom["Service"], "uuidV4">;

function isSnoozingBoundTask(
  task: Pick<
    ScheduledTask,
    "threadId" | "enabled" | "schedule" | "nextRunAt" | "pendingDispatchThreadIds"
  >,
): task is ScheduledTask & { readonly threadId: ThreadId; readonly nextRunAt: IsoDateTime } {
  return (
    task.threadId !== null &&
    task.nextRunAt !== null &&
    task.schedule.type !== "webhook" &&
    scheduledTaskKeepsThreadWaiting(task, task.threadId)
  );
}

const makeSnoozeHelpers = (
  base: Pick<ScheduledTaskApi, "list">,
  threads: ThreadSnoozePort,
  random: UuidPort,
) => {
  const snoozeBoundThread = Effect.fn("ScheduledTaskSnooze.snoozeBoundThread")(function* (
    threadId: ThreadId,
    nextRunAt: IsoDateTime,
    options?: {
      readonly replaceSnoozedUntil?: string | null;
      readonly updatedAt?: string;
      readonly requireUnwoken?: boolean;
    },
  ) {
    const nextRunAtMs = Date.parse(nextRunAt);
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (!Number.isFinite(nextRunAtMs) || nextRunAtMs <= nowMs) return;

    const records = yield* threads
      .getThreadRecords(threadId, [])
      .pipe(Effect.orElseSucceed(() => null));
    const thread = records?.thread;
    if (
      !thread ||
      thread.deletedAt !== null ||
      thread.archivedAt !== null ||
      thread.settledOverride === "settled"
    ) {
      return;
    }

    const currentSnoozedUntilMs =
      thread.snoozedUntil == null ? null : DateTime.toEpochMillis(thread.snoozedUntil);
    const currentlySnoozed = currentSnoozedUntilMs !== null && currentSnoozedUntilMs > nowMs;
    const replaceMs =
      options?.replaceSnoozedUntil == null ? null : Date.parse(options.replaceSnoozedUntil);
    if (currentlySnoozed) {
      if (currentSnoozedUntilMs === nextRunAtMs) return;
      if (replaceMs === null || currentSnoozedUntilMs !== replaceMs) return;
    } else if (options?.requireUnwoken === true && thread.lastSnoozeWakeAt != null) {
      const wokeMs = DateTime.toEpochMillis(thread.lastSnoozeWakeAt);
      const taskUpdatedMs = options.updatedAt == null ? Number.NaN : Date.parse(options.updatedAt);
      if (Number.isFinite(taskUpdatedMs) && wokeMs >= taskUpdatedMs) return;
    }

    const uuid = yield* random.uuidV4();
    yield* threads
      .dispatch({
        type: "thread.snooze",
        commandId: CommandId.make(`server:scheduled-task-snooze:${threadId}:${uuid}`),
        threadId,
        snoozedUntil: nextRunAt,
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.logDebug("Scheduled task thread snooze skipped", { threadId, nextRunAt, cause }),
        ),
      );
  });

  const maybeUnsnoozeBoundThread = Effect.fn("ScheduledTaskSnooze.maybeUnsnoozeBoundThread")(
    function* (threadId: ThreadId, previousNextRunAt: string | null) {
      if (previousNextRunAt === null) return;
      const previousMs = Date.parse(previousNextRunAt);
      if (!Number.isFinite(previousMs)) return;

      const records = yield* threads
        .getThreadRecords(threadId, [])
        .pipe(Effect.orElseSucceed(() => null));
      const thread = records?.thread;
      if (!thread || thread.snoozedUntil == null) return;
      if (DateTime.toEpochMillis(thread.snoozedUntil) !== previousMs) return;

      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const { tasks } = yield* base.list().pipe(Effect.orElseSucceed(() => ({ tasks: [] })));
      let earliestNext: IsoDateTime | null = null;
      let earliestNextMs = Number.POSITIVE_INFINITY;
      for (const task of tasks) {
        if (!isSnoozingBoundTask(task) || task.threadId !== threadId) continue;
        const candidateMs = Date.parse(task.nextRunAt);
        if (Number.isFinite(candidateMs) && candidateMs > nowMs && candidateMs < earliestNextMs) {
          earliestNextMs = candidateMs;
          earliestNext = task.nextRunAt;
        }
      }

      const uuid = yield* random.uuidV4();
      if (earliestNext !== null) {
        yield* threads
          .dispatch({
            type: "thread.snooze",
            commandId: CommandId.make(`server:scheduled-task-snooze:${threadId}:${uuid}`),
            threadId,
            snoozedUntil: earliestNext,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logDebug("Scheduled task replacement snooze skipped", {
                threadId,
                nextRunAt: earliestNext,
                cause,
              }),
            ),
          );
        return;
      }

      yield* threads
        .dispatch({
          type: "thread.unsnooze",
          commandId: CommandId.make(`server:scheduled-task-unsnooze:${threadId}:${uuid}`),
          threadId,
          reason: "user",
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logDebug("Scheduled task thread unsnooze skipped", { threadId, cause }),
          ),
        );
    },
  );

  return { snoozeBoundThread, maybeUnsnoozeBoundThread };
};

export const reconcileScheduledTaskSnoozes = Effect.fn("ScheduledTaskSnooze.reconcile")(function* (
  base: Pick<ScheduledTaskApi, "list">,
  threads: ThreadSnoozePort,
  random: UuidPort,
) {
  const { snoozeBoundThread } = makeSnoozeHelpers(base, threads, random);
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  const { tasks } = yield* base.list();
  const pendingByThread = new Map<
    ThreadId,
    { nextRunAt: IsoDateTime; nextRunAtMs: number; updatedAt: string; updatedAtMs: number }
  >();
  for (const task of tasks) {
    if (task.schedule.type !== "once" || !isSnoozingBoundTask(task)) continue;
    const nextRunAtMs = Date.parse(task.nextRunAt);
    if (!Number.isFinite(nextRunAtMs) || nextRunAtMs <= nowMs) continue;
    const updatedAtMs = Date.parse(task.updatedAt);
    const existing = pendingByThread.get(task.threadId);
    if (existing === undefined) {
      pendingByThread.set(task.threadId, {
        nextRunAt: task.nextRunAt,
        nextRunAtMs,
        updatedAt: task.updatedAt,
        updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
      });
      continue;
    }
    if (nextRunAtMs < existing.nextRunAtMs) {
      existing.nextRunAt = task.nextRunAt;
      existing.nextRunAtMs = nextRunAtMs;
    }
    if (Number.isFinite(updatedAtMs) && updatedAtMs > existing.updatedAtMs) {
      existing.updatedAt = task.updatedAt;
      existing.updatedAtMs = updatedAtMs;
    }
  }
  for (const [threadId, entry] of pendingByThread) {
    yield* snoozeBoundThread(threadId, entry.nextRunAt, {
      updatedAt: entry.updatedAt,
      requireUnwoken: true,
    });
  }
});

export function wrapScheduledTaskServiceWithSnooze<T extends ScheduledTaskSnoozePort>(
  base: T,
  threads: ThreadSnoozePort,
  random: UuidPort,
): T {
  const { snoozeBoundThread, maybeUnsnoozeBoundThread } = makeSnoozeHelpers(base, threads, random);
  return {
    ...base,
    upsert: Effect.fn("ScheduledTaskSnooze.upsert")(function* (input) {
      const previous =
        input.id === undefined
          ? null
          : yield* base.find(input.id).pipe(Effect.orElseSucceed(() => null));
      const result = yield* base.upsert(input);
      const task = result.task;
      if (
        previous?.threadId != null &&
        (previous.threadId !== task.threadId || !isSnoozingBoundTask(task))
      ) {
        yield* maybeUnsnoozeBoundThread(previous.threadId, previous.nextRunAt);
      }
      if (isSnoozingBoundTask(task)) {
        yield* snoozeBoundThread(task.threadId, task.nextRunAt, {
          replaceSnoozedUntil: previous?.threadId === task.threadId ? previous.nextRunAt : null,
        });
      }
      return result;
    }),
    setEnabled: Effect.fn("ScheduledTaskSnooze.setEnabled")(function* (input) {
      const previous = yield* base.find(input.id).pipe(Effect.orElseSucceed(() => null));
      const result = yield* base.setEnabled(input);
      if (isSnoozingBoundTask(result.task)) {
        yield* snoozeBoundThread(result.task.threadId, result.task.nextRunAt, {
          replaceSnoozedUntil: previous?.nextRunAt ?? null,
        });
      } else if (previous?.threadId != null) {
        yield* maybeUnsnoozeBoundThread(previous.threadId, previous.nextRunAt);
      }
      return result;
    }),
    delete: Effect.fn("ScheduledTaskSnooze.delete")(function* (input) {
      const previous = yield* base.find(input.id).pipe(Effect.orElseSucceed(() => null));
      const result = yield* base.delete(input);
      if (previous?.threadId != null) {
        yield* maybeUnsnoozeBoundThread(previous.threadId, previous.nextRunAt);
      }
      return result;
    }),
    deleteForThread: Effect.fn("ScheduledTaskSnooze.deleteForThread")(function* (threadId) {
      const { tasks } = yield* base.list().pipe(Effect.orElseSucceed(() => ({ tasks: [] })));
      const previousNextRunAts = tasks.flatMap((task) =>
        task.threadId === threadId && task.nextRunAt !== null ? [task.nextRunAt] : [],
      );
      yield* base.deleteForThread(threadId);
      for (const nextRunAt of previousNextRunAts) {
        yield* maybeUnsnoozeBoundThread(threadId, nextRunAt);
      }
    }),
  };
}

export const layerWithScheduledTaskSnooze = Layer.effect(
  ScheduledTaskService.ScheduledTaskService,
  Effect.gen(function* () {
    const base = yield* ScheduledTaskService.ScheduledTaskService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const random = yield* SecureRandom.SecureRandom;
    yield* reconcileScheduledTaskSnoozes(base, threads, random).pipe(
      Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 2 }),
      Effect.catch((cause) =>
        Effect.logDebug("Initial scheduled task snooze reconciliation skipped", { cause }),
      ),
      Effect.forkScoped,
    );
    return ScheduledTaskService.ScheduledTaskService.of(
      wrapScheduledTaskServiceWithSnooze(base, threads, random),
    );
  }),
);
