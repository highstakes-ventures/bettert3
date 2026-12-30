import {
  CommandId,
  type EventId,
  type RunAttemptId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  isProviderCapacityFailure,
  makeProviderRetryTurnItem,
} from "@t3tools/provider-core/server/failure";
import { t3AutomaticChatContext } from "@t3tools/provider-core/server/orchestrationInstructions";
import { isBackgroundAutomaticThread } from "@t3tools/shared/threadAttention";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { IdAllocatorV2 } from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";

export const CAPACITY_CONTINUATION_PROMPT =
  "Continue the unfinished request after the temporary provider failure. Use the existing conversation and completed tool results. Do not repeat completed actions.";

export function closeRunningRetryTurnItems(input: {
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly runId?: RunId;
  readonly runIds?: ReadonlySet<RunId>;
  readonly status: "completed" | "failed" | "interrupted" | "cancelled";
  readonly title: string | null;
  readonly failure?: OrchestrationV2ProviderFailure;
  readonly now: DateTime.Utc;
}): ReadonlyArray<Extract<OrchestrationV2TurnItem, { readonly type: "error" }>> {
  return input.turnItems.flatMap((item) => {
    if (item.type !== "error" || item.status !== "running" || item.retry === undefined) return [];
    if (input.runId !== undefined && item.runId !== input.runId) return [];
    if (input.runIds !== undefined && (item.runId === null || !input.runIds.has(item.runId)))
      return [];
    return [
      {
        ...item,
        status: input.status,
        title: input.title,
        ...(input.failure === undefined ? {} : { failure: input.failure }),
        completedAt: input.now,
        updatedAt: input.now,
      },
    ];
  });
}

export function isCapacityContinuationAttempt(input: {
  readonly attempt: OrchestrationV2RunAttempt;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly runId: RunId;
  readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
  readonly deliveredAttemptIds: ReadonlySet<RunAttemptId | null>;
}): boolean {
  return Boolean(
    input.attempt.capacityRetryCount &&
    input.providerThread.nativeThreadRef != null &&
    input.attempts.some(
      (previous) =>
        previous.runId === input.runId &&
        previous.id !== input.attempt.id &&
        input.deliveredAttemptIds.has(previous.id) &&
        previous.nativeThreadId === input.providerThread.nativeThreadRef?.nativeId,
    ),
  );
}

export function isCapacityRetryConversationLost(input: {
  readonly attempt: OrchestrationV2RunAttempt;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly loadedProviderThread: OrchestrationV2ProviderThread;
}): boolean {
  return Boolean(
    input.attempt.capacityRetryCount &&
    input.providerThread.nativeThreadRef !== null &&
    input.loadedProviderThread.nativeThreadRef?.nativeId !==
      input.providerThread.nativeThreadRef.nativeId,
  );
}

export const resolveAutomaticChatNote = Effect.fn(
  "ProviderTurnStartService.resolveAutomaticChatNote",
)(function* <E>(input: {
  readonly thread: OrchestrationV2AppThread;
  readonly message: Pick<OrchestrationV2ConversationMessage, "scheduledTaskId">;
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, E>;
}) {
  const automaticSource = {
    ...input.thread,
    ...(input.message.scheduledTaskId === undefined
      ? {}
      : { scheduledTaskId: input.message.scheduledTaskId }),
  };
  const attentionShell = isBackgroundAutomaticThread(automaticSource)
    ? yield* input.getThreadShell(input.thread.id)
    : null;
  return isBackgroundAutomaticThread({ ...automaticSource, ...attentionShell })
    ? t3AutomaticChatContext(input.thread.id)
    : "";
});

type ProviderTerminalEvent = Extract<
  ProviderAdapter.ProviderAdapterEvent,
  { readonly type: "turn.terminal" }
>;

