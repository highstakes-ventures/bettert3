import type {
  CommandId,
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { isProviderNativeImageAttachment } from "@t3tools/provider-core/server/attachmentPrompt";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";
import type * as ProjectStore from "./ProjectStore.ts";
import { ProviderSessionOpenError } from "./ProviderSessionManager.ts";

export const skipIfCloud =
  (runDestination: OrchestrationV2AppThread["runDestination"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A | null, E, R> =>
    runDestination ? Effect.succeed(null) : effect;

export function ensureNativeExecutionDestination(
  source: OrchestrationV2ProviderThread | undefined,
  destination: OrchestrationV2AppThread["runDestination"],
) {
  return source?.nativeThreadRef != null &&
    source.providerSessionId != null &&
    !IdAllocator.sharedSessionMatchesDestination(source.providerSessionId, destination)
    ? Effect.fail(
        new ProviderSessionOpenError({
          instanceId: source.providerInstanceId,
          providerSessionId: source.providerSessionId,
          cause:
            "This chat belongs to a legacy or different execution runtime. Preserve its previous workspace and recover its conversation before continuing at the selected destination.",
        }),
      )
    : Effect.void;
}

export const resolveProviderSessionId = Effect.fn("Orchestrator.providerSessionIdFor")(
  function* (input: {
    readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
    readonly adapter: ProviderAdapter.ProviderAdapterV2["Service"];
    readonly providerInstanceId: ProviderInstanceId;
    readonly threadId: ThreadId;
    readonly runDestination: OrchestrationV2AppThread["runDestination"];
    readonly existingProviderSessionId?: OrchestrationV2ProviderThread["providerSessionId"];
    readonly nativeSource?: OrchestrationV2ProviderThread | undefined;
  }) {
    yield* ensureNativeExecutionDestination(input.nativeSource, input.runDestination);
    const capabilities = yield* input.adapter.getCapabilities();
    if (capabilities.sessions.supportsMultipleProviderThreadsPerSession) {
      return input.idAllocator.derive.providerSession({
        providerInstanceId: input.providerInstanceId,
        ...(input.runDestination ? { runDestination: input.runDestination } : {}),
      });
    }
    return input.existingProviderSessionId != null
      ? input.existingProviderSessionId
      : yield* input.idAllocator.allocate.providerSession({
          providerInstanceId: input.providerInstanceId,
          threadId: input.threadId,
        });
  },
);

export function validateThreadSection(
  projects: ProjectStore.ProjectStoreV2["Service"],
  projectId: ProjectId,
  sectionId: string | null | undefined,
) {
  if (sectionId == null) return Effect.void;
  return projects
    .get(projectId)
    .pipe(
      Effect.flatMap((project) =>
        Option.isNone(project) ||
        !project.value.sections?.some((section) => section.id === sectionId)
          ? Effect.fail("The section does not belong to this thread's project.")
          : Effect.void,
      ),
    );
}

export function validateCloudThreadCreate(
  command: Extract<OrchestrationV2Command, { readonly type: "thread.create" }>,
) {
  if (
    command.runDestination &&
    (command.worktreePath !== null ||
      command.branch !== null ||
      (command.importedNativeThread !== undefined &&
        (command.importedNativeThread.ref.driver !== "codex" ||
          command.importedNativeThread.ref.nativeId !== command.runDestination.existingThreadId)))
  ) {
    return Effect.fail("Cloud threads cannot bind local workspace state.");
  }
  return Effect.void;
}

export function validateCloudMetadataUpdate(
  thread: OrchestrationV2AppThread,
  command: { readonly type: string; readonly branch?: unknown; readonly worktreePath?: unknown },
) {
  if (
    thread.runDestination &&
    command.type === "thread.metadata.update" &&
    (command.branch != null || command.worktreePath != null)
  ) {
    return Effect.fail("Cloud threads cannot bind local workspace state.");
  }
  return Effect.void;
}

export function rejectCloudThreadAction(
  runDestination: OrchestrationV2AppThread["runDestination"],
  cause: string,
) {
  return runDestination ? Effect.fail(cause) : Effect.void;
}

export const validateThreadProjectMove = Effect.fn("Orchestrator.validateThreadProjectMove")(
  function* (input: {
    readonly command: Extract<OrchestrationV2Command, { readonly type: "thread.project.move" }>;
    readonly thread: OrchestrationV2AppThread;
    readonly projects: ProjectStore.ProjectStoreV2["Service"];
    readonly fileSystem: FileSystem.FileSystem;
    readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
    readonly isActiveRun: (run: OrchestrationV2Run) => boolean;
    readonly latestExecutedRun: (
      runs: ReadonlyArray<OrchestrationV2Run>,
    ) => OrchestrationV2Run | null;
    readonly derivePendingBackgroundWork: (input: {
      readonly latestRun: OrchestrationV2Run | null;
      readonly runs: ReadonlyArray<OrchestrationV2Run>;
      readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
      readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
      readonly activeProviderThreadId: OrchestrationV2AppThread["activeProviderThreadId"];
      readonly pullRequests: OrchestrationV2AppThread["pullRequests"];
    }) => ReadonlyArray<unknown>;
  }) {
    const source = yield* input.projects.get(input.command.sourceProjectId);
    const target = yield* input.projects.get(input.command.targetProjectId);
    if (
      Option.isNone(source) ||
      Option.isNone(target) ||
      source.value.deletedAt !== null ||
      target.value.deletedAt !== null
    ) {
      return yield* Effect.fail("Both move projects must exist and be active.");
    }
    if (
      input.thread.projectId !== input.command.sourceProjectId &&
      input.thread.projectId !== input.command.targetProjectId
    ) {
      return yield* Effect.fail("The chat no longer belongs to the expected source project.");
    }
    const sourceRoot = yield* input.fileSystem.realPath(source.value.workspaceRoot);
    const targetRoot = yield* input.fileSystem.realPath(target.value.workspaceRoot);
    if (sourceRoot !== targetRoot) {
      return yield* Effect.fail("Project moves require the same checkout.");
    }
    const records = yield* input.projectionStore.getThreadRecords(input.command.threadId, [
      "runs",
      "runtimeRequests",
      "providerThreads",
      "turnItems",
    ]);
    if (
      records.runs.some((run) => input.isActiveRun(run) || run.status === "queued") ||
      records.runtimeRequests.some((request) => request.status === "pending") ||
      input.derivePendingBackgroundWork({
        latestRun: input.latestExecutedRun(records.runs),
        runs: records.runs,
        providerThreads: records.providerThreads,
        turnItems: records.turnItems,
        activeProviderThreadId: input.thread.activeProviderThreadId,
        pullRequests: input.thread.pullRequests,
      }).length > 0
    ) {
      return yield* Effect.fail("Stop all chat work before moving it to another project.");
    }
    return target.value.sections?.some((section) => section.id === input.thread.sectionId)
      ? input.thread.sectionId
      : null;
  },
);

export function applyThreadProjectMove(
  thread: OrchestrationV2AppThread,
  command: Extract<OrchestrationV2Command, { readonly type: "thread.project.move" }>,
  movedSectionId: OrchestrationV2AppThread["sectionId"],
): OrchestrationV2AppThread {
  return {
    ...thread,
    projectId: command.targetProjectId,
    sectionId: movedSectionId,
    ...(thread.linkedPullRequest
      ? {
          linkedPullRequest: {
            ...thread.linkedPullRequest,
            projectId: command.targetProjectId,
          },
        }
      : {}),
  };
}

export function validateLocalRecoveryDispatch(input: {
  readonly command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
  readonly projection: {
    readonly thread: OrchestrationV2AppThread;
    readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
    readonly providerSessions: ReadonlyArray<OrchestrationV2ProviderSession>;
    readonly runs: ReadonlyArray<OrchestrationV2Run>;
  };
  readonly isActiveRun: (run: OrchestrationV2Run) => boolean;
  readonly hasPendingFork: boolean;
  readonly hasPendingMergeBack: boolean;
}) {
  if (input.command.recoverLocalProviderThreadId === undefined) return Effect.void;
  const source = input.projection.providerThreads.find(
    (thread) => thread.id === input.projection.thread.activeProviderThreadId,
  );
  const sourceSession = input.projection.providerSessions.find(
    (session) => session.id === source?.providerSessionId,
  );
  if (
    source === undefined ||
    source.id !== input.command.recoverLocalProviderThreadId ||
    source.nativeThreadRef === null ||
    (source.providerSessionId !== null &&
      IdAllocator.sharedSessionMatchesDestination(source.providerSessionId, null) &&
      sourceSession?.executionDestination == null) ||
    input.projection.thread.runDestination != null ||
    input.projection.thread.archivedAt !== null ||
    input.projection.thread.deletedAt !== null ||
    input.projection.runs.some((run) => input.isActiveRun(run) || run.status === "queued") ||
    input.command.dispatchMode.type !== "start_immediately" ||
    (input.command.deliveryIntent !== undefined && input.command.deliveryIntent !== "auto") ||
    input.command.restartContinuationOfRunId !== undefined ||
    input.command.usageLimitContinuationOfRunId !== undefined ||
    input.command.manualContinuationOfRunId !== undefined ||
    input.hasPendingFork ||
    input.hasPendingMergeBack
  ) {
    return Effect.fail(
      "Local recovery requires an idle Local chat and its current legacy or different-runtime native conversation.",
    );
  }
  return Effect.void;
}

export function validateCloudMessageDispatch(
  thread: OrchestrationV2AppThread,
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
) {
  if (
    thread.runDestination &&
    (command.attachments.some((attachment) => !isProviderNativeImageAttachment(attachment)) ||
      command.context?.records.some(
        (record) =>
          record.kind !== "image" ||
          !("attachmentId" in record) ||
          !command.attachments.some((attachment) => attachment.id === record.attachmentId),
      ) ||
      command.dispatchMode.type === "defer_start")
  ) {
    return Effect.fail(
      "Cloud threads accept text and images without files or local workspace context.",
    );
  }
  return Effect.void;
}

export function findDestinationMatchingProviderThread(
  candidates: ReadonlyArray<OrchestrationV2ProviderThread>,
  runDestination: OrchestrationV2AppThread["runDestination"],
): OrchestrationV2ProviderThread | undefined {
  return candidates.find(
    (candidate) =>
      candidate.nativeThreadRef === null ||
      candidate.providerSessionId === null ||
      IdAllocator.sharedSessionMatchesDestination(candidate.providerSessionId, runDestination),
  );
}

export function buildCloudTurnInterruptEffect(input: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly runDestination: OrchestrationV2AppThread["runDestination"];
  readonly providerTurn: OrchestrationV2ProviderTurn | undefined;
}): PendingOrchestrationEffectV2 | null {
  if (
    !input.runDestination?.existingThreadId ||
    !input.providerTurn?.nativeTurnRef?.nativeId ||
    input.providerTurn.status !== "running"
  ) {
    return null;
  }
  return {
    id: `effect:${input.commandId}:cloud-turn.interrupt:${input.providerTurn.id}`,
    commandId: input.commandId,
    threadId: input.threadId,
    request: {
      type: "cloud-turn.interrupt",
      accountId: input.runDestination.accountId,
      threadId: input.runDestination.existingThreadId,
      turnId: input.providerTurn.nativeTurnRef.nativeId,
    },
  };
}

export const expireAutomaticChatEffect = Effect.fnUntraced(function* <E1, E2>(input: {
  readonly threadId: ThreadId;
  readonly inactiveBefore: DateTime.Utc;
  readonly commandId: CommandId;
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly liveSideChatIds: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<ThreadId>, E1>;
  readonly dispatchDelete: (command: {
    readonly type: "thread.delete";
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
  }) => Effect.Effect<unknown, E2>;
  readonly mapProjectionError: (cause: ProjectionStore.ProjectionStoreV2Error) => E1;
}) {
  const { threadIds } = yield* input.projectionStore
    .listExpiredAutomaticChats(input.inactiveBefore, input.threadId)
    .pipe(Effect.mapError(input.mapProjectionError));
  // An automatic delete cannot cascade to another chat.
  if (threadIds.length === 0 || (yield* input.liveSideChatIds(input.threadId)).length > 0)
    return false;
  yield* input.dispatchDelete({
    type: "thread.delete",
    commandId: input.commandId,
    threadId: input.threadId,
  });
  return true;
});
