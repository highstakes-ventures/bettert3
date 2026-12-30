import { assert, it } from "@effect/vitest";
import {
  EventId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  closeRunningRetryTurnItems,
  prepareCapacityRetryFinalization,
} from "./capacityRetryHelpers.ts";

const now = DateTime.makeUnsafe("2026-12-13T12:00:00Z");
const threadId = ThreadId.make("capacity-retry-thread");
const runId = RunId.make("capacity-retry-run");
const providerThreadId = ProviderThreadId.make("capacity-retry-provider-thread");
const providerInstanceId = ProviderInstanceId.make("codex");
const rootNodeId = NodeId.make("capacity-retry-root");
const failure = {
  class: "provider_error" as const,
  code: "serverOverloaded",
  message: "At capacity",
  retryable: true,
};

it.effect("schedules a replacement attempt after a capacity failure", () =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const run = {
      id: runId,
      threadId,
      providerInstanceId,
      status: "running",
    } as OrchestrationV2Run;
    const attempt = {
      id: RunAttemptId.make("capacity-retry-first-attempt"),
      attemptOrdinal: 1,
      capacityRetryCount: 0,
    } as OrchestrationV2RunAttempt;
    const rootNode = { id: rootNodeId } as OrchestrationV2ExecutionNode;
    const runEventId = EventId.make("capacity-retry-original-finalization");
    const originalRunEvent = {
      id: runEventId,
      type: "run.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: { ...run, status: "failed" },
    } as OrchestrationV2DomainEvent;
    const finalization = { effects: [], events: [originalRunEvent] } as {
      effects: Array<import("./EffectOutbox.ts").PendingOrchestrationEffectV2>;
      events: Array<OrchestrationV2DomainEvent>;
    };
    let eventOrdinal = 0;
    const terminalEvents = yield* prepareCapacityRetryFinalization({
      terminal: {
        type: "turn.terminal",
        driver: ProviderDriverKind.make("codex"),
        providerThreadId,
        providerTurnId: ProviderTurnId.make("capacity-retry-failed-turn"),
        runOrdinal: 1,
        status: "failed",
        failure,
        failureItemOrdinal: 2,
        threadDisposition: "reusable",
      },
      attempt,
      run,
      finalizedRun: { ...run, status: "failed", completedAt: now },
      rootNode,
      completedAt: now,
      runEventId,
      idAllocator,
      allocateEventId: () => Effect.succeed(EventId.make(`capacity-retry-event-${++eventOrdinal}`)),
      finalization,
    });
    assert.deepEqual(terminalEvents, [originalRunEvent]);
    assert.isFalse(finalization.events.some((event) => event.id === runEventId));
    const retryRun = finalization.events.findLast((event) => event.type === "run.updated");
    assert.equal(retryRun?.payload.status, "starting");
    const retryAttempt = finalization.events.findLast(
      (event) => event.type === "run-attempt.updated",
    );
    assert.equal(retryAttempt?.payload.capacityRetryCount, 1);
    assert.notEqual(retryAttempt?.payload.id, attempt.id);
    assert.deepEqual(
      finalization.effects.map((effect) => effect.request.type),
      ["provider-turn.start"],
    );
    assert.equal(
      DateTime.toEpochMillis(finalization.effects[0]!.availableAt!) - DateTime.toEpochMillis(now),
      30_000,
    );
  }).pipe(Effect.provide(IdAllocator.layer.pipe(Layer.provideMerge(NodeCrypto.layer)))),
);

it("closes only the running retry row for the stopped run", () => {
  const retry = {
    id: TurnItemId.make("retry-row"),
    threadId,
    runId,
    nodeId: rootNodeId,
    providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    type: "error" as const,
    status: "running" as const,
    title: "Provider retry",
    failure,
    retry: { attempt: 1, maxAttempts: null, retryDelayMs: 30_000 },
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  } satisfies OrchestrationV2TurnItem;
  const unrelated = {
    ...retry,
    id: TurnItemId.make("other-retry-row"),
    runId: RunId.make("other"),
  };
  const closed = closeRunningRetryTurnItems({
    turnItems: [retry, unrelated],
    runIds: new Set([runId]),
    status: "cancelled",
    title: "Provider retry stopped",
    now,
  });
  assert.deepEqual(
    closed.map((item) => item.id),
    [retry.id],
  );
  assert.equal(closed[0]?.status, "cancelled");
  assert.equal(closed[0]?.completedAt, now);
});
