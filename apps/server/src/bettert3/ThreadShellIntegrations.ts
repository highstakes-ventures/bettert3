import { paiWidgetFromToolItem } from "@t3tools/shared/toolOutput";
import {
  CodexCloudDestination,
  ScheduledTaskId,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  type ProviderThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

export interface AutomaticChatExpiryCursor {
  readonly threadId: ThreadId;
  readonly updatedAt: string;
}

export interface ShellIntegrationColumns {
  readonly scheduled_task_id: string | null;
  readonly completed_run_duration_ms: number | null;
  readonly activity_run_execution_started_at: string | null;
  readonly execution_destination_json: string | null;
}

export interface ShellIntegrationState {
  readonly hasEmailReview: boolean;
  readonly scheduledTaskId: OrchestrationV2ThreadShell["scheduledTaskId"];
  readonly executionDestination: OrchestrationV2ThreadShell["executionDestination"];
  readonly completedRunDurationMs: number | null;
  readonly activityRunExecutionStartedAt: DateTime.Utc | null;
}

export interface SettlementIntegrationColumns {
  readonly latest_user_authored_message_at: string | null;
}

/**
 * Parameter-free subquery selecting active unarchived background automatic thread IDs via
 * `orchestration_v2_projection_threads_automatic_idx`, excluding threads needing user attention
 * or owning an active descendant waiting on user action.
 */
export function backgroundAutomaticThreadIdsSql(sql: SqlClient.SqlClient) {
  return sql`
    SELECT auto_t.thread_id
    FROM orchestration_v2_projection_threads auto_t
      INDEXED BY orchestration_v2_projection_threads_automatic_idx
    WHERE auto_t.deleted_at IS NULL
      AND auto_t.archived_at IS NULL
      AND (
        json_extract(auto_t.payload_json, '$.automationOrigin') IN ('t3', 'external')
        OR (
          json_type(auto_t.payload_json, '$.automationOrigin') = 'null'
          AND json_extract(auto_t.payload_json, '$.createdBy') NOT IN ('user', 'agent')
        )
        OR json_extract(auto_t.payload_json, '$.runDestination.origin') = 'automatic'
      )
      AND COALESCE(json_extract(auto_t.payload_json, '$.externalAttention'), 0) <> 1
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runtime_requests req
        WHERE req.thread_id = auto_t.thread_id
          AND req.status = 'pending'
          AND req.kind <> 'auth_refresh'
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items item
        WHERE item.thread_id = auto_t.thread_id
          AND item.type IN ('secret_request', 'link_request')
          AND item.status = 'waiting'
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_turn_items item
          INDEXED BY orchestration_v2_projection_turn_items_email_review_idx
        LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = item.run_id
        WHERE item.thread_id = auto_t.thread_id
          AND item.type = 'dynamic_tool'
          AND item.status = 'completed'
          AND item.payload_json GLOB '*paiWidget*'
          AND (item.run_id IS NULL OR r.status <> 'rolled_back')
      )
      AND NOT (
        COALESCE(json_extract(auto_t.payload_json, '$.settledOverride'), '') <> 'settled'
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs r
          WHERE r.thread_id = auto_t.thread_id
            AND r.status = 'failed'
            AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs later
              WHERE later.thread_id = auto_t.thread_id
                AND later.ordinal > r.ordinal
                AND later.status IN ('completed', 'preparing', 'starting', 'running', 'waiting')
            )
        )
      )
      AND auto_t.thread_id NOT IN (
        SELECT json_extract(child.payload_json, '$.lineage.rootThreadId')
        FROM orchestration_v2_projection_runtime_requests req
        JOIN orchestration_v2_projection_threads child ON child.thread_id = req.thread_id
        WHERE req.status = 'pending'
          AND req.kind <> 'auth_refresh'
          AND child.deleted_at IS NULL
          AND child.archived_at IS NULL
          AND json_extract(child.payload_json, '$.lineage.rootThreadId') IS NOT NULL
      )
      AND auto_t.thread_id NOT IN (
        SELECT json_extract(child.payload_json, '$.lineage.rootThreadId')
        FROM orchestration_v2_projection_turn_items item
        JOIN orchestration_v2_projection_threads child ON child.thread_id = item.thread_id
        WHERE item.type IN ('secret_request', 'link_request')
          AND item.status = 'waiting'
          AND child.deleted_at IS NULL
          AND child.archived_at IS NULL
          AND json_extract(child.payload_json, '$.lineage.rootThreadId') IS NOT NULL
      )
      AND auto_t.thread_id NOT IN (
        SELECT json_extract(child.payload_json, '$.lineage.rootThreadId')
        FROM orchestration_v2_projection_provider_threads pt
        JOIN orchestration_v2_projection_threads child ON child.thread_id = pt.thread_id
        JOIN json_each(
          CASE WHEN json_valid(pt.payload_json) THEN pt.payload_json ELSE '{}' END,
          '$.pendingBackgroundTasks'
        ) task
        WHERE CASE WHEN json_valid(pt.payload_json)
            THEN json_array_length(pt.payload_json, '$.pendingBackgroundTasks') > 0
            ELSE 0 END
          AND json_extract(task.value, '$.needsUserAction') = 1
          AND child.deleted_at IS NULL
          AND child.archived_at IS NULL
          AND json_extract(child.payload_json, '$.lineage.rootThreadId') IS NOT NULL
      )
  `;
}

export function listBackgroundAutomaticThreadIds(sql: SqlClient.SqlClient) {
  return sql<{ readonly thread_id: string }>`${backgroundAutomaticThreadIdsSql(sql)}`.pipe(
    Effect.map((rows) => new Set(rows.map((row) => ThreadId.make(row.thread_id)))),
  );
}

const decodeDestination = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.NullOr(CodexCloudDestination)),
);
const encodeIdList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

