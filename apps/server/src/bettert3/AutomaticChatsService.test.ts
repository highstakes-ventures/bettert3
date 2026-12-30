import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { makeAutomaticChatsService } from "./AutomaticChatsService.ts";

const layerSql = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  ProjectStore.layer,
  ThreadSearch.layer,
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };

const createThread = Effect.fn(function* (
  name: string,
  updatedAt: DateTime.Utc,
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(`thread:auto-feed:${name}`);
  const thread: OrchestrationV2AppThread = {
    createdBy: "system",
    creationSource: "server",
    automationOrigin: "external",
    id: threadId,
    projectId: ProjectId.make("project:auto-feed"),
    title: name,
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: updatedAt,
    updatedAt,
    archivedAt: null,
    settledOverride: "settled",
    settledAt: updatedAt,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
  yield* store.apply({
    id: EventId.make(`event:create:${threadId}`),
    type: "thread.created",
    threadId,
    occurredAt: updatedAt,
    payload: thread,
  });
  return threadId;
});

const createRun = Effect.fn(function* (
  threadId: ThreadId,
  status: "running" | "completed" | "failed",
  at: DateTime.Utc,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const runId = RunId.make(`run:${threadId}:${status}`);
  yield* store.apply({
    id: EventId.make(`event:run:${runId}`),
    type: "run.created",
    threadId,
    occurredAt: at,
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: at,
      startedAt: at,
      completedAt: status === "running" ? null : at,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  return runId;
});

it.effect(
  "lists background automatic chats in stable cursor order, excludes escalations, and uses the partial index",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const t1 = DateTime.makeUnsafe("2026-12-26T10:00:00.000Z");
      const t2 = DateTime.makeUnsafe("2026-12-26T10:01:00.000Z");
      const t3 = DateTime.makeUnsafe("2026-12-26T10:02:00.000Z");

      // Background automatic chats (newest -> oldest, including a tie at t2)
      const running = yield* createThread("a-running", t3, {
        settledOverride: null,
        settledAt: null,
      });
      yield* createRun(running, "running", t3);

      const visited = yield* createThread("b-visited", t2, { lastVisitedAt: t2 });
      yield* createRun(visited, "completed", t2);

      const tieOlder = yield* createThread("c-tie", t2);
      yield* createRun(tieOlder, "completed", t2);

      const oldest = yield* createThread("d-oldest", t1);
      yield* createRun(oldest, "completed", t1);

      // Excluded: human, archived, externalAttention, unsettled failure, email review, pending request
      yield* createThread("human", t3, { createdBy: "user", automationOrigin: undefined });
      yield* createThread("archived", t3, { archivedAt: t3 });
      yield* createThread("escalated", t3, { externalAttention: true, settledOverride: null });
      const failed = yield* createThread("failed", t3, { settledOverride: null, settledAt: null });
      yield* createRun(failed, "failed", t3);

      const emailReview = yield* createThread("email-review", t3);
      const emailRun = yield* createRun(emailReview, "completed", t3);
      yield* store.apply({
        id: EventId.make("event:auto-feed:email-review"),
        type: "turn-item.updated",
        threadId: emailReview,
        runId: emailRun,
        occurredAt: t3,
        payload: {
          id: TurnItemId.make("item:auto-feed:email-review"),
          threadId: emailReview,
          runId: emailRun,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          type: "dynamic_tool",
          status: "completed",
          title: null,
          toolName: "t3-code.pai_publish_email_items",
          input: null,
          output: { published: 1, paiWidget: { reportId: "a".repeat(64) } },
          startedAt: t3,
          completedAt: t3,
          updatedAt: t3,
        },
      });

      const waitingApproval = yield* createThread("approval", t3, {
        settledOverride: null,
        settledAt: null,
      });
      yield* store.apply({
        id: EventId.make("event:auto-feed:approval"),
        type: "runtime-request.updated",
        threadId: waitingApproval,
        occurredAt: t3,
        payload: {
          id: RuntimeRequestId.make("req:auto-feed:1"),
          nodeId: NodeId.make("node:auto-feed:1"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "not_resumable", reason: "Process stopped" },
          createdAt: t3,
          resolvedAt: null,
        },
      });

      const service = makeAutomaticChatsService({
        sql,
        threadManagement: {
          getShellSnapshot: (options) => store.getShellSnapshot(options),
          streamDomainEvents: Stream.empty,
        },
        orchestrationEvents: {
          latestApplicationSequence: Effect.succeed(42),
        },
      });

      const page1 = yield* service.list({ limit: 2 });
      assert.deepEqual(
        page1.threads.map((thread) => thread.id),
        [running, visited],
      );
      assert.deepEqual(page1.summary, { total: 4, running: 1, unopened: 3 });
      assert.isNotNull(page1.nextCursor);

      const page2 = yield* service.list({ limit: 2, before: page1.nextCursor! });
      assert.deepEqual(
        page2.threads.map((thread) => thread.id),
        [tieOlder, oldest],
      );
      assert.deepEqual(page2.summary, { total: 4, running: 1, unopened: 3 });
      assert.isNull(page2.nextCursor);

      const plan = (yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT t.thread_id
        FROM orchestration_v2_projection_threads t
          INDEXED BY orchestration_v2_projection_threads_automatic_idx
        WHERE t.deleted_at IS NULL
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
        ORDER BY t.updated_at DESC, t.thread_id ASC
      `)
        .map((row) => row.detail)
        .join("\n");
      assert.include(plan, "orchestration_v2_projection_threads_automatic_idx");
      assert.notInclude(plan, "TEMP B-TREE");
    }).pipe(Effect.provide(layerSql)),
);

it.effect("subscribe emits an initial tick and coalesces automatic thread updates", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    let seq = 10;
    const t1 = DateTime.makeUnsafe("2026-12-26T10:00:00.000Z");
    const automatic = yield* createThread("sub-auto", t1);

    const service = makeAutomaticChatsService({
      sql,
      threadManagement: {
        getShellSnapshot: (options) => store.getShellSnapshot(options),
        streamDomainEvents: Stream.fromQueue(events),
      },
      orchestrationEvents: {
        latestApplicationSequence: Effect.sync(() => seq),
      },
    });

    const received = yield* Queue.unbounded<number>();
    const fiber = yield* service.subscribe().pipe(
      Stream.runForEach((change) => Queue.offer(received, change.snapshotSequence)),
      Effect.forkChild,
    );

    assert.equal(yield* Queue.take(received), 10);

    const automaticThread = yield* store.getThread(automatic);
    seq = 11;
    yield* Queue.offer(events, {
      id: EventId.make("event:sub:visit-1"),
      type: "thread.visited",
      threadId: automatic,
      occurredAt: t1,
      payload: { ...automaticThread, lastVisitedAt: t1 },
    });
    seq = 12;
    yield* Queue.offer(events, {
      id: EventId.make("event:sub:visit-2"),
      type: "thread.visited",
      threadId: automatic,
      occurredAt: t1,
      payload: { ...automaticThread, lastVisitedAt: t1 },
    });

    yield* TestClock.adjust("500 millis");
    assert.equal(yield* Queue.take(received), 12);
    yield* Fiber.interrupt(fiber);
  }).pipe(Effect.provide(layerSql)),
);

it.effect(
  "excludes background automatic threads from active shell index, older settled pages/counts, and older settled search while preserving direct family reads",
  () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const projectId = ProjectId.make("project:auto-feed");
      const base = DateTime.makeUnsafe("2026-12-26T10:00:00.000Z");
      yield* projects.apply({
        sequence: 0,
        eventId: EventId.make("event:project:auto-feed"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: DateTime.formatIso(base),
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Auto Feed Project",
          workspaceRoot: "/work/auto-feed",
          defaultModelSelection: null,
          scripts: [],
          createdAt: DateTime.formatIso(base),
          updatedAt: DateTime.formatIso(base),
        },
      });

      const humanOld = yield* createThread(
        "human-old",
        DateTime.makeUnsafe("2026-12-26T09:00:00.000Z"),
        {
          title: "Beacon human report",
          createdBy: "user",
          creationSource: "web",
          automationOrigin: undefined,
        },
      );
      const autoSettled = yield* createThread(
        "auto-settled",
        DateTime.makeUnsafe("2026-12-26T09:05:00.000Z"),
        { title: "Beacon automatic report" },
      );
      const autoEmailReview = yield* createThread(
        "auto-email",
        DateTime.makeUnsafe("2026-12-26T09:04:00.000Z"),
        { title: "Beacon email review report" },
      );
      const emailRun = yield* createRun(
        autoEmailReview,
        "completed",
        DateTime.makeUnsafe("2026-12-26T09:04:01.000Z"),
      );
      yield* store.apply({
        id: EventId.make("event:email-review-item"),
        type: "turn-item.updated",
        threadId: autoEmailReview,
        runId: emailRun,
        occurredAt: DateTime.makeUnsafe("2026-12-26T09:04:01.000Z"),
        payload: {
          id: TurnItemId.make("item:email-review"),
          threadId: autoEmailReview,
          runId: emailRun,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          type: "dynamic_tool",
          status: "completed",
          title: null,
          toolName: "t3-code.pai_publish_email_items",
          input: null,
          output: { published: 1, paiWidget: { reportId: "b".repeat(64) } },
          startedAt: DateTime.makeUnsafe("2026-12-26T09:04:00.000Z"),
          completedAt: DateTime.makeUnsafe("2026-12-26T09:04:01.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-26T09:04:01.000Z"),
        },
      });
      const autoParentWithWaitingChild = yield* createThread(
        "auto-parent-waiting",
        DateTime.makeUnsafe("2026-12-26T09:10:00.000Z"),
        { settledOverride: null, settledAt: null },
      );
      const waitingChild = yield* createThread(
        "auto-child-waiting",
        DateTime.makeUnsafe("2026-12-26T09:11:00.000Z"),
        {
          createdBy: "agent",
          automationOrigin: undefined,
          settledOverride: null,
          settledAt: null,
          lineage: {
            parentThreadId: autoParentWithWaitingChild,
            relationshipToParent: "subagent",
            rootThreadId: autoParentWithWaitingChild,
          },
        },
      );
      yield* store.apply({
        id: EventId.make("event:child-pending-request"),
        type: "runtime-request.updated",
        threadId: waitingChild,
        occurredAt: DateTime.makeUnsafe("2026-12-26T09:11:01.000Z"),
        payload: {
          id: RuntimeRequestId.make("req:child-approval"),
          nodeId: NodeId.make("node:child-approval"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "command",
          status: "pending",
          responseCapability: { type: "not_resumable", reason: "Process stopped" },
          createdAt: DateTime.makeUnsafe("2026-12-26T09:11:01.000Z"),
          resolvedAt: null,
        },
      });

      const index = yield* store.listActiveShellIndex();
      const indexById = new Map(index.map((entry) => [entry.id, entry]));
      assert.isTrue(indexById.get(autoSettled)?.isBackgroundAutomatic);
      assert.isUndefined(indexById.get(humanOld)?.isBackgroundAutomatic);
      assert.isUndefined(indexById.get(autoEmailReview)?.isBackgroundAutomatic);
      assert.isUndefined(indexById.get(autoParentWithWaitingChild)?.isBackgroundAutomatic);

      const before = { settledAt: "2026-12-26T09:30:00.000Z" };
      const olderPage = yield* store.listOlderSettledThreads({ before, limit: 10 });
      assert.deepEqual(olderPage.threadIds, [autoEmailReview, humanOld]);
      const olderCounts = yield* store.listOlderSettledThreads({ before, limit: 0 });
      assert.deepEqual(olderCounts.counts, [{ projectId, count: 2 }]);

      const searchIds = yield* search.searchOlderSettled({
        query: "beacon",
        before: "2026-12-26T09:30:00.000Z",
        messageThreadIds: [autoSettled, humanOld],
      });
      assert.notInclude([...searchIds], autoSettled);
      assert.include([...searchIds], humanOld);
      assert.include([...searchIds], autoEmailReview);

      // Direct family navigation still loads background automatic threads on demand.
      const family = yield* store.getShellSnapshot({ location: "active", familyOf: autoSettled });
      assert.deepEqual(
        family.threads.map((thread) => thread.id),
        [autoSettled],
      );
    }).pipe(Effect.provide(layerSql)),
);
