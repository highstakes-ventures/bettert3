import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  ExecutionLifecyclePolicy,
  isManagedLifecycleHeld,
  shouldSettleImmediatelyByLifecycle,
} from "../orchestration-v2/ExecutionLifecyclePolicy.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AutomaticExecutionLifecycleService from "./AutomaticExecutionLifecycleService.ts";

const layerSql = AutomaticExecutionLifecycleService.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

it.effect(
  "persists managed leases, renews monotonically, protects against stale finishes, and wakes settlement on finish",
  () =>
    Effect.gen(function* () {
      const policy = yield* ExecutionLifecyclePolicy;
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project:lifecycle");
      const threadManaged = ThreadId.make("thread:managed");
      const threadSingle = ThreadId.make("thread:single");
      const cmd1 = CommandId.make("cmd:1");
      const cmd2 = CommandId.make("cmd:2");
      const cmdSingle = CommandId.make("cmd:single");

      const lease1 = "2026-12-27T10:15:00.000Z";
      const leaseExtended = "2026-12-27T10:30:00.000Z";
      const leaseShorter = "2026-12-27T10:20:00.000Z";
      const nowBeforeLease = Date.parse("2026-12-27T10:05:00.000Z");
      const nowAfterLease = Date.parse("2026-12-27T10:35:00.000Z");

      yield* policy.recordStart({
        commandId: cmdSingle,
        projectId,
        threadId: threadSingle,
        lifecycle: { mode: "settle-on-complete" },
      });
      yield* policy.recordStart({
        commandId: cmd1,
        projectId,
        threadId: threadManaged,
        lifecycle: { mode: "managed", leaseUntil: lease1 },
      });

      const initialStates = yield* policy.getStates([threadSingle, threadManaged]);
      assert.isTrue(shouldSettleImmediatelyByLifecycle(initialStates.get(threadSingle)));
      assert.isTrue(isManagedLifecycleHeld(initialStates.get(threadManaged), nowBeforeLease));
      assert.isFalse(shouldSettleImmediatelyByLifecycle(initialStates.get(threadManaged)));

      // Active lease lookup uses the partial index and respects cutoff.
      const activeBefore = yield* policy.listActiveManagedLeaseThreadIds(nowBeforeLease);
      assert.isTrue(activeBefore.has(threadManaged));
      assert.isFalse(activeBefore.has(threadSingle));
      const activeAfter = yield* policy.listActiveManagedLeaseThreadIds(nowAfterLease);
      assert.isFalse(activeAfter.has(threadManaged));

      const plan = (yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT thread_id
        FROM bettert3_execution_lifecycles
          INDEXED BY bettert3_execution_lifecycles_active_lease_idx
        WHERE mode = 'managed'
          AND finished_at IS NULL
          AND lease_until IS NOT NULL
          AND lease_until > ${DateTime.formatIso(DateTime.makeUnsafe(nowBeforeLease))}
      `)
        .map((row) => row.detail)
        .join("\n");
      assert.include(plan, "bettert3_execution_lifecycles_active_lease_idx");

      // Monotonic renew: extending advances lease, out-of-order shorter renew keeps longer lease.
      const renewed = yield* policy.renew(cmd1, {
        projectId,
        threadId: threadManaged,
        leaseUntil: leaseExtended,
      });
      assert.equal(renewed.leaseUntil, leaseExtended);

      const shorter = yield* policy.renew(cmd1, {
        projectId,
        threadId: threadManaged,
        leaseUntil: leaseShorter,
      });
      assert.equal(shorter.leaseUntil, leaseExtended);

      // Idempotent retry of the original start must not clobber the renewed lease.
      yield* policy.recordStart({
        commandId: cmd1,
        projectId,
        threadId: threadManaged,
        lifecycle: { mode: "managed", leaseUntil: lease1 },
      });
      const afterRetry = yield* policy.getStates([threadManaged]);
      assert.equal(afterRetry.get(threadManaged)?.leaseUntilMs, Date.parse(leaseExtended));

      // A newer owner command takes over the thread; a stale finish from cmd1 does not clear it.
      yield* policy.recordStart({
        commandId: cmd2,
        projectId,
        threadId: threadManaged,
        lifecycle: { mode: "managed", leaseUntil: leaseExtended },
      });
      const wakeups = yield* Queue.unbounded<ThreadId>();
      const wakeupStream = yield* policy.subscribeWakeups;
      const wakeupFiber = yield* wakeupStream.pipe(
        Stream.runForEach((id) => Queue.offer(wakeups, id)),
        Effect.forkChild,
      );

      const staleFinish = yield* policy.finish(cmd1, {
        projectId,
        threadId: threadManaged,
      });
      assert.isTrue(staleFinish.stale);
      assert.isNull(staleFinish.finishedAt);
      const stillHeld = yield* policy.getStates([threadManaged]);
      assert.isTrue(isManagedLifecycleHeld(stillHeld.get(threadManaged), nowBeforeLease));

      // Stale renew is rejected with conflict.
      const staleRenew = yield* policy
        .renew(cmd1, { projectId, threadId: threadManaged, leaseUntil: leaseExtended })
        .pipe(Effect.flip);
      assert.equal(staleRenew._tag, "ExecutionLifecycleConflictError");

      // Current owner finishes and wakes settlement; repeat finish is idempotent.
      const finished = yield* policy.finish(cmd2, {
        projectId,
        threadId: threadManaged,
      });
      assert.isNotNull(finished.finishedAt);
      assert.isUndefined(finished.stale);
      assert.equal(yield* Queue.take(wakeups), threadManaged);

      const finishedAgain = yield* policy.finish(cmd2, {
        projectId,
        threadId: threadManaged,
      });
      assert.equal(finishedAgain.finishedAt, finished.finishedAt);
      assert.equal(yield* Queue.take(wakeups), threadManaged);

      const postFinish = yield* policy.getStates([threadManaged]);
      assert.isFalse(isManagedLifecycleHeld(postFinish.get(threadManaged), nowBeforeLease));
      assert.isTrue(shouldSettleImmediatelyByLifecycle(postFinish.get(threadManaged)));

      // Renew after finish fails with conflict.
      const postFinishRenew = yield* policy
        .renew(cmd2, { projectId, threadId: threadManaged, leaseUntil: leaseExtended })
        .pipe(Effect.flip);
      assert.equal(postFinishRenew._tag, "ExecutionLifecycleConflictError");

      yield* Fiber.interrupt(wakeupFiber);
    }).pipe(Effect.provide(layerSql)),
);