function hasEmailReview(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  runs: ReadonlyArray<OrchestrationV2Run> = [],
) {
  return items.some(
    (item) =>
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      !runs.some((run) => run.id === item.runId && run.status === "rolled_back") &&
      paiWidgetFromToolItem(item) !== undefined,
  );
}

export function fromProjection(
  projection: OrchestrationV2ThreadProjection,
  activityRun: OrchestrationV2Run | null,
  isActivityRunForShell: (run: OrchestrationV2Run) => boolean,
) {
  const executionProviderThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const executionSession = projection.providerSessions.find(
    (session) => session.id === executionProviderThread?.providerSessionId,
  );
  const importedCloudDestination =
    executionProviderThread?.providerSessionId === null &&
    projection.thread.runDestination?.existingThreadId !== undefined &&
    executionProviderThread.nativeThreadRef?.nativeId ===
      projection.thread.runDestination.existingThreadId
      ? projection.thread.runDestination
      : undefined;
  const executionDestination = executionSession
    ? executionSession.executionDestination
    : importedCloudDestination;
  const emailReview = hasEmailReview(projection.turnItems, projection.runs);
  const scheduledTaskId = projection.messages.find(
    (message) => message.scheduledTaskId !== undefined,
  )?.scheduledTaskId;
  return {
    ...(emailReview ? { hasEmailReview: true } : {}),
    ...(projection.thread.automationOrigin !== undefined
      ? { automationOrigin: projection.thread.automationOrigin }
      : scheduledTaskId !== undefined
        ? { automationOrigin: undefined }
        : {}),
    ...(projection.thread.externalAttention === true ? { externalAttention: true } : {}),
    ...(scheduledTaskId === undefined ? {} : { scheduledTaskId }),
    ...(executionDestination === undefined ? {} : { executionDestination }),
    ...(projection.thread.runDestination === undefined
      ? {}
      : { runDestination: projection.thread.runDestination }),
    // Imported run dates can be ordering fallbacks. Cloud retains timing authority
    // even after a native run becomes the latest run.
    completedRunDurationMs: projection.runs.some((run) =>
      run.id.startsWith(`cloud-run:${projection.thread.id}:`),
    )
      ? null
      : projection.runs.reduce(
          (total, run) =>
            run.startedAt !== null && run.completedAt !== null && !isActivityRunForShell(run)
              ? total +
                Math.max(
                  0,
                  DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.startedAt),
                )
              : total,
          0,
        ),
    activityRunExecutionStartedAt: activityRun?.startedAt ?? null,
  };
}

