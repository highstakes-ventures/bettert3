import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ChatExpiryReservations from "../mation/ChatExpiryReservations.ts";
import { ExecutionLifecyclePolicy } from "../orchestration-v2/ExecutionLifecyclePolicy.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as Settings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";

const DAY_MS = 86_400_000;

type LimitRecoverySettings = Pick<
  ServerSettings,
  "autoResumeLimitedThreads" | "snoozeLimitedThreads"
>;

export const make = Effect.fn("AutomaticChatExpiry.make")(function* (options: {
  readonly heldForLimitRecovery: (
    thread: OrchestrationV2ThreadShell,
    now: number,
    settings: LimitRecoverySettings,
  ) => boolean;
}) {
  const settingsService = yield* Settings.ServerSettingsService;
  const engine = yield* Orchestrator.OrchestratorV2;
  const scheduledTasks = yield* ScheduledTasks.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;
  const expiry = yield* ChatExpiryReservations.ChatExpiryReservations;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const terminals = yield* TerminalManager.TerminalManager;
  const lifecyclePolicy = yield* Effect.serviceOption(ExecutionLifecyclePolicy);

  let automaticChatExpiryCursor: ProjectionStore.AutomaticChatExpiryCursor | undefined;

  return Effect.fn("StorageCleanup.expireAutomaticChats")(function* (now: number) {
    if (expiry === null) return;
    const pending = yield* expiry.pending;
    const liveTerminals = Map.groupBy(
      yield* terminals.listMetadata,
      (terminal) => terminal.threadId,
    );
    const hasLiveTerminal = (threadId: ThreadId) =>
      [...(liveTerminals.get(threadId)?.values() ?? [])].some(
        (terminal) => terminal.status === "starting" || terminal.status === "running",
      );
    const activeLeaseThreadIds = Option.isSome(lifecyclePolicy)
      ? yield* lifecyclePolicy.value
          .listActiveManagedLeaseThreadIds(now)
          .pipe(Effect.orElseSucceed(() => new Set<ThreadId>()))
      : new Set<ThreadId>();
    const completeReservation = Effect.fn("StorageCleanup.completeChatExpiry")(
      function* (threadId: ThreadId, token: string) {
        const thread = yield* projections.findThread(threadId);
        const settings = yield* settingsService.getSettings;
        const days = settings.storageCleanup.automaticChatsAfterDays;
        let deleted = thread === null || thread.deletedAt !== null;
        if (
          !deleted &&
          days != null &&
          !hasLiveTerminal(threadId) &&
          !activeLeaseThreadIds.has(threadId)
        ) {
          const shell = yield* projections.getThreadShell(threadId);
          if (shell !== null && !options.heldForLimitRecovery(shell, now, settings)) {
            const commandId = CommandId.make(`automatic-chat-retention:${yield* random.uuidV4()}`);
            deleted =
              (yield* terminals.withIdleThread(
                threadId,
                engine.expireAutomaticChat(
                  threadId,
                  DateTime.makeUnsafe(now - days * DAY_MS),
                  commandId,
                ),
              )) === true;
          }
        }
        yield* expiry.finish(threadId, token, deleted);
        return deleted;
      },
      Effect.catch((cause) =>
        Effect.logWarning("Automatic chat deletion failed", { cause }).pipe(Effect.as(false)),
      ),
    );
    let expired = 0;
    for (const { threadId, token } of pending) {
      // Reconcile the previous attempt. A later delete requires a new reservation.
      yield* Effect.gen(function* () {
        const thread = yield* projections.findThread(threadId);
        yield* expiry.finish(threadId, token, thread === null || thread.deletedAt !== null);
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Automatic chat expiry reconciliation failed", { cause }),
        ),
      );
    }
    const days = (yield* settingsService.getSettings).storageCleanup.automaticChatsAfterDays;
    if (days == null) return;
    const { tasks } = yield* scheduledTasks.list();
    const excluded = [
      ...pending.map(({ threadId }) => threadId),
      ...tasks.flatMap(({ threadId }) => (threadId === null ? [] : [threadId])),
      ...[...liveTerminals.keys()].map((id) => ThreadId.make(id)).filter(hasLiveTerminal),
      ...activeLeaseThreadIds,
    ];
    const { threadIds: candidates, nextCursor } = yield* projections.listExpiredAutomaticChats(
      DateTime.makeUnsafe(now - days * DAY_MS),
      undefined,
      excluded,
      automaticChatExpiryCursor,
    );
    for (const threadId of candidates) {
      if ((yield* settingsService.getSettings).storageCleanup.automaticChatsAfterDays !== days)
        break;
      if (hasLiveTerminal(threadId)) continue;
      const token = yield* expiry.reserve(threadId);
      if (token !== null && (yield* completeReservation(threadId, token))) expired++;
      yield* Effect.yieldNow;
    }
    automaticChatExpiryCursor = nextCursor;
    if (expired > 0) yield* Effect.logInfo("Expired automatic chats", { count: expired });
  });
});
