import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

export type ThreadAttentionSource = Partial<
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

/** Pure provenance: whether the thread originated from an automation, independent of current attention. */
export function hasAutomaticOrigin(thread: ThreadAttentionSource): boolean {
  // Older servers infer a null origin when a timer fires in an existing chat.
  return (
    (thread.automationOrigin !== undefined &&
      (thread.automationOrigin !== null ||
        (thread.createdBy !== "user" && thread.createdBy !== "agent"))) ||
    thread.runDestination?.origin === "automatic"
  );
}

export function threadNeedsUserAttention(thread: ThreadAttentionSource): boolean {
  return (
    thread.externalAttention === true ||
    thread.hasEmailReview === true ||
    (thread.pendingRuntimeRequest != null &&
      thread.pendingRuntimeRequest.kind !== "auth_refresh") ||
    (thread.status === "failed" && thread.settledOverride !== "settled")
  );
}

/** Background automatic thread: automatic provenance with no active reason to surface in the human inbox. */
export function isBackgroundAutomaticThread(thread: ThreadAttentionSource): boolean {
  return !threadNeedsUserAttention(thread) && hasAutomaticOrigin(thread);
}

/** Compatibility alias for `isBackgroundAutomaticThread`. */
export const isAutomaticThread = isBackgroundAutomaticThread;
