import {
  acceptedModelSelectionPending,
  type AcceptedModelSelection,
  type AcceptedModelSelectionEvidence,
} from "@t3tools/client-runtime/handoff";
import {
  CodexCloudDestination,
  MessageId,
  ModelSelection,
  type ProviderInstanceId,
  type ProviderOptionSelection,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import type { DeepMutable } from "effect/Types";

import type {
  ComposerThreadDraftState,
  ComposerThreadTarget,
  DraftSessionState,
} from "~/composerDraftStore";
import {
  isRunDestinationPreferences,
  rememberDraftDestination,
  rememberNewDraftDestination,
  resolveDraftDestination,
  restoreLocalWorkspace,
  RunDestinationPreferences,
} from "~/draftRunDestination";

const isCodexCloudDestination = Schema.is(CodexCloudDestination);

export type RunDestinationPreferencesMap = typeof RunDestinationPreferences.Type;

export const PersistedAcceptedModelSelection = Schema.Struct({
  messageId: MessageId,
  sequence: Schema.Number,
  selection: ModelSelection,
});

export const PersistedDraftThreadExtensionFields = {
  sectionId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  runDestination: Schema.optionalKey(Schema.NullOr(CodexCloudDestination)),
};

export const PersistedComposerDraftStoreExtensionFields = {
  lastRunDestinationByProject: Schema.optionalKey(RunDestinationPreferences),
};

export interface DraftSessionExtensionFields {
  sectionId?: string | null;
  runDestination?: CodexCloudDestination | null;
}

export interface DraftThreadExtensionOptions {
  sectionId?: string | null;
  runDestination?: CodexCloudDestination | null;
}

export interface LogicalProjectDraftExtensionOptions extends DraftThreadExtensionOptions {
  isProjectMissing?: (projectRef: ScopedProjectRef) => boolean;
}

export interface DraftContextExtensionOptions extends DraftThreadExtensionOptions {
  /** Remember a human workspace choice, rather than a default or launched worktree. */
  rememberWorkspace?: boolean;
}

export interface ComposerDraftStoreExtensionActions {
  syncThreadModelSelection: (
    threadRef: ScopedThreadRef,
    selection: ModelSelection,
    evidence?: AcceptedModelSelectionEvidence,
  ) => void;
  acknowledgeSubmittedModelSelection: (
    threadRef: ComposerThreadTarget,
    submitted: ModelSelection,
    accepted?: AcceptedModelSelection,
  ) => void;
}

export function resolveDraftThreadExtensionFields(
  existingThread: DraftSessionExtensionFields | undefined,
  options: DraftThreadExtensionOptions | undefined,
  projectChanged: boolean,
): {
  runDestination: CodexCloudDestination | null;
  sectionId: string | null;
} {
  return {
    runDestination:
      options?.runDestination === undefined
        ? (existingThread?.runDestination ?? null)
        : options.runDestination,
    sectionId:
      options?.sectionId === undefined
        ? projectChanged
          ? null
          : (existingThread?.sectionId ?? null)
        : options.sectionId,
  };
}

export function draftThreadExtensionsEqual(
  left: DraftSessionExtensionFields,
  right: DraftSessionExtensionFields,
): boolean {
  return (
    left.sectionId === right.sectionId && Equal.equals(left.runDestination, right.runDestination)
  );
}

export function normalizePersistedDraftThreadExtensions(candidateDraftThread: {
  readonly sectionId?: unknown;
  readonly runDestination?: unknown;
}): {
  sectionId: string | null;
  runDestination?: CodexCloudDestination;
} {
  return {
    sectionId:
      typeof candidateDraftThread.sectionId === "string" ? candidateDraftThread.sectionId : null,
    ...(isCodexCloudDestination(candidateDraftThread.runDestination)
      ? { runDestination: candidateDraftThread.runDestination }
      : {}),
  };
}

export function hydrateDraftThreadExtensions(persistedDraftThread: {
  readonly runDestination?: CodexCloudDestination | null | undefined;
  readonly sectionId?: string | null | undefined;
}): {
  runDestination: CodexCloudDestination | null;
  sectionId: string | null;
} {
  return {
    runDestination: persistedDraftThread.runDestination ?? null,
    sectionId: persistedDraftThread.sectionId ?? null,
  };
}

export function pickPersistedAcceptedModelSelection(draft: {
  readonly acceptedModelSelection?: AcceptedModelSelection | undefined;
}): { acceptedModelSelection?: DeepMutable<AcceptedModelSelection> } {
  return draft.acceptedModelSelection
    ? {
        acceptedModelSelection: draft.acceptedModelSelection as DeepMutable<AcceptedModelSelection>,
      }
    : {};
}

export function pickHydratedAcceptedModelSelection(persistedDraft: {
  readonly acceptedModelSelection?: AcceptedModelSelection | undefined;
}): { acceptedModelSelection?: AcceptedModelSelection } {
  return persistedDraft.acceptedModelSelection
    ? { acceptedModelSelection: persistedDraft.acceptedModelSelection }
    : {};
}

export function normalizeLastRunDestinationByProject(
  candidate: unknown,
): RunDestinationPreferencesMap {
  return isRunDestinationPreferences(candidate) ? candidate : {};
}

export function resolveLogicalDraftDestination(
  preferences: RunDestinationPreferencesMap,
  logicalProjectKey: string,
  projectRef: ScopedProjectRef,
  existingThread: DraftSessionState | undefined,
  options: Parameters<typeof resolveDraftDestination>[0]["options"],
) {
  return resolveDraftDestination({
    logicalProjectKey,
    projectRef,
    existingThread,
    savedPreference: preferences[logicalProjectKey],
    options,
  });
}

export function updateNewDraftRunDestinationPreferences(
  preferences: RunDestinationPreferencesMap,
  logicalProjectKey: string,
  nextDraftThread: DraftSessionState,
  options: { readonly environmentSelection?: "auto" | "manual" } | undefined,
): RunDestinationPreferencesMap {
  if (options?.environmentSelection !== "manual") {
    return preferences;
  }
  return {
    ...preferences,
    [logicalProjectKey]: rememberNewDraftDestination(
      preferences[logicalProjectKey],
      nextDraftThread,
    ),
  };
}

export function restoreDraftContextOptions(
  preferences: RunDestinationPreferencesMap,
  existing: DraftSessionState,
  requestedOptions: Parameters<typeof restoreLocalWorkspace>[2],
): ReturnType<typeof restoreLocalWorkspace> {
  return restoreLocalWorkspace(preferences[existing.logicalProjectKey], existing, requestedOptions);
}

export function updateDraftRunDestinationPreferences(
  preferences: RunDestinationPreferencesMap,
  existing: DraftSessionState,
  nextDraftThread: DraftSessionState,
  options: Parameters<typeof rememberDraftDestination>[2],
  projectChanged: boolean,
): {
  readonly preferences: RunDestinationPreferencesMap;
  readonly unchanged: boolean;
} {
  const preference = preferences[existing.logicalProjectKey];
  const nextPreference = rememberDraftDestination(
    preference,
    nextDraftThread,
    options,
    projectChanged,
  );
  const unchanged = Equal.equals(preference, nextPreference);
  return {
    preferences:
      !unchanged && nextPreference
        ? {
            ...preferences,
            [nextDraftThread.logicalProjectKey]: nextPreference,
          }
        : preferences,
    unchanged,
  };
}

export function stripAcceptedModelSelection<
  T extends { readonly acceptedModelSelection?: AcceptedModelSelection },
>(draft: T, preserve = false): T {
  if (preserve || draft.acceptedModelSelection === undefined) return draft;
  const { acceptedModelSelection: _accepted, ...rest } = draft;
  return rest as T;
}

export function isProviderModelOptionsUnchanged(input: {
  readonly base: ComposerThreadDraftState;
  readonly stickyModelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
  readonly stickyOptionsByModelByProvider: Partial<
    Record<ProviderInstanceId, Partial<Record<string, ReadonlyArray<ProviderOptionSelection>>>>
  >;
  readonly stickyActiveProvider: ProviderInstanceId | null;
  readonly nextMap: Partial<Record<ProviderInstanceId, ModelSelection>>;
  readonly nextStickyMap: Partial<Record<ProviderInstanceId, ModelSelection>>;
  readonly nextOptionsByModel: Partial<
    Record<ProviderInstanceId, Partial<Record<string, ReadonlyArray<ProviderOptionSelection>>>>
  >;
  readonly nextStickyActiveProvider: ProviderInstanceId | null;
}): boolean {
  return (
    !input.base.modelSelectionExplicit &&
    input.base.acceptedModelSelection === undefined &&
    Equal.equals(input.base.modelSelectionByProvider, input.nextMap) &&
    Equal.equals(input.stickyModelSelectionByProvider, input.nextStickyMap) &&
    Equal.equals(input.stickyOptionsByModelByProvider, input.nextOptionsByModel) &&
    input.stickyActiveProvider === input.nextStickyActiveProvider
  );
}

interface ModelSelectionHandoffStoreSlice {
  draftsByThreadKey: Record<string, ComposerThreadDraftState>;
  getComposerDraft: (target: ComposerThreadTarget) => ComposerThreadDraftState | null;
  setModelSelection: (
    threadRef: ComposerThreadTarget,
    modelSelection: ModelSelection | null | undefined,
    opts?: { explicit?: boolean; replaceOptions?: boolean },
  ) => void;
}

export function createModelSelectionHandoffActions<
  TState extends ModelSelectionHandoffStoreSlice,
>(input: {
  readonly get: () => TState;
  readonly set: (
    updater: (state: TState) => Pick<ModelSelectionHandoffStoreSlice, "draftsByThreadKey"> | TState,
  ) => void;
  readonly resolveDraftKey: (state: TState, target: ComposerThreadTarget) => string | null;
}): ComposerDraftStoreExtensionActions {
  const { get, set, resolveDraftKey } = input;
  return {
    syncThreadModelSelection: (threadRef, modelSelection, evidence) => {
      const draft = get().getComposerDraft(threadRef);
      if (!draft) return;
      if (
        draft.acceptedModelSelection &&
        (!evidence ||
          acceptedModelSelectionPending({
            accepted: draft.acceptedModelSelection,
            threadSelection: modelSelection,
            ...evidence,
          }))
      )
        return;
      const selected = draft.activeProvider
        ? draft.modelSelectionByProvider[draft.activeProvider]
        : undefined;
      // An unsent picker choice wins until the server accepts it. A sent
      // choice must not override a later agent or remote-client switch.
      if (
        draft.modelSelectionExplicit &&
        (!selected || !modelSelectionsEqual(selected, modelSelection))
      )
        return;
      get().setModelSelection(threadRef, modelSelection, { replaceOptions: true });
      const accepted = draft.acceptedModelSelection;
      if (accepted) {
        const threadKey = resolveDraftKey(get(), threadRef);
        if (threadKey) {
          set((state) => {
            const current = state.draftsByThreadKey[threadKey];
            if (current?.acceptedModelSelection !== accepted) return state;
            const { acceptedModelSelection: _accepted, ...retained } = current;
            return {
              draftsByThreadKey: { ...state.draftsByThreadKey, [threadKey]: retained },
            };
          });
        }
      }
    },
    acknowledgeSubmittedModelSelection: (threadRef, submittedSelection, accepted) => {
      const threadKey = resolveDraftKey(get(), threadRef);
      if (!threadKey) return;
      set((state) => {
        const draft = state.draftsByThreadKey[threadKey];
        const selected = draft?.activeProvider
          ? draft.modelSelectionByProvider[draft.activeProvider]
          : undefined;
        if (
          !draft?.modelSelectionExplicit ||
          !selected ||
          !modelSelectionsEqual(selected, submittedSelection)
        )
          return state;
        const {
          modelSelectionExplicit: _sent,
          acceptedModelSelection: _previous,
          ...retained
        } = draft;
        return {
          draftsByThreadKey: {
            ...state.draftsByThreadKey,
            [threadKey]: {
              ...retained,
              ...(accepted
                ? {
                    activeProvider: accepted.selection.instanceId,
                    modelSelectionByProvider: {
                      ...draft.modelSelectionByProvider,
                      [accepted.selection.instanceId]: accepted.selection,
                    },
                  }
                : {}),
              ...(accepted ? { acceptedModelSelection: accepted } : {}),
            },
          },
        };
      });
    },
  };
}
