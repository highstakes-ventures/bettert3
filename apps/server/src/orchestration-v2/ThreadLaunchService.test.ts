import { assert, it, vi } from "@effect/vitest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { CloudChatError } from "@t3tools/contracts/cloudChats";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { OrchestrationV2ThreadProjectionJson } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as MationExecution from "../mation/AutomationExecutionService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as CloudChats from "../provider/CodexCloudChats.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Usage from "../usage/UsageService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  approveLayoutCommands,
  layerTaskFoldersWithGit,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapterSupport.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CloudThreads from "./CloudThreadService.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Events from "./EventStore.ts";
import * as ExecutionRequests from "./ExecutionRequestService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

const projectId = ProjectId.make("project:launch-test");
const encodeThreadProjection = Schema.encodeEffect(OrchestrationV2ThreadProjectionJson);
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;
const claudeModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-5",
} as const;

const layerEmptyUsageService = Layer.succeed(
  Usage.UsageService,
  Usage.UsageService.of({
    readSummary: (input) =>
      Effect.succeed({
        contractVersion: 1,
        readAt: "1970-01-01T00:00:00.000Z",
        timeZone: input.timeZone,
        sinceDay: input.sinceDay,
        untilDay: input.untilDay,
        buckets: [],
        sources: [],
        pricing: {
          status: "unavailable",
          source: "none",
          fetchedAt: null,
          knownModels: 0,
        },
        scanDurationMs: 0,
      }),
    refreshRates: Effect.succeed({
      status: "unavailable",
      source: "none",
      fetchedAt: null,
      knownModels: 0,
    }),
    readRates: Effect.succeed(null),
    readRunCost: () => Effect.succeed({ usd: null, coverage: "unavailable" }),
  }),
);

const codexAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
};
const adapter = codexAdapter;
const claudeAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
};

interface LaunchFixtureOptions {
  readonly workspaceRoot: string;
  readonly adapters?: ReadonlyArray<ProviderAdapter.ProviderAdapter["Service"]>;
  readonly git?: Partial<GitWorkflow.GitWorkflowService["Service"]>;
  readonly managedFolders?: Partial<ManagedProjectFolders.ManagedProjectFolders["Service"]>;
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  readonly taskFolders?: Layer.Layer<TaskFolders.TaskFolders>;
  readonly generateBranchName?: TextGeneration.TextGeneration["Service"]["generateBranchName"];
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
}

const makeLaunchFixture = (options: LaunchFixtureOptions) => {
  const project = {
    id: projectId,
    title: "Project",
    workspaceRoot: options.workspaceRoot,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: modelSelection,
    defaultThreadEnvMode: null,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-06-20T00:00:00.000Z",
    updatedAt: "2026-06-20T00:00:00.000Z",
    deletedAt: null,
  } as const;

  const setupCalls: Array<ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput> = [];
  const worktreeCalls: Array<
    Parameters<GitWorkflow.GitWorkflowService["Service"]["createWorktree"]>[0]
  > = [];
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-launch-test-",
    name: "thread-launch",
    baseDir: options.workspaceRoot,
    adapterRegistry: ProviderAdapterRegistry.layerFromAdapters(options.adapters ?? [codexAdapter]),
    ...(options.serverSettings === undefined ? {} : { settings: options.serverSettings }),
  });
  const overrides = Layer.mergeAll(
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (service) =>
        ProjectService.ProjectService.of({
          ...service,
          getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
          getByWorkspaceRoot: () => Effect.succeedSome(project),
        }),
      ),
    ),
    Layer.effect(
      GitWorkflow.GitWorkflowService,
      Effect.map(GitWorkflow.GitWorkflowService, (service) =>
        GitWorkflow.GitWorkflowService.of({
          ...service,
          ...options.git,
          createWorktree: (input, createOptions) => {
            worktreeCalls.push(input);
            return (options.git?.createWorktree ?? service.createWorktree)(input, createOptions);
          },
        }),
      ),
    ),
    Layer.succeed(
      ProjectSetupScriptRunner.ProjectSetupScriptRunner,
      ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
        runForThread: (input) => {
          setupCalls.push(input);
          return options.runSetup?.(input) ?? Effect.succeed({ status: "no-script" as const });
        },
      }),
    ),
    Layer.effect(
      TextGeneration.TextGeneration,
      Effect.map(TextGeneration.TextGeneration, (service) =>
        TextGeneration.TextGeneration.of({
          ...service,
          generateThreadTitle: () => Effect.succeed({ title: "Generated title" }),
          generateBranchName:
            options.generateBranchName ?? (() => Effect.succeed({ branch: "generated-branch" })),
        }),
      ),
    ),
    options.taskFolders ??
      layerTaskFoldersWithGit({
        workspaceRoot: options.workspaceRoot,
        trackedFolders: [],
        thread: null,
      }).pipe(Layer.orDie),
    Layer.effect(
      ManagedProjectFolders.ManagedProjectFolders,
      Effect.map(ManagedProjectFolders.ManagedProjectFolders, (service) =>
        ManagedProjectFolders.ManagedProjectFolders.of({
          ...service,
          scratchRoot: Effect.succeedNone,
          settledScratchRoot: Effect.succeedNone,
          isScratchProject: () => Effect.succeed(false),
          folderForThread: () => Effect.succeedNone,
          namedProjectsRoot: "/projects",
          ...options.managedFolders,
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(base));
  const layerLaunch = Layer.fresh(ThreadLaunch.layer).pipe(Layer.provideMerge(overrides));
  return {
    setupCalls,
    worktreeCalls,
    layer: Layer.merge(layerLaunch, EffectOutbox.layer.pipe(Layer.provide(overrides))),
  };
};

const makeHarness = (
  options: Pick<LaunchFixtureOptions, "adapters" | "git" | "managedFolders"> = {},
) => makeLaunchFixture({ workspaceRoot: "/repo", ...options });

const makeGitRepo = Effect.fn("launchTest.makeGitRepo")(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix }));
  const repo = path.join(tmp, "repo");
  yield* fs.makeDirectory(repo);
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.email", "launch@example.test"],
    ["config", "user.name", "Launch"],
    ["commit", "--allow-empty", "-m", "initial"],
  ]) {
    yield* git.execute({ operation: "launch-test", cwd: repo, args });
  }
  return { tmp, repo, git };
});

const withGitRepo = <A, E>(
  prefix: string,
  run: (ctx: {
    readonly tmp: string;
    readonly repo: string;
    readonly git: GitVcsDriver.GitVcsDriver["Service"];
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const ctx = yield* makeGitRepo(prefix);
    return yield* run(ctx);
  }).pipe(
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
  );

function launchInput(options: {
  readonly command: string;
  readonly thread?: string;
  readonly message?: string;
  readonly workspace?: ThreadLaunch.ThreadLaunchInput["workspaceStrategy"];
}): ThreadLaunch.ThreadLaunchInput {
  return {
    commandId: CommandId.make(options.command),
    ...(options.thread === undefined ? {} : { threadId: ThreadId.make(options.thread) }),
    projectId,
    title: "New thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: options.workspace ?? { type: "root" },
    ...(options.message === undefined
      ? {}
      : {
          initialMessage: {
            messageId: MessageId.make(`${options.command}:message`),
            text: options.message,
            attachments: [],
          },
        }),
    createdBy: "user",
    creationSource: "web",
  };
}

const preparationSettled = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const initial = yield* threads.getThreadProjection(threadId);
    const initialStatus = initial.runs[0]?.status;
    if (
      initialStatus === "starting" ||
      initialStatus === "failed" ||
      initialStatus === "cancelled"
    ) {
      return initial;
    }
    yield* threads.streamStoredEventsFrom({ threadId }).pipe(
      Stream.filter((stored) => {
        if (stored.event.type !== "run.updated") return false;
        const status = stored.event.payload.status;
        return status === "starting" || status === "failed" || status === "cancelled";
      }),
      Stream.take(1),
      Stream.runDrain,
    );
    return yield* threads.getThreadProjection(threadId);
  });

