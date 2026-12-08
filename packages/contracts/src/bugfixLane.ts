import * as Schema from "effect/Schema";
import { PositiveInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(150));
const Sha = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/));
const Report = TrimmedNonEmptyString.check(Schema.isMaxLength(20_000));
const Branch = TrimmedNonEmptyString.check(
  Schema.isMaxLength(200),
  Schema.isPattern(/^\w[\w/.-]*$/),
);

/** A builder and a reviewer from the same model family. */
export const BugfixLaneModels = Schema.Struct({
  builder: ModelSelection,
  reviewer: ModelSelection,
});

export const BugfixLaneConfiguration = Schema.Struct({
  projectId: ProjectId,
  enabled: Schema.Boolean,
  /** Linear label that hands an open issue to the lane. */
  label: Id,
  /** `owner/name` of the repository whose pull requests the lane merges. */
  repository: TrimmedNonEmptyString.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/)),
  targetBranch: Branch,
  runtimeMode: RuntimeMode,
  maxActiveRuns: PositiveInt.check(Schema.isLessThanOrEqualTo(4)),
  frontend: BugfixLaneModels,
  backend: BugfixLaneModels,
});
export type BugfixLaneConfiguration = typeof BugfixLaneConfiguration.Type;

export const BugfixLaneArea = Schema.Literals(["frontend", "backend"]);
export type BugfixLaneArea = typeof BugfixLaneArea.Type;

export const BugfixLanePhase = Schema.Literals([
  /** Labelled, but without exactly one area label. */
  "waiting_label",
  "queued",
  "building",
  "reviewing",
  "fixing",
  "merging",
  "merged",
  /** Handed to the user; the builder chat leaves Automatic chats. */
  "needs_user",
  "stopped",
]);
export type BugfixLanePhase = typeof BugfixLanePhase.Type;

export const BugfixLaneVerdict = Schema.Literals(["pass", "changes_required"]);

export const BugfixLaneReview = Schema.Struct({
  round: Schema.Int,
  headSha: Sha,
  verdict: BugfixLaneVerdict,
  findings: Schema.String.check(Schema.isMaxLength(20_000)),
});
export type BugfixLaneReview = typeof BugfixLaneReview.Type;

export const BugfixLaneRun = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  issueId: Id,
  issueIdentifier: Id,
  issueUrl: Schema.String,
  title: Schema.String,
  area: Schema.NullOr(BugfixLaneArea),
  phase: BugfixLanePhase,
  /** Fix rounds used after the first review. */
  round: Schema.Int,
  builderThreadId: Schema.NullOr(ThreadId),
  reviewerThreadIds: Schema.Array(ThreadId),
  pullRequest: Schema.NullOr(Schema.Struct({ number: PositiveInt, url: Schema.String })),
  headSha: Schema.NullOr(Sha),
  reviews: Schema.Array(BugfixLaneReview),
  /** Why the run waits on the user, or how it ended. */
  reason: Schema.NullOr(Schema.String),
  /** The latest transient failure; the lane retries on its next tick. */
  error: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type BugfixLaneRun = typeof BugfixLaneRun.Type;

export const BugfixLaneAgentResult = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("pull_request"),
    number: PositiveInt,
    headSha: Sha,
  }),
  Schema.Struct({ type: Schema.Literal("not_reproduced"), report: Report }),
  Schema.Struct({
    type: Schema.Literal("review"),
    headSha: Sha,
    verdict: BugfixLaneVerdict,
    findings: Schema.String.check(Schema.isMaxLength(20_000)),
  }),
]);
export type BugfixLaneAgentResult = typeof BugfixLaneAgentResult.Type;

export const BugfixLaneReadInput = Schema.Struct({ projectId: ProjectId });

export const BugfixLaneRunActionInput = Schema.Struct({
  runId: Id,
  action: Schema.Literals(["stop", "retry"]),
});
export type BugfixLaneRunActionInput = typeof BugfixLaneRunActionInput.Type;

export const BugfixLaneState = Schema.Struct({
  configuration: Schema.NullOr(BugfixLaneConfiguration),
  runs: Schema.Array(BugfixLaneRun),
});
export type BugfixLaneState = typeof BugfixLaneState.Type;

export class BugfixLaneError extends Schema.TaggedError<BugfixLaneError>()("BugfixLaneError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
