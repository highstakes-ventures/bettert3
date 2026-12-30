import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ProjectId, ThreadId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Execution from "./AutomationExecutionService.ts";
import * as Runtime from "../orchestration-v2/runtimeLayer.ts";
import * as Scheduled from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Launch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Threads from "../orchestration-v2/ThreadManagementService.ts";
import * as Folders from "../project/ManagedProjectFolders.ts";
import * as Secrets from "../secrets/SecretRequests.ts";
import * as Adapter from "./ScheduledTasks.ts";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

function withMationProxy(proxy: Execution.AutomationExecutionService["Service"]["proxy"]) {
  return Adapter.layer.pipe(
    Layer.provide(Layer.mock(Execution.AutomationExecutionService)({ proxy })),
  );
}

it.effect.each([
  { ownsSchedules: undefined, url: "http://mation.test" },
  { ownsSchedules: "0", url: "http://mation.test" },
  { ownsSchedules: "1", url: "http://mation.test" },
  { ownsSchedules: "1", url: undefined },
])(
  "Mation's explicit ownership persists through connection failure, config=%j",
  ({ ownsSchedules, url }) =>
    Effect.gen(function* () {
      const registrations: string[] = [];
      const calls: string[] = [];
      const selected = Runtime.layerScheduledTaskOwner.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Environment, {
              ...(url === undefined ? {} : { MATION_URL: url }),
              ...(ownsSchedules === undefined ? {} : { MATION_OWNS_SCHEDULES: ownsSchedules }),
            }),
            Layer.mock(Execution.AutomationExecutionService)({
              proxy: (path) =>
                Effect.sync(() => calls.push(String(path))).pipe(
                  Effect.flatMap(() =>
                    url
                      ? Effect.succeed({
                          status: 200,
                          body: new TextEncoder().encode('{"tasks":[]}'),
                          contentType: "application/json",
                        })
                      : Effect.fail(
                          new Execution.MationOperationError({
                            operation: "proxy",
                            cause: new Error("Mation is not connected."),
                          }),
                        ),
                  ),
                ),
            }),
            Layer.mock(Scheduler.Scheduler)({
              register: (name) =>
                Effect.sync(() => {
                  registrations.push(name);
                }),
            }),
            Layer.mock(Launch.ThreadLaunchService)({}),
            Layer.mock(Threads.ThreadManagementService)({}),
            Layer.mock(Secrets.SecretRequests)({}),
            Layer.mock(Folders.ManagedProjectFolders)({
              namedProjectsRoot: "/projects",
              isScratchProject: () => Effect.succeed(false),
            }),
            ManagedPolicy.layerTest(),
            NodeCrypto.layer,
            Sqlite.layerMemory,
          ),
        ),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* Scheduled.ScheduledTaskService;
          if (ownsSchedules === "1" && url === undefined) {
            const error = yield* service.list().pipe(Effect.flip);
            assert.equal(error._tag, "ScheduledTaskError");
            assert.match(error.message, /unavailable.*No local T3 schedule/);
            return;
          }
          const result = yield* service.list();
          assert.deepEqual(result.tasks, []);
        }).pipe(Effect.provide(selected)),
      );
      assert.deepEqual(
        registrations,
        ownsSchedules === "1" ? [] : ["scheduled-tasks", "webhook-coalescing"],
      );
      assert.deepEqual(calls, ownsSchedules === "1" ? ["/api/t3/tasks"] : []);
    }),
);

it.effect(
  "the Mation subscription recovers after a failed refresh without starting a native scheduler",
  () => {
    let calls = 0;
    return Effect.gen(function* () {
      const first = yield* Deferred.make<void>();
      const failed = yield* Deferred.make<void>();
      const selected = withMationProxy(() =>
        Effect.gen(function* () {
          calls += 1;
          if (calls === 1) yield* Deferred.succeed(first, undefined);
          if (calls === 2) {
            yield* Deferred.succeed(failed, undefined);
            return yield* new Execution.MationOperationError({
              operation: "proxy",
              cause: new Error("Mation temporarily unavailable"),
            });
          }
          return {
            status: 200,
            body: new TextEncoder().encode('{"tasks":[]}'),
            contentType: "application/json",
          };
        }),
      );
      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* Scheduled.ScheduledTaskService;
          const fiber = yield* service
            .subscribeList()
            .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
          yield* Deferred.await(first);
          yield* TestClock.adjust("5 seconds");
          yield* Deferred.await(failed);
          yield* TestClock.adjust("5 seconds");
          assert.equal((yield* Fiber.join(fiber)).length, 2);
          assert.equal(calls, 3);
        }).pipe(Effect.provide(selected)),
      );
    });
  },
);