it.live("bounds concurrent first launches to one thread per command and replays idempotently", () =>
  withGitRepo("launch-concurrent-", ({ repo }) =>
    Effect.gen(function* () {
      const setupEntered = yield* Deferred.make<void>();
      const allowSetup = yield* Deferred.make<void>();
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        runSetup: () =>
          Deferred.succeed(setupEntered, undefined).pipe(
            Effect.andThen(Deferred.await(allowSetup)),
            Effect.as({ status: "no-script" as const }),
          ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const reviewPullRequest = {
          host: "github.com",
          repository: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        };
        const request = {
          reviewPullRequest,
          ...launchInput({
            command: "command:launch:concurrent",
            message: "Race me",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        };
        const results = yield* Effect.all(
          [launches.launch(request).pipe(Effect.exit), launches.launch(request).pipe(Effect.exit)],
          { concurrency: "unbounded" },
        );
        const winner = results.find(Exit.isSuccess);
        assert.isDefined(winner);
        const threadId = winner!.value.threadId;
        for (const result of results) {
          if (Exit.isSuccess(result)) {
            assert.equal(result.value.threadId, threadId);
            continue;
          }
          const error = Cause.findErrorOption(result.cause).pipe(Option.getOrThrow);
          assert.equal(error._tag, "ThreadLaunchError");
          const retried = yield* launches.launch(request);
          assert.equal(retried.threadId, threadId);
        }

        const replayed = yield* launches.launch(request);
        assert.equal(replayed.threadId, threadId);

        const listed = yield* threads.listProjectThreads({
          projectId,
          includeSubagents: false,
        });
        assert.equal(listed.length, 1);
        const projection = yield* threads.getThreadProjection(threadId);
        assert.deepEqual(projection.thread.pullRequests, [
          {
            ...reviewPullRequest,
            source: "agent",
            reviewTarget: true,
            linkedAt: DateTime.formatIso(projection.thread.createdAt),
            snapshot: null,
            stack: null,
          },
        ]);
        assert.equal(projection.messages.length, 1);
        assert.equal(projection.runs.length, 1);
        yield* Deferred.await(setupEntered);
        assert.equal(fixture.setupCalls.length, 1);
        yield* Deferred.succeed(allowSetup, undefined);
        const settled = yield* preparationSettled(threadId);
        assert.equal(settled.runs[0]?.status, "starting");
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a client without a base can launch in a plain folder but must choose a branch in a Git repository",
  () =>
    withGitRepo("launch-check-project-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const plain = (yield* Path.Path).join(tmp, "plain");
        yield* fs.makeDirectory(plain);
        const request = { projectId, workspaceStrategy: { type: "worktree" } } as const;
        const resolve = Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy(request),
        );
        assert.deepEqual(
          yield* resolve.pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: plain }).layer)),
          { type: "root" },
        );
        const error = yield* resolve.pipe(
          Effect.provide(makeLaunchFixture({ workspaceRoot: repo }).layer),
          Effect.flip,
        );
        assert.instanceOf(error, ThreadLaunch.ThreadLaunchBaseRefRequiredError);
        const selected = yield* Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy({
            projectId,
            workspaceStrategy: {
              type: "worktree",
              plainProjectBaseRef: "release",
              repositories: [{ path: repo }],
            },
          }),
        ).pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: tmp }).layer));
        assert.deepEqual(selected, {
          type: "worktree",
          baseRef: "release",
          repositories: [{ path: repo }],
        });
      }),
    ),
);

