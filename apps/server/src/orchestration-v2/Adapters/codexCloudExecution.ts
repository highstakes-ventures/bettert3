import {
  ProviderDriverKind,
  type ChatAttachment,
  type ProviderInstanceId,
  type ProviderSessionId,
  type ProviderTurnId,
} from "@t3tools/contracts";
import type * as CodexClient from "effect-codex-app-server/client";
import type * as CodexSchema from "effect-codex-app-server/schema";
import { isProviderNativeImageAttachment } from "@t3tools/provider-core/server/attachmentPrompt";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import type * as CodexCloudChats from "../../provider/CodexCloudChats.ts";

export function codexTicketRefinementAdditionalContext(
  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy,
) {
  return runtimePolicy.ticketRefinement
    ? {
        t3_ticket_refinement: {
          kind: "application" as const,
          value:
            "This is a ticket refinement chat. Repository changes and implementation launches are disabled, including through research children. The only permitted mutation is saving this chat's ticket through t3_workflow_update or t3_workflow_result, which is allowed in Plan mode. Keep research delegation read-only in the shared checkout. When refinement is ready, ask the user to use Approve to start its separate implementation chat.",
        },
      }
    : {};
}

export function codexTicketRefinementMcpServerConfig(
  runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy | undefined,
) {
  return runtimePolicy?.ticketRefinement
    ? {
        default_tools_approval_mode: "writes",
        tools: {
          t3_workflow_update: { approval_mode: "approve" },
          t3_workflow_result: { approval_mode: "approve" },
        },
      }
    : {};
}

export function codexBridgeShellEnv(
  t3Server: {
    readonly url: string;
    readonly http_headers: { readonly Authorization: string };
  },
  selfInvocation: SelfInvocation,
): Record<string, Schema.Json> {
  // The shared app-server serves many chats. Keep bridge credentials
  // in this thread's shell settings rather than its process environment.
  return {
    "shell_environment_policy.set.T3_ACP_MCP_ENDPOINT": t3Server.url,
    "shell_environment_policy.set.T3_ACP_MCP_AUTHORIZATION": t3Server.http_headers.Authorization,
    "shell_environment_policy.set.T3_ACP_MCP_NODE": selfInvocation.command,
    ...(selfInvocation.entrypoint === undefined
      ? {}
      : { "shell_environment_policy.set.T3_ACP_MCP_ENTRYPOINT": selfInvocation.entrypoint }),
  };
}

export function openCloudCodexClient(
  cloud: CodexCloudChats.CodexCloudChats["Service"],
  input: {
    readonly runDestination: NonNullable<
      ProviderAdapter.ProviderAdapterV2RuntimePolicy["runDestination"]
    >;
    readonly instanceId: ProviderInstanceId;
    readonly providerSessionId: ProviderSessionId;
  },
) {
  return cloud.openClient(input.runDestination, input.instanceId).pipe(
    Effect.mapError(
      (cause) =>
        new ProviderAdapter.ProviderAdapterOpenSessionError({
          driver: ProviderDriverKind.make("codex"),
          providerSessionId: input.providerSessionId,
          cause,
        }),
    ),
  );
}

export function makeResolveCodexRuntimePolicy<E>(deps: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly decodeTurnSandboxPolicy: (
    sandboxPolicy: unknown,
  ) => Effect.Effect<CodexSchema.V2TurnStartParams__SandboxPolicy | null | undefined, E>;
}) {
  // Codex rejects symlinked sandbox roots, including aliases inherited by old tasks.
  // Resolve missing writable directories through their nearest existing parent.
  const resolvePath: FileSystem.FileSystem["realPath"] = (value) =>
    deps.fileSystem.realPath(value).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "NotFound" && deps.path.dirname(value) !== value,
        () =>
          resolvePath(deps.path.dirname(value)).pipe(
            Effect.map((parent) => deps.path.join(parent, deps.path.basename(value))),
          ),
      ),
    );
  return Effect.fnUntraced(function* (policy: ProviderAdapter.ProviderAdapterV2RuntimePolicy) {
    // Cloud paths belong to the remote filesystem, never the T3 host.
    if (policy.runDestination) return policy;
    const cwd = policy.cwd === null ? null : yield* resolvePath(policy.cwd);
    if (policy.sandboxPolicy === undefined) return { ...policy, cwd };
    const sandboxPolicy = yield* deps.decodeTurnSandboxPolicy(policy.sandboxPolicy);
    return {
      ...policy,
      cwd,
      sandboxPolicy:
        sandboxPolicy?.type === "workspaceWrite" && sandboxPolicy.writableRoots !== undefined
          ? {
              ...sandboxPolicy,
              writableRoots: yield* Effect.forEach(sandboxPolicy.writableRoots, resolvePath),
            }
          : sandboxPolicy,
    };
  });
}

