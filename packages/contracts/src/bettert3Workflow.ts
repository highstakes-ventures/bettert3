import * as Schema from "effect/Schema";
import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

const Text = Schema.String.check(Schema.isMaxLength(100_000));
const Id = TrimmedNonEmptyString.check(Schema.isMaxLength(150));
export const WorkflowKind = Schema.Literals(["tickets", "performance", "refactor"]);
export type WorkflowKind = typeof WorkflowKind.Type;
export const WorkflowPhase = Schema.Literals([
  "queued",
  "preparing",
  "review",
  "approving",
  "approved",
  "implementing",
  "done",
  "rejecting",
  "rejected",
]);
export const WorkflowDependencyEvidence = Schema.Union([
  Schema.Struct({
    issueId: Id,
    kind: Schema.Literal("code"),
    commit: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)),
  }),
  Schema.Struct({ issueId: Id, kind: Schema.Literal("external") }),
]);
export type WorkflowDependencyEvidence = typeof WorkflowDependencyEvidence.Type;
export const WorkflowProject = Schema.Struct({
  id: Id,
  name: Schema.String,
  teamIds: Schema.Array(Id),
  initiatives: Schema.Array(Schema.String),
});
export const WorkflowConnection = Schema.Struct({
  connected: Schema.Boolean,
  teams: Schema.Array(
    Schema.Struct({
      id: Id,
      name: Schema.String,
      refinedStateId: Schema.NullOr(Id),
      canceledStateId: Schema.NullOr(Id),
      completedStateId: Schema.NullOr(Id),
      labels: Schema.Array(Schema.Struct({ id: Id, name: Schema.String })),
    }),
  ),
  projects: Schema.Array(WorkflowProject),
});
export type WorkflowConnection = typeof WorkflowConnection.Type;
export const WorkflowConfiguration = Schema.Struct({
  projectId: ProjectId,
  linearTeamId: Id,
  intakeProjectId: Schema.NullOr(Id),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  baseBranch: Id,
  performanceEnabled: Schema.Boolean,
  refactorEnabled: Schema.Boolean,
});
export type WorkflowConfiguration = typeof WorkflowConfiguration.Type;
export const WorkflowIssueReference = Schema.Struct({
  id: Id,
  identifier: Schema.String,
  title: Schema.String,
  url: Schema.String,
  stateType: Schema.String,
});
export const WorkflowTicket = Schema.Struct({
  ...WorkflowIssueReference.fields,
  updatedAt: Schema.String,
  stateId: Id,
  description: Schema.String,
  teamId: Id,
  project: Schema.NullOr(WorkflowProject),
  priority: Schema.Number,
  estimate: Schema.NullOr(Schema.Number),
  dueDate: Schema.NullOr(Schema.String),
  labels: Schema.Array(Schema.Struct({ id: Id, name: Schema.String })),
  blockedBy: Schema.Array(WorkflowIssueReference),
  blocks: Schema.Array(WorkflowIssueReference),
  resources: Schema.Array(Schema.Struct({ title: Schema.String, url: Schema.String })),
  comments: Schema.Array(
    Schema.Struct({ id: Id, body: Schema.String, author: Schema.String, createdAt: Schema.String }),
  ),
  archived: Schema.optionalKey(Schema.Boolean),
  trashed: Schema.optionalKey(Schema.Boolean),
});
export type WorkflowTicket = typeof WorkflowTicket.Type;
export const WORKFLOW_SEARCH_LIMIT = 30;
export const WORKFLOW_CANDIDATE_CONTEXT_CODE_POINTS = 1_200;
// Candidates deliberately omit a writable revision and complete-ticket collections.
export const WorkflowTicketCandidate = Schema.Struct({
  ...WorkflowIssueReference.fields,
  identifier: Schema.String.check(Schema.isMaxLength(150)),
  title: Schema.String.check(Schema.isMaxLength(500)),
  url: Schema.String.check(Schema.isMaxLength(2_048)),
  stateType: Schema.String.check(Schema.isMaxLength(100)),
  stateId: Id,
  teamId: Id,
  descriptionExcerpt: Schema.String.check(
    Schema.makeFilter(
      (value) => Array.from(value).length <= WORKFLOW_CANDIDATE_CONTEXT_CODE_POINTS,
    ),
  ),
  descriptionTruncated: Schema.Boolean,
});
export type WorkflowTicketCandidate = typeof WorkflowTicketCandidate.Type;
export const WorkflowSearchResult = Schema.Struct({
  candidates: Schema.Array(WorkflowTicketCandidate).check(
    Schema.isMaxLength(WORKFLOW_SEARCH_LIMIT),
  ),
  hasMore: Schema.Boolean,
});
export type WorkflowSearchResult = typeof WorkflowSearchResult.Type;
export const WorkflowTicketReadInput = Schema.Struct({ issueId: Id });
export const WorkflowTicketDraft = Schema.Struct({
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
  description: Text,
  targetProjectId: Schema.NullOr(Id),
  priority: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
  labelIds: Schema.Array(Id),
  blockedBy: Schema.Array(Id),
  dependencyEvidence: Schema.Array(WorkflowDependencyEvidence),
});
export type WorkflowTicketDraft = typeof WorkflowTicketDraft.Type;
export const BetterT3WorkflowRun = Schema.Struct({
  id: Id,
  projectId: ProjectId,
  kind: WorkflowKind,
  phase: WorkflowPhase,
  title: Schema.String,
  priority: Schema.Number,
  blockerIds: Schema.Array(Id),
  threadId: Schema.NullOr(ThreadId),
  implementationThreadId: Schema.NullOr(ThreadId),
  issueId: Schema.NullOr(Id),
  error: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  delayedAt: Schema.optionalKey(Schema.String),
  delayedUntil: Schema.optionalKey(Schema.String),
});
export type BetterT3WorkflowRun = typeof BetterT3WorkflowRun.Type;
export const WorkflowListInput = Schema.Struct({
  projectId: ProjectId,
  includeDelayed: Schema.optional(Schema.Boolean),
  includeAllProjects: Schema.optional(Schema.Boolean),
});
export const WorkflowListResult = Schema.Struct({
  configuration: Schema.NullOr(WorkflowConfiguration),
  connected: Schema.Boolean,
  implementationSlots: Schema.Struct({ used: Schema.Int, limit: Schema.Int }),
  runs: Schema.Array(BetterT3WorkflowRun),
});
export type WorkflowListResult = typeof WorkflowListResult.Type;
export const WorkflowReadInput = Schema.Struct({
  runId: Id,
  revision: Schema.optional(Schema.String),
});
export const WorkflowDetail = Schema.Struct({
  run: BetterT3WorkflowRun,
  ticket: Schema.NullOr(WorkflowTicket),
  dependencyEvidence: Schema.Array(WorkflowDependencyEvidence),
  questions: Schema.Array(Schema.String),
});
export type WorkflowDetail = typeof WorkflowDetail.Type;
export const WorkflowIntakeInput = Schema.Struct({
  projectId: ProjectId,
  requestId: Id,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)),
});
export const WorkflowDelayDuration = Schema.Literals([
  "1-day",
  "3-days",
  "1-week",
  "2-weeks",
  "1-month",
]);
export type WorkflowDelayDuration = typeof WorkflowDelayDuration.Type;
export const WorkflowDecisionInput = Schema.Struct({
  runId: Id,
  decision: Schema.Literals(["approve", "reject", "delay"]),
  expectedUpdatedAt: Schema.String,
  targetProjectId: Schema.NullOr(Id),
  delayDuration: Schema.optional(WorkflowDelayDuration),
});
export type WorkflowDecisionInput = typeof WorkflowDecisionInput.Type;
export const WorkflowAgentResult = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("scan"),
    findings: Schema.Array(
      Schema.Struct({ key: Id, request: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)) }),
    ).check(Schema.isMaxLength(30)),
  }),
  Schema.Struct({
    type: Schema.Literal("prepared"),
    ticket: WorkflowTicketDraft,
    existingIssueId: Schema.optional(Id),
    expectedUpdatedAt: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("implementation"),
    commit: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)),
  }),
]);
export type WorkflowAgentResult = typeof WorkflowAgentResult.Type;
export class WorkflowError extends Schema.TaggedError<WorkflowError>()("WorkflowError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
  notFound: Schema.optionalKey(Schema.Boolean),
}) {}

export const WorkflowConnectInput = Schema.Struct({
  apiKey: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
});

export const WorkflowAgentContext = Schema.Struct({
  detail: WorkflowDetail,
  configuration: WorkflowConfiguration,
  connection: WorkflowConnection,
});

export const WorkflowTicketUpdateInput = Schema.Struct({
  expectedUpdatedAt: Schema.String,
  ticket: WorkflowTicketDraft,
});
export type WorkflowTicketUpdateInput = typeof WorkflowTicketUpdateInput.Type;
