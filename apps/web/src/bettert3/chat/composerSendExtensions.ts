import type { AcceptedModelSelection } from "@t3tools/client-runtime/handoff";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { CodexCloudDestination, MessageId, ModelSelection } from "@t3tools/contracts";
import { msg } from "gt-react";

import { useComposerDraftStore, type ComposerThreadTarget } from "~/composerDraftStore";
import type { MessageResolver } from "~/i18n/messages";

type ThreadStructureRow = ThreadStructure["visibleTurnItems"][number];

/**
 * Changes when the agent may have changed the workspace, so file views refresh. File tools are
 * explicit; completed commands are included because a shell command can mutate the workspace
 * without reporting the paths it touched.
 */
export function deriveWorkspaceMutationId(
  visibleTurnItems: ReadonlyArray<ThreadStructureRow>,
  latestCheckpointCompletedAt: string | null,
) {
  let itemId: string | null = null;
  for (let index = visibleTurnItems.length - 1; index >= 0; index -= 1) {
    const item = visibleTurnItems[index]?.item;
    if (!item) continue;
    if (item.type !== "command_execution" && item.type !== "file_change") continue;
    if (item.status === "pending" || item.status === "running" || item.status === "waiting") {
      continue;
    }
    itemId = item.id;
    break;
  }
  return itemId === null && latestCheckpointCompletedAt === null
    ? null
    : JSON.stringify([itemId, latestCheckpointCompletedAt]);
}

/** Tie draft acknowledgement to the actual accepted command result. */
export async function awaitComposerTurnAcceptance<A extends object, E>(input: {
  readonly startPromise: Promise<AtomCommandResult<A, E>>;
  readonly threadRef: ComposerThreadTarget;
  readonly submittedExplicitSelection: ModelSelection | undefined;
  readonly sentSelection: ModelSelection;
  readonly messageId: MessageId;
  readonly acknowledge: (
    threadRef: ComposerThreadTarget,
    submitted: ModelSelection,
    accepted?: AcceptedModelSelection,
  ) => void;
}): Promise<AtomCommandResult<A, E>> {
  const result = await input.startPromise;
  if (result._tag === "Success" && input.submittedExplicitSelection) {
    // Launch replies include the new projection but no sequence. Its message
    // run still proves acceptance once the thread subscription catches up.
    const accepted: AcceptedModelSelection = {
      messageId: input.messageId,
      sequence:
        "sequence" in result.value && typeof result.value.sequence === "number"
          ? result.value.sequence
          : 0,
      selection: input.sentSelection,
    };
    input.acknowledge(input.threadRef, input.submittedExplicitSelection, accepted);
  }
  return result;
}

export function readSubmittedExplicitModelSelection(
  composerDraftTarget: ComposerThreadTarget,
): ModelSelection | undefined {
  const submittedDraft = useComposerDraftStore.getState().getComposerDraft(composerDraftTarget);
  return submittedDraft?.modelSelectionExplicit && submittedDraft.activeProvider
    ? submittedDraft.modelSelectionByProvider[submittedDraft.activeProvider]
    : undefined;
}

export function validateCloudRunDestinationSend(
  runDestination: CodexCloudDestination | null,
  sendCtx: {
    readonly selectedProvider: string;
    readonly files: readonly unknown[];
    readonly terminalContexts: readonly unknown[];
    readonly reviewComments: readonly unknown[];
    readonly previewAnnotations: readonly unknown[];
    readonly threadContexts: readonly unknown[];
  },
  hasUnsupportedExtraContext: boolean,
  resolve: MessageResolver,
): string | null {
  if (
    !runDestination ||
    (sendCtx.selectedProvider === "codex" &&
      sendCtx.files.length === 0 &&
      sendCtx.terminalContexts.length === 0 &&
      sendCtx.reviewComments.length === 0 &&
      sendCtx.previewAnnotations.length === 0 &&
      sendCtx.threadContexts.length === 0 &&
      !hasUnsupportedExtraContext)
  ) {
    return null;
  }
  return resolve(
    msg(
      "Codex Cloud supports one Codex model with text and images. Remove files and local context to send.",
    ),
  );
}

export function resolveCreateThreadBetterT3Fields(
  activeProject: { readonly sections?: ReadonlyArray<{ readonly id: string }> | undefined },
  draftThread: { readonly sectionId?: string | null | undefined } | null | undefined,
  runDestination: CodexCloudDestination | null,
  activeThreadBranch: string | null,
  worktreePath: string | null,
): {
  readonly sectionId: string | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly runDestination?: CodexCloudDestination;
} {
  return {
    sectionId: activeProject.sections?.some((section) => section.id === draftThread?.sectionId)
      ? (draftThread?.sectionId ?? null)
      : null,
    branch: runDestination ? null : activeThreadBranch,
    worktreePath: runDestination ? null : worktreePath,
    ...(runDestination ? { runDestination } : {}),
  };
}
