import {
  CommandId,
  type MessageId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type ExecutionCapabilities,
  type ExecutionLifecycleFinishInput,
  type ExecutionLifecycleRenewInput,
  type ExecutionLifecycleState,
  type ExecutionLookup,
  type ExecutionRequestInput,
  type ExecutionResult,
} from "@t3tools/contracts/executionRequest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as EventStore from "./EventStore.ts";
import { ExecutionLifecyclePolicy } from "./ExecutionLifecyclePolicy.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as CommandReceipts from "./CommandReceiptStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as UsageService from "../usage/UsageService.ts";
import type { RunUsage } from "../usage/runUsage.ts";
import type { ExecutionCost } from "@t3tools/contracts/executionRequest";
import type {
  OrchestrationV2Run,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderTurnId } from "@t3tools/contracts/baseSchemas";

export class ExecutionOperationError extends Schema.TaggedError<ExecutionOperationError>()(
  "ExecutionOperationError",
  { operation: Schema.Literals(["read", "start"]), cause: Schema.Defect() },
) {
  override get message() {
    return `The execution ${this.operation} operation could not be completed.`;
  }
}
export class ExecutionConflictError extends Schema.TaggedError<ExecutionConflictError>()(
  "ExecutionConflictError",
  { commandId: CommandId },
) {
  override get message() {
    return "This request does not match its recorded execution.";
  }
}
export class ExecutionNotFoundError extends Schema.TaggedError<ExecutionNotFoundError>()(
  "ExecutionNotFoundError",
  { commandId: CommandId },
) {
  override get message() {
    return "The execution request was not found.";
  }
}
type Failure = ExecutionOperationError | ExecutionConflictError | ExecutionNotFoundError;

export class ExecutionRequestService extends Context.Service<
  ExecutionRequestService,
  {
    readonly capabilities: Effect.Effect<ExecutionCapabilities, ExecutionOperationError>;
    readonly get: (
      commandId: CommandId,
      query: ExecutionLookup,
    ) => Effect.Effect<ExecutionResult, Failure>;
    readonly start: (
      commandId: CommandId,
      input: ExecutionRequestInput,
    ) => Effect.Effect<ExecutionResult, Failure>;
    readonly renewLifecycle: (
      commandId: CommandId,
      input: ExecutionLifecycleRenewInput,
    ) => Effect.Effect<ExecutionLifecycleState, Failure>;
    readonly finishLifecycle: (
      commandId: CommandId,
      input: ExecutionLifecycleFinishInput,
    ) => Effect.Effect<ExecutionLifecycleState, Failure>;
    readonly assertCaller: (
      messageId: MessageId,
      caller: { threadId: ThreadId; runId: RunId },
    ) => Effect.Effect<void, ExecutionOperationError | ExecutionConflictError>;
  }