interface ShellFeatureState extends ShellIntegrationState {
  readonly thread: OrchestrationV2ThreadProjection["thread"];
}

export function fromState(state: ShellFeatureState) {
  return {
    ...(state.thread.automationOrigin !== undefined
      ? { automationOrigin: state.thread.automationOrigin }
      : state.scheduledTaskId !== undefined
        ? { automationOrigin: undefined }
        : {}),
    ...(state.thread.externalAttention === true ? { externalAttention: true } : {}),
    ...(state.scheduledTaskId === undefined ? {} : { scheduledTaskId: state.scheduledTaskId }),
    ...(state.executionDestination === undefined
      ? {}
      : { executionDestination: state.executionDestination }),
    ...(state.thread.runDestination === undefined
      ? {}
      : { runDestination: state.thread.runDestination }),
    completedRunDurationMs: state.completedRunDurationMs,
    activityRunExecutionStartedAt: state.activityRunExecutionStartedAt,
    ...(state.hasEmailReview ? { hasEmailReview: true } : {}),
  };
}

export const stateFromRow = Effect.fnUntraced(function* (
  row: ShellIntegrationColumns,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
): Effect.fn.Return<ShellIntegrationState, Schema.SchemaError> {
  return {
    executionDestination:
      row.execution_destination_json === null
        ? undefined
        : yield* decodeDestination(row.execution_destination_json),
    scheduledTaskId:
      row.scheduled_task_id === null ? undefined : ScheduledTaskId.make(row.scheduled_task_id),
    completedRunDurationMs: row.completed_run_duration_ms,
    activityRunExecutionStartedAt:
      row.activity_run_execution_started_at === null
        ? null
        : DateTime.makeUnsafe(row.activity_run_execution_started_at),
    hasEmailReview: hasEmailReview(turnItems),
  };
});

export function settlementFieldsFromRow(
  row: SettlementIntegrationColumns,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem> = [],
) {
  return {
    latestUserAuthoredMessageAt:
      row.latest_user_authored_message_at === null
        ? null
        : DateTime.makeUnsafe(row.latest_user_authored_message_at),
    ...(hasEmailReview(turnItems) ? { hasEmailReview: true as const } : {}),
  };
}