export const prepareCapacityRetryFinalization = Effect.fn(
  "RunExecutionService.prepareCapacityRetryFinalization",
)(function* <E>(input: {
  readonly terminal: ProviderTerminalEvent;
  readonly attempt: OrchestrationV2RunAttempt;
  readonly run: OrchestrationV2Run;
  readonly finalizedRun: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly completedAt: DateTime.Utc;
  readonly runEventId: EventId;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly allocateEventId: () => Effect.Effect<EventId, E>;
  readonly finalization: {
    effects: Array<PendingOrchestrationEffectV2>;
    events: Array<OrchestrationV2DomainEvent>;
  };
}) {
  if (
    input.terminal.status !== "failed" ||
    input.terminal.threadDisposition !== "reusable" ||
    !(input.terminal.driver === "codex" && input.terminal.failure.class === "transport_error"
      ? input.terminal.failure.retryable !== false
      : isProviderCapacityFailure(input.terminal.failure))
  ) {
    return undefined;
  }
  const retryCount = input.attempt.capacityRetryCount ?? 0;
  const retryDelayMs = Math.min(900_000, 30_000 * 2 ** Math.min(retryCount, 5));
  const attemptOrdinal = input.attempt.attemptOrdinal + 1;
  const attemptId = input.idAllocator.derive.runAttempt({
    runId: input.run.id,
    attemptOrdinal,
  });
  const rootNodeId = input.idAllocator.derive.rootNodeAttempt({
    runId: input.run.id,
    attemptOrdinal,
  });
  const retryRun: OrchestrationV2Run = {
    ...input.finalizedRun,
    status: "starting",
    activeAttemptId: attemptId,
    rootNodeId,
    completedAt: null,
  };
  // The ownership guard commits the failed attempt, replacement and timer together.
  // No running effect is held while this delay elapses.
  const terminalEvents: ReadonlyArray<OrchestrationV2DomainEvent> = input.finalization.events;
  input.finalization.events = input.finalization.events.filter(
    (event) => event.id !== input.runEventId,
  );
  input.finalization.events.push(
    {
      id: yield* input.allocateEventId(),
      type: "run-attempt.updated",
      threadId: input.run.threadId,
      runId: input.run.id,
      nodeId: rootNodeId,
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: input.completedAt,
      payload: {
        ...input.attempt,
        id: attemptId,
        attemptOrdinal,
        capacityRetryCount: retryCount + 1,
        rootNodeId,
        providerTurnId: null,
        reason: "retry",
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    },
    {
      id: yield* input.allocateEventId(),
      type: "node.updated",
      threadId: input.run.threadId,
      runId: input.run.id,
      nodeId: rootNodeId,
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: input.completedAt,
      payload: {
        ...input.rootNode,
        id: rootNodeId,
        rootNodeId,
        providerTurnId: null,
        nativeItemRef: null,
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    },
    {
      id: yield* input.allocateEventId(),
      type: "run.updated",
      threadId: input.run.threadId,
      runId: input.run.id,
      nodeId: rootNodeId,
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: input.completedAt,
      payload: retryRun,
    },
    {
      id: yield* input.allocateEventId(),
      type: "turn-item.updated",
      threadId: input.run.threadId,
      runId: input.run.id,
      nodeId: input.rootNode.id,
      providerInstanceId: input.run.providerInstanceId,
      occurredAt: input.completedAt,
      payload: makeProviderRetryTurnItem({
        driver: input.terminal.driver,
        threadId: input.run.threadId,
        runId: input.run.id,
        nodeId: input.rootNode.id,
        providerThreadId: input.terminal.providerThreadId,
        providerTurnId: input.terminal.providerTurnId,
        itemOrdinal: input.terminal.failureItemOrdinal,
        failure: input.terminal.failure,
        retry: {
          attempt: retryCount + 1,
          maxAttempts: null,
          retryDelayMs,
        },
        status: "running",
        startedAt: input.completedAt,
        updatedAt: input.completedAt,
      }),
    },
  );
  input.finalization.effects.push({
    id: `effect:capacity-retry:${attemptId}`,
    commandId: CommandId.make(`command:capacity-retry:${attemptId}`),
    threadId: input.run.threadId,
    availableAt: DateTime.add(input.completedAt, { milliseconds: retryDelayMs }),
    request: { type: "provider-turn.start", runId: input.run.id },
  });
  return terminalEvents;
});
