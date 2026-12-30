import { IsoDateTime, ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import { type ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { it, expect } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  reconcileScheduledTaskSnoozes,
  wrapScheduledTaskServiceWithSnooze,
  type ScheduledTaskSnoozePort,
} from "./scheduledTaskSnooze.ts";
import { resolveTodoReturnWakeAt } from "./todoSnooze.ts";

const threadId = ThreadId.make("thread-scheduled");
const projectId = ProjectId.make("project-1");
const nextRunAt = IsoDateTime.make("2027-01-05T09:00:00.000Z");
const updatedRunAt = IsoDateTime.make("2027-01-08T09:00:00.000Z");

interface TaskOverrides {
  readonly id?: ScheduledTaskId;
  readonly enabled?: boolean;
  readonly threadId?: ThreadId | null;
  readonly schedule?: ScheduledTask["schedule"];
  readonly nextRunAt?: IsoDateTime | null;
}

function makeTask(overrides: TaskOverrides = {}): ScheduledTask {
  return {
    id: overrides.id ?? ScheduledTaskId.make("task-1"),
    title: "Check return status",
    prompt: "Check email and tracking",
    enabled: overrides.enabled ?? true,
    schedule: overrides.schedule ?? { type: "once", at: nextRunAt },
    projectId,
    threadId: overrides.threadId === undefined ? threadId : overrides.threadId,
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdAt: IsoDateTime.make("2026-12-21T08:36:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-21T08:36:00.000Z"),
    nextRunAt: overrides.nextRunAt === undefined ? nextRunAt : overrides.nextRunAt,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
    sendMode: "queue",
    createdBy: "agent",
    creationSource: "mcp",
  };
}

function makeFakeThread(overrides: Partial<OrchestrationV2AppThread> = {}) {
  return {
    id: threadId,
    projectId,
    deletedAt: null,
    archivedAt: null,
    settledOverride: "active" as const,
    snoozedUntil: null,
    snoozedAt: null,
    lastSnoozeWakeAt: null,
    ...overrides,
  } as OrchestrationV2AppThread;
}

function makeHarness(initialThread: OrchestrationV2AppThread, initialTasks: ScheduledTask[] = []) {
  let seq = 0;
  const random = { uuidV4: () => Effect.sync(() => `uuid-${++seq}`) };
  let thread = initialThread;
  const tasks = new Map<ScheduledTaskId, ScheduledTask>(
    initialTasks.map((task) => [task.id, task]),
  );
  const commands: OrchestrationV2ServerCommand[] = [];
  const base: ScheduledTaskSnoozePort = {
    list: () => Effect.succeed({ tasks: [...tasks.values()] }),
    find: (id) => Effect.succeed(tasks.get(id) ?? null),
    upsert: (input) =>
      Effect.sync(() => {
        const id = input.id ?? ScheduledTaskId.make("task-1");
        const task = makeTask({
          id,
          enabled: input.enabled,
          threadId: input.threadId ?? null,
          schedule:
            input.schedule.type === "webhook"
              ? { type: "webhook", signature: null }
              : input.schedule,
          nextRunAt:
            input.enabled && input.schedule.type === "once"
              ? input.schedule.at
              : input.enabled && input.schedule.type !== "webhook"
                ? nextRunAt
                : null,
        });
        tasks.set(id, task);
        return { task };
      }),
    setEnabled: (input) =>
      Effect.sync(() => {
        const existing = tasks.get(input.id)!;
        const task: ScheduledTask = {
          ...existing,
          enabled: input.enabled,
          nextRunAt: input.enabled ? nextRunAt : null,
        };
        tasks.set(input.id, task);
        return { task };
      }),
    delete: (input) =>
      Effect.sync(() => {
        tasks.delete(input.id);
        return { id: input.id, deleted: true };
      }),
    deleteForThread: (targetThreadId) =>
      Effect.sync(() => {
        for (const [id, task] of tasks) {
          if (task.threadId === targetThreadId) tasks.delete(id);
        }
      }),
  };
  const threads = {
    getThreadRecords: () => Effect.succeed({ thread } as never),
    dispatch: (command: OrchestrationV2ServerCommand) =>
      Effect.sync(() => {
        commands.push(command);
        if (command.type === "thread.snooze") {
          thread = {
            ...thread,
            snoozedUntil: DateTime.makeUnsafe(command.snoozedUntil),
          };
        } else if (command.type === "thread.unsnooze") {
          thread = {
            ...thread,
            snoozedUntil: null,
            lastSnoozeWakeAt: DateTime.makeUnsafe("2026-12-27T10:00:00.000Z"),
          };
        }
        return { sequence: commands.length } as never;
      }),
  };
  return {
    base,
    threads,
    random,
    commands,
    getThread: () => thread,
    service: wrapScheduledTaskServiceWithSnooze(base, threads, random),
  };
}

it.effect("snoozes a bound thread on upsert, updates on reschedule, and unsnoozes on disable", () =>
  Effect.gen(function* () {
    const harness = makeHarness(makeFakeThread());
    const baseInput = {
      title: "Check return status",
      prompt: "Check email",
      enabled: true,
      schedule: { type: "once" as const, at: nextRunAt },
      projectId,
      threadId,
      threadMode: "continue" as const,
      workspaceStrategy: { type: "root" as const },
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5",
      },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
    };

    yield* harness.service.upsert(baseInput);
    expect(harness.commands.at(-1)).toMatchObject({
      type: "thread.snooze",
      threadId,
      snoozedUntil: nextRunAt,
    });

    yield* harness.service.upsert({
      ...baseInput,
      id: ScheduledTaskId.make("task-1"),
      schedule: { type: "once", at: updatedRunAt },
    });
    expect(harness.commands.at(-1)).toMatchObject({
      type: "thread.snooze",
      threadId,
      snoozedUntil: updatedRunAt,
    });

    yield* harness.service.setEnabled({ id: ScheduledTaskId.make("task-1"), enabled: false });
    expect(harness.commands.at(-1)).toMatchObject({
      type: "thread.unsnooze",
      threadId,
    });
  }),
);

