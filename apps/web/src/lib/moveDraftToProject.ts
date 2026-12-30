import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { hasPendingKeys } from "../components/chat/pendingKeys";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import { carryFanoutSelections } from "../components/chat/useDraftEnvironmentRouting";
import {
  composerDraftHasUserContent,
  composerTargetKey,
  type DraftId,
  useComposerDraftStore,
} from "../composerDraftStore";
import { isProjectMissing } from "../state/entities";
import { getClientSettings } from "../hooks/useSettings";
import { hasActiveVoiceInput } from "../speech/voiceInputSession";
import { trackPendingWorkspaceDefault } from "./draftWorkspaceDefaults";
import { retargetDraftWorkspace } from "./retargetDraftWorkspace";
import { seedDraftModelSelection } from "./seedDraftModelSelection";

/**
 * Moves an unsent draft with content, preparing images, pending keys or active dictation to
 * `project`. For an empty draft with none of these, the caller should open the project's own
 * draft to avoid replacing it and stranding browser tabs on it.
 */
export function moveDraftToProject(draftId: DraftId, project: EnvironmentProject): boolean {
  const store = useComposerDraftStore.getState();
  const session = store.getDraftSession(draftId);
  const draft = store.getComposerDraft(draftId);
  if (
    session === null ||
    session.promotedTo != null ||
    (session.environmentId !== project.environmentId &&
      pastedSecretReferenceFiles(draft?.prompt ?? "").length > 0) ||
    (!composerDraftHasUserContent(draft) &&
      countPreparingComposerImages(composerTargetKey(draftId)) === 0 &&
      !hasPendingKeys(composerTargetKey(draftId)) &&
      !hasActiveVoiceInput(composerTargetKey(draftId)))
  ) {
    return false;
  }
  const projectRef = scopeProjectRef(project.environmentId, project.id);
  const logicalProjectKey = deriveLogicalProjectKeyFromSettings(
    project,
    selectProjectGroupingSettings(getClientSettings()),
  );
  const preference = store.lastRunDestinationByProject[logicalProjectKey];
  store.setLogicalProjectDraftThreadId(logicalProjectKey, projectRef, draftId, {
    isProjectMissing,
  });
  const moved = store.getDraftSession(draftId);
  const destinationRef = moved ? scopeProjectRef(moved.environmentId, moved.projectId) : projectRef;
  carryFanoutSelections(session, destinationRef.environmentId);
  if (
    moved !== null &&
    moved.runDestination === null &&
    !(
      preference?.workspace &&
      preference.environmentId === moved.environmentId &&
      preference.projectId === moved.projectId
    ) &&
    (session.environmentId !== moved.environmentId || session.projectId !== moved.projectId)
  ) {
    const current = { envMode: moved.envMode, startFromOrigin: moved.startFromOrigin };
    // A send waits on this; a read stuck on a reconnecting machine falls back to no project file.
    trackPendingWorkspaceDefault(
      draftId,
      destinationRef,
      current,
      retargetDraftWorkspace(session, destinationRef, AbortSignal.timeout(5_000)).then(
        (workspace) => ({
          ...current,
          ...workspace,
        }),
      ),
    );
  }
  seedDraftModelSelection(draftId, destinationRef);
  return true;
}
