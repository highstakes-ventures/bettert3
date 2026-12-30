import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ExecutionLifecycleFinishInput,
  type ExecutionLifecycleRenewInput,
  type ExecutionLifecycleState,
} from "@t3tools/contracts/executionRequest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  ExecutionLifecycleConflictError,
  ExecutionLifecycleNotFoundError,
  ExecutionLifecyclePolicy,
  ExecutionLifecycleStorageError,
  type ThreadExecutionLifecycleMode,
  type ThreadExecutionLifecycleState,
} from "../orchestration-v2/ExecutionLifecyclePolicy.ts";

interface ExecutionLifecycleRow {
  readonly thread_id: string;
  readonly owner_command_id: string;
  readonly project_id: string;
  readonly mode: ThreadExecutionLifecycleMode;
  readonly lease_until: string | null;
  readonly finished_at: string | null;
  readonly settle_on_finish: number;
  readonly updated_at: string;
}

const encodeIdList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

function parseMillis(iso: string | null): number | null {
  if (iso === null) return null;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? null : parsed;
}

function toWireState(
  row: ExecutionLifecycleRow,
  options?: { readonly stale?: boolean },
): ExecutionLifecycleState {
  return {
    commandId: CommandId.make(row.owner_command_id),
    threadId: ThreadId.make(row.thread_id),
    mode: row.mode,
    leaseUntil: row.lease_until,
    finishedAt: row.finished_at,
    settleOnFinish: row.settle_on_finish === 1,
    ...(options?.stale === true ? { stale: true } : {}),
  };
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const wakeups = yield* PubSub.unbounded<ThreadId>();

  const readRow = (threadId: ThreadId) =>
    sql<ExecutionLifecycleRow>`
      SELECT
        thread_id,
        owner_command_id,
        project_id,
        mode,
        lease_until,
        finished_at,
        settle_on_finish,
        updated_at
      FROM bettert3_execution_lifecycles
      WHERE thread_id = ${threadId}
      LIMIT 1
    `.pipe(Effect.map((rows) => rows[0]));

  const mapStorageError = (operation: "read" | "write") => (cause: unknown) =>
    new ExecutionLifecycleStorageError({ operation, cause });

  const recordStart: ExecutionLifecyclePolicy["Service"]["recordStart"] = Effect.fn(
    "AutomaticExecutionLifecycle.recordStart",
  )(function* ({ commandId, projectId, threadId, lifecycle }) {
    if (lifecycle === undefined) return;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const leaseUntil = lifecycle.mode === "managed" ? lifecycle.leaseUntil : null;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* readRow(threadId);
          // Idempotent retry for the same owner command preserves renewals and finish state.
          if (existing?.owner_command_id === commandId) return;
          yield* sql`
            INSERT INTO bettert3_execution_lifecycles (
              thread_id,
              owner_command_id,
              project_id,
              mode,
              lease_until,
              finished_at,
              settle_on_finish,
              updated_at
            ) VALUES (
              ${threadId},
              ${commandId},
              ${projectId},
              ${lifecycle.mode},
              ${leaseUntil},
              NULL,
              1,
              ${nowIso}
            )
            ON CONFLICT(thread_id) DO UPDATE SET
              owner_command_id = excluded.owner_command_id,
              project_id = excluded.project_id,
              mode = excluded.mode,
              lease_until = excluded.lease_until,
              finished_at = NULL,
              settle_on_finish = 1,
              updated_at = excluded.updated_at
          `;
        }),
      )
      .pipe(Effect.mapError(mapStorageError("write")));
  });

  const renew: ExecutionLifecyclePolicy["Service"]["renew"] = Effect.fn(
    "AutomaticExecutionLifecycle.renew",
  )(function* (commandId: CommandId, input: ExecutionLifecycleRenewInput) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* readRow(input.threadId).pipe(
            Effect.mapError(mapStorageError("read")),
          );
          if (existing === undefined) {
            return yield* new ExecutionLifecycleNotFoundError({ commandId });
          }
          if (
            existing.project_id !== input.projectId ||
            existing.owner_command_id !== commandId ||
            existing.mode !== "managed" ||
            existing.finished_at !== null
          ) {
            return yield* new ExecutionLifecycleConflictError({ commandId });
          }
          const currentMs = parseMillis(existing.lease_until);
          const nextMs = parseMillis(input.leaseUntil);
          const leaseUntil =
            currentMs !== null && nextMs !== null && currentMs > nextMs
              ? existing.lease_until!
              : input.leaseUntil;
          yield* sql`
            UPDATE bettert3_execution_lifecycles
            SET lease_until = ${leaseUntil},
                updated_at = ${nowIso}
            WHERE thread_id = ${input.threadId}
              AND owner_command_id = ${commandId}
          `.pipe(Effect.mapError(mapStorageError("write")));
          return toWireState({
            ...existing,
            lease_until: leaseUntil,
            updated_at: nowIso,
          });
        }),
      )
      .pipe(
        Effect.catchIf(
          (error) =>
            error._tag !== "ExecutionLifecycleNotFoundError" &&
            error._tag !== "ExecutionLifecycleConflictError" &&
            error._tag !== "ExecutionLifecycleStorageError",
          mapStorageError("write"),
        ),
      );
  });

  const finish: ExecutionLifecyclePolicy["Service"]["finish"] = Effect.fn(
    "AutomaticExecutionLifecycle.finish",
  )(function* (commandId: CommandId, input: ExecutionLifecycleFinishInput) {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const result = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const existing = yield* readRow(input.threadId).pipe(
            Effect.mapError(mapStorageError("read")),
          );
          if (existing === undefined) {
            return yield* new ExecutionLifecycleNotFoundError({ commandId });
          }
          if (existing.project_id !== input.projectId) {
            return yield* new ExecutionLifecycleConflictError({ commandId });
          }
          // Stale finish from a superseded command must never clear the newer owner's lease.
          if (existing.owner_command_id !== commandId) {
            return {
              state: toWireState(existing, { stale: true }),
              shouldWake: false,
            };
          }
          if (existing.finished_at !== null) {
            return {
              state: toWireState(existing),
              shouldWake: existing.settle_on_finish === 1,
            };
          }
          const settleOnFinish = input.settle === false ? 0 : 1;
          yield* sql`
            UPDATE bettert3_execution_lifecycles
            SET finished_at = ${nowIso},
                settle_on_finish = ${settleOnFinish},
                updated_at = ${nowIso}
            WHERE thread_id = ${input.threadId}
              AND owner_command_id = ${commandId}
          `.pipe(Effect.mapError(mapStorageError("write")));
          return {
            state: toWireState({
              ...existing,
              finished_at: nowIso,
              settle_on_finish: settleOnFinish,
              updated_at: nowIso,
            }),
            shouldWake: settleOnFinish === 1,
          };
        }),
      )
      .pipe(
        Effect.catchIf(
          (error) =>
            error._tag !== "ExecutionLifecycleNotFoundError" &&
            error._tag !== "ExecutionLifecycleConflictError" &&
            error._tag !== "ExecutionLifecycleStorageError",
          mapStorageError("write"),
        ),
      );
    if (result.shouldWake) {
      yield* PubSub.publish(wakeups, input.threadId);
    }
    return result.state;
  });

  const getStates: ExecutionLifecyclePolicy["Service"]["getStates"] = Effect.fn(
    "AutomaticExecutionLifecycle.getStates",
  )(function* (threadIds) {
    if (threadIds.length === 0) return new Map();
    const rows = yield* sql<ExecutionLifecycleRow>`
      SELECT
        thread_id,
        owner_command_id,
        project_id,
        mode,
        lease_until,
        finished_at,
        settle_on_finish,
        updated_at
      FROM bettert3_execution_lifecycles
      WHERE thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))
    `.pipe(NodeSqliteClient.readOnly, Effect.mapError(mapStorageError("read")));
    const states = new Map<ThreadId, ThreadExecutionLifecycleState>();
    for (const row of rows) {
      states.set(ThreadId.make(row.thread_id), {
        mode: row.mode,
        leaseUntilMs: parseMillis(row.lease_until),
        finishedAtMs: parseMillis(row.finished_at),
        settleOnFinish: row.settle_on_finish === 1,
      });
    }
    return states;
  });

  const listActiveManagedLeaseThreadIds: ExecutionLifecyclePolicy["Service"]["listActiveManagedLeaseThreadIds"] =
    Effect.fn("AutomaticExecutionLifecycle.listActiveManagedLeaseThreadIds")(function* (nowMs) {
      const cutoffIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
      const rows = yield* sql<{ readonly thread_id: string }>`
        SELECT thread_id
        FROM bettert3_execution_lifecycles
          INDEXED BY bettert3_execution_lifecycles_active_lease_idx
        WHERE mode = 'managed'
          AND finished_at IS NULL
          AND lease_until IS NOT NULL
          AND lease_until > ${cutoffIso}
      `.pipe(NodeSqliteClient.readOnly, Effect.mapError(mapStorageError("read")));
      return new Set(rows.map((row) => ThreadId.make(row.thread_id)));
    });

  return ExecutionLifecyclePolicy.of({
    recordStart,
    renew,
    finish,
    getStates,
    listActiveManagedLeaseThreadIds,
    subscribeWakeups: Effect.map(PubSub.subscribe(wakeups), Stream.fromSubscription),
  });
});

export const layer = Layer.effect(ExecutionLifecyclePolicy, make);