it.effect("does not overwrite or clear a manual snooze with a different wake time", () =>
  Effect.gen(function* () {
    const manualWake = DateTime.makeUnsafe("2027-02-01T08:00:00.000Z");
    const task = makeTask();
    const harness = makeHarness(makeFakeThread({ snoozedUntil: manualWake }), [task]);

    yield* harness.service.delete({ id: task.id });
    expect(harness.commands).toEqual([]);
    expect(harness.getThread().snoozedUntil).toEqual(manualWake);
  }),
);

it.effect("reconciles existing one-time schedules unless the user manually woke the thread", () =>
  Effect.gen(function* () {
    const task = makeTask();
    const unwoken = makeHarness(makeFakeThread(), [task]);
    yield* reconcileScheduledTaskSnoozes(unwoken.base, unwoken.threads, unwoken.random);
    expect(unwoken.commands).toHaveLength(1);
    expect(unwoken.commands[0]).toMatchObject({
      type: "thread.snooze",
      threadId,
      snoozedUntil: nextRunAt,
    });

    const manuallyWoken = makeHarness(
      makeFakeThread({ lastSnoozeWakeAt: DateTime.makeUnsafe("2026-12-22T09:00:00.000Z") }),
      [task],
    );
    yield* reconcileScheduledTaskSnoozes(
      manuallyWoken.base,
      manuallyWoken.threads,
      manuallyWoken.random,
    );
    expect(manuallyWoken.commands).toEqual([]);
  }),
);

it("resolves future Europe/Amsterdam todo returnOn dates to 09:00 local UTC", () => {
  const now = DateTime.makeUnsafe("2026-12-27T09:00:00.000Z");
  expect(resolveTodoReturnWakeAt("2026-12-28", now)).toBe("2026-12-28T08:00:00.000Z");
  expect(resolveTodoReturnWakeAt("2026-12-27", now)).toBeNull();
  expect(resolveTodoReturnWakeAt("invalid", now)).toBeNull();
});
