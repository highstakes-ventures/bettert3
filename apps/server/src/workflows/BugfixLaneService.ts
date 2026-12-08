import {
  BugfixLaneConfiguration,
  BugfixLaneError,
  BugfixLaneRun,
  CommandId,
  MessageId,
  ThreadId,
  type BugfixLaneAgentResult,
  type BugfixLaneRunActionInput,
  type BugfixLaneState,
  type OrchestrationV2ThreadShell,
  type ProjectId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Lane from "@t3tools/workflows/bugfix";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as LinearClient from "./LinearClient.ts";

const Record = Schema.Struct({
  ...BugfixLaneRun.fields,
  /** A fix request the builder has not received yet; resent until its receipt exists. */
  builderMessage: Schema.NullOr(Schema.Struct({ commandId: Schema.String, text: Schema.String })),
});
type Record = typeof Record.Type;
const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(Record));
const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(Record));
const decodeConfiguration = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BugfixLaneConfiguration),
);
const encodeConfiguration = Schema.encodeEffect(Schema.fromJsonString(BugfixLaneConfiguration));

const summary = ({ builderMessage: _, ...run }: Record): BugfixLaneRun => run;

/** Idle means the agent finished its turn and left nothing running. */
function threadIdle(shell: OrchestrationV2ThreadShell | null) {
  return (
    shell !== null &&
    shell.latestRunId !== null &&
    shell.activeRunId === null &&
    shell.status !== "queued" &&
    shell.pendingRuntimeRequest === null &&
    !shell.pendingBackgroundTasks?.some(
      (task) => task.kind !== "command" && task.kind !== "monitor",
    )
  );
}

export class BugfixLaneService extends Context.Service<
  BugfixLaneService,
  {
    readonly read: (projectId: ProjectId) => Effect.Effect<BugfixLaneState, BugfixLaneError>;
    readonly configure: (
      configuration: BugfixLaneConfiguration,
    ) => Effect.Effect<BugfixLaneState, BugfixLaneError>;
    readonly runAction: (
      input: BugfixLaneRunActionInput,
    ) => Effect.Effect<BugfixLaneRun, BugfixLaneError>;
    readonly submitResult: (
      threadId: ThreadId,
      result: BugfixLaneAgentResult,
    ) => Effect.Effect<BugfixLaneRun, BugfixLaneError>;
    readonly tick: () => Effect.Effect<void, BugfixLaneError>;
  }
