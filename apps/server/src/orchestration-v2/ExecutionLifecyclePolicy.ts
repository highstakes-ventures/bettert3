import type { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ExecutionLifecycle,
  ExecutionLifecycleFinishInput,
  ExecutionLifecycleRenewInput,
  ExecutionLifecycleState,
} from "@t3tools/contracts/executionRequest";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";

export type ThreadExecutionLifecycleMode = "idle" | "settle-on-complete" | "managed";

export interface ThreadExecutionLifecycleState {
  readonly mode: ThreadExecutionLifecycleMode;
  readonly leaseUntilMs: number | null;
  readonly finishedAtMs: number | null;
  readonly settleOnFinish: boolean;
}

export function isManagedLifecycleHeld(
  state: ThreadExecutionLifecycleState | undefined,
  nowMs: number,
): boolean {
  return (
    state?.mode === "managed" &&
    state.finishedAtMs === null &&
    state.leaseUntilMs !== null &&
    state.leaseUntilMs > nowMs
  );
}

export function shouldSettleImmediatelyByLifecycle(
  state: ThreadExecutionLifecycleState | undefined,
): boolean {
  if (state === undefined) return false;
  if (state.mode === "settle-on-complete") return true;
  return state.mode === "managed" && state.finishedAtMs !== null && state.settleOnFinish;
}

export class ExecutionLifecycleNotFoundError extends Schema.TaggedError<ExecutionLifecycleNotFoundError>()(
  "ExecutionLifecycleNotFoundError",
  { commandId: Schema.String },
) {}

export class ExecutionLifecycleConflictError extends Schema.TaggedError<ExecutionLifecycleConflictError>()(
  "ExecutionLifecycleConflictError",
  { commandId: Schema.String },
) {}

export class ExecutionLifecycleStorageError extends Schema.TaggedError<ExecutionLifecycleStorageError>()(
  "ExecutionLifecycleStorageError",
  { operation: Schema.Literals(["read", "write"]), cause: Schema.Defect() },
) {}

export type ExecutionLifecyclePolicyError =
  | ExecutionLifecycleNotFoundError
  | ExecutionLifecycleConflictError
  | ExecutionLifecycleStorageError;

export class ExecutionLifecyclePolicy extends Context.Service<
  ExecutionLifecyclePolicy,
  {
    readonly recordStart: (input: {
      readonly commandId: CommandId;
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly lifecycle: ExecutionLifecycle | undefined;
    }) => Effect.Effect<void, ExecutionLifecycleStorageError>;
    readonly renew: (
      commandId: CommandId,
      input: ExecutionLifecycleRenewInput,
    ) => Effect.Effect<ExecutionLifecycleState, ExecutionLifecyclePolicyError>;
    readonly finish: (
      commandId: CommandId,
      input: ExecutionLifecycleFinishInput,
    ) => Effect.Effect<ExecutionLifecycleState, ExecutionLifecyclePolicyError>;
    readonly getStates: (
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<
      ReadonlyMap<ThreadId, ThreadExecutionLifecycleState>,
      ExecutionLifecycleStorageError
    >;
    readonly listActiveManagedLeaseThreadIds: (
      nowMs: number,
    ) => Effect.Effect<ReadonlySet<ThreadId>, ExecutionLifecycleStorageError>;
    readonly subscribeWakeups: Effect.Effect<Stream.Stream<ThreadId>, never, Scope.Scope>;
  }
>()("t3/orchestration-v2/ExecutionLifecyclePolicy") {}