function mationTask(boundThread: string | null) {
  return {
    id: "task",
    title: "Daily",
    prompt: "Review",
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    projectId: "old-project",
    threadId: boundThread,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: "codex", model: "model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "mcp",
    createdAt: "2026-11-02T10:00:00Z",
    updatedAt: "2026-11-02T10:00:00Z",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

it.effect("waits for Mation to record completion before using the next run time", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const nextRunAt = "2026-11-02T10:01:00Z";
    let reads = 0;
    const service = withMationProxy(() =>
      Effect.gen(function* () {
        const running = reads++ === 0;
        const task = {
          ...mationTask("bound"),
          lastRunStatus: running ? "running" : "succeeded",
          nextRunAt: running ? null : nextRunAt,
        };
        if (running) yield* Deferred.succeed(started, undefined);
        return {
          status: 200,
          contentType: "application/json",
          body: new TextEncoder().encode(JSON.stringify({ tasks: [task] })),
        };
      }),
    );
    const settled = yield* Effect.gen(function* () {
      const tasks = yield* Scheduled.ScheduledTaskService;
      return yield* tasks.findSettled(ScheduledTaskId.make("task"));
    }).pipe(Effect.provide(service), Effect.forkChild);
    yield* Deferred.await(started);
    yield* TestClock.adjust("5 seconds");
    assert.equal((yield* Fiber.join(settled))?.nextRunAt, nextRunAt);
    assert.equal(reads, 2);
  }),
);

it.effect.each([null, "other-thread", "moving-thread"])(
  "keeps Mation-owned tasks unchanged when promoting a chat bound to %s",
  (boundThread) =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const tasks = [mationTask(boundThread)];
      const result = yield* Effect.gen(function* () {
        const service = yield* Scheduled.ScheduledTaskService;
        return yield* service
          .moveThreadTasks({
            threadIds: [ThreadId.make("moving-thread")],
            projectId: ProjectId.make("new-project"),
          })
          .pipe(Effect.result);
      }).pipe(
        Effect.provide(
          withMationProxy((path) => {
            calls.push(path);
            return Effect.succeed({
              status: 200,
              body: new TextEncoder().encode(JSON.stringify({ tasks })),
              contentType: "application/json",
            });
          }),
        ),
      );
      assert.equal(result._tag, boundThread === "moving-thread" ? "Failure" : "Success");
      assert.deepEqual(calls, ["/api/t3/tasks"]);
      assert.equal(tasks[0]!.projectId, "old-project");
    }),
);

it.effect.each([
  { threadMode: "continue" },
  { threadMode: "new_thread" },
  { threadMode: "fresh_session" },
  { threadMode: "continue", gateScript: "test -f ready" },
] as const)("Mation accepts only scheduling options it can persist: %j", (options) =>
  Effect.gen(function* () {
    const { threadMode } = options;
    const input = {
      title: "Review",
      prompt: "Review work",
      enabled: true,
      projectId: ProjectId.make("project"),
      threadId: threadMode === "new_thread" ? null : ThreadId.make("thread"),
      ...options,
      schedule: { type: "interval" as const, everyMs: 60_000 },
      workspaceStrategy: { type: "root" as const },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      createdBy: "user" as const,
      creationSource: "mcp" as const,
    };
    const task = {
      ...input,
      id: ScheduledTaskId.make("task"),
      createdAt: "2026-11-11T08:00:00Z",
      updatedAt: "2026-11-11T08:00:00Z",
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never" as const,
      lastRunError: null,
      runCount: 0,
    };
    const calls: string[] = [];
    const outcome = yield* Effect.gen(function* () {
      const service = yield* Scheduled.ScheduledTaskService;
      return yield* service.upsert(input).pipe(Effect.result);
    }).pipe(
      Effect.provide(
        withMationProxy((path) => {
          calls.push(path);
          return Effect.succeed({
            status: 200,
            contentType: "application/json",
            body: new TextEncoder().encode(JSON.stringify({ task })),
          });
        }),
      ),
    );
    if ("gateScript" in options) {
      assert.equal(outcome._tag, "Failure");
      assert.deepEqual(calls, []);
    } else if (threadMode === "fresh_session") {
      assert.equal(outcome._tag, "Failure");
      if (outcome._tag === "Failure")
        assert.match(outcome.failure.message, /fresh session.*not supported/i);
      assert.deepEqual(calls, []);
    } else {
      assert.equal(outcome._tag, "Success");
      assert.deepEqual(calls, ["/api/t3/tasks/upsert"]);
    }
  }),
);
