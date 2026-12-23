import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";

type ThreadAttentionSource = Partial<
  Pick<
    OrchestrationV2ThreadShell,
    | "createdBy"
    | "automationOrigin"
    | "externalAttention"
    | "scheduledTaskId"
    | "runDestination"
    | "pendingRuntimeRequest"
    | "hasEmailReview"
    | "status"
    | "settledOverride"
  >
>;

export function threadNeedsUserAttention(thread: ThreadAttentionSource): boolean {
  return (
    thread.externalAttention === true ||
    thread.hasEmailReview === true ||
    (thread.pendingRuntimeRequest != null &&
      thread.pendingRuntimeRequest.kind !== "auth_refresh") ||
    (thread.status === "failed" && thread.settledOverride !== "settled")
  );
}

/** Inbox visibility does not stop or settle the underlying automation. */
export function isAutomaticThread(thread: ThreadAttentionSource): boolean {
  return (
    !threadNeedsUserAttention(thread) &&
    // Older servers infer a null origin when a timer fires in an existing chat.
    ((thread.automationOrigin !== undefined &&
      (thread.automationOrigin !== null ||
        (thread.createdBy !== "user" && thread.createdBy !== "agent"))) ||
      thread.runDestination?.origin === "automatic")
  );
}
