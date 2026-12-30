import {
  AutomaticChatsError,
  type AutomaticChatsChangeEvent,
  type AutomaticChatsListInput,
  type AutomaticChatsListResult,
} from "@t3tools/contracts/bettert3AutomaticChats";
import {
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadShellSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { hasAutomaticOrigin, isBackgroundAutomaticThread } from "@t3tools/shared/threadAttention";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

const DEFAULT_AUTOMATIC_CHATS_LIMIT = 25;
const SUBSCRIBE_DEBOUNCE = Duration.millis(400);

function isAutomaticShellRunning(shell: OrchestrationV2ThreadShell): boolean {
  return (
    shell.activityRunStatus !== null ||
    shell.status === "queued" ||
    shell.status === "preparing" ||
    shell.status === "starting" ||
    shell.status === "running" ||
    shell.status === "waiting"
  );
}

function isAutomaticShellUnopened(shell: OrchestrationV2ThreadShell): boolean {
  if (shell.lastVisitedAt == null) return true;
  return (
    shell.latestRunCompletedAt != null &&
    DateTime.isGreaterThan(shell.latestRunCompletedAt, shell.lastVisitedAt)
  );
}

function compareAutomaticOrder(
  left: Pick<OrchestrationV2ThreadShell, "updatedAt" | "id">,
  right: Pick<OrchestrationV2ThreadShell, "updatedAt" | "id">,
): number {
  const leftAt = DateTime.formatIso(left.updatedAt);
  const rightAt = DateTime.formatIso(right.updatedAt);
  if (leftAt !== rightAt) return rightAt.localeCompare(leftAt);
  return left.id.localeCompare(right.id);
}

function isEventRelevantToAutomaticFeed(
  event: OrchestrationV2DomainEvent,
): "check" | "always" | "skip" {
  switch (event.type) {
    case "thread.created":
      return hasAutomaticOrigin(event.payload) ? "always" : "skip";
    case "thread.metadata-updated":
    case "thread.deleted":
    case "thread.archived":
    case "thread.unarchived":
      return "always";
    case "thread.visited":
    case "thread.settled":
    case "thread.unsettled":
    case "run.created":
    case "run.updated":
    case "runtime-request.updated":
      return "check";
    case "turn-item.updated":
      return event.payload.type === "dynamic_tool" && event.payload.status === "completed"
        ? "check"
        : "skip";
    default:
      return "skip";
  }
}

export interface AutomaticChatsServiceShape {
  readonly list: (
    input: AutomaticChatsListInput,
  ) => Effect.Effect<AutomaticChatsListResult, AutomaticChatsError>;
  readonly subscribe: () => Stream.Stream<AutomaticChatsChangeEvent, AutomaticChatsError>;
}

export function makeAutomaticChatsService<EShell, EStream, ESeq>(deps: {
  readonly sql: SqlClient.SqlClient;
  readonly threadManagement: {
    readonly getShellSnapshot: (
      options?: ProjectionStore.ShellSnapshotOptions,
    ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, EShell>;
    readonly streamDomainEvents: Stream.Stream<OrchestrationV2DomainEvent, EStream>;
  };
  readonly orchestrationEvents: {
    readonly latestApplicationSequence: Effect.Effect<number, ESeq>;
  };
}): AutomaticChatsServiceShape {
  const { sql, threadManagement, orchestrationEvents } = deps;

  const automaticOriginWhere = sql`
    t.deleted_at IS NULL
    AND t.archived_at IS NULL
    AND json_valid(t.payload_json)
    AND (
      json_extract(t.payload_json, '$.automationOrigin') IN ('t3', 'external')
      OR (
        json_type(t.payload_json, '$.automationOrigin') = 'null'
        AND json_extract(t.payload_json, '$.createdBy') NOT IN ('user', 'agent')
      )
      OR json_extract(t.payload_json, '$.runDestination.origin') = 'automatic'
    )
  `;

  const listCandidateThreadIds = sql<{ readonly thread_id: string }>`
    SELECT t.thread_id
    FROM orchestration_v2_projection_threads t
      INDEXED BY orchestration_v2_projection_threads_automatic_idx
    WHERE ${automaticOriginWhere}
    ORDER BY t.updated_at DESC, t.thread_id ASC
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => rows.map((row) => ThreadId.make(row.thread_id))),
  );

  const isTrackedAutomaticThread = (threadId: ThreadId) =>
    sql<{ readonly found: number }>`
      SELECT 1 AS found
      FROM orchestration_v2_projection_threads t
        INDEXED BY orchestration_v2_projection_threads_automatic_idx
      WHERE t.thread_id = ${threadId}
        AND ${automaticOriginWhere}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows.length > 0),
    );

  const mapError = (operation: string) => (cause: unknown) =>
    new AutomaticChatsError({
      detail: `Failed to ${operation}: ${cause instanceof Error ? cause.message : String(cause)}`,
    });

  const list: AutomaticChatsServiceShape["list"] = Effect.fn("AutomaticChatsService.list")(
    function* (input) {
      const limit = input.limit ?? DEFAULT_AUTOMATIC_CHATS_LIMIT;
      const candidateIds = yield* listCandidateThreadIds.pipe(
        Effect.mapError(mapError("list automatic chat candidates")),
      );
      if (candidateIds.length === 0) {
        const snapshotSequence = yield* orchestrationEvents.latestApplicationSequence.pipe(
          Effect.mapError(mapError("read automatic chats sequence")),
        );
        return {
          snapshotSequence,
          threads: [],
          nextCursor: null,
          summary: { total: 0, running: 0, unopened: 0 },
        };
      }
      const snapshot = yield* threadManagement
        .getShellSnapshot({ location: "active", threadIds: candidateIds })
        .pipe(Effect.mapError(mapError("load automatic chat shells")));
      const background = snapshot.threads
        .filter(
          (shell) =>
            shell.archivedAt === null &&
            isListedThreadLineage(shell.lineage) &&
            isBackgroundAutomaticThread(shell),
        )
        .toSorted(compareAutomaticOrder);

      let running = 0;
      let unopened = 0;
      for (const shell of background) {
        if (isAutomaticShellRunning(shell)) running += 1;
        if (isAutomaticShellUnopened(shell)) unopened += 1;
      }

      const before = input.before;
      const filtered =
        before === undefined
          ? background
          : background.filter((shell) => {
              const updatedIso = DateTime.formatIso(shell.updatedAt);
              return (
                updatedIso < before.updatedAt ||
                (updatedIso === before.updatedAt && shell.id > before.threadId)
              );
            });
      const page = filtered.slice(0, limit);
      const last = filtered.length > limit ? page.at(-1) : undefined;
      return {
        snapshotSequence: snapshot.snapshotSequence,
        threads: page,
        nextCursor:
          last === undefined
            ? null
            : { updatedAt: DateTime.formatIso(last.updatedAt), threadId: last.id },
        summary: {
          total: background.length,
          running,
          unopened,
        },
      };
    },
  );

  const currentChangeEvent = Effect.gen(function* () {
    const [snapshotSequence, now] = yield* Effect.all([
      orchestrationEvents.latestApplicationSequence,
      DateTime.now,
    ]);
    return {
      snapshotSequence,
      changedAt: DateTime.formatIso(now),
    } satisfies AutomaticChatsChangeEvent;
  }).pipe(Effect.mapError(mapError("read automatic chats change event")));

  const subscribe: AutomaticChatsServiceShape["subscribe"] = () => {
    const updates = threadManagement.streamDomainEvents.pipe(
      Stream.mapError(mapError("stream automatic chat updates")),
      Stream.filterEffect((event) => {
        const relevance = isEventRelevantToAutomaticFeed(event);
        if (relevance === "skip") return Effect.succeed(false);
        if (relevance === "always") return Effect.succeed(true);
        return isTrackedAutomaticThread(event.threadId).pipe(Effect.orElseSucceed(() => true));
      }),
      Stream.debounce(SUBSCRIBE_DEBOUNCE),
      Stream.mapEffect(() => currentChangeEvent),
    );
    return Stream.concat(Stream.fromEffect(currentChangeEvent), updates);
  };

  return { list, subscribe };
}
