import {
  CommandId,
  MessageId,
  ThreadId,
  WorkflowAgentResult,
  WorkflowConfiguration,
  WorkflowDependencyEvidence,
  WorkflowError,
  BetterT3WorkflowRun,
  WorkflowTicket,
  type WorkflowConnection,
  type WorkflowAgentContext,
  type ProjectId,
  type WorkflowDecisionInput,
  type WorkflowDetail,
  type WorkflowListResult,
  type WorkflowTicketUpdateInput,
  type WorkflowSearchResult,
  type WorkflowTicketDraft,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Performance from "@t3tools/workflows/performance";
import * as Refactor from "@t3tools/workflows/refactor";
import * as Tickets from "@t3tools/workflows/tickets";
import { dueScannerDate, scannerTriggers } from "@t3tools/workflows/triggers";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as LinearClient from "./LinearClient.ts";

const Record = Schema.Struct({
  ...BetterT3WorkflowRun.fields,
  request: Schema.String,
  approvedTargetProjectId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  dependencyEvidence: Schema.Array(WorkflowDependencyEvidence),
  approvalKey: Schema.NullOr(Schema.String),
  originalApprovalKey: Schema.NullOr(Schema.String),
  pendingResult: Schema.NullOr(WorkflowAgentResult),
  findingIds: Schema.Array(Schema.Struct({ key: Schema.String, id: Schema.String })),
  implementationCommit: Schema.NullOr(Schema.String),
  baseCommit: Schema.NullOr(Schema.String),
  implementationLaunched: Schema.Boolean,
});
type Record = typeof Record.Type;
type LinearTicketState = Pick<
  LinearClient.WorkflowTicketSummary,
  "title" | "priority" | "teamId" | "stateId" | "stateType" | "archived" | "trashed" | "blockerIds"
>;
const SYNC_FAILURE_COOLDOWN_MS = 60_000;
const sameIds = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((value, index) => value === b[index]);
const ticketToLinearState = (ticket: WorkflowTicket): LinearTicketState => ({
  title: ticket.title,
  priority: ticket.priority,
  teamId: ticket.teamId,
  stateId: ticket.stateId,
  stateType: ticket.stateType,
  archived: ticket.archived === true,
  trashed: ticket.trashed === true,
  blockerIds: ticket.blockedBy.map((issue) => issue.id),
});
const hasLinearIssue = (record: Record) =>
  record.issueId !== null && record.phase !== "queued" && record.phase !== "preparing";
const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(Record));
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(Record));
const decodeConfiguration = Schema.decodeUnknownEffect(
  Schema.fromJsonString(WorkflowConfiguration),
);
const encodeConfiguration = Schema.encodeEffect(Schema.fromJsonString(WorkflowConfiguration));

export class WorkflowService extends Context.Service<
  WorkflowService,
  {
    readonly connection: () => Effect.Effect<WorkflowConnection, WorkflowError>;
    readonly connect: (key: string) => Effect.Effect<WorkflowConnection, WorkflowError>;
    readonly disconnect: Effect.Effect<void, WorkflowError>;
    readonly list: (
      projectId: ProjectId,
      includeDelayed?: boolean,
      includeAllProjects?: boolean,
    ) => Effect.Effect<WorkflowListResult, WorkflowError>;
    readonly subscribe: (
      projectId: ProjectId,
      includeDelayed?: boolean,
      includeAllProjects?: boolean,
    ) => Stream.Stream<WorkflowListResult, WorkflowError>;
    readonly configure: (
      input: WorkflowConfiguration,
    ) => Effect.Effect<WorkflowListResult, WorkflowError>;
    readonly intake: (input: {
      projectId: ProjectId;
      requestId: string;
      text: string;
    }) => Effect.Effect<BetterT3WorkflowRun, WorkflowError>;
    readonly read: (runId: string) => Effect.Effect<WorkflowDetail, WorkflowError>;
    readonly refresh: () => Effect.Effect<void, WorkflowError>;
    readonly decide: (
      input: WorkflowDecisionInput,
    ) => Effect.Effect<BetterT3WorkflowRun, WorkflowError>;
    readonly agentRead: (
      threadId: ThreadId,
    ) => Effect.Effect<typeof WorkflowAgentContext.Type, WorkflowError>;
    readonly agentRefresh: (threadId: ThreadId) => Effect.Effect<WorkflowDetail, WorkflowError>;
    readonly agentSearch: (
      threadId: ThreadId,
      query: string,
    ) => Effect.Effect<WorkflowSearchResult, WorkflowError>;
    readonly agentReadTicket: (
      threadId: ThreadId,
      issueId: string,
    ) => Effect.Effect<WorkflowTicket, WorkflowError>;
    readonly agentUpdate: (
      threadId: ThreadId,
      input: WorkflowTicketUpdateInput,
    ) => Effect.Effect<WorkflowDetail, WorkflowError>;
    readonly submitResult: (
      threadId: ThreadId,
      result: WorkflowAgentResult,
    ) => Effect.Effect<BetterT3WorkflowRun, WorkflowError>;
    readonly resume: () => Effect.Effect<void, WorkflowError>;
  }