>()("t3/orchestration-v2/ExecutionRequestService") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launch = yield* ThreadLaunch.ThreadLaunchService;
  const receipts = yield* CommandReceipts.CommandReceiptStoreV2;
  const events = yield* EventStore.EventStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const usage = yield* UsageService.UsageService;
  const lifecyclePolicy = yield* Effect.serviceOption(ExecutionLifecyclePolicy);
  const readCost = Effect.fn("executionRequest.readCost")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const samples: RunUsage["samples"][number][] = [];
    const visited = new Set<string>();
    let complete = true;
    const collect = Effect.fn("executionRequest.collectUsage")(function* (
      id: ThreadId,
      runIds: ReadonlySet<RunId>,
      task?: OrchestrationV2Subagent,
      parentTurns?: ReadonlySet<ProviderTurnId>,
    ): Effect.fn.Return<void, ExecutionOperationError> {
      const key = task
        ? `task:${task.threadId}:${task.id}`
        : `runs:${id}:${[...runIds].sort().join(",")}`;
      if (visited.has(key)) {
        complete = false;
        return;
      }
      visited.add(key);
      const records = yield* threads
        .getThreadRecords(
          id,
          [
            "runs",
            "attempts",
            "providerTurns",
            "providerThreads",
            "subagents",
            "nodes",
            "contextTransfers",
          ],
          task ? undefined : { runIds: [...runIds] },
        )
        .pipe(
          Effect.mapError((cause) => new ExecutionOperationError({ operation: "read", cause })),
        );
      if (
        task &&
        (records.thread.lineage.parentThreadId !== task.threadId ||
          records.thread.lineage.relationshipToParent !== "subagent")
      ) {
        complete = false;
        return;
      }
      const spawnedHere =
        task &&
        records.thread.forkedFrom?.type === "node" &&
        records.thread.forkedFrom.nodeId === task.id;
      const initialRunIds = new Set(
        task && spawnedHere
          ? records.contextTransfers
              .filter(
                (transfer) =>
                  transfer.type === "subagent_spawn" &&
                  transfer.sourceThreadId === task.threadId &&
                  transfer.targetThreadId === id &&
                  transfer.sourcePoint.threadId === task.threadId &&
                  transfer.sourcePoint.runId === task.runId &&
                  transfer.status === "consumed" &&
                  transfer.targetRunId !== null,
              )
              .map((transfer) => transfer.targetRunId!)
          : [],
      );
      const selectedRuns = records.runs.filter((candidate) =>
        task
          ? candidate.delegatedTaskId === task.id || initialRunIds.has(candidate.id)
          : runIds.has(candidate.id),
      );
      const selectedIds = new Set(selectedRuns.map((candidate) => candidate.id));
      const attempts = records.attempts.filter((attempt) => selectedIds.has(attempt.runId));
      const attemptById = new Map(attempts.map((attempt) => [attempt.id, attempt]));
      const nodes = new Map(
        records.nodes
          .filter((node) => node.runId && selectedIds.has(node.runId))
          .map((node) => [node.id, node]),
      );
      let turns = records.providerTurns.filter(
        (turn) =>
          (turn.runAttemptId && attemptById.has(turn.runAttemptId)) || nodes.has(turn.nodeId),
      );
      let subagents = records.subagents.filter(
        (child) => child.runId && selectedIds.has(child.runId),
      );
      if (task?.origin === "provider_native") {
        const providerThread = records.providerThreads.find(
          (thread) => thread.id === task.providerThreadId && thread.appThreadId === id,
        );
        if (
          !spawnedHere ||
          !providerThread ||
          !providerThread.forkedFrom?.providerTurnId ||
          !parentTurns?.has(providerThread.forkedFrom.providerTurnId) ||
          task.startedAt === null
        ) {
          complete = false;
          return;
        }
        const from = DateTime.toEpochMillis(task.startedAt);
        const until = task.completedAt === null ? null : DateTime.toEpochMillis(task.completedAt);
        turns = records.providerTurns.filter(
          (turn) =>
            turn.providerThreadId === providerThread.id &&
            turn.runAttemptId === null &&
            turn.startedAt !== null &&
            DateTime.toEpochMillis(turn.startedAt) >= from &&
            (until === null ||
              (turn.completedAt !== null && DateTime.toEpochMillis(turn.completedAt) <= until)),
        );
        if (!turns.length) complete = false;
        const turnIds = new Set(turns.map((turn) => turn.id));
        const roots = new Set(turns.map((turn) => turn.nodeId));
        const ownedNodes = new Set(
          records.nodes
            .filter(
              (node) =>
                roots.has(node.rootNodeId) ||
                (node.providerTurnId && turnIds.has(node.providerTurnId)),
            )
            .map((node) => node.id),
        );
        subagents = records.subagents.filter(
          (child) => roots.has(child.parentNodeId) || ownedNodes.has(child.parentNodeId),
        );
      } else {
        if (!selectedRuns.length) {
          complete = false;
          return;
        }
        for (const candidate of selectedRuns) {
          if (
            !["completed", "interrupted", "failed", "cancelled", "rolled_back"].includes(
              candidate.status,
            )
          )
            complete = false;
          if (
            !attempts.some((attempt) => attempt.runId === candidate.id) &&
            candidate.startedAt !== null
          )
            complete = false;
        }
        for (const attempt of attempts) {
          if (!turns.some((turn) => turn.runAttemptId === attempt.id)) complete = false;
        }
      }
      const nativeThreads = new Map(
        subagents
          .filter((child) => child.origin === "provider_native" && child.providerThreadId)
          .map((child) => [child.providerThreadId!, child]),
      );
      for (const turn of turns) {
        const attempt = turn.runAttemptId ? attemptById.get(turn.runAttemptId) : undefined;
        const node = nodes.get(turn.nodeId);
        const owner = selectedRuns.find(
          (candidate) => candidate.id === (attempt?.runId ?? node?.runId),
        );
        const native =
          task?.origin === "provider_native" ? task : nativeThreads.get(turn.providerThreadId);
        const selection = native
          ? (native.modelSelection ??
            (native.model
              ? { instanceId: native.providerInstanceId, model: native.model }
              : undefined))
          : owner?.modelSelection;
        if (!selection) {
          complete = false;
          continue;
        }
        samples.push({ id: turn.id, selection, usage: turn.turnTokenUsage });
        if (turn.status === "running" || turn.status === "pending") complete = false;
        if (turn.turnTokenUsage?.hasSubagents && !subagents.length) complete = false;
      }
      const turnIds = new Set(turns.map((turn) => turn.id));
      for (const child of subagents) {
        if (child.childThreadId && !child.remoteChild) {
          yield* collect(child.childThreadId, new Set(), child, turnIds).pipe(
            Effect.catchTags({
              ExecutionOperationError: () =>
                Effect.sync(() => {
                  complete = false;
                }),
            }),
          );
        } else complete = false;
        if (!["completed", "failed", "cancelled", "interrupted"].includes(child.status))
          complete = false;
      }
    });
    yield* collect(threadId, new Set([run.id]));
    return yield* usage.readRunCost({ samples, complete });
  });
  const inspect = Effect.fn("executionRequest.inspect")(function* (
    commandId: CommandId,
    query: ExecutionLookup,
  ) {
    const receipt = yield* receipts
      .getByCommandId(commandId)
      .pipe(Effect.mapError((cause) => new ExecutionOperationError({ operation: "read", cause })));
    if (
      Option.isSome(receipt) &&
      (receipt.value.status !== "accepted" || receipt.value.threadId !== query.threadId)
    )
      return yield* new ExecutionConflictError({ commandId });
    const shell = yield* threads
      .getThreadShell(query.threadId)
      .pipe(Effect.mapError((cause) => new ExecutionOperationError({ operation: "read", cause })));
    if (!shell || shell.deletedAt !== null || shell.projectId !== query.projectId) {
      if (Option.isSome(receipt)) return yield* new ExecutionConflictError({ commandId });
      return null;
    }
    const projection = yield* threads
      .getProjectThreadRecords({ projectId: query.projectId, threadId: query.threadId }, [
        "runs",
        "messages",
      ])
      .pipe(Effect.mapError((cause) => new ExecutionOperationError({ operation: "read", cause })));
    const message = projection.messages.find((item) => item.id === query.messageId);
    const run = projection.runs.find((item) => item.id === message?.runId);
    if (Option.isSome(receipt)) {
      // A receipt cannot be rebound to another message or replayed as a fresh launch.
      const messageCommands =
        receipt.value.commandType === "thread.create"
          ? [commandId, CommandId.make(`${commandId}:initial-message`)]
          : [commandId];
      const recorded = (yield* Effect.forEach(messageCommands, (messageCommand) =>
        events.readByCommandId({ commandId: messageCommand }).pipe(
          Stream.runCollect,
          Effect.mapError((cause) => new ExecutionOperationError({ operation: "read", cause })),
        ),
      )).flat();
      if (
        !message ||
        !run ||
        !recorded.some(
          ({ event }) =>
            event.type === "run.created" &&
            event.payload.id === run.id &&
            event.payload.userMessageId === query.messageId &&
            event.payload.threadId === query.threadId,
        )
      )
        return yield* new ExecutionConflictError({ commandId });
    }
    if (!message || !run) return null;
    const cost = yield* readCost(query.threadId, run).pipe(
      Effect.timeout(2_000),
      Effect.orElseSucceed(() => ({ usd: null, coverage: "unavailable" }) satisfies ExecutionCost),
    );
    return {
      message,
      execution: {
        cost,
        ref: {
          environmentId: yield* environment.getEnvironmentId,
          threadId: query.threadId,
          runId: run.id,
        },
        status: run.status,
        startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
        completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
        worktreePath: projection.thread.worktreePath,
        branch: projection.thread.branch,
      } satisfies ExecutionResult,
    };
  });
  const get: ExecutionRequestService["Service"]["get"] = (commandId, query) =>
    inspect(commandId, query).pipe(
      Effect.flatMap((value) =>
        value
          ? Effect.succeed(value.execution)
          : Effect.fail(new ExecutionNotFoundError({ commandId })),
      ),
    );
  const start = Effect.fn("executionRequest.start")(function* (
    commandId: CommandId,
    input: ExecutionRequestInput,
  ) {
    if (input.target.threadId !== null && input.target.threadId !== input.threadId)
      return yield* new ExecutionConflictError({ commandId });
    const query = {
      projectId: input.target.projectId,
      threadId: input.threadId,
      messageId: input.messageId,
    };
    const existing = yield* inspect(commandId, query);
    if (existing) {
      if (existing.message.text !== input.prompt)
        return yield* new ExecutionConflictError({ commandId });
      if (Option.isSome(lifecyclePolicy) && input.lifecycle !== undefined) {
        yield* lifecyclePolicy.value
          .recordStart({
            commandId,
            projectId: input.target.projectId,
            threadId: input.threadId,
            lifecycle: input.lifecycle,
          })
          .pipe(
            Effect.mapError((cause) => new ExecutionOperationError({ operation: "start", cause })),
          );
      }
      return existing.execution;
    }
    if (input.target.threadId) {
      if (input.externalAttention !== undefined) {
        yield* threads
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`${commandId}:attention`),
            threadId: input.threadId,
            externalAttention: input.externalAttention,
          })
          .pipe(
            Effect.mapError((cause) => new ExecutionOperationError({ operation: "start", cause })),
          );
      }
      yield* threads
        .sendToThread({
          projectId: input.target.projectId,
          threadId: input.threadId,
          commandId,
          messageId: input.messageId,
          text: input.prompt,
          attachments: [],
          mode: "queue",
          createdBy: "system",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError((cause) => new ExecutionOperationError({ operation: "start", cause })),
        );
    } else {
      yield* launch
        .launch({
          commandId,
          threadId: input.threadId,
          projectId: input.target.projectId,
          title: input.title,
          modelSelection: input.target.modelSelection,
          runtimeMode: input.target.runtimeMode,
          interactionMode: input.target.interactionMode,
          workspaceStrategy: input.target.workspaceStrategy ?? { type: "root" },
          ...(input.foreground === true ? {} : { automationOrigin: "external" as const }),
          ...(input.externalAttention === true ? { externalAttention: true } : {}),
          initialMessage: { messageId: input.messageId, text: input.prompt, attachments: [] },
          createdBy: input.foreground === true ? "user" : "system",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError((cause) => new ExecutionOperationError({ operation: "start", cause })),
        );
    }
    const accepted = yield* inspect(commandId, query);
    if (!accepted) return yield* new ExecutionNotFoundError({ commandId });
    if (accepted.message.text !== input.prompt)
      return yield* new ExecutionConflictError({ commandId });
    if (Option.isSome(lifecyclePolicy) && input.lifecycle !== undefined) {
      yield* lifecyclePolicy.value
        .recordStart({
          commandId,
          projectId: input.target.projectId,
          threadId: input.threadId,
          lifecycle: input.lifecycle,
        })
        .pipe(
          Effect.mapError((cause) => new ExecutionOperationError({ operation: "start", cause })),
        );
    }
    return accepted.execution;
  });
  const mapLifecycleErrors = (commandId: CommandId) => ({
    ExecutionLifecycleNotFoundError: () => Effect.fail(new ExecutionNotFoundError({ commandId })),
    ExecutionLifecycleConflictError: () => Effect.fail(new ExecutionConflictError({ commandId })),
    ExecutionLifecycleStorageError: (cause: unknown) =>
      Effect.fail(new ExecutionOperationError({ operation: "start", cause })),
  });
  const renewLifecycle: ExecutionRequestService["Service"]["renewLifecycle"] = Effect.fn(
    "executionRequest.renewLifecycle",
  )(function* (commandId, input) {
    if (Option.isNone(lifecyclePolicy)) {
      return yield* new ExecutionNotFoundError({ commandId });
    }
    return yield* lifecyclePolicy.value
      .renew(commandId, input)
      .pipe(Effect.catchTags(mapLifecycleErrors(commandId)));
  });
  const finishLifecycle: ExecutionRequestService["Service"]["finishLifecycle"] = Effect.fn(
    "executionRequest.finishLifecycle",
  )(function* (commandId, input) {
    if (Option.isNone(lifecyclePolicy)) {
      return yield* new ExecutionNotFoundError({ commandId });
    }
    return yield* lifecyclePolicy.value
      .finish(commandId, input)
      .pipe(Effect.catchTags(mapLifecycleErrors(commandId)));
  });
  return ExecutionRequestService.of({
    get,
    start,
    renewLifecycle,
    finishLifecycle,
    assertCaller: Effect.fn("executionRequest.assertCaller")(function* (messageId, caller) {
      const records = yield* threads
        .getThreadRecords(caller.threadId, ["messages"])
        .pipe(
          Effect.mapError((cause) => new ExecutionOperationError({ operation: "read", cause })),
        );
      if (
        !records.messages.some(
          (message) => message.id === messageId && message.runId === caller.runId,
        )
      )
        return yield* new ExecutionConflictError({ commandId: CommandId.make(messageId) });
    }),
    capabilities: Effect.gen(function* () {
      const inventory = yield* projects.snapshot;
      const catalog = yield* providers.getProviders;
      return {
        environmentId: yield* environment.getEnvironmentId,
        ...(Option.isSome(lifecyclePolicy) ? { executionLifecycle: true } : {}),
        projects: inventory.projects.map((project) => ({
          id: project.id,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
        })),
        models: catalog.flatMap((provider) =>
          provider.models.map((model) => ({
            instanceId: provider.instanceId,
            model: model.slug,
            label: `${provider.displayName ?? provider.instanceId} · ${model.name ?? model.slug}`,
          })),
        ),
      };
    }).pipe(Effect.mapError((cause) => new ExecutionOperationError({ operation: "read", cause }))),
  });
});
export const layer = Layer.effect(ExecutionRequestService, make);
