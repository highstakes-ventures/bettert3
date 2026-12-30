import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { CodexCloudDestination } from "@t3tools/contracts/cloudChats";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ShellSnapshot } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection } from "@t3tools/shared/model";
import * as Atom from "effect/reactivity/Atom";
import { useLayoutEffect, type RefObject } from "react";

import {
  deriveEffectiveComposerModelState,
  useComposerDraftModelState,
  useComposerDraftStore,
  type ComposerThreadTarget,
  type DraftId,
} from "~/composerDraftStore";
import { resolveComposerProviderSelection } from "~/components/ChatView.logic";
import { ReleaseStudioAutoOpen } from "~/components/marketing/ReleaseStudioPanel";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { useRightPanelStore } from "~/rightPanelStore";
import { cloudChats } from "~/state/cloudChats";
import { useEnvironmentQuery } from "~/state/query";
import { threadEnvironment, useEnvironmentThread } from "~/state/threads";

const EMPTY_HANDOFF_SHELL_ATOM = Atom.make<OrchestrationV2ShellSnapshot | null>(null);

export function useSyncThreadModelSelection(input: {
  composerDraftTarget: ComposerThreadTarget;
  environmentId: EnvironmentId;
  routeThreadDetailRef: ScopedThreadRef | null;
  serverThread: EnvironmentThreadShell | null;
  serverProjection: NonNullable<
    Parameters<ReturnType<typeof useComposerDraftStore.getState>["syncThreadModelSelection"]>[2]
  >["projection"];
  composerSelectedModelSelection: ModelSelection | null;
  composerModelSelectionExplicit: boolean;
}): void {
  const composerAcceptedModelSelection = useComposerDraftStore(
    (store) => store.getComposerDraft(input.composerDraftTarget)?.acceptedModelSelection,
  );
  const shellSequence = useAtomValue(
    composerAcceptedModelSelection
      ? threadEnvironment.snapshotAtom(input.environmentId)
      : EMPTY_HANDOFF_SHELL_ATOM,
    (snapshot) => snapshot?.snapshotSequence ?? null,
  );
  const detailSequence = useEnvironmentThread(
    composerAcceptedModelSelection ? (input.routeThreadDetailRef?.environmentId ?? null) : null,
    composerAcceptedModelSelection ? (input.routeThreadDetailRef?.threadId ?? null) : null,
  ).lastAppliedSequence;
  const syncThreadModelSelection = useComposerDraftStore((store) => store.syncThreadModelSelection);
  // The store reads the saved picker state inside syncThreadModelSelection.
  // Include it in this snapshot so changing a saved choice triggers reconciliation.
  const threadModelSelectionSync = {
    serverThread: input.serverThread,
    composerSelectedModelSelection: input.composerSelectedModelSelection,
    composerModelSelectionExplicit: input.composerModelSelectionExplicit,
    composerAcceptedModelSelection,
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles persistent composer choices with external shell and timeline subscriptions
  useLayoutEffect(() => {
    const { serverThread } = threadModelSelectionSync;
    // A queued edit has its own draft and must leave the thread's pending send alone.
    if (!serverThread || typeof input.composerDraftTarget === "string") return;
    syncThreadModelSelection(
      scopeThreadRef(serverThread.environmentId, serverThread.id),
      serverThread.modelSelection,
      {
        shellSequence,
        shellLatestRun: serverThread.latestRun,
        projection: input.serverProjection,
        projectionSequence: input.serverProjection ? detailSequence : null,
      },
    );
  }, [
    threadModelSelectionSync,
    input.composerDraftTarget,
    shellSequence,
    input.serverProjection,
    detailSequence,
    syncThreadModelSelection,
  ]);
}

export function usePendingHandoffSelection(input: {
  composerDraftTarget: ComposerThreadTarget;
  providerInstanceEntries: readonly ProviderInstanceEntry[];
  selectedProviderByThreadId: ProviderInstanceId | null | undefined;
  activeThread:
    | {
        readonly modelSelection: ModelSelection;
        readonly activeProviderThreadId?: string | null | undefined;
      }
    | undefined;
  activeRuntime:
    | { readonly providerInstanceId?: ProviderInstanceId | null | undefined }
    | null
    | undefined;
  activeProjectDefaultModelSelection: ModelSelection | null | undefined;
  modelPickerLockedProvider: ServerProvider["driver"] | null;
  providerStatuses: readonly ServerProvider[];
  selectedProvider: ServerProvider["driver"];
  settings: Parameters<typeof deriveEffectiveComposerModelState>[0]["settings"];
}): ModelSelection | null {
  const handoffProviderEntry = resolveComposerProviderSelection({
    entries: input.providerInstanceEntries,
    candidateInstanceIds: [
      input.selectedProviderByThreadId,
      input.activeThread?.modelSelection.instanceId,
      input.activeRuntime?.providerInstanceId,
      input.activeProjectDefaultModelSelection?.instanceId,
    ],
    lockedProvider: input.modelPickerLockedProvider,
    lockedInstanceId:
      input.activeRuntime?.providerInstanceId ?? input.activeThread?.modelSelection.instanceId,
  }).selectedProviderEntry;
  const handoffDraftModelState = useComposerDraftModelState(input.composerDraftTarget);
  const { selectedModel: resolvedHandoffModel } = deriveEffectiveComposerModelState({
    draft: handoffDraftModelState,
    threadStarted: input.activeThread?.activeProviderThreadId != null,
    providers: input.providerStatuses,
    selectedProvider: handoffProviderEntry?.driverKind ?? input.selectedProvider,
    selectedInstanceId: handoffProviderEntry?.instanceId ?? null,
    threadModelSelection: input.activeThread?.modelSelection,
    projectModelSelection: input.activeProjectDefaultModelSelection,
    settings: input.settings,
  });
  return handoffProviderEntry
    ? createModelSelection(handoffProviderEntry.instanceId, resolvedHandoffModel)
    : null;
}

export function useChatCloudRunContext(input: {
  environmentId: EnvironmentId;
  draftId: DraftId | null;
  runDestination: CodexCloudDestination | null;
  selectedProvider: ServerProvider["driver"];
  activeProviderInstanceId: ProviderInstanceId | null;
  envLocked: boolean;
  sendInFlightRef: RefObject<boolean>;
}) {
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const cloudDestinationsQuery = useEnvironmentQuery(
    input.selectedProvider === "codex" && input.activeProviderInstanceId && input.draftId
      ? cloudChats.destinations({
          environmentId: input.environmentId,
          input: { instanceId: input.activeProviderInstanceId },
        })
      : null,
  );
  const onCloudDestinationChange = (destination: CodexCloudDestination) => {
    if (!input.draftId || input.envLocked || input.sendInFlightRef.current) return;
    setDraftThreadContext(input.draftId, {
      runDestination: destination,
      environmentSelection: "manual",
      loadBalancedEnvironmentId: null,
      branch: null,
      worktreePath: null,
      envMode: "local",
      startFromOrigin: false,
    });
  };
  return {
    cloudDestinations: cloudDestinationsQuery.data?.destinations,
    runDestination: input.runDestination,
    onCloudDestinationChange,
  };
}

export function getChatMarketingPanelProps(
  isServerThread: boolean,
  activeThreadRef: ScopedThreadRef,
) {
  return {
    onAddMarketing: () => useRightPanelStore.getState().open(activeThreadRef, "marketing"),
    marketingAvailable: isServerThread && activeThreadRef.threadId.startsWith("marketing-release:"),
  };
}

export function ChatViewMarketingAutoOpen({
  environmentId,
  activeThreadRef,
}: {
  environmentId: EnvironmentId;
  activeThreadRef: ScopedThreadRef | null;
}) {
  if (!activeThreadRef) return null;
  return (
    <ReleaseStudioAutoOpen environmentId={environmentId} threadId={activeThreadRef.threadId} />
  );
}