>()("t3/workflows/WorkflowService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const crypto = yield* SecureRandom.SecureRandom;
  const uuid = crypto
    .uuidV4()
    .pipe(
      Effect.mapError(
        (cause) => new WorkflowError({ message: "Could not allocate a workflow identity.", cause }),
      ),
    );
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const launch = yield* ThreadLaunchService.ThreadLaunchService;
  const linear = yield* LinearClient.LinearClient;
  const processes = yield* ProcessRunner.ProcessRunner;
  const scheduler = yield* Scheduler.Scheduler;
  const settings = yield* ServerSettings.ServerSettingsService;
  const locks = yield* KeyedLock.make<ProjectId>();
  const issueLocks = yield* KeyedLock.make<string>();
  const admission = yield* Semaphore.make(1);
  const syncLock = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);
  const lastTick = yield* Ref.make(0);
  const syncedOnStartup = yield* Ref.make(false);
  const lastSyncFailureAt = yield* Ref.make(0);
  const changed = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));
  const storageError = (cause: unknown) =>
    new WorkflowError({ message: "Could not persist the workflow.", cause });
  const all = Effect.fn("all")((projectId?: ProjectId) =>
    Effect.gen(function* () {
      const rows = yield* (
        projectId === undefined
          ? sql<{ run_json: string }>`SELECT run_json FROM bettert3_workflow_runs`
          : sql<{
              run_json: string;
            }>`SELECT run_json FROM bettert3_workflow_runs WHERE project_id = ${projectId}`
      ).pipe(Effect.mapError(storageError));
      return yield* Effect.forEach(rows, (row) =>
        decodeRecord(row.run_json).pipe(Effect.mapError(storageError)),
      );
    }),
  );
  const load = Effect.fn("load")((id: string) =>
    Effect.gen(function* () {
      const rows = yield* sql<{
        run_json: string;
      }>`SELECT run_json FROM bettert3_workflow_runs WHERE id = ${id}`.pipe(
        Effect.mapError(storageError),
      );
      if (!rows[0]) return yield* new WorkflowError({ message: "This workflow was not found." });
      return yield* decodeRecord(rows[0].run_json).pipe(Effect.mapError(storageError));
    }),
  );
  const save = Effect.fn("save")((record: Record) =>
    Effect.gen(function* () {
      // Clients use updatedAt to invalidate ticket details after every saved change.
      const updatedAt = DateTime.formatIso(
        DateTime.makeUnsafe(
          Math.max(DateTime.toEpochMillis(yield* DateTime.now), Date.parse(record.updatedAt) + 1),
        ),
      );
      const value = { ...record, updatedAt };
      const json = yield* encodeRecord(value).pipe(Effect.mapError(storageError));
      yield* sql`INSERT INTO bettert3_workflow_runs(id, project_id, run_json) VALUES(${value.id}, ${value.projectId}, ${json}) ON CONFLICT(id) DO UPDATE SET run_json = excluded.run_json WHERE bettert3_workflow_runs.project_id = excluded.project_id`.pipe(
        Effect.mapError(storageError),
      );
      yield* changed;
      return value;
    }),
  );
  const configuration = Effect.fn("configuration")(function* (projectId: ProjectId) {
    const rows = yield* sql<{
      configuration_json: string;
    }>`SELECT configuration_json FROM workflow_configurations WHERE project_id = ${projectId}`;
    return rows[0] ? yield* decodeConfiguration(rows[0].configuration_json) : null;
  }, Effect.mapError(storageError));
  const requireConfiguration = (projectId: ProjectId) =>
    configuration(projectId).pipe(
      Effect.filterOrFail(
        (value) => value !== null,
        () => new WorkflowError({ message: "Set up this project's ticket workflow first." }),
      ),
    );
  const requireProject = (id: ProjectId) =>
    projects.get(id).pipe(
      Effect.mapError(
        (cause) => new WorkflowError({ message: "Could not read the workflow project.", cause }),
      ),
      Effect.flatMap((value) =>
        Effect.fromOption(
          value,
          () => new WorkflowError({ message: "The workflow's project no longer exists." }),
        ),
      ),
    );
  const summary = (record: Record): BetterT3WorkflowRun => ({
    id: record.id,
    projectId: record.projectId,
    kind: record.kind,
    phase: record.phase,
    title: record.title,
    priority: record.priority,
    blockerIds: record.blockerIds,
    threadId: record.threadId,
    implementationThreadId: record.implementationThreadId,
    issueId: record.issueId,
    error: record.error,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.delayedAt === undefined ? {} : { delayedAt: record.delayedAt }),
    ...(record.delayedUntil === undefined ? {} : { delayedUntil: record.delayedUntil }),
  });
  const implementationSlots = Effect.fn("implementationSlots")(() =>
    Effect.gen(function* () {
      const current = yield* settings.getSettings.pipe(
        Effect.mapError(
          (cause) => new WorkflowError({ message: "Could not read ticket slot settings.", cause }),
        ),
      );
      let used = 0;
      for (const record of yield* all()) {
        if (record.phase !== "implementing" && !record.implementationLaunched) continue;
        if (!record.implementationLaunched || record.implementationThreadId === null) {
          used++;
          continue;
        }
        const shell = yield* projections.getThreadShell(record.implementationThreadId).pipe(
          Effect.mapError(
            (cause) =>
              new WorkflowError({
                message: "Could not read a ticket implementation chat.",
                cause,
              }),
          ),
        );
        // Workflow completion and snooze do not stop execution. Count the chat
        // until it and its subagents are idle, even after the ticket is done.
        if (
          shell === null ||
          shell.latestRunId === null ||
          shell.activeRunId !== null ||
          shell.status === "queued" ||
          shell.pendingRuntimeRequest !== null ||
          shell.pendingBackgroundTasks?.some(
            (task) => task.kind !== "command" && task.kind !== "monitor",
          )
        )
          used++;
      }
      return { used, limit: current.ticketImplementationSlots };
    }),
  );
  const cacheTicket = (
    record: Record,
    ticket: Pick<LinearTicketState, "title" | "priority" | "blockerIds">,
  ): Record => ({
    ...record,
    title: ticket.title,
    priority: ticket.priority,
    blockerIds: ticket.blockerIds,
  });
  const reconcileReviewRecord = (
    record: Record,
    linearState: LinearTicketState | null,
    config: WorkflowConfiguration | null,
    connection: WorkflowConnection | null,
  ): Record | null => {
    if (record.phase !== "review" || record.issueId === null) return null;
    if (
      linearState === null ||
      linearState.archived ||
      linearState.trashed ||
      linearState.stateType === "canceled" ||
      (config !== null && linearState.teamId !== config.linearTeamId)
    ) {
      return { ...record, phase: "rejected", error: null };
    }
    const refinedStateId =
      config === null
        ? null
        : (connection?.teams.find((team) => team.id === config.linearTeamId)?.refinedStateId ??
          null);
    if (
      linearState.stateType === "completed" ||
      (record.error === null &&
        (linearState.stateType === "started" ||
          (refinedStateId !== null && linearState.stateId === refinedStateId)))
    ) {
      return { ...cacheTicket(record, linearState), phase: "done", error: null };
    }
    if (
      record.title === linearState.title &&
      record.priority === linearState.priority &&
      sameIds(record.blockerIds, linearState.blockerIds)
    ) {
      return null;
    }
    return cacheTicket(record, linearState);
  };
  const syncReviewWithLinear = Effect.fn("syncReviewWithLinear")((options?: {
    readonly force?: boolean;
  }) => {
    const force = options?.force === true;
    return syncLock.withPermit(
      Effect.gen(function* () {
        if (!force) {
          if (yield* Ref.get(syncedOnStartup)) return;
          const lastFailure = yield* Ref.get(lastSyncFailureAt);
          if (
            lastFailure > 0 &&
            DateTime.toEpochMillis(yield* DateTime.now) - lastFailure < SYNC_FAILURE_COOLDOWN_MS
          )
            return;
        }
        if (!(yield* linear.connected)) return;
        const reviewRecords = (yield* all()).filter(
          (record) =>
            record.kind === "tickets" && record.phase === "review" && record.issueId !== null,
        );
        if (reviewRecords.length === 0) {
          yield* Ref.set(syncedOnStartup, true);
          yield* Ref.set(lastSyncFailureAt, 0);
          return;
        }
        const fetched = yield* Effect.all({
          summaries: linear.readSummaries(reviewRecords.map((record) => record.issueId!)),
          connection: linear.connection({ cached: !force }),
        }).pipe(
          Effect.matchEffect({
            onSuccess: (value) => Effect.succeed(value),
            onFailure: (error) =>
              force
                ? Effect.fail(error)
                : DateTime.now.pipe(
                    Effect.flatMap((ts) => Ref.set(lastSyncFailureAt, DateTime.toEpochMillis(ts))),
                    Effect.as(null),
                  ),
          }),
        );
        if (fetched === null) return;
        const configsByProject = new Map<ProjectId, WorkflowConfiguration | null>();
        for (const candidate of reviewRecords) {
          yield* locks.withLock(
            candidate.projectId,
            Effect.gen(function* () {
              const current = yield* load(candidate.id);
              if (current.phase !== "review" || current.issueId === null) return;
              let config = configsByProject.get(current.projectId);
              if (config === undefined) {
                config = yield* configuration(current.projectId);
                configsByProject.set(current.projectId, config);
              }
              const next = reconcileReviewRecord(
                current,
                fetched.summaries.get(current.issueId) ?? null,
                config,
                fetched.connection,
              );
              if (next !== null) yield* save(next);
            }),
          );
        }
        yield* Ref.set(syncedOnStartup, true);
        yield* Ref.set(lastSyncFailureAt, 0);
      }),
    );
  });
  const list = Effect.fn("list")(
    (projectId: ProjectId, includeDelayed = false, includeAllProjects = false) =>
      Effect.gen(function* () {
        yield* requireProject(projectId);
        yield* syncReviewWithLinear();
        const records = yield* all(includeAllProjects ? undefined : projectId);
        const runs = records.map(summary);
        const waiting = Tickets.orderRefinementQueue(
          runs,
          DateTime.toEpochMillis(yield* DateTime.now),
        );
        return {
          configuration: yield* configuration(projectId),
          connected: yield* linear.connected,
          implementationSlots: yield* implementationSlots(),
          runs: includeDelayed
            ? runs
            : [...waiting, ...runs.filter((run) => run.phase !== "review")],
        } satisfies WorkflowListResult;
      }),
  );
  const ticketRecord = (record: Record, ticket: WorkflowTicket): Record =>
    cacheTicket(record, ticketToLinearState(ticket));
  const questions = Effect.fn("questions")((record: Record, ticket: WorkflowTicket) =>
    Effect.gen(function* () {
      const seen = new Set([ticket.id]);
      const dependencies: WorkflowTicket[] = [];
      const waiting = ticket.blockedBy.map((issue) => issue.id);
      while (waiting.length) {
        const id = waiting.shift()!;
        if (seen.has(id)) continue;
        if (seen.size >= 64)
          return [
            "The dependency graph exceeds 64 tickets. Narrow the prerequisites before approval.",
          ];
        seen.add(id);
        const dependency = yield* linear
          .read(id)
          .pipe(Effect.catchTags({ WorkflowError: () => Effect.succeed(null) }));
        if (dependency === null)
          return [
            "A prerequisite could not be verified in Linear. Resolve it in chat before approval.",
          ];
        dependencies.push(dependency);
        waiting.push(...dependency.blockedBy.map((issue) => issue.id));
      }
      return Tickets.refinementQuestions(
        ticket,
        (yield* all(record.projectId)).map(summary),
        record.dependencyEvidence,
        dependencies,
      );
    }),
  );
  const readDetail = Effect.fn("readDetail")(
    (record: Record, options?: { readonly reconcile?: boolean; readonly locked?: boolean }) =>
      Effect.gen(function* () {
        let missingInLinear = false;
        const ticket = hasLinearIssue(record)
          ? yield* linear.read(record.issueId!).pipe(
              Effect.catchTags({
                WorkflowError: (error) => {
                  if (
                    error.notFound === true &&
                    (record.phase === "review" ||
                      record.phase === "rejected" ||
                      record.phase === "done")
                  ) {
                    missingInLinear = true;
                    return Effect.succeed(null);
                  }
                  return Effect.fail(error);
                },
              }),
            )
          : record.pendingResult?.type === "prepared"
            ? yield* linear
                .read(record.pendingResult.existingIssueId ?? record.issueId!)
                .pipe(Effect.catchTags({ WorkflowError: () => Effect.succeed(null) }))
            : null;
        let current = record;
        if (options?.reconcile === true && record.phase === "review" && record.issueId !== null) {
          const apply = Effect.gen(function* () {
            const latest = yield* load(record.id);
            if (latest.phase !== "review" || latest.issueId === null) return latest;
            const config = yield* configuration(latest.projectId);
            const connection = yield* linear
              .connection({ cached: true })
              .pipe(Effect.catchTags({ WorkflowError: () => Effect.succeed(null) }));
            const next = reconcileReviewRecord(
              latest,
              missingInLinear || ticket === null ? null : ticketToLinearState(ticket),
              config,
              connection,
            );
            return next === null ? latest : yield* save(next);
          });
          current =
            options.locked === true ? yield* apply : yield* locks.withLock(record.projectId, apply);
        }
        return {
          run: summary(current),
          ticket,
          dependencyEvidence: current.dependencyEvidence,
          questions: ticket ? yield* questions(current, ticket) : [],
        } satisfies WorkflowDetail;
      }),
  );
  const read = Effect.fn("read")((id: string) =>
    Effect.gen(function* () {
      const record = yield* load(id);
      return yield* readDetail(record, { reconcile: true });
    }),
  );
  const create = Effect.fn("create")(
    (input: {
      id: string;
      projectId: ProjectId;
      kind: typeof BetterT3WorkflowRun.Type.kind;
      request: string;
      title: string;
    }) =>
      Effect.gen(function* () {
        const existing = yield* sql<{
          run_json: string;
        }>`SELECT run_json FROM bettert3_workflow_runs WHERE id = ${input.id}`.pipe(
          Effect.mapError(storageError),
        );
        if (existing[0]) {
          const record = yield* decodeRecord(existing[0].run_json).pipe(
            Effect.mapError(storageError),
          );
          if (
            record.projectId !== input.projectId ||
            record.request !== input.request ||
            record.kind !== input.kind
          )
            return yield* new WorkflowError({
              message: "This request identifier already belongs to different work.",
            });
          return record;
        }
        const timestamp = yield* now;
        return yield* save({
          id: input.id,
          projectId: input.projectId,
          kind: input.kind,
          phase: "queued",
          request: input.request,
          title: input.title,
          priority: 0,
          blockerIds: [],
          threadId: ThreadId.make(yield* uuid),
          implementationThreadId: null,
          issueId: input.kind === "tickets" ? yield* uuid : null,
          error: null,
          createdAt: timestamp,
          updatedAt: timestamp,
          dependencyEvidence: [],
          approvalKey: null,
          originalApprovalKey: null,
          pendingResult: null,
          findingIds: [],
          implementationCommit: null,
          baseCommit: null,
          implementationLaunched: false,
        });
      }),
  );
  const validateTarget = (
    config: WorkflowConfiguration,
    target: string | null,
    connection: WorkflowConnection,
  ) =>
    target === null ||
    connection.projects.some(
      (project) => project.id === target && project.teamIds.includes(config.linearTeamId),
    )
      ? Effect.void
      : Effect.fail(
          new WorkflowError({
            message: "Choose a target project available to this ticket's Linear team.",
          }),
        );
  const validateTicket = Effect.fnUntraced(function* (
    config: WorkflowConfiguration,
    draft: Pick<WorkflowTicketDraft, "targetProjectId" | "labelIds">,
    available?: WorkflowConnection,
  ) {
    if (draft.targetProjectId === null || draft.targetProjectId === config.intakeProjectId)
      return yield* new WorkflowError({
        message:
          "Choose a delivery project other than the intake project before completing preparation or refinement.",
      });
    const connection = available ?? (yield* linear.connection());
    yield* validateTarget(config, draft.targetProjectId, connection);
    const labels = connection.teams.find((team) => team.id === config.linearTeamId)?.labels ?? [];
    if (draft.labelIds.some((id) => !labels.some((label) => label.id === id)))
      return yield* new WorkflowError({
        message: "Choose labels available to this ticket's Linear team.",
      });
    if (!Tickets.ticketType(labels.filter((label) => draft.labelIds.includes(label.id))))
      return yield* new WorkflowError({
        message:
          "Choose exactly one ticket type: Feature, Bug, Maintenance / Improvement, Content, Campaign, or Market research.",
      });
  });
  const launchTask = (
    record: Record,
    config: WorkflowConfiguration,
    text: string,
    implementation = false,
  ) =>
    launch
      .launch({
        commandId: CommandId.make(
          `workflow:${record.id}:${implementation ? "implementation" : "preparation"}`,
        ),
        threadId: (implementation ? record.implementationThreadId : record.threadId)!,
        projectId: record.projectId,
        ...(record.kind === "tickets" ? {} : { automationOrigin: "t3" as const }),
        title: `${implementation ? "Implement" : record.kind === "tickets" ? "Prepare" : "Scan"}: ${record.title}`,
        modelSelection: config.modelSelection,
        runtimeMode: config.runtimeMode,
        interactionMode: "default",
        workspaceStrategy: implementation
          ? { type: "worktree", baseRef: record.baseCommit!, startFromOrigin: false }
          : { type: "root" },
        initialMessage: {
          messageId: MessageId.make(
            `workflow:${record.id}:${implementation ? "implementation" : "preparation"}`,
          ),
          text,
          attachments: [],
        },
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (cause) => new WorkflowError({ message: "Could not launch this workflow task.", cause }),
        ),
      );
  const git = (cwd: string, args: ReadonlyArray<string>) =>
    processes
      .run({ command: "git", args, cwd, timeout: "60 seconds", maxOutputBytes: 16_384 })
      .pipe(
        Effect.mapError(
          (cause) =>
            new WorkflowError({
              message: "Could not check the implementation's base branch.",
              cause,
            }),
        ),
      );
  const base = Effect.fn("base")((config: WorkflowConfiguration) =>
    Effect.gen(function* () {
      const project = yield* requireProject(config.projectId);
      const fetched = yield* git(project.workspaceRoot, [
        "fetch",
        "origin",
        `refs/heads/${config.baseBranch}:refs/remotes/origin/${config.baseBranch}`,
      ]);
      if (fetched.code !== 0)
        return yield* new WorkflowError({
          message: "Could not fetch the workflow's base branch. Implementation remains waiting.",
        });
      const resolved = yield* git(project.workspaceRoot, [
        "rev-parse",
        "--verify",
        `refs/remotes/origin/${config.baseBranch}^{commit}`,
      ]);
      if (resolved.code !== 0 || !/^[a-f0-9]{40}$/.test(resolved.stdout.trim()))
        return yield* new WorkflowError({
          message: "The workflow base branch does not resolve to a commit.",
        });
      return { cwd: project.workspaceRoot, commit: resolved.stdout.trim() };
    }),
  );
  const isAncestor = (cwd: string, commit: string, target: string) =>
    git(cwd, ["merge-base", "--is-ancestor", commit, target]).pipe(
      Effect.map((result) => result.code === 0),
    );
  const callerRecord = (threadId: ThreadId) =>
    all().pipe(
      Effect.flatMap((records) => {
        const record = records.find(
          (run) => run.threadId === threadId || run.implementationThreadId === threadId,
        );
        return record
          ? Effect.succeed(record)
          : Effect.fail(new WorkflowError({ message: "This task does not belong to a workflow." }));
      }),
    );
  const finishResult = Effect.fn("WorkflowService.finishResult")(
    (record: Record, config: WorkflowConfiguration): Effect.Effect<Record, WorkflowError> =>
      Effect.gen(function* () {
        const result = record.pendingResult;
        if (result === null) return record;
        if (result.type === "scan") {
          for (const finding of result.findings) {
            const id = record.findingIds.find((entry) => entry.key === finding.key)?.id;
            if (id === undefined)
              return yield* new WorkflowError({
                message: "The scanner result has no persisted finding identity.",
              });
            yield* create({
              id,
              projectId: record.projectId,
              kind: "tickets",
              request: finding.request,
              title: finding.request.slice(0, 100),
            });
          }
          return yield* save({ ...record, phase: "done", pendingResult: null, error: null });
        }
        if (result.type === "implementation")
          return yield* save({
            ...record,
            implementationCommit: result.commit,
            pendingResult: null,
            error: "Waiting for the implementation commit to reach the base branch.",
          });
        const issueId = result.existingIssueId ?? record.issueId!;
        return yield* issueLocks.withLock(
          issueId,
          Effect.gen(function* () {
            yield* validateTicket(config, result.ticket);
            const others = yield* all();
            const existing = others.find(
              (run) => run.id !== record.id && run.issueId === issueId && run.phase !== "rejected",
            );
            if (existing && existing.projectId !== record.projectId)
              return yield* new WorkflowError({
                message:
                  "This issue belongs to another BetterT3 project. Continue its existing workflow.",
              });
            if (existing && existing.phase !== "review")
              return yield* new WorkflowError({
                message:
                  "This issue already has approved or active work. Prepare a distinct follow-up instead.",
              });
            if (result.existingIssueId) {
              const issue = yield* linear.read(issueId);
              if (
                issue.teamId !== config.linearTeamId ||
                ["completed", "canceled"].includes(issue.stateType)
              )
                return yield* new WorkflowError({
                  message: "Only open issues in this workflow's Linear team can be merged.",
                });
              if (
                result.expectedUpdatedAt === undefined ||
                issue.updatedAt !== result.expectedUpdatedAt
              )
                return yield* new WorkflowError({
                  message:
                    "The existing ticket changed. Read it and submit a corrected result with its current revision.",
                });
            }
            for (const id of result.ticket.blockedBy) {
              const dependency = yield* linear.read(id);
              if (dependency.id === issueId)
                return yield* new WorkflowError({ message: "A ticket cannot depend on itself." });
            }
            const ticket = yield* linear.save({
              id: issueId,
              teamId: config.linearTeamId,
              draft: result.ticket,
              create: result.existingIssueId === undefined,
              ...(result.expectedUpdatedAt === undefined
                ? {}
                : { expectedUpdatedAt: result.expectedUpdatedAt }),
            });
            if (existing) {
              yield* save({
                ...ticketRecord(existing, ticket),
                dependencyEvidence: result.ticket.dependencyEvidence,
              });
              return yield* save({
                ...record,
                phase: "done",
                issueId: null,
                pendingResult: null,
                error: null,
              });
            }
            return yield* save({
              ...ticketRecord(record, ticket),
              issueId,
              phase: "review",
              dependencyEvidence: result.ticket.dependencyEvidence,
              pendingResult: null,
              error: null,
            });
          }),
        );
      }),
  );
  const applyDecision = Effect.fn("applyDecision")(
    (record: Record, config: WorkflowConfiguration) =>
      Effect.gen(function* () {
        const connection = yield* linear.connection();
        const team = connection.teams.find((value) => value.id === config.linearTeamId);
        const rejecting = record.phase === "rejecting";
        const stateId = rejecting ? team?.canceledStateId : team?.refinedStateId;
        if (!stateId)
          return yield* new WorkflowError({
            message: rejecting
              ? "This Linear team needs a canceled state before rejecting tickets."
              : "Add a Refined state to this Linear team before approving tickets.",
          });
        const ticket = yield* linear.read(record.issueId!);
        if (ticket.teamId !== config.linearTeamId)
          return yield* new WorkflowError({
            message: "The ticket moved to another Linear team. No decision was applied.",
          });
        if (!rejecting) {
          const routingError = !Tickets.ticketType(ticket.labels)
            ? "Choose exactly one ticket type in chat before approval."
            : yield* validateTicket(
                config,
                {
                  targetProjectId: record.approvedTargetProjectId ?? ticket.project?.id ?? null,
                  labelIds: ticket.labels.map((label) => label.id),
                },
                connection,
              ).pipe(
                Effect.match({
                  onSuccess: () => null,
                  onFailure: (error) => error.message,
                }),
              );
          if (routingError !== null)
            return yield* save({
              ...ticketRecord(record, ticket),
              phase: "review",
              approvalKey: null,
              approvedTargetProjectId: null,
              error: routingError,
            });
        }
        // Recovery accepts the original snapshot or the desired result after a lost response.
        if (
          !rejecting &&
          record.approvalKey !== Tickets.ticketApprovalKey(ticket) &&
          record.originalApprovalKey !== Tickets.ticketApprovalKey(ticket)
        ) {
          return yield* save({
            ...ticketRecord(record, ticket),
            phase: "review",
            approvalKey: null,
            approvedTargetProjectId: null,
            error: "The ticket changed after approval. Review it again.",
          });
        }
        const updated = yield* linear.decide(
          ticket.id,
          stateId,
          rejecting ? undefined : (record.approvedTargetProjectId ?? ticket.project?.id ?? null),
        );
        if (
          !rejecting &&
          (!Tickets.ticketType(updated.labels) ||
            Tickets.ticketApprovalKey(updated) !== record.approvalKey)
        )
          return yield* save({
            ...ticketRecord(record, updated),
            phase: "review",
            approvalKey: null,
            approvedTargetProjectId: null,
            error: "The ticket changed during approval. Review it again.",
          });
        return yield* save({
          ...ticketRecord(record, updated),
          phase: rejecting ? "rejected" : "approved",
          approvalKey: rejecting ? null : record.approvalKey,
          approvedTargetProjectId: null,
          error: null,
        });
      }),
  );
  const advance = Effect.fn("WorkflowService.advance")(
    (record: Record): Effect.Effect<void, WorkflowError> =>
      Effect.gen(function* () {
        const config = yield* requireConfiguration(record.projectId);
        if (record.pendingResult !== null) {
          yield* finishResult(record, config);
          return;
        }
        if (
          record.phase === "preparing" ||
          (record.phase === "implementing" &&
            record.implementationLaunched &&
            !record.implementationCommit)
        ) {
          const threadId =
            record.phase === "preparing" ? record.threadId : record.implementationThreadId;
          const shell = threadId
            ? yield* projections
                .getThreadShell(threadId)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new WorkflowError({ message: "Could not read the workflow task.", cause }),
                  ),
                )
            : null;
          const error =
            shell && shell.latestRunId !== null && shell.activeRunId === null
              ? "The task ended without a workflow result. Continue its chat to finish this stage."
              : null;
          if (record.error !== error) yield* save({ ...record, error });
          return;
        }
        if (record.phase === "queued") {
          const start = (goal: string) => launchTask(record, config, goal);
          if (record.kind === "tickets")
            yield* Tickets.prepare(
              `${record.request}\n\nUse t3_workflow_read first for this workflow's configuration, available target projects and labels. Intake project: ${config.intakeProjectId ?? "none"}.`,
              start,
            );
          else if (record.kind === "performance") yield* Performance.start(start);
          else yield* Refactor.start(start);
          yield* save({ ...record, phase: "preparing", error: null });
          return;
        }
        if (record.phase === "approving" || record.phase === "rejecting") {
          yield* applyDecision(record, config);
          return;
        }
        if (
          record.phase === "approved" ||
          (record.phase === "implementing" && !record.implementationLaunched)
        ) {
          if (record.phase === "approved") {
            const slots = yield* implementationSlots();
            if (slots.used >= slots.limit) {
              if (record.error !== "Waiting for a ticket implementation slot.")
                yield* save({ ...record, error: "Waiting for a ticket implementation slot." });
              return;
            }
          }
          const ticket = yield* linear.read(record.issueId!).pipe(
            Effect.catchTags({
              WorkflowError: (error) =>
                error.notFound === true ? Effect.succeed(null) : Effect.fail(error),
            }),
          );
          if (ticket === null || ticket.archived === true || ticket.trashed === true) {
            yield* save({ ...record, phase: "rejected", error: null });
            return;
          }
          if (ticket.teamId !== config.linearTeamId)
            return yield* new WorkflowError({
              message: "The ticket moved to another Linear team. Implementation remains waiting.",
            });
          if (ticket.stateType === "canceled") {
            yield* save({ ...ticketRecord(record, ticket), phase: "rejected", error: null });
            return;
          }
          if (ticket.stateType === "completed") {
            yield* save({ ...ticketRecord(record, ticket), phase: "done", error: null });
            return;
          }
          if (Tickets.ticketApprovalKey(ticket) !== record.approvalKey) {
            yield* save({
              ...ticketRecord(record, ticket),
              phase: "review",
              approvalKey: null,
              error: "The ticket changed after approval. Review it again.",
            });
            return;
          }
          const connection = yield* linear.connection();
          if (
            ticket.stateId !==
            connection.teams.find((team) => team.id === config.linearTeamId)?.refinedStateId
          )
            return yield* new WorkflowError({
              message:
                "The ticket is no longer in Refined. Review its state in Linear before implementation can start.",
            });
          const unresolved = ticket.blockedBy.filter(
            (dependency) => dependency.stateType !== "completed",
          );
          if (unresolved.length) {
            const error = `Waiting for ${unresolved.map((dependency) => dependency.identifier).join(", ")} to complete.`;
            if (record.error !== error) yield* save({ ...ticketRecord(record, ticket), error });
            return;
          }
          const baseline = yield* base(config);
          const records = yield* all(record.projectId);
          for (const dependency of ticket.blockedBy) {
            const evidence = record.dependencyEvidence.find(
              (value) => value.issueId === dependency.id,
            );
            const managed = records.find(
              (value) => value.issueId === dependency.id && value.phase !== "rejected",
            );
            const commit =
              managed?.implementationCommit ?? (evidence?.kind === "code" ? evidence.commit : null);
            if (managed || evidence?.kind !== "external") {
              if (!commit || !(yield* isAncestor(baseline.cwd, commit, baseline.commit)))
                return yield* new WorkflowError({
                  message: `${dependency.identifier} needs a verified commit on the base branch before implementation can start.`,
                });
            }
          }
          // Project locks do not protect shared capacity. Reserve durably before
          // dispatch so another project or a restart cannot reuse the same slot.
          const next = yield* admission.withPermit(
            Effect.gen(function* () {
              const slots = yield* implementationSlots();
              if (record.phase === "approved" && slots.used >= slots.limit) {
                if (record.error !== "Waiting for a ticket implementation slot.")
                  yield* save({ ...record, error: "Waiting for a ticket implementation slot." });
                return null;
              }
              return yield* save({
                ...ticketRecord(record, ticket),
                phase: "implementing",
                baseCommit: baseline.commit,
                implementationThreadId: record.implementationThreadId ?? ThreadId.make(yield* uuid),
                error: null,
              });
            }),
          );
          if (next === null) return;
          yield* Tickets.implement(ticket, (goal) => launchTask(next, config, goal, true));
          yield* save({ ...next, implementationLaunched: true });
          return;
        }
        if (record.phase === "implementing" && record.implementationCommit) {
          const baseline = yield* base(config);
          if (!(yield* isAncestor(baseline.cwd, record.implementationCommit, baseline.commit)))
            return;
          const connection = yield* linear.connection();
          const stateId = connection.teams.find(
            (team) => team.id === config.linearTeamId,
          )?.completedStateId;
          if (!stateId)
            return yield* new WorkflowError({
              message: "The implementation landed, but the Linear team has no completed state.",
            });
          const current = yield* linear.read(record.issueId!);
          if (
            current.teamId !== config.linearTeamId ||
            current.stateType === "canceled" ||
            Tickets.ticketApprovalKey(current) !== record.approvalKey
          )
            return yield* new WorkflowError({
              message:
                "The implemented ticket changed in Linear. Review it there before closing it.",
            });
          const ticket = yield* linear.decide(record.issueId!, stateId);
          yield* save({ ...ticketRecord(record, ticket), phase: "done", error: null });
        }
      }),
  );
  const resumeRecord = Effect.fn("resumeRecord")((id: string) =>
    Effect.gen(function* () {
      const initial = yield* load(id);
      yield* locks.withLock(
        initial.projectId,
        Effect.gen(function* () {
          const record = yield* load(id);
          yield* advance(record).pipe(
            Effect.catch((error) =>
              load(id).pipe(
                Effect.flatMap((current) =>
                  current.error === error.message
                    ? Effect.void
                    : save({ ...current, error: error.message }).pipe(Effect.asVoid),
                ),
              ),
            ),
          );
        }),
      );
    }),
  );
  const resume = Effect.fn("resume")(() =>
    Effect.gen(function* () {
      if (!(yield* linear.connected)) return;
      const current = yield* DateTime.now;
      const epoch = DateTime.toEpochMillis(current);
      const configurations = yield* sql<{
        configuration_json: string;
        performance_enabled_at: number | null;
        refactor_enabled_at: number | null;
      }>`SELECT * FROM workflow_configurations`.pipe(Effect.mapError(storageError));
      for (const row of configurations) {
        const config = yield* decodeConfiguration(row.configuration_json).pipe(
          Effect.mapError(storageError),
        );
        for (const trigger of scannerTriggers) {
          const enabled =
            trigger.workflow === "performance"
              ? row.performance_enabled_at
              : row.refactor_enabled_at;
          if (enabled === null) continue;
          const date = dueScannerDate(epoch, enabled);
          if (date === null) continue;
          yield* locks.withLock(
            config.projectId,
            create({
              id: `${trigger.workflow}:${config.projectId}:${date}`,
              projectId: config.projectId,
              kind: trigger.workflow,
              request: `Daily ${trigger.workflow} scan for ${date}`,
              title: `${trigger.workflow} scan · ${date}`,
            }),
          );
        }
      }
      const records = yield* all();
      for (const record of records.filter(
        (value) =>
          ["queued", "preparing", "approving", "rejecting", "approved", "implementing"].includes(
            value.phase,
          ) || value.pendingResult !== null,
      ))
        yield* resumeRecord(record.id);
      // Chat activity can change without a workflow transition.
      yield* changed;
    }),
  );
  yield* scheduler.register(
    "workflows",
    Effect.gen(function* () {
      const epoch = DateTime.toEpochMillis(yield* DateTime.now);
      if (epoch - (yield* Ref.get(lastTick)) < 30_000) return;
      yield* Ref.set(lastTick, epoch);
      yield* resume();
    }),
  );
  return WorkflowService.of({
    list,
    resume,
    refresh: Effect.fn("WorkflowService.refresh")(() =>
      syncReviewWithLinear({ force: true }).pipe(Effect.tap(() => changed)),
    ),
    connection: Effect.fn("WorkflowService.connection")(() => linear.connection({ cached: true })),
    connect: Effect.fn("WorkflowService.connect")((key) =>
      linear.connect(key).pipe(
        Effect.tap(() => Ref.set(syncedOnStartup, false)),
        Effect.tap(() => Ref.set(lastSyncFailureAt, 0)),
        Effect.tap(() => changed),
      ),
    ),
    disconnect: linear.disconnect.pipe(
      Effect.andThen(Ref.set(syncedOnStartup, false)),
      Effect.andThen(Ref.set(lastSyncFailureAt, 0)),
      Effect.andThen(changed),
    ),
    subscribe: (projectId, includeDelayed, includeAllProjects) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* PubSub.subscribe(changes);
          const settingsChanges = yield* settings.subscribeChanges;
          return Stream.concat(
            Stream.fromEffect(list(projectId, includeDelayed, includeAllProjects)),
            Stream.merge(
              Stream.fromSubscription(queue),
              settingsChanges.pipe(Stream.map(() => undefined)),
            ).pipe(Stream.mapEffect(() => list(projectId, includeDelayed, includeAllProjects))),
          );
        }),
      ),
    configure: Effect.fn("WorkflowService.configure")((input) =>
      locks.withLock(
        input.projectId,
        Effect.gen(function* () {
          yield* requireProject(input.projectId);
          const previous = yield* configuration(input.projectId);
          if (
            previous &&
            previous.linearTeamId !== input.linearTeamId &&
            (yield* all(input.projectId)).some((run) => !["done", "rejected"].includes(run.phase))
          )
            return yield* new WorkflowError({
              message: "Finish the active workflows before changing their Linear team.",
            });
          if (!/^[\w][\w/.-]*$/.test(input.baseBranch) || input.baseBranch.includes(".."))
            return yield* new WorkflowError({ message: "Choose a valid base branch." });
          const connection = yield* linear.connection();
          if (!connection.teams.some((team) => team.id === input.linearTeamId))
            return yield* new WorkflowError({
              message: "Choose a Linear team available to this connection.",
            });
          yield* validateTarget(input, input.intakeProjectId, connection);
          const epoch = DateTime.toEpochMillis(yield* DateTime.now);
          const encoded = yield* encodeConfiguration(input).pipe(Effect.mapError(storageError));
          yield* sql`INSERT INTO workflow_configurations(project_id,configuration_json,performance_enabled_at,refactor_enabled_at) VALUES(${input.projectId},${encoded},${input.performanceEnabled ? epoch : null},${input.refactorEnabled ? epoch : null}) ON CONFLICT(project_id) DO UPDATE SET configuration_json=excluded.configuration_json,performance_enabled_at=CASE WHEN excluded.performance_enabled_at IS NULL THEN NULL ELSE COALESCE(workflow_configurations.performance_enabled_at,excluded.performance_enabled_at) END,refactor_enabled_at=CASE WHEN excluded.refactor_enabled_at IS NULL THEN NULL ELSE COALESCE(workflow_configurations.refactor_enabled_at,excluded.refactor_enabled_at) END`.pipe(
            Effect.mapError(storageError),
          );
          yield* changed;
          return yield* list(input.projectId);
        }),
      ),
    ),
    intake: Effect.fn("WorkflowService.intake")((input) =>
      locks.withLock(
        input.projectId,
        Effect.gen(function* () {
          yield* requireProject(input.projectId);
          yield* requireConfiguration(input.projectId);
          if (!(yield* linear.connected))
            return yield* new WorkflowError({ message: "Connect Linear before adding a ticket." });
          return summary(
            yield* create({
              id: input.requestId,
              projectId: input.projectId,
              kind: "tickets",
              request: input.text,
              title: input.text.slice(0, 100),
            }),
          );
        }),
      ),
    ),
    read,
    decide: Effect.fn("WorkflowService.decide")((input) =>
      Effect.gen(function* () {
        const initial = yield* load(input.runId);
        return yield* locks.withLock(
          initial.projectId,
          Effect.gen(function* () {
            const record = yield* load(input.runId);
            if (
              (input.decision !== "delay" &&
                record.phase === (input.decision === "approve" ? "approved" : "rejected")) ||
              (input.decision === "approve" && ["implementing", "done"].includes(record.phase))
            )
              return summary(record);
            if (record.phase !== "review")
              return yield* new WorkflowError({
                message: "This ticket is no longer awaiting refinement.",
              });
            const ticket = yield* linear.read(record.issueId!);
            if (ticket.updatedAt !== input.expectedUpdatedAt)
              return yield* new WorkflowError({
                message: "The ticket changed. Refresh it before deciding.",
              });
            if (input.decision === "delay") {
              const delayedAt = yield* now;
              return summary(
                yield* save({
                  ...ticketRecord(record, ticket),
                  delayedAt,
                  delayedUntil: Tickets.workflowDelayUntil(delayedAt, input.delayDuration),
                  error: null,
                }),
              );
            }
            const config = yield* requireConfiguration(record.projectId);
            if (
              input.decision === "approve" &&
              (input.targetProjectId === null || input.targetProjectId === config.intakeProjectId)
            )
              return yield* new WorkflowError({
                message: "Choose a delivery project other than the intake project before approval.",
              });
            const unresolvedQuestions =
              input.decision === "approve" ? yield* questions(record, ticket) : [];
            if (unresolvedQuestions.length)
              return yield* new WorkflowError({ message: unresolvedQuestions.join(" ") });
            if (ticket.teamId !== config.linearTeamId)
              return yield* new WorkflowError({
                message: "The ticket moved to another Linear team.",
              });
            const connection = yield* linear.connection();
            if (input.decision === "approve")
              yield* validateTarget(config, input.targetProjectId, connection);
            const target =
              input.targetProjectId === null
                ? null
                : connection.projects.find((project) => project.id === input.targetProjectId)!;
            const nextTicket = {
              ...ticket,
              project: input.decision === "approve" ? target : ticket.project,
            };
            const next = yield* save({
              ...ticketRecord(record, nextTicket),
              phase: input.decision === "approve" ? "approving" : "rejecting",
              approvalKey: Tickets.ticketApprovalKey(nextTicket),
              originalApprovalKey: Tickets.ticketApprovalKey(ticket),
              approvedTargetProjectId: input.decision === "approve" ? input.targetProjectId : null,
              error: null,
            });
            return summary(yield* applyDecision(next, config));
          }),
        );
      }),
    ),
    agentRead: Effect.fn("WorkflowService.agentRead")((threadId) =>
      Effect.gen(function* () {
        const record = yield* callerRecord(threadId);
        return {
          detail: yield* read(record.id),
          configuration: yield* requireConfiguration(record.projectId),
          connection: yield* linear.connection({ cached: true }),
        };
      }),
    ),
    agentRefresh: Effect.fn("WorkflowService.agentRefresh")((threadId) =>
      Effect.gen(function* () {
        const initial = yield* callerRecord(threadId);
        return yield* locks.withLock(
          initial.projectId,
          Effect.gen(function* () {
            const record = yield* load(initial.id);
            if (record.phase === "approving" || record.phase === "rejecting")
              return yield* new WorkflowError({
                message: "Finish the pending ticket decision before refreshing.",
              });
            const detail = yield* readDetail(record, { reconcile: false, locked: true });
            if (detail.ticket === null) {
              if (record.phase === "review" && hasLinearIssue(record)) {
                const updated = yield* save({ ...record, phase: "rejected", error: null });
                return { ...detail, run: summary(updated) };
              }
              return detail;
            }
            const config = yield* requireConfiguration(record.projectId);
            if (detail.ticket.teamId !== config.linearTeamId)
              return yield* new WorkflowError({
                message: "The ticket moved to another Linear team.",
              });
            const connection = yield* linear
              .connection({ cached: true })
              .pipe(Effect.catchTags({ WorkflowError: () => Effect.succeed(null) }));
            const reconciled =
              reconcileReviewRecord(
                record,
                ticketToLinearState(detail.ticket),
                config,
                connection,
              ) ?? ticketRecord(record, detail.ticket);
            const updated = yield* save(reconciled);
            return { ...detail, run: summary(updated) };
          }),
        );
      }),
    ),
    agentSearch: Effect.fn("WorkflowService.agentSearch")((threadId, query) =>
      callerRecord(threadId).pipe(
        Effect.flatMap((record) => requireConfiguration(record.projectId)),
        Effect.flatMap((config) => linear.search(config.linearTeamId, query)),
      ),
    ),
    agentReadTicket: Effect.fn("WorkflowService.agentReadTicket")((threadId, issueId) =>
      Effect.gen(function* () {
        const record = yield* callerRecord(threadId);
        const config = yield* requireConfiguration(record.projectId);
        const ticket = yield* linear.read(issueId);
        if (ticket.teamId !== config.linearTeamId)
          return yield* new WorkflowError({
            message: "This issue belongs to another Linear team.",
          });
        return ticket;
      }),
    ),
    agentUpdate: Effect.fn("WorkflowService.agentUpdate")((threadId, input) =>
      Effect.gen(function* () {
        const draft = input.ticket;
        const initial = yield* callerRecord(threadId);
        return yield* locks.withLock(
          initial.projectId,
          Effect.gen(function* () {
            const record = yield* load(initial.id);
            if (record.phase !== "review" || record.threadId !== threadId)
              return yield* new WorkflowError({
                message: "Only the active refinement chat can edit this ticket.",
              });
            const config = yield* requireConfiguration(record.projectId);
            const current = yield* linear.read(record.issueId!);
            if (current.teamId !== config.linearTeamId)
              return yield* new WorkflowError({
                message: "The ticket moved to another Linear team.",
              });
            if (current.updatedAt !== input.expectedUpdatedAt)
              return yield* new WorkflowError({
                message: "The ticket changed. Read it again before updating.",
              });
            yield* validateTicket(config, draft);
            const ticket = yield* linear.save({
              id: record.issueId!,
              teamId: config.linearTeamId,
              draft,
              create: false,
              expectedUpdatedAt: input.expectedUpdatedAt,
            });
            const updated = yield* save({
              ...ticketRecord(record, ticket),
              dependencyEvidence: draft.dependencyEvidence,
              error: null,
            });
            return yield* readDetail(updated, { reconcile: false, locked: true });
          }),
        );
      }),
    ),
    submitResult: Effect.fn("WorkflowService.submitResult")((threadId, result) =>
      Effect.gen(function* () {
        const initial = yield* callerRecord(threadId);
        return yield* locks.withLock(
          initial.projectId,
          Effect.gen(function* () {
            let record = yield* load(initial.id);
            if (result.type === "implementation") {
              if (record.phase !== "implementing" || record.implementationThreadId !== threadId)
                return yield* new WorkflowError({
                  message: "This task is not implementing the ticket.",
                });
              const project = yield* requireProject(record.projectId);
              if (
                record.baseCommit === null ||
                result.commit === record.baseCommit ||
                (yield* isAncestor(project.workspaceRoot, result.commit, record.baseCommit))
              )
                return yield* new WorkflowError({
                  message:
                    "Report a new implementation commit that was not already on the launch base.",
                });
            } else if (
              record.phase !== "preparing" ||
              record.threadId !== threadId ||
              (result.type === "scan") !== (record.kind !== "tickets")
            )
              return yield* new WorkflowError({
                message: "This result does not match the workflow's active stage.",
              });
            if (
              record.pendingResult !== null &&
              !(
                result.type === "prepared" &&
                record.pendingResult.type === "prepared" &&
                (result.existingIssueId ?? record.issueId) ===
                  (record.pendingResult.existingIssueId ?? record.issueId)
              )
            )
              return yield* new WorkflowError({
                message:
                  "A result is already pending. It will resume automatically. A corrected prepared result must keep the same issue identity.",
              });
            const findingIds =
              result.type === "scan"
                ? yield* Effect.forEach(result.findings, (finding) =>
                    uuid.pipe(Effect.map((id) => ({ key: finding.key, id }))),
                  )
                : [];
            if (
              result.type === "scan" &&
              new Set(result.findings.map((finding) => finding.key)).size !== result.findings.length
            )
              return yield* new WorkflowError({ message: "Scanner finding keys must be unique." });
            record = yield* save({ ...record, pendingResult: result, findingIds, error: null });
            const config = yield* requireConfiguration(record.projectId);
            return summary(yield* finishResult(record, config));
          }),
        );
      }),
    ),
  });
});

export const layer = Layer.effect(WorkflowService, make);