>()("t3/workflows/BugfixLaneService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const crypto = yield* SecureRandom.SecureRandom;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const linear = yield* LinearClient.LinearClient;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const scheduler = yield* Scheduler.Scheduler;
  const locks = yield* KeyedLock.make<ProjectId>();
  const lastTick = yield* Ref.make(0);
  const fail = (message: string) => (cause: unknown) => new BugfixLaneError({ message, cause });
  const storageError = fail("Could not persist the bugfix lane.");
  const uuid = crypto.uuidV4().pipe(Effect.mapError(fail("Could not allocate an identity.")));
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const all = Effect.fn("BugfixLaneService.all")(function* (projectId?: ProjectId) {
    const rows = yield* (
      projectId === undefined
        ? sql<{ run_json: string }>`SELECT run_json FROM bugfix_lane_runs`
        : sql<{
            run_json: string;
          }>`SELECT run_json FROM bugfix_lane_runs WHERE project_id = ${projectId}`
    ).pipe(Effect.mapError(storageError));
    return yield* Effect.forEach(rows, (row) =>
      decodeRecord(row.run_json).pipe(Effect.mapError(storageError)),
    );
  });
  const load = Effect.fn("BugfixLaneService.load")(function* (id: string) {
    const rows = yield* sql<{
      run_json: string;
    }>`SELECT run_json FROM bugfix_lane_runs WHERE id = ${id}`.pipe(Effect.mapError(storageError));
    if (!rows[0]) return yield* new BugfixLaneError({ message: "This bugfix run was not found." });
    return yield* decodeRecord(rows[0].run_json).pipe(Effect.mapError(storageError));
  });
  const save = Effect.fn("BugfixLaneService.save")(function* (record: Record) {
    const value = { ...record, updatedAt: yield* now };
    const json = yield* encodeRecord(value).pipe(Effect.mapError(storageError));
    yield* sql`INSERT INTO bugfix_lane_runs(id, project_id, phase, builder_thread_id, run_json)
      VALUES(${value.id}, ${value.projectId}, ${value.phase}, ${value.builderThreadId}, ${json})
      ON CONFLICT(id) DO UPDATE SET phase = excluded.phase,
        builder_thread_id = excluded.builder_thread_id, run_json = excluded.run_json`.pipe(
      Effect.mapError(storageError),
    );
    return value;
  });
  const configurations = Effect.fn("BugfixLaneService.configurations")(function* () {
    const rows = yield* sql<{
      configuration_json: string;
    }>`SELECT configuration_json FROM bugfix_lane_configurations`.pipe(
      Effect.mapError(storageError),
    );
    return yield* Effect.forEach(rows, (row) =>
      decodeConfiguration(row.configuration_json).pipe(Effect.mapError(storageError)),
    );
  });
  const configuration = (projectId: ProjectId) =>
    configurations().pipe(
      Effect.map((values) => values.find((value) => value.projectId === projectId) ?? null),
    );
  const read = Effect.fn("BugfixLaneService.read")(function* (projectId: ProjectId) {
    const runs = (yield* all(projectId)).map(summary);
    return {
      configuration: yield* configuration(projectId),
      runs: runs.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)),
    } satisfies BugfixLaneState;
  });

  // Linear notes are progress reports; a failed one must not stall the run.
  const comment = (record: Record, body: string | null) =>
    body === null
      ? Effect.void
      : linear
          .comment(record.issueId, body)
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Bugfix lane could not comment on Linear", error.message),
            ),
          );
  const shell = (threadId: ThreadId) =>
    projections
      .getThreadShell(threadId)
      .pipe(Effect.mapError(fail("Could not read a bugfix lane chat.")));
  const models = (record: Record, config: BugfixLaneConfiguration) =>
    config[record.area ?? "frontend"];

  const launch = (
    record: Record,
    config: BugfixLaneConfiguration,
    input: { threadId: ThreadId; key: string; title: string; text: string; reviewer: boolean },
  ) =>
    launcher
      .launch({
        commandId: CommandId.make(`bugfix:${record.id}:${input.key}`),
        threadId: input.threadId,
        projectId: record.projectId,
        automationOrigin: "t3",
        title: input.title,
        modelSelection: input.reviewer
          ? models(record, config).reviewer
          : models(record, config).builder,
        runtimeMode: config.runtimeMode,
        interactionMode: "default",
        workspaceStrategy: {
          type: "worktree",
          baseRef: config.targetBranch,
          startFromOrigin: true,
        },
        initialMessage: {
          messageId: MessageId.make(`bugfix:${record.id}:${input.key}`),
          text: input.text,
          attachments: [],
        },
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.mapError(fail("Could not launch a bugfix lane chat.")));

  const launchBuilder = Effect.fn("BugfixLaneService.launchBuilder")(function* (
    record: Record,
    config: BugfixLaneConfiguration,
  ) {
    const issue = yield* linear
      .read(record.issueId)
      .pipe(Effect.mapError(fail("Could not read the Linear issue.")));
    yield* launch(record, config, {
      threadId: record.builderThreadId!,
      key: "builder",
      title: `Fix ${record.issueIdentifier}: ${record.title}`,
      text: Lane.builderGoal(issue, config),
      reviewer: false,
    });
  });
  const launchReviewer = (record: Record, config: BugfixLaneConfiguration) =>
    launch(record, config, {
      threadId: record.reviewerThreadIds.at(-1)!,
      key: `review:${record.reviewerThreadIds.length}`,
      title: `Review ${record.issueIdentifier} #${record.pullRequest!.number}`,
      text: Lane.reviewerGoal(
        { identifier: record.issueIdentifier, title: record.title, url: record.issueUrl },
        config,
        { number: record.pullRequest!.number, headSha: record.headSha! },
      ),
      reviewer: true,
    });
  const sendBuilder = Effect.fn("BugfixLaneService.sendBuilder")(function* (record: Record) {
    const message = record.builderMessage;
    if (message === null || record.builderThreadId === null) return;
    const commandId = CommandId.make(message.commandId);
    if (yield* threads.hasReceipt(commandId)) return;
    yield* threads
      .sendToThread({
        projectId: record.projectId,
        commandId,
        threadId: record.builderThreadId,
        messageId: MessageId.make(message.commandId),
        text: message.text,
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.mapError(fail("Could not send the fix request to the builder.")));
  });

  /** Persists a lane step before its side effect; each effect is idempotent on retry. */
  const perform = Effect.fn("BugfixLaneService.perform")(function* (
    current: Record,
    step: Extract<Lane.LaneStep, { ok: true }>,
    config: BugfixLaneConfiguration,
  ) {
    const effect = step.effect;
    let next: Record = { ...current, ...step.run };
    if (effect?.type === "launch_reviewer")
      next = {
        ...next,
        reviewerThreadIds: [...next.reviewerThreadIds, ThreadId.make(yield* uuid)],
      };
    if (effect?.type === "send_builder")
      next = {
        ...next,
        builderMessage: { commandId: `bugfix:${next.id}:fix:${next.round}`, text: effect.text },
      };
    if (effect?.type === "merge") {
      // GitHub pins the merge to this commit and refuses it if the head moved.
      yield* pullRequests
        .runAction({
          projectId: next.projectId,
          repository: config.repository,
          number: next.pullRequest!.number,
          action: "merge",
          mergeMethod: "squash",
          expectedHeadSha: effect.headSha,
        })
        .pipe(Effect.mapError(fail("The pull request could not be merged yet.")));
      return next;
    }
    next = yield* save(next);
    yield* comment(next, step.comment);
    if (effect?.type === "launch_reviewer") yield* launchReviewer(next, config);
    if (effect?.type === "send_builder") yield* sendBuilder(next);
    if (effect?.type === "hand_to_user" && next.builderThreadId !== null)
      yield* orchestrator
        .dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make(`bugfix:${next.id}:needs-user:${yield* uuid}`),
          threadId: next.builderThreadId,
          reason: "user",
        })
        .pipe(Effect.mapError(fail("Could not move the builder chat to the sidebar.")));
    return next;
  });

  const handToUser = (record: Record, config: BugfixLaneConfiguration, reason: string) =>
    perform(
      record,
      {
        ok: true,
        run: { ...record, phase: "needs_user", reason, error: null },
        effect: { type: "hand_to_user" },
        comment: `Bugfix lane needs a person: ${reason}`,
      },
      config,
    );

  const advance = Effect.fn("BugfixLaneService.advance")(function* (
    record: Record,
    config: BugfixLaneConfiguration,
  ) {
    switch (record.phase) {
      case "queued": {
        if (!config.enabled) return;
        const active = (yield* all(record.projectId)).filter(
          (run) => run.phase !== "queued" && Lane.ACTIVE_PHASES.includes(run.phase),
        );
        if (active.length >= config.maxActiveRuns) return;
        const next = yield* save({
          ...record,
          phase: "building",
          builderThreadId: record.builderThreadId ?? ThreadId.make(yield* uuid),
          error: null,
        });
        yield* launchBuilder(next, config);
        yield* comment(next, "Bugfix lane started a builder. It writes a failing test first.");
        return;
      }
      case "building":
      case "fixing": {
        const builder = yield* shell(record.builderThreadId!);
        if (builder === null) return yield* launchBuilder(record, config);
        if (record.phase === "fixing" && record.builderMessage !== null) {
          const delivered = yield* threads.hasReceipt(
            CommandId.make(record.builderMessage.commandId),
          );
          if (!delivered) return yield* sendBuilder(record);
        }
        if (threadIdle(builder))
          yield* handToUser(record, config, "The builder stopped without reporting a result.");
        return;
      }
      case "reviewing": {
        const reviewer = yield* shell(record.reviewerThreadIds.at(-1)!);
        if (reviewer === null) return yield* launchReviewer(record, config);
        if (threadIdle(reviewer))
          yield* handToUser(record, config, "The reviewer stopped without reporting a verdict.");
        return;
      }
      case "merging": {
        const ref = {
          projectId: record.projectId,
          repository: config.repository,
          number: record.pullRequest!.number,
          allowStale: false,
        };
        const pr = yield* pullRequests
          .summary(ref, { bypassCache: true })
          .pipe(Effect.mapError(fail("Could not read the pull request.")));
        const checks = yield* pullRequests
          .checks(ref)
          .pipe(Effect.mapError(fail("Could not read the pull request checks.")));
        const step = Lane.mergeStep(record, {
          state: pr.state,
          headSha: pr.headSha,
          checks: checks?.checks ?? [],
        });
        if (step?.ok) yield* perform(record, step, config);
        return;
      }
    }
  });

  const pickup = Effect.fn("BugfixLaneService.pickup")(function* (config: BugfixLaneConfiguration) {
    const issues = yield* linear
      .labelled(config.label)
      .pipe(Effect.mapError(fail("Could not list labelled Linear issues.")));
    const runs = new Map((yield* all()).map((run) => [run.id, run]));
    for (const issue of issues) {
      const id = `bugfix:${issue.id}`;
      const existing = runs.get(id);
      const area = Lane.laneArea(issue.labels.nodes.map((label) => label.name));
      if (existing !== undefined) {
        if (existing.projectId === config.projectId && existing.phase === "waiting_label" && area)
          yield* save({ ...existing, area, phase: "queued", reason: null });
        continue;
      }
      const timestamp = yield* now;
      const record = yield* save({
        id,
        projectId: config.projectId,
        issueId: issue.id,
        issueIdentifier: issue.identifier,
        issueUrl: issue.url,
        title: issue.title,
        area,
        phase: area ? "queued" : "waiting_label",
        round: 0,
        builderThreadId: null,
        reviewerThreadIds: [],
        pullRequest: null,
        headSha: null,
        reviews: [],
        reason: area ? null : "Add exactly one of the labels frontend or backend.",
        error: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        builderMessage: null,
      });
      if (!area)
        yield* comment(
          record,
          "Bugfix lane needs exactly one area label, frontend or backend, before it can start.",
        );
    }
  });

  const runLocked = Effect.fn("BugfixLaneService.runLocked")(function* (id: string) {
    const initial = yield* load(id);
    yield* locks.withLock(
      initial.projectId,
      Effect.gen(function* () {
        const record = yield* load(id);
        const config = yield* configuration(record.projectId);
        if (config === null || !Lane.ACTIVE_PHASES.includes(record.phase)) return;
        yield* advance(record, config).pipe(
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
  });

  const tick = Effect.fn("BugfixLaneService.tick")(function* () {
    if (!(yield* linear.connected.pipe(Effect.mapError(fail("Could not read Linear."))))) return;
    for (const config of yield* configurations()) {
      if (!config.enabled) continue;
      yield* locks
        .withLock(config.projectId, pickup(config))
        .pipe(
          Effect.catch((error) => Effect.logWarning("Bugfix lane pickup failed", error.message)),
        );
    }
    for (const run of yield* all()) {
      if (Lane.ACTIVE_PHASES.includes(run.phase)) yield* runLocked(run.id);
    }
  });

  yield* scheduler.register(
    "bugfix-lane",
    Effect.gen(function* () {
      const epoch = DateTime.toEpochMillis(yield* DateTime.now);
      if (epoch - (yield* Ref.get(lastTick)) < 60_000) return;
      yield* Ref.set(lastTick, epoch);
      yield* tick();
    }),
  );

  const caller = Effect.fn("BugfixLaneService.caller")(function* (threadId: ThreadId) {
    for (const run of yield* all()) {
      if (run.builderThreadId === threadId) return { run, role: "builder" as const };
      if (run.reviewerThreadIds.at(-1) === threadId) return { run, role: "reviewer" as const };
    }
    return yield* new BugfixLaneError({
      message: "This chat is not the active builder or reviewer of a bugfix lane run.",
    });
  });

  return BugfixLaneService.of({
    read,
    tick,
    configure: Effect.fn("BugfixLaneService.configure")((input) =>
      locks.withLock(
        input.projectId,
        Effect.gen(function* () {
          if (input.targetBranch.includes(".."))
            return yield* new BugfixLaneError({ message: "Choose a valid target branch." });
          const json = yield* encodeConfiguration(input).pipe(Effect.mapError(storageError));
          yield* sql`INSERT INTO bugfix_lane_configurations(project_id, configuration_json)
            VALUES(${input.projectId}, ${json})
            ON CONFLICT(project_id) DO UPDATE SET configuration_json = excluded.configuration_json`.pipe(
            Effect.mapError(storageError),
          );
          return yield* read(input.projectId);
        }),
      ),
    ),
    runAction: Effect.fn("BugfixLaneService.runAction")((input) =>
      Effect.gen(function* () {
        const initial = yield* load(input.runId);
        return yield* locks.withLock(
          initial.projectId,
          Effect.gen(function* () {
            const record = yield* load(input.runId);
            if (input.action === "stop") {
              if (!Lane.ACTIVE_PHASES.includes(record.phase) && record.phase !== "waiting_label")
                return summary(record);
              const next = yield* save({
                ...record,
                phase: "stopped",
                reason: "Stopped by a person. Its chats keep running until you stop them.",
                builderMessage: null,
                error: null,
              });
              yield* comment(next, "Bugfix lane stopped by a person.");
              return summary(next);
            }
            if (!["needs_user", "stopped"].includes(record.phase))
              return yield* new BugfixLaneError({
                message: "Only a stopped run or one that needs a person can be retried.",
              });
            // A retry starts over with a fresh builder; earlier chats and PRs stay for reference.
            const next = yield* save({
              ...record,
              phase: record.area === null ? "waiting_label" : "queued",
              round: 0,
              builderThreadId: null,
              reviewerThreadIds: [],
              pullRequest: null,
              headSha: null,
              reviews: [],
              reason: null,
              error: null,
              builderMessage: null,
            });
            yield* comment(next, "Bugfix lane will retry this bug with a fresh builder.");
            return summary(next);
          }),
        );
      }),
    ),
    submitResult: Effect.fn("BugfixLaneService.submitResult")((threadId, result) =>
      Effect.gen(function* () {
        const found = yield* caller(threadId);
        return yield* locks.withLock(
          found.run.projectId,
          Effect.gen(function* () {
            const record = yield* load(found.run.id);
            const config = yield* configuration(record.projectId);
            if (config === null)
              return yield* new BugfixLaneError({ message: "The bugfix lane is not configured." });
            let url: string | undefined;
            if (result.type === "pull_request") {
              const pr = yield* pullRequests
                .summary(
                  {
                    projectId: record.projectId,
                    repository: config.repository,
                    number: result.number,
                    allowStale: false,
                  },
                  { bypassCache: true },
                )
                .pipe(Effect.mapError(fail(`Could not read pull request #${result.number}.`)));
              if (pr.state !== "open" || pr.baseBranch !== config.targetBranch)
                return yield* new BugfixLaneError({
                  message: `Open the pull request against ${config.targetBranch} in ${config.repository}.`,
                });
              if (pr.headSha !== result.headSha)
                return yield* new BugfixLaneError({
                  message: `The pull request head is ${pr.headSha ?? "unknown"}. Push first, then report that head.`,
                });
              url = pr.url;
            }
            const step = Lane.applyResult(summary(record), result, found.role, url);
            if (!step.ok) return yield* new BugfixLaneError({ message: step.message });
            return summary(yield* perform(record, step, config));
          }),
        );
      }),
    ),
  });
});

export const layer = Layer.effect(BugfixLaneService, make);