export function createCloudNotificationGate(
  transportClient: CodexClient.CodexAppServerClient["Service"],
  isCloud: boolean,
) {
  const pendingCloudNotifications = new Map<
    string,
    { readonly owner: unknown; readonly notifications: Array<Effect.Effect<void>> }
  >();
  const client: CodexClient.CodexAppServerClient["Service"] = isCloud
    ? {
        ...transportClient,
        handleServerNotification: (method, handler) =>
          transportClient.handleServerNotification(method, (payload) =>
            Effect.suspend(() => {
              const pending =
                "threadId" in payload && typeof payload.threadId === "string"
                  ? pendingCloudNotifications.get(payload.threadId)
                  : undefined;
              if (pending !== undefined) {
                // The input reader must reach the start reply before these callbacks run.
                pending.notifications.push(handler(payload).pipe(Effect.ignore));
                return Effect.void;
              }
              return handler(payload);
            }),
          ),
      }
    : transportClient;
  return {
    client,
    beginTurnStart: (threadId: string, owner: unknown) => {
      const notifications: Array<Effect.Effect<void>> = [];
      if (isCloud) pendingCloudNotifications.set(threadId, { owner, notifications });
      return notifications;
    },
    clear: (threadId: string, owner?: unknown) => {
      const entry = pendingCloudNotifications.get(threadId);
      if (entry !== undefined && (owner === undefined || entry.owner === owner)) {
        pendingCloudNotifications.delete(threadId);
      }
    },
  };
}

/**
 * Runs a Cloud `turn/start` in the session scope so interrupting the caller
 * (e.g. Stop during start) keeps the start reply correlated, retains buffered
 * notifications until registration, and always runs cleanup on exit.
 */
export const runCorrelatedCloudTurnStart = Effect.fn("CodexAdapterV2.runCorrelatedCloudTurnStart")(
  function* <A, E, R>(
    scope: Scope.Scope,
    effect: Effect.Effect<A, E, R>,
    cleanup: Effect.Effect<void>,
  ) {
    const fiber = yield* effect.pipe(
      Effect.ensuring(cleanup),
      Effect.exit,
      Effect.forkIn(scope, { startImmediately: true }),
    );
    const exit = yield* Fiber.join(fiber);
    return yield* exit;
  },
);

export function cloudTurnAttachments(
  isCloud: boolean,
  attachments: ReadonlyArray<ChatAttachment>,
): ReadonlyArray<ChatAttachment> {
  return isCloud
    ? attachments.filter((attachment) => !isProviderNativeImageAttachment(attachment))
    : attachments;
}

export function shouldIgnoreCloudTurnStarted(input: {
  readonly isCloud: boolean;
  readonly turnId: string;
  readonly hasPendingRootTurn: boolean;
  readonly goalHold:
    | {
        readonly context: {
          readonly nativeTurnId: string;
          readonly providerTurnId: ProviderTurnId;
        };
      }
    | undefined;
  readonly settledTurns: ReadonlyMap<string, unknown>;
  readonly continuedRuns: ReadonlyMap<
    ProviderTurnId,
    ReadonlyArray<{ readonly nativeTurnId: string }>
  >;
}): boolean {
  // Cloud replays older starts. The start reply owns the requested turn;
  // after it completes, a held goal can own a new continuation instead.
  if (!input.isCloud) return false;
  if (input.hasPendingRootTurn && input.goalHold === undefined) return true;
  return (
    input.settledTurns.has(input.turnId) ||
    input.goalHold?.context.nativeTurnId === input.turnId ||
    (input.goalHold !== undefined &&
      Boolean(
        input.continuedRuns
          .get(input.goalHold.context.providerTurnId)
          ?.some((turn) => turn.nativeTurnId === input.turnId),
      ))
  );
}