// These fragments join the caller's statement and transaction; they never execute a separate read.
export function makeSqlFragments(
  sql: SqlClient.SqlClient,
  helpers: {
    readonly isIdleCompactionMessage: (alias: string) => Statement.Fragment;
    readonly noUnansweredLinkRequest: Statement.Fragment;
  },
) {
  const { isIdleCompactionMessage, noUnansweredLinkRequest } = helpers;

  return {
    shellColumns: sql`
              (
                SELECT json_extract(message.payload_json, '$.scheduledTaskId')
                FROM orchestration_v2_projection_messages message
                WHERE message.thread_id = t.thread_id
                  AND json_extract(message.payload_json, '$.scheduledTaskId') IS NOT NULL
                ORDER BY message.created_at, message.message_id
                LIMIT 1
              ) AS scheduled_task_id,
`,
    timingColumns: sql`
              (
                SELECT CASE
                  WHEN MAX(instr(duration_run.run_id, 'cloud-run:' || t.thread_id || ':') = 1) = 1 THEN NULL
                  ELSE COALESCE(SUM(CASE
                    WHEN duration_run.status NOT IN ('preparing', 'starting', 'running', 'waiting')
                    THEN MAX(0, CAST(ROUND(
                      (julianday(duration_run.completed_at) - julianday(json_extract(duration_run.payload_json, '$.startedAt'))) * 86400000
                    ) AS INTEGER)) ELSE 0 END), 0)
                END
                FROM orchestration_v2_projection_runs duration_run
                WHERE duration_run.thread_id = t.thread_id
              ) AS completed_run_duration_ms,
              (
                SELECT json_extract(r.payload_json, '$.startedAt')
                FROM orchestration_v2_projection_runs r
                  INDEXED BY orchestration_v2_projection_runs_thread_status_idx
                WHERE r.thread_id = t.thread_id
                  AND r.status IN ('preparing', 'starting', 'running', 'waiting')
                ORDER BY r.ordinal DESC, r.run_id DESC
                LIMIT 1
              ) AS activity_run_execution_started_at,
`,
    destinationColumn: sql`
              COALESCE(
                (
                  SELECT json_quote(json_extract(execution_session.payload_json, '$.executionDestination'))
                  FROM orchestration_v2_projection_provider_threads runtime_thread
                  JOIN orchestration_v2_projection_provider_sessions execution_session
                    ON execution_session.provider_session_id = runtime_thread.provider_session_id
                  WHERE runtime_thread.provider_thread_id = t.active_provider_thread_id
                    AND json_type(execution_session.payload_json, '$.executionDestination') IS NOT NULL
                  LIMIT 1
                ),
                (
                  SELECT json_quote(json_extract(t.payload_json, '$.runDestination'))
                  FROM orchestration_v2_projection_provider_threads runtime_thread
                  WHERE runtime_thread.provider_thread_id = t.active_provider_thread_id
                    AND runtime_thread.provider_session_id IS NULL
                    AND json_extract(runtime_thread.payload_json, '$.nativeThreadRef.nativeId') =
                      json_extract(t.payload_json, '$.runDestination.existingThreadId')
                  LIMIT 1
                )
              ) AS execution_destination_json,
`,
    settlementColumns: sql`
              (SELECT message.updated_at FROM orchestration_v2_projection_messages message
               WHERE message.thread_id = t.thread_id AND message.role = 'user'
                 AND json_extract(message.payload_json, '$.createdBy') = 'user'
                 AND NOT ${isIdleCompactionMessage("message")}
               ORDER BY message.updated_at DESC, message.message_id DESC LIMIT 1
              ) AS latest_user_authored_message_at,
`,
    emailReviewRows: (threadIds?: ReadonlyArray<ThreadId>) => sql`
      UNION ALL
      SELECT i.thread_id, i.payload_json, NULL AS owning_provider_instance_id, 0 AS owed_delivery
      FROM orchestration_v2_projection_turn_items i
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = i.run_id
      WHERE i.type = 'dynamic_tool' AND i.status = 'completed'
        AND i.payload_json GLOB '*paiWidget*'
        AND (i.run_id IS NULL OR r.status <> 'rolled_back')
        ${threadIds === undefined ? sql`` : sql`AND i.thread_id IN (SELECT value FROM json_each(${encodeIdList(threadIds)}))`}`,
    getProviderThreadOwner: (providerThreadId: ProviderThreadId) =>
      sql<{ readonly thread_id: string | null }>`
        SELECT thread_id FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = ${providerThreadId}
      `.pipe(Effect.map((rows) => (rows[0]?.thread_id ? ThreadId.make(rows[0].thread_id) : null))),
    listExpiredAutomaticChats: Effect.fn("ProjectionStore.listExpiredAutomaticChats")(function* (
      inactiveBefore: DateTime.Utc,
      threadId?: ThreadId,
      excludedThreadIds: ReadonlyArray<ThreadId> = [],
      after?: AutomaticChatExpiryCursor,
    ) {
      const cutoff = DateTime.formatIso(inactiveBefore);
      const pageSize = 32;
      const rows = yield* sql<{ readonly thread_id: string; readonly updated_at: string }>`
        SELECT t.thread_id, t.updated_at
        FROM orchestration_v2_projection_threads t
        WHERE t.deleted_at IS NULL
          AND t.updated_at < ${cutoff}
          ${threadId === undefined ? sql`` : sql`AND t.thread_id = ${threadId}`}
          ${after === undefined ? sql`` : sql`AND (t.updated_at, t.thread_id) > (${after.updatedAt}, ${after.threadId})`}
          ${
            excludedThreadIds.length === 0
              ? sql``
              : sql`
            AND t.thread_id NOT IN (SELECT value FROM json_each(${encodeIdList(excludedThreadIds)}))
          `
          }
          AND COALESCE(json_extract(t.payload_json, '$.lastVisitedAt'), '') < ${cutoff}
          AND (
            json_extract(t.payload_json, '$.automationOrigin') IN ('t3', 'external')
            OR (
              json_type(t.payload_json, '$.automationOrigin') = 'null'
              AND json_extract(t.payload_json, '$.createdBy') NOT IN ('user', 'agent')
            )
          )
          AND json_extract(t.payload_json, '$.pinnedAt') IS NULL
          AND json_extract(t.payload_json, '$.snoozedUntil') IS NULL
          AND json_extract(t.payload_json, '$.guestShare') IS NULL
          AND json_type(t.payload_json, '$.pullRequests[0]') IS NULL
          AND json_extract(t.payload_json, '$.linkedPullRequest') IS NULL
          AND json_extract(t.payload_json, '$.branchPullRequest') IS NULL
          AND json_type(t.payload_json, '$.issues[0]') IS NULL
          AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'active'
          AND COALESCE(json_extract(t.payload_json, '$.externalAttention'), 0) = 0
          AND COALESCE(json_extract(t.payload_json, '$.limitRecovery.autoResume'), 0) = 0
          AND NOT EXISTS (
            SELECT 1 FROM scheduled_tasks task WHERE task.thread_id = t.thread_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs r
            WHERE r.thread_id = t.thread_id
              AND r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runtime_requests request
            WHERE request.thread_id = t.thread_id AND request.status = 'pending'
          )
          AND ${noUnansweredLinkRequest}
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_effect_outbox effect
            WHERE effect.thread_id = t.thread_id AND effect.status IN ('pending', 'running')
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_subagents child
            WHERE child.thread_id = t.thread_id
              AND (child.status IN ('pending', 'running', 'waiting')
                OR child.completion_delivery_state IN ('pending', 'claimed'))
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_threads provider
            WHERE provider.thread_id = t.thread_id
              AND CASE WHEN json_valid(provider.payload_json)
                THEN json_array_length(provider.payload_json, '$.pendingBackgroundTasks') > 0
                ELSE 0 END
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items item
              INDEXED BY orchestration_v2_projection_turn_items_shell_pending_idx
            WHERE item.thread_id = t.thread_id
              AND item.type IN ('command_execution', 'dynamic_tool', 'subagent')
              AND item.status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items item
              INDEXED BY orchestration_v2_projection_turn_items_email_review_idx
            WHERE item.thread_id = t.thread_id
              AND item.type = 'dynamic_tool' AND item.status = 'completed'
              AND item.payload_json GLOB '*paiWidget*'
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_context_transfers transfer
            JOIN orchestration_v2_projection_threads target ON target.thread_id = transfer.target_thread_id
            WHERE transfer.source_thread_id = t.thread_id
              AND transfer.type = 'fork' AND target.deleted_at IS NULL
          )
        ORDER BY t.updated_at, t.thread_id
        LIMIT ${pageSize}
      `;
      const last = rows.length === pageSize ? rows.at(-1) : undefined;
      return {
        threadIds: rows.map((row) => ThreadId.make(row.thread_id)),
        ...(last === undefined
          ? {}
          : {
              nextCursor: { threadId: ThreadId.make(last.thread_id), updatedAt: last.updated_at },
            }),
      };
    }),
  };
}