it.live("an agent's launch never starts work above the modes it asks for", () =>
  withGitRepo("launch-mode-ceiling-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const created = yield* launches.launch(
        launchInput({ command: "command:launch:narrowed-retry", thread: "thread:narrowed" }),
      );
      const failed = yield* launches
        .launch({
          ...launchInput({
            command: "command:launch:narrowed-retry",
            thread: "thread:narrowed",
            message: "Run this",
          }),
          runtimeMode: "approval-required",
          interactionMode: "plan",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.flip);
      assert.equal(failed._tag, "ThreadLaunchError");
      if (failed._tag === "ThreadLaunchError") {
        assert.equal(failed.operation, "dispatch-message");
      }
      const projection = yield* threads.getThreadProjection(created.threadId);
      assert.equal(projection.runs.length, 0);
      assert.equal(projection.messages.length, 0);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live("a run asked for a result stores what its agent submits once it fits the schema", () =>
  withGitRepo("launch-output-schema-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo, runSetup: () => Effect.never });
    const outputSchema = {
      type: "object",
      properties: { verdict: { enum: ["merge", "fix-first"] } },
      required: ["verdict"],
    };
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:output:launch",
        thread: "thread:output",
        message: "Review it",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const launched = yield* launches.launch({
        ...input,
        initialMessage: { ...input.initialMessage!, outputSchema },
      });
      const submit = (command: string, json: string) =>
        threads.submitRunOutput({
          threadId: launched.threadId,
          commandId: CommandId.make(command),
          json,
        });

      const rejected = yield* submit("command:output:bad", '{"verdict":"maybe"}').pipe(Effect.flip);
      assert.equal(rejected._tag, "ThreadManagementRunOutputRejectedError");
      const unparsed = yield* submit("command:output:text", "merge").pipe(Effect.flip);
      assert.include(unparsed.message, "not valid JSON");

      const accepted = yield* submit("command:output:good", '{"verdict":"merge","note":"kept"}');
      const stored = (yield* threads.getThreadProjection(launched.threadId)).runs.find(
        (run) => run.id === accepted.runId,
      );
      assert.deepStrictEqual(stored?.outputSchema, outputSchema);
      assert.deepStrictEqual(stored?.output?.value, { verdict: "merge", note: "kept" });

      // Asking for a structured result queues instead of steering into an active run.
      const next = yield* threads.sendToThread({
        projectId,
        commandId: CommandId.make("command:output:next"),
        threadId: launched.threadId,
        messageId: MessageId.make("message:output:next"),
        text: "Review it again",
        attachments: [],
        mode: "steer",
        outputSchema,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.equal(next.delivery, "queued");
      assert.deepStrictEqual(next.run.outputSchema, outputSchema);
      assert.isUndefined(next.run.output);

      const unusable = yield* threads
        .sendToThread({
          projectId,
          commandId: CommandId.make("command:output:unusable"),
          threadId: launched.threadId,
          messageId: MessageId.make("message:output:unusable"),
          text: "Review it again",
          attachments: [],
          mode: "queue",
          outputSchema: { $ref: "#/$defs/Missing" },
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.result);
      assert.isTrue(Result.isFailure(unusable));
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "a worktree launch runs setup scripts and layout commands only with full-access permission",
  () =>
    withGitRepo("launch-layout-auth-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const ran = path.join(tmp, "ran");
        yield* fs.writeFileString(
          path.join(repo, "t3.json"),
          JSON.stringify({
            worktreeLayout: {
              create: `echo create >> "${ran}" && git worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH"`,
            },
          }),
        );
        const state: TaskFoldersTestState = {
          workspaceRoot: repo,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(repo, { prefix: "t3-launch-layout-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );
        const readRan = fs.readFileString(ran).pipe(Effect.orElseSucceed(() => ""));

        yield* Effect.gen(function* () {
          yield* approveLayoutCommands;
          const fixture = makeLaunchFixture({
            workspaceRoot: repo,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const threads = yield* ThreadManagement.ThreadManagementService;

            // Link below full access is refused before running the layout command.
            const limitedLink = yield* launches.launch({
              ...launchInput({
                command: "launch:limited-link",
                thread: "thread:limited-link",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/limited-link" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "auto-accept-edits",
              },
            });
            const limitedResult = yield* preparationSettled(limitedLink.threadId);
            assert.equal(limitedResult.runs[0]?.status, "failed");
            assert.isNull(limitedResult.thread.worktreePath);
            assert.equal(yield* readRan, "");

            // Agent asker below full access is also refused even when requesting full-access child.
            const askerId = ThreadId.make("thread:asker-auto");
            yield* threads.dispatch({
              type: "thread.create",
              commandId: CommandId.make("asker:auto"),
              threadId: askerId,
              projectId,
              title: "Asker",
              modelSelection,
              runtimeMode: "auto",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            const belowInput = launchInput({
              command: "launch:below-asker",
              thread: "thread:below-asker",
              message: "Start",
              workspace: { type: "worktree", baseRef: "main", branch: "feature/below-asker" },
            });
            const below = yield* launches.launch({
              ...belowInput,
              initialMessage: { ...belowInput.initialMessage!, senderThreadId: askerId },
              createdBy: "agent",
              creationSource: "mcp",
            });
            assert.equal((yield* preparationSettled(below.threadId)).runs[0]?.status, "failed");
            assert.equal(yield* readRan, "");

            // Full-access link runs both the approved layout command and setup script.
            const full = yield* launches.launch({
              ...launchInput({
                command: "launch:full",
                thread: "thread:full",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/full" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "full-access",
              },
            });
            const fullSettled = yield* preparationSettled(full.threadId);
            assert.equal(fullSettled.runs[0]?.status, "starting");
            assert.equal(yield* readRan, "create\n");
            assert.equal(fixture.setupCalls.length, 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live("a plain worktree checkout skips project setup scripts for links below full access", () =>
  withGitRepo("launch-plain-setup-auth-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const limited = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-limited",
          thread: "thread:plain-limited",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-limited" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "auto-accept-edits",
        },
      });
      assert.equal((yield* preparationSettled(limited.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.setupCalls.length, 0);

      const full = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-full",
          thread: "thread:plain-full",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-full" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "full-access",
        },
      });
      assert.equal((yield* preparationSettled(full.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.setupCalls.length, 1);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "cancels tracked worktree setup before provider work is released and cleans up the worktree",
  () =>
    withGitRepo("launch-cancel-setup-", ({ repo, git }) =>
      Effect.gen(function* () {
        const setupEntered = yield* Deferred.make<void>();
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Deferred.succeed(setupEntered, undefined).pipe(Effect.andThen(Effect.never)),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const input = launchInput({
            command: "command:launch:cancel-setup",
            thread: "thread:cancel-setup",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          });
          const launched = yield* launches.launch(input);
          yield* Deferred.await(setupEntered);
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "running");
          assert.isTrue(yield* tracker.cancel(launched.threadId));
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "cancelled");
          const projection = yield* threads.getThreadProjection(launched.threadId);
          assert.equal(projection.runs[0]?.status, "failed");
          assert.isNull(projection.thread.worktreePath);
          assert.isEmpty(
            yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)),
          );
          assert.notInclude(yield* git.listLocalBranchNames(repo), "generated-branch");
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live.each([
  // The agent already works in the worktree, so its packages must still finish installing.
  {
    name: "leaves a background setup script running",
    holdsAgent: false,
    expected: { phase: "done", script: "done", keepsWorktree: true },
  },
  {
    name: "cancels a setup script the agent waits for",
    holdsAgent: true,
    expected: { phase: "cancelled", script: "skipped", keepsWorktree: false },
  },
])("Stop $name", ({ holdsAgent, expected }) =>
  withGitRepo("launch-stop-setup-", ({ repo }) =>
    Effect.gen(function* () {
      const scriptStarted = yield* Deferred.make<void>();
      const scriptExited = yield* Deferred.make<void>();
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        runSetup: ({ worktreePath }) =>
          Effect.succeed({
            status: "started" as const,
            scriptId: "install",
            scriptName: "Install",
            scriptCommand: "npm install",
            terminalId: "setup-install",
            cwd: worktreePath,
            async: !holdsAgent,
            completion: Deferred.succeed(scriptStarted, undefined).pipe(
              Effect.andThen(Deferred.await(scriptExited)),
              Effect.as({ exitCode: 0, durationMs: 0 }),
            ),
          }),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const { threadId, projection } = yield* launches.launch(
          launchInput({
            command: "command:launch:stop-setup",
            thread: "thread:stop-setup",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        );
        yield* Deferred.await(scriptStarted);
        if (!holdsAgent) {
          assert.equal((yield* preparationSettled(threadId)).runs[0]?.status, "starting");
        }
        yield* threads.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("command:stop-setup"),
          threadId,
          runId: projection.runs[0]!.id,
        });
        yield* threads.streamStoredEventsFrom({ threadId }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              (event.payload.status === "interrupted" || event.payload.status === "cancelled"),
          ),
          Stream.runHead,
        );
        if (!holdsAgent) yield* Deferred.succeed(scriptExited, undefined);
        const setup = yield* tracker.stream({ threadId }).pipe(
          Stream.filter((snapshot) => snapshot !== null && snapshot.phase !== "running"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        yield* tracker.awaitWorkspaceRelease(threadId);
        const { thread } = yield* threads.getThreadProjection(threadId);
        assert.deepEqual(
          {
            phase: setup!.phase,
            script: setup!.stages.find((stage) => stage.id === "setup-script")!.status,
            keepsWorktree: thread.worktreePath !== null,
          },
          expected,
        );
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

const launchInExistingTaskFolder = <E>(
  prefix: string,
  run: (folder: {
    readonly projectPath: string;
    readonly api: string;
    readonly branch: string;
    readonly current: (cwd: string) => Effect.Effect<string>;
  }) => Effect.Effect<
    void,
    E,
    ThreadLaunch.ThreadLaunchService | ThreadManagement.ThreadManagementService
  >,
) =>
  withGitRepo(prefix, ({ repo, git }) =>
    Effect.gen(function* () {
      yield* git.execute({ operation: "launch-test", cwd: repo, args: ["clone", repo, "api"] });
      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const folders = yield* TaskFolders.TaskFolders;
        const branch = "t3/aaaa1111";
        const plan = yield* folders.plan({ projectId });
        assert(plan !== null);
        const { taskFolder } = yield* folders.create({
          plan,
          branch,
          projectStart: { refName: "main", baseRefName: "main" },
          startFromOrigin: false,
          projectCommands: "permitted",
        });
        const current = (cwd: string) =>
          git.execute({ operation: "launch-test", cwd, args: ["branch", "--show-current"] }).pipe(
            Effect.map(({ stdout }) => stdout.trim()),
            Effect.orDie,
          );
        yield* run({
          projectPath: taskFolder.projectPath,
          api: taskFolder.repositories[0]!.worktreePath,
          branch,
          current,
        });
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

it.live("an existing task folder moves every checkout and its threads to the new branch", () =>
  launchInExistingTaskFolder("launch-existing-folder-", ({ projectPath, api, branch, current }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const siblingId = ThreadId.make("thread:api-sibling");
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("sibling:create"),
        threadId: siblingId,
        projectId,
        title: "API",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch,
        worktreePath: api,
        createdBy: "user",
        creationSource: "web",
      });
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:existing-folder",
          message: "Start",
          workspace: { type: "existing_worktree", worktreePath: projectPath, branch },
        }),
      );
      const settled = yield* preparationSettled(launched.threadId);
      assert.equal(settled.thread.branch, "generated-branch");
      assert.equal(yield* current(projectPath), "generated-branch");
      assert.equal(yield* current(api), "generated-branch");
      assert.equal(
        (yield* threads.getThreadProjection(siblingId)).thread.branch,
        "generated-branch",
      );
    }),
  ),
);

it.live("a thread on one checkout of a task folder renames only that checkout", () =>
  launchInExistingTaskFolder("launch-existing-nested-", ({ projectPath, api, branch, current }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:existing-nested",
          message: "Start",
          workspace: { type: "existing_worktree", worktreePath: api, branch },
        }),
      );
      const settled = yield* preparationSettled(launched.threadId);
      assert.equal(settled.thread.branch, "generated-branch");
      assert.equal(yield* current(api), "generated-branch");
      assert.equal(yield* current(projectPath), branch);
    }),
  ),
);

it.live("a chosen thread or task title names the branch without asking a model", () =>
  withGitRepo("launch-title-branch-", ({ repo }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const workspace = { type: "worktree", baseRef: "main" } as const;
      const launch = Effect.fnUntraced(function* (name: string, title: string) {
        const launched = yield* launches.launch({
          ...launchInput({
            command: `command:launch:${name}`,
            thread: `thread:${name}`,
            message: "Fix the login redirect",
            workspace,
          }),
          title,
          titleRenamed: true,
        });
        return yield* preparationSettled(launched.threadId);
      });
      const parent = yield* launch("first", "Expired sessions");
      assert.equal(parent.thread.branch, "t3/expired-sessions");
      assert.equal(
        (yield* launch("second", "Expired sessions")).thread.branch,
        "t3/expired-sessions-1",
      );
      // The start of the prompt was not chosen, so the model still names it.
      assert.equal((yield* launch("prompt", "Fix the login")).thread.branch, "generated-branch");

      const delegate = Effect.fnUntraced(function* (name: string, title?: string) {
        const run = parent.runs[0]!;
        const commandId = CommandId.make(`command:delegate:${name}`);
        const { storedEvents } = yield* threads.dispatch({
          type: "delegated_task.request",
          commandId,
          parentThreadId: parent.thread.id,
          parentRunId: run.id,
          parentNodeId: run.rootNodeId!,
          task: "Check how long a session lasts",
          ...(title === undefined ? {} : { title }),
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: workspace,
          createdBy: "agent",
          creationSource: "mcp",
        });
        const child = storedEvents.flatMap(({ event }) =>
          event.type === "run.created" ? [event.payload] : [],
        )[0]!;
        yield* launches.prepareRun({ commandId, threadId: child.threadId, runId: child.id });
        return (yield* preparationSettled(child.threadId)).thread.branch;
      });
      assert.equal(yield* delegate("titled", "Session length"), "t3/session-length");
      assert.equal(yield* delegate("untitled"), "generated-branch-1");
    }).pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: repo }).layer)),
  ),
);

it.live("a custom generated branch name that is taken gets a free suffix", () =>
  withGitRepo("launch-custom-taken-", ({ repo, git }) =>
    Effect.gen(function* () {
      yield* git.execute({
        operation: "launch-test",
        cwd: repo,
        args: ["branch", "generated-branch"],
      });
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        serverSettings: { branchNamingMode: "custom" },
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const launched = yield* launches.launch(
          launchInput({
            command: "command:launch:custom-taken",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        );
        const settled = yield* preparationSettled(launched.threadId);
        assert.equal(settled.runs[0]?.status, "starting");
        assert.equal(settled.thread.branch, "generated-branch-1");
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live("refuses a new worktree whose explicit branch already exists", () =>
  withGitRepo("launch-branch-exists-", ({ tmp, repo, git }) =>
    Effect.gen(function* () {
      const temporaryBranch = "t3code/0b5e7a1c-3f2d-4e8a-9b6c-1d2e3f4a5b6c";
      const command = (args: ReadonlyArray<string>) =>
        git.execute({ operation: "launch-test", cwd: repo, args });
      yield* command(["branch", "feature/idle"]);
      yield* command(["branch", temporaryBranch]);
      yield* command(["tag", "refs/heads/feature/tagged"]);
      yield* command(["worktree", "add", "-b", "feature/taken", `${tmp}/taken`]);

      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const check = (branch: string, baseRef = "main") =>
          launches
            .checkWorktreeBase({
              projectId,
              workspaceStrategy: { type: "worktree", baseRef, branch },
            })
            .pipe(
              Effect.match({
                onSuccess: () => [branch, "accepted"],
                onFailure: (error) => [branch, error._tag],
              }),
            );
        assert.deepEqual(
          yield* Effect.forEach(
            ["feature/idle", "feature/taken", temporaryBranch, "feature/fresh", "feature/tagged"],
            (branch) => check(branch),
          ),
          [
            ["feature/idle", "ThreadLaunchBranchExistsError"],
            ["feature/taken", "ThreadLaunchBranchExistsError"],
            [temporaryBranch, "ThreadLaunchBranchExistsError"],
            ["feature/fresh", "accepted"],
            ["feature/tagged", "accepted"],
          ],
        );
        assert.deepEqual(yield* check("feature/taken", ":/initial"), [
          "feature/taken",
          "ThreadLaunchBranchExistsError",
        ]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a worktree child of a thread at the root of a plain folder with more than 8 repositories gets a checkout",
  () =>
    withGitRepo("launch-child-many-repos-", ({ tmp, git }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const umbrella = path.join(tmp, "umbrella");
        const repositories = Array.from({ length: 9 }, (_, index) =>
          path.join(umbrella, `repo${index + 1}`),
        );
        for (const repository of repositories) {
          yield* fs.makeDirectory(repository, { recursive: true });
          for (const args of [
            ["init", "-b", "main"],
            ["config", "user.email", "launch@example.test"],
            ["config", "user.name", "Launch"],
            ["commit", "--allow-empty", "-m", "initial"],
          ]) {
            yield* git.execute({ operation: "launch-test", cwd: repository, args });
          }
        }
        const state: TaskFoldersTestState = {
          workspaceRoot: umbrella,
          trackedFolders: repositories.map((repository) => ({
            path: repository,
            name: path.basename(repository),
          })),
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(umbrella, { prefix: "t3-launch-many-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );

        yield* Effect.gen(function* () {
          const fixture = makeLaunchFixture({
            workspaceRoot: umbrella,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            // delegate_task has no way to name repositories, so a parent at the project root
            // must still get a worktree child that holds some of them.
            const exit = yield* Effect.exit(
              launches.childWorktreeRepositories({ projectId, parentWorktreePath: null }),
            );
            assert.isTrue(Exit.isSuccess(exit), String(exit));
            assert.deepStrictEqual(
              Exit.isSuccess(exit) ? exit.value?.map((repository) => repository.path) : null,
              repositories,
            );
            // A layout command chooses its own checkouts from an empty selection.
            yield* fs.writeFileString(
              path.join(umbrella, "t3.json"),
              JSON.stringify({ worktreeLayout: { create: "true" } }),
            );
            assert.isUndefined(
              yield* launches.childWorktreeRepositories({ projectId, parentWorktreePath: null }),
            );
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live(
  "a worktree child of a root thread with more than 8 discovered repositories skips a broken one",
  () =>
    withGitRepo("launch-child-broken-", ({ tmp, git }) =>
      Effect.gen(function* () {
        const count = 9;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const umbrella = path.join(tmp, "umbrella");
        const repositories = Array.from({ length: count }, (_, index) =>
          path.join(umbrella, `repo${index + 1}`),
        );
        for (const repository of repositories) {
          yield* fs.makeDirectory(repository, { recursive: true });
          for (const args of [
            ["init", "-b", "main"],
            ["config", "user.email", "launch@example.test"],
            ["config", "user.name", "Launch"],
            ["commit", "--allow-empty", "-m", "initial"],
          ]) {
            yield* git.execute({ operation: "launch-test", cwd: repository, args });
          }
        }
        // Make one auto-discovered nested repository unable to create a worktree.
        yield* fs.writeFileString(path.join(repositories.at(-1)!, ".git", "worktrees"), "");
        const state: TaskFoldersTestState = {
          workspaceRoot: umbrella,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(umbrella, { prefix: "t3-launch-broken-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );

        yield* Effect.gen(function* () {
          const taskFolders = yield* TaskFolders.TaskFolders;
          const fixture = makeLaunchFixture({
            workspaceRoot: umbrella,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, taskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const childRepositories = yield* launches.childWorktreeRepositories({
              projectId,
              parentWorktreePath: null,
            });
            const launched = yield* launches.launch({
              ...launchInput({
                command: "launch:child-broken",
                thread: "thread:child-broken",
                message: "Start",
                workspace: {
                  type: "worktree",
                  baseRef: "HEAD",
                  // As delegate_task passes them for a parent at the project root.
                  ...(childRepositories === undefined
                    ? {}
                    : { repositories: childRepositories, discoveredOptional: true }),
                },
              }),
              createdBy: "agent",
              creationSource: "mcp",
            });
            const settled = yield* preparationSettled(launched.threadId);
            assert.equal(settled.runs[0]?.status, "starting");
            const worktreePath = settled.thread.worktreePath;
            assert(worktreePath !== null);
            const createdFolder = yield* taskFolders.find(worktreePath);
            assert.lengthOf(createdFolder?.repositories ?? [], count - 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);
const cloudDestination = {
  kind: "codexCloud" as const,
  accountId: "account",
  environmentConfigId: "workspace",
  name: "Cloud workspace",
  cwd: "/workspace",
};

it.effect("binds an existing Cloud conversation without starting a replacement turn", () => {
  const harness = makeHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const nativeId = "01a13ebf-a381-768e-baa7-f5475e3a6075";
    const input = {
      ...launchInput({ command: "cloud-import-binding", thread: "cloud-import-binding" }),
      runDestination: { ...cloudDestination, existingThreadId: nativeId },
      importedNativeThread: {
        ref: { driver: ProviderDriverKind.make("codex"), nativeId, strength: "strong" as const },
      },
    };
    const opened = yield* launches.launch(input);
    const projection = yield* threads.getThreadProjection(opened.threadId);
    assert.equal(projection.providerThreads[0]?.nativeThreadRef?.nativeId, nativeId);
    assert.deepEqual(projection.runs, []);
    assert.equal((yield* launches.launch(input)).threadId, opened.threadId);
    assert.deepEqual(projection.checkpointScopes, []);
  }).pipe(Effect.provide(harness.layer));
});

it.effect(
  "accepts Cloud images on launch and follow-up while rejecting local context and files",
  () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const image = {
        type: "image" as const,
        id: ChatAttachmentId.make("cloud-image"),
        name: "screenshot.png",
        mimeType: "image/png",
        sizeBytes: 128,
      };
      const context = {
        version: 1 as const,
        records: [
          {
            version: 1 as const,
            kind: "image" as const,
            contextId: ComposerContextId.make("image_cloud"),
            label: image.name,
            attachmentId: image.id,
            name: image.name,
            mimeType: image.mimeType,
            sizeBytes: image.sizeBytes,
          },
        ],
      };
      const launched = yield* launches.launch({
        ...launchInput({ command: "cloud-images", thread: "cloud-images" }),
        runDestination: cloudDestination,
        initialMessage: {
          messageId: MessageId.make("cloud-image-initial"),
          text: "Compare these screenshots",
          attachments: [image, { ...image, id: ChatAttachmentId.make("cloud-image-second") }],
          context,
        },
      });
      const followUp = {
        type: "message.dispatch" as const,
        commandId: CommandId.make("cloud-image-follow-up"),
        threadId: launched.threadId,
        messageId: MessageId.make("cloud-image-follow-up"),
        text: "",
        attachments: [image],
        context,
        createdBy: "user" as const,
        creationSource: "web" as const,
        dispatchMode: { type: "queue_after_active" as const },
      };
      yield* threads.dispatch(followUp);
      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.deepEqual(
        projection.messages.map((message) => message.attachments.length),
        [2, 1],
      );
      assert.deepEqual(projection.messages[1]?.context, context);
      assert.deepEqual(projection.checkpointScopes, []);
      assert.equal(harness.worktreeCalls.length, 0);
      assert.equal(harness.setupCalls.length, 0);
      for (const [key, unsupported] of [
        [
          "file",
          {
            attachments: [
              { ...image, type: "file" as const, name: "notes.txt", mimeType: "text/plain" },
            ],
          },
        ],
        ["unsupported-image", { attachments: [{ ...image, mimeType: "image/svg+xml" }] }],
        ["unbound-image-context", { attachments: [] }],
        [
          "local-context",
          {
            context: {
              version: 1 as const,
              records: [
                {
                  version: 1 as const,
                  kind: "terminal" as const,
                  contextId: ComposerContextId.make("terminal_local"),
                  label: "Terminal",
                  terminalId: "terminal-local",
                  terminalLabel: "Local shell",
                  lineStart: 0,
                  lineEnd: 1,
                  text: "Local command output",
                },
              ],
            },
          },
        ],
      ] as const) {
        const rejected = yield* threads
          .dispatch({
            ...followUp,
            ...unsupported,
            commandId: CommandId.make(`cloud-rejected-${key}`),
            messageId: MessageId.make(`cloud-rejected-${key}`),
          })
          .pipe(Effect.result);
        assert.equal(rejected._tag, "Failure");
      }
      assert.lengthOf((yield* threads.getThreadProjection(launched.threadId)).messages, 2);
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect(
  "saves a Cloud launch as a normal thread without local preparation or checkpoints",
  () => {
    const harness = makeHarness({
      git: { currentBranch: () => Effect.die("Cloud must not read a local checkout branch") },
      managedFolders: {
        folderForThread: () => Effect.die("Cloud must not provision a local folder"),
      },
    });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const input = {
        ...launchInput({
          command: "command:cloud-launch",
          thread: "thread:cloud-launch",
          message: "Hello Cloud",
        }),
        runDestination: cloudDestination,
      };
      const launched = yield* launches.launch(input);
      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.deepEqual(projection.thread.runDestination, cloudDestination);
      assert.deepEqual(
        projection.messages.map((message) => message.text),
        ["Hello Cloud"],
      );
      assert.equal(projection.runs[0]?.status, "starting");
      assert.equal(projection.nodes[0]?.checkpointScopeId, null);
      assert.deepEqual(projection.checkpointScopes, []);
      assert.deepEqual(
        (yield* outbox.listByCommandId(input.commandId)).map((effect) => effect.request.type),
        ["provider-turn.start"],
      );
      assert.equal(harness.worktreeCalls.length, 0);
      assert.equal(harness.setupCalls.length, 0);
      const shell = yield* threads.getThreadShell(launched.threadId);
      assert.deepEqual(shell?.runDestination, cloudDestination);
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("command:cloud-follow-up"),
        threadId: launched.threadId,
        messageId: MessageId.make("message:cloud-follow-up"),
        text: "Follow up",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "queue_after_active" },
      });
      const queued = yield* threads.getThreadProjection(launched.threadId);
      assert.deepEqual(queued.checkpointScopes, []);
      assert.equal(queued.runs[1]?.status, "queued");
      const rejected = yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:cloud-local-worktree"),
          threadId: launched.threadId,
          worktreePath: "/workspace/local",
        })
        .pipe(Effect.result);
      assert.equal(rejected._tag, "Failure");
      const { initialMessage: _message, ...binding } = input;
      const promptless = yield* launches.launch({
        ...binding,
        commandId: CommandId.make("command:cloud-binding"),
        threadId: ThreadId.make("thread:cloud-binding"),
      });
      const bound = yield* threads.getThreadProjection(promptless.threadId);
      assert.isNull(bound.thread.branch);
      assert.isNull(bound.thread.worktreePath);
      assert.isEmpty(bound.runs);
    }).pipe(Effect.provide(harness.layer));
  },
);

// The external Cloud socket is fake. Thread launch, event persistence, projections,
// queueing, and PR linking use the real orchestration stack and an isolated database.
function cloudHarness(status = "completed") {
  const nativeId = "01a13ebf-a381-768e-baa7-f5475e3a6075";
  const destination = {
    ...cloudDestination,
    existingThreadId: nativeId,
    origin: "automatic" as const,
  };
  const snapshot: CloudChats.CloudThreadSnapshot = {
    instanceId: modelSelection.instanceId,
    destination,
    thread: {
      id: nativeId,
      name: "Nightly",
      preview: "",
      createdAt: 100,
      updatedAt: 200,
      status: { type: "idle" },
      model: modelSelection.model,
      canAcceptDirectInput: true,
      environments: [{ environmentId: "remote", cwd: destination.cwd }],
    },
    turns: [
      {
        id: "external-turn",
        status,
        startedAt: 100,
        completedAt: status === "completed" ? 200 : null,
        items: [
          {
            id: "external-user",
            type: "userMessage",
            content: [{ type: "text", text: "Nightly request" }],
          },
          {
            id: "external-command",
            type: "commandExecution",
            command: "vp test",
            aggregatedOutput: "passed",
          },
          {
            id: "external-agent",
            type: "agentMessage",
            text: "Fixed https://github.com/recuut/platform/pull/42",
          },
        ],
      },
    ],
  };
  const harness = makeHarness({
    managedFolders: {
      ensureCloudProject: Effect.succeed({ projectId }),
    },
  });
  const remote = vi.fn(() => Effect.succeed(snapshot));
  const dependencies = Layer.mergeAll(
    harness.layer,
    ThreadCommandExecutor.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(harness.layer)),
    Layer.effect(
      CloudChats.CodexCloudChats,
      Effect.map(CloudChats.CodexCloudChats, (service) =>
        CloudChats.CodexCloudChats.of({ ...service, snapshot: remote }),
      ),
    ).pipe(Layer.provide(CloudChats.layer), Layer.provide(harness.layer)),
    NodeCrypto.layer,
  );
  const layer = CloudThreads.layer.pipe(Layer.provideMerge(dependencies));
  return {
    ...harness,
    layer,
    dependencies,
    remote,
    snapshot,
    input: { accountId: destination.accountId, threadId: nativeId },
  };
}

it.effect(
  "opens external Cloud history idempotently as a normal thread and resumes its native binding",
  () => {
    const harness = cloudHarness();
    return Effect.gen(function* () {
      const cloud = yield* CloudThreads.CloudThreadService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const first = yield* cloud.open(harness.input);
      const second = yield* cloud.open(harness.input);
      assert.equal(second.threadId, first.threadId);
      const imported = yield* threads.getThreadProjection(first.threadId);
      assert.equal(imported.runs.length, 1);
      assert.deepEqual(
        (yield* threads.getThreadShell(first.threadId))?.executionDestination,
        harness.snapshot.destination,
      );
      assert.deepEqual(
        ProjectionStore.threadShellFromProjection(imported).executionDestination,
        harness.snapshot.destination,
      );
      assert.deepEqual(
        imported.messages.map((message) => message.text),
        ["Nightly request", "Fixed https://github.com/recuut/platform/pull/42"],
      );
      assert.isTrue(
        imported.turnItems.some(
          (item) => item.type === "command_execution" && item.output === "passed",
        ),
      );
      assert.equal(
        imported.thread.pullRequests?.[0]?.url,
        "https://github.com/recuut/platform/pull/42",
      );
      assert.equal(imported.providerThreads[0]?.nativeThreadRef?.nativeId, harness.input.threadId);
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("cloud-followup"),
        threadId: first.threadId,
        messageId: MessageId.make("cloud-followup"),
        text: "Continue",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "queue_after_active" },
      });
      const followup = yield* threads.getThreadProjection(first.threadId);
      assert.equal(followup.runs.length, 2);
      assert.equal(followup.runs[1]?.providerThreadId, imported.providerThreads[0]?.id);
      assert.equal(followup.thread.runDestination?.existingThreadId, harness.input.threadId);
      assert.equal(followup.checkpointScopes.length, 0);
      assert.equal(harness.worktreeCalls.length, 0);
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect("reuses an existing T3 Cloud owner rather than stealing its provider mapping", () => {
  const harness = cloudHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const cloud = yield* CloudThreads.CloudThreadService;
    const owner = yield* launches.launch({
      ...launchInput({ command: "existing-owner", thread: "existing-owner" }),
      runDestination: harness.snapshot.destination,
      importedNativeThread: {
        ref: {
          driver: ProviderDriverKind.make("codex"),
          nativeId: harness.input.threadId,
          strength: "strong",
        },
      },
    });
    const opened = yield* cloud.open(harness.input);
    assert.equal(opened.threadId, owner.threadId);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    assert.equal((yield* orchestrator.getShellSnapshot()).threads.length, 1);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("preserves account-change failures and creates no local Cloud thread", () => {
  const harness = cloudHarness();
  harness.remote.mockImplementation(
    () => Effect.fail(new CloudChatError({ reason: "accountChanged" })) as never,
  );
  return Effect.gen(function* () {
    const cloud = yield* CloudThreads.CloudThreadService;
    const result = yield* cloud.open(harness.input).pipe(Effect.result);
    assert.equal(result._tag, "Failure");
    if (result._tag === "Failure") assert.equal(result.failure.reason, "accountChanged");
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    assert.equal((yield* orchestrator.getShellSnapshot()).threads.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("queues input behind an external active turn until Cloud reports it terminal", () => {
  const harness = cloudHarness("inProgress");
  return Effect.gen(function* () {
    const cloud = yield* CloudThreads.CloudThreadService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const opened = yield* cloud.open(harness.input);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("cloud-queued"),
      threadId: opened.threadId,
      messageId: MessageId.make("cloud-queued"),
      text: "After that",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "queue_after_active" },
    });
    const queued = yield* threads.getThreadProjection(opened.threadId);
    assert.deepEqual(
      queued.runs.map((run) => run.status),
      ["running", "queued"],
    );
    harness.remote.mockImplementation(() =>
      Effect.succeed({
        ...harness.snapshot,
        turns: harness.snapshot.turns.map((turn) => ({
          ...turn,
          status: "completed",
          completedAt: 200,
        })),
      }),
    );
    const sink = yield* EventSink.EventSinkV2;
    const started = yield* sink.stream({ threadId: opened.threadId }).pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "run.updated" &&
          stored.event.payload.id === queued.runs[1]?.id &&
          stored.event.payload.status === "starting",
      ),
      Stream.runHead,
      Effect.forkChild,
    );
    yield* cloud.open(harness.input);
    yield* Fiber.join(started);
    const completed = yield* threads.getThreadProjection(opened.threadId);
    assert.equal(completed.runs[0]?.status, "completed");
    // The real event listener enqueues the dispatch of the follow-up.
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    assert.isTrue(
      (yield* outbox.listByCommandId(
        CommandId.make(`command:system:start-queued:${queued.runs[1]!.id}`),
      )).some((effect) => effect.request.type === "provider-turn.start"),
    );
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("persists a remote Stop without pretending an imported Cloud turn has ended", () => {
  const harness = cloudHarness("inProgress");
  return Effect.gen(function* () {
    const cloud = yield* CloudThreads.CloudThreadService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const opened = yield* cloud.open(harness.input);
    const stopId = CommandId.make("cloud-stop");
    yield* threads.dispatch({ type: "thread.stop", commandId: stopId, threadId: opened.threadId });
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const effects = yield* outbox.listByCommandId(stopId);
    assert.deepInclude(
      effects.find((effect) => effect.request.type === "cloud-turn.interrupt")?.request,
      {
        type: "cloud-turn.interrupt",
        accountId: harness.input.accountId,
        threadId: harness.input.threadId,
        turnId: "external-turn",
      },
    );
    assert.equal((yield* threads.getThreadProjection(opened.threadId)).runs[0]?.status, "running");
    yield* outbox.reconcileAfterProcessLoss;
    assert.equal(
      (yield* outbox.listByCommandId(stopId)).find(
        (effect) => effect.request.type === "cloud-turn.interrupt",
      )?.status,
      "pending",
    );
    harness.remote.mockImplementation(() =>
      Effect.succeed({
        ...harness.snapshot,
        turns: harness.snapshot.turns.map((turn) => ({
          ...turn,
          status: "interrupted",
          completedAt: 200,
        })),
      }),
    );
    yield* cloud.open(harness.input);
    assert.equal(
      (yield* threads.getThreadProjection(opened.threadId)).runs[0]?.status,
      "interrupted",
    );
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("discovers a later external turn when an idle bound Cloud thread refreshes", () => {
  const harness = cloudHarness();
  return Effect.gen(function* () {
    const cloud = yield* CloudThreads.CloudThreadService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const opened = yield* cloud.open(harness.input);
    harness.remote.mockImplementation(() =>
      Effect.succeed({
        ...harness.snapshot,
        turns: [
          {
            id: "later-turn",
            status: "inProgress",
            startedAt: 300,
            items: [{ id: "later-user", type: "userMessage", content: ["External follow-up"] }],
          },
        ],
      }),
    );
    const refreshed = yield* cloud.open(harness.input);
    assert.equal(refreshed.threadId, opened.threadId);
    const projection = yield* threads.getThreadProjection(opened.threadId);
    assert.deepEqual(
      projection.runs.map((run) => run.status),
      ["completed", "running"],
    );
    assert.equal(projection.messages.at(-1)?.text, "External follow-up");
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("does not import a normal turn accepted before adapter ingestion", () => {
  const harness = cloudHarness();
  return Effect.gen(function* () {
    const cloud = yield* CloudThreads.CloudThreadService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const opened = yield* cloud.open(harness.input);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("cloud-accepting"),
      threadId: opened.threadId,
      messageId: MessageId.make("cloud-accepting"),
      text: "Continue",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "queue_after_active" },
    });
    harness.remote.mockImplementation(() =>
      Effect.succeed({
        ...harness.snapshot,
        turns: [
          {
            id: "accepted-before-ingestion",
            status: "inProgress",
            startedAt: 300,
            items: [{ id: "accepted-input", type: "userMessage", content: ["Continue"] }],
          },
        ],
      }),
    );
    yield* cloud.open(harness.input);
    const projection = yield* threads.getThreadProjection(opened.threadId);
    assert.equal(projection.runs.length, 2);
    assert.isFalse(
      projection.providerTurns.some(
        (turn) => turn.nativeTurnRef?.nativeId === "accepted-before-ingestion",
      ),
    );
    const run = projection.runs[1]!;
    const nativeTurnId = IdAllocator.derive.providerTurn({
      driver: ProviderDriverKind.make("codex"),
      nativeTurnId: "accepted-before-ingestion",
    });
    const sink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    yield* sink.write({
      events: [
        {
          id: EventId.make("normal-adapter-turn"),
          threadId: opened.threadId,
          runId: run.id,
          type: "provider-turn.updated",
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            id: nativeTurnId,
            providerThreadId: run.providerThreadId!,
            nodeId: run.rootNodeId!,
            runAttemptId: run.activeAttemptId,
            nativeTurnRef: {
              driver: ProviderDriverKind.make("codex"),
              nativeId: "accepted-before-ingestion",
              strength: "strong",
            },
            ordinal: 2,
            status: "completed",
            startedAt: now,
            completedAt: now,
          },
        },
        {
          id: EventId.make("normal-adapter-completed"),
          threadId: opened.threadId,
          runId: run.id,
          type: "run.updated",
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: { ...run, status: "completed", completedAt: now },
        },
      ],
    });
    yield* cloud.open(harness.input);
    const refreshed = yield* threads.getThreadProjection(opened.threadId);
    assert.equal(refreshed.runs.length, 2);
    assert.equal(
      refreshed.providerTurns.find((turn) => turn.id === nativeTurnId)?.runAttemptId,
      run.activeAttemptId,
    );
  }).pipe(Effect.scoped, Effect.provide(harness.layer));
});

it.effect("preserves external active work and its queue across runtime recovery", () => {
  const harness = cloudHarness("inProgress");
  const layer = Layer.merge(
    harness.layer,
    ProviderRuntimeRecovery.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerSettings.layerTest(),
          IdAllocator.layer,
          ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(harness.layer)),
        ).pipe(Layer.provideMerge(harness.layer)),
      ),
    ),
  );
  return Effect.gen(function* () {
    const cloud = yield* CloudThreads.CloudThreadService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
    const opened = yield* cloud.open(harness.input);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("cloud-restart-queued"),
      threadId: opened.threadId,
      messageId: MessageId.make("cloud-restart-queued"),
      text: "After restart",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "queue_after_active" },
    });
    yield* recovery.reconcile("shutdown");
    yield* recovery.recover;
    const projection = yield* threads.getThreadProjection(opened.threadId);
    assert.deepEqual(
      projection.runs.map((run) => run.status),
      ["running", "queued"],
    );
    assert.isNotTrue(projection.runs[1]?.queueHeld);
    assert.equal(
      projection.nodes.find((node) => node.runId === projection.runs[0]?.id)?.status,
      "running",
    );
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect("restores Cloud monitoring after restart without an open client", () => {
  const harness = cloudHarness("inProgress");
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const opened = yield* Effect.gen(function* () {
      const cloud = yield* CloudThreads.CloudThreadService;
      return yield* cloud.open(harness.input);
    }).pipe(Effect.provide(CloudThreads.layer), Effect.scoped);
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("cloud-boot-queued"),
      threadId: opened.threadId,
      messageId: MessageId.make("cloud-boot-queued"),
      text: "After restart",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "queue_after_active" },
    });
    const queued = (yield* threads.getThreadProjection(opened.threadId)).runs[1]!;
    harness.remote.mockImplementation(() =>
      Effect.succeed({
        ...harness.snapshot,
        turns: harness.snapshot.turns.map((turn) => ({
          ...turn,
          status: "completed",
          completedAt: 200,
        })),
      }),
    );
    yield* Effect.gen(function* () {
      yield* CloudThreads.CloudThreadService;
      const sink = yield* EventSink.EventSinkV2;
      const started = yield* sink.stream({ threadId: opened.threadId }).pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "run.updated" &&
            stored.event.payload.id === queued.id &&
            stored.event.payload.status === "starting",
        ),
        Stream.runHead,
        Effect.forkChild,
      );
      yield* TestClock.adjust("5 seconds");
      yield* Fiber.join(started);
      const projection = yield* threads.getThreadProjection(opened.threadId);
      assert.deepEqual(
        projection.runs.map((run) => run.status),
        ["completed", "starting"],
      );
    }).pipe(Effect.provide(CloudThreads.layer), Effect.scoped);
  }).pipe(Effect.provide(harness.dependencies), Effect.scoped);
});

it.effect.each([
  { automationOrigin: "t3" },
  { automationOrigin: "external" },
  { automationOrigin: null },
] as const)(
  "keeps recorded origin $automationOrigin after a manual reply",
  ({ automationOrigin }) => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const launch = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = {
        ...launchInput({ command: "origin-create", thread: "origin-thread" }),
        automationOrigin,
      };
      const created = yield* launch.launch(input);
      yield* threads.sendToThread({
        projectId,
        threadId: created.threadId,
        commandId: CommandId.make("origin-manual-reply"),
        messageId: MessageId.make("origin-reply"),
        text: "Continue this conversation",
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "web",
      });
      const projection = yield* threads.getThreadProjection(created.threadId);
      assert.equal(
        (yield* encodeThreadProjection(projection)).thread.automationOrigin,
        automationOrigin,
      );
      assert.equal(
        (yield* threads.getThreadShell(created.threadId))?.automationOrigin,
        automationOrigin,
      );
      assert.equal(
        (yield* threads.getShellSnapshot()).threads[0]?.automationOrigin,
        automationOrigin,
      );
      assert.equal(
        ProjectionStore.threadShellFromProjection(projection).automationOrigin,
        automationOrigin,
      );
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect(
  "Mation replays the exact persisted run after a lost response, including an existing-thread queue",
  () => {
    const harness = makeHarness({ adapters: [adapter, claudeAdapter] });
    const layerMation = MationExecution.layer.pipe(
      Layer.provide(
        ExecutionRequests.layer.pipe(
          Layer.provide(layerEmptyUsageService),
          Layer.provide(Events.layer),
        ),
      ),
      Layer.provide(Layer.succeed(HostProcess.Environment, {})),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(harness.layer))),
      Layer.provide(harness.layer),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(NodeServices.layer),
      Layer.provide(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("mation-test")),
        }),
      ),
    );
    return Effect.gen(function* () {
      const mation = yield* MationExecution.AutomationExecutionService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = {
        title: "Mation test",
        prompt: "Review the inbox",
        target: {
          projectId,
          threadId: null,
          modelSelection: claudeModelSelection,
          runtimeMode: "auto" as const,
          interactionMode: "default" as const,
          workspaceStrategy: { type: "root" as const },
        },
      };
      const first = yield* mation.start("28a58566-9311-44b7-bd60-93a5374d05e8", input);
      const retry = yield* mation.start("28a58566-9311-44b7-bd60-93a5374d05e8", input);
      assert.deepEqual(retry.ref, first.ref);
      const projection = yield* threads.getThreadProjection(first.ref.threadId);
      assert.equal(projection.messages.length, 1);
      assert.equal(projection.runs.length, 1);
      assert.equal(first.ref.runId, projection.runs[0]?.id);
      assert.deepEqual(projection.runs[0]?.modelSelection, claudeModelSelection);
      const boundInput = {
        ...input,
        prompt: "A second review",
        target: { ...input.target, modelSelection, threadId: first.ref.threadId },
      };
      const bound = yield* mation.start("c49f43ba-c472-4875-ad0a-c518683b49ce", boundInput);
      const boundReplay = yield* mation.start("c49f43ba-c472-4875-ad0a-c518683b49ce", boundInput);
      assert.deepEqual(boundReplay.ref, bound.ref);
      assert.equal(bound.ref.threadId, first.ref.threadId);
      assert.notEqual(bound.ref.runId, first.ref.runId);
      const loaded = yield* mation.get("28a58566-9311-44b7-bd60-93a5374d05e8", { projectId });
      assert.equal(loaded.ref.runId, first.ref.runId);
      const afterBound = yield* threads.getThreadProjection(first.ref.threadId);
      assert.equal(afterBound.runs.length, 2);
      assert.deepEqual(
        afterBound.runs.find((run) => run.id === bound.ref.runId)?.modelSelection,
        claudeModelSelection,
      );
      assert.deepEqual(afterBound.thread.modelSelection, claudeModelSelection);
      const conflict = yield* mation
        .start("28a58566-9311-44b7-bd60-93a5374d05e8", {
          ...input,
          prompt: "Changed after submission",
        })
        .pipe(Effect.flip);
      assert.equal(conflict._tag, "MationConflictError");
      const publish = yield* mation
        .assertCaller("28a58566-9311-44b7-bd60-93a5374d05e8", {
          threadId: first.ref.threadId,
          runId: bound.ref.runId,
        })
        .pipe(Effect.flip);
      assert.equal(publish._tag, "MationConflictError");
    }).pipe(Effect.provide(Layer.mergeAll(harness.layer, layerMation)));
  },
);

it.effect.each([false, true])(
  "generic execution replays caller-owned persisted identities without a replacement run, legacy=%s",
  (legacy) => {
    const harness = makeHarness();
    const requests = ExecutionRequests.layer.pipe(
      Layer.provide(layerEmptyUsageService),
      Layer.provide(Events.layer),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(harness.layer))),
      Layer.provide(harness.layer),
      Layer.provide(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(EnvironmentId.make("execution-test")),
        }),
      ),
    );
    return Effect.gen(function* () {
      const execution = yield* ExecutionRequests.ExecutionRequestService;
      const launch = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const commandId = CommandId.make("mation:28a58566-9311-44b7-bd60-93a5374d05e8");
      const threadId = ThreadId.make("mation-28a58566-9311-44b7-bd60-93a5374d05e8");
      const messageId = MessageId.make("mation-message:28a58566-9311-44b7-bd60-93a5374d05e8");
      const target = {
        projectId,
        threadId: null,
        modelSelection,
        runtimeMode: "auto" as const,
        interactionMode: "default" as const,
        workspaceStrategy: { type: "root" as const },
      };
      // This execution predates the generic request service, as an already-accepted client launch.
      yield* launch.launch({
        commandId,
        threadId,
        projectId,
        title: "Existing execution",
        modelSelection,
        runtimeMode: "auto",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        ...(legacy
          ? {}
          : {
              initialMessage: {
                messageId,
                text: "Read the existing instructions",
                attachments: [],
              },
            }),
        createdBy: "system",
        creationSource: "server",
      });
      if (legacy)
        yield* threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${commandId}:initial-message`),
          threadId,
          messageId,
          text: "Read the existing instructions",
          attachments: [],
          createdBy: "system",
          creationSource: "server",
          dispatchMode: { type: "start_immediately" },
        });
      const lookup = { projectId, threadId, messageId };
      const accepted = yield* execution.get(commandId, lookup);
      const input = {
        title: "Existing execution",
        prompt: "Read the existing instructions",
        target,
        threadId,
        messageId,
      };
      const replay = yield* execution.start(commandId, input);
      assert.deepEqual(replay.ref, accepted.ref);
      assert.equal((yield* threads.getThreadProjection(threadId)).messages.length, 1);
      assert.equal((yield* threads.getThreadProjection(threadId)).runs.length, 1);
      const nextId = CommandId.make("another-client:request-two");
      const nextMessage = MessageId.make("another-client:message-two");
      const next = {
        ...input,
        messageId: nextMessage,
        prompt: "Continue in this chat",
        target: { ...target, threadId },
      };
      const continued = yield* execution.start(nextId, next);
      assert.deepEqual((yield* execution.start(nextId, next)).ref, continued.ref);
      assert.equal(continued.ref.threadId, threadId);
      assert.notEqual(continued.ref.runId, accepted.ref.runId);
      assert.deepEqual((yield* execution.get(commandId, lookup)).ref, accepted.ref);
      const conflict = yield* execution
        .start(commandId, { ...input, prompt: "A different payload" })
        .pipe(Effect.flip);
      assert.equal(conflict._tag, "ExecutionConflictError");
      const wrongProject = yield* execution
        .get(commandId, { ...lookup, projectId: ProjectId.make("other-project") })
        .pipe(Effect.flip);
      assert.equal(wrongProject._tag, "ExecutionConflictError");
      const wrongThread = yield* execution
        .get(commandId, { ...lookup, threadId: ThreadId.make("foreign-thread") })
        .pipe(Effect.flip);
      assert.equal(wrongThread._tag, "ExecutionConflictError");
      yield* execution.assertCaller(messageId, { threadId, runId: accepted.ref.runId });
      const wrongRun = yield* execution
        .assertCaller(messageId, { threadId, runId: continued.ref.runId })
        .pipe(Effect.flip);
      assert.equal(wrongRun._tag, "ExecutionConflictError");
      const projection = yield* threads.getThreadProjection(threadId);
      assert.equal(projection.messages.length, 2);
      assert.equal(projection.runs.length, 2);
      const changedIdentity = yield* execution
        .get(commandId, { ...lookup, messageId: nextMessage })
        .pipe(Effect.flip);
      assert.equal(changedIdentity._tag, "ExecutionConflictError");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM orchestration_v2_projection_messages WHERE message_id = ${messageId}`;
      const missing = yield* execution.get(commandId, lookup).pipe(Effect.flip);
      assert.equal(missing._tag, "ExecutionConflictError");
      const missingReplay = yield* execution.start(commandId, input).pipe(Effect.flip);
      assert.equal(missingReplay._tag, "ExecutionConflictError");
      assert.equal((yield* threads.getThreadProjection(threadId)).runs.length, 2);
    }).pipe(Effect.provide(Layer.mergeAll(harness.layer, requests)));
  },
);
