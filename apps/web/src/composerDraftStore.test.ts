import { MessageId } from "@t3tools/contracts/baseSchemas";
import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  beginAttachmentAddition,
  endAttachmentAddition,
} from "@t3tools/client-runtime/state/attachments";
import { createEnvironmentThreadShellAtoms } from "@t3tools/client-runtime/state/threads";
import {
  applyShellStreamEvent,
  createEnvironmentSnapshotAtom,
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  type EnvironmentShellStatus,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { makeThreadProjectionFixture } from "./test-fixtures";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { DEFAULT_MODEL_BY_PROVIDER, type ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ThreadShell,
  OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection } from "@t3tools/shared/model";

const CODEX_INSTANCE = ProviderInstanceId.make("codex");
const CODEX_SECONDARY_INSTANCE = ProviderInstanceId.make("codex_secondary");
const CLAUDE_AGENT_INSTANCE = ProviderInstanceId.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_AGENT_DRIVER = ProviderDriverKind.make("claudeAgent");

function toSelections(
  options: Record<string, string | boolean | undefined> | undefined,
): ReadonlyArray<ProviderOptionSelection> {
  const result: Array<ProviderOptionSelection> = [];
  if (!options) return result;
  for (const [id, value] of Object.entries(options)) {
    if (typeof value === "string" || typeof value === "boolean") {
      result.push({ id, value });
    }
  }
  return result;
}
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  clearAllComposerDraftHistory,
  getOrCreateComposerDraftPayloads,
} from "@t3tools/client-runtime/composer-editor/draft-history-cache";
import { createMemoryStorage } from "./lib/storage";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  subscribeComposerDraftModelReconciliation,
  deriveEffectiveComposerModelState,
  checkoutPullRequestUrlToLink,
  clearComposerDraftsEnvironment,
  composerTargetKey,
  beginBackgroundDraftSubmissionByRef,
  clearBackgroundDraftSubmissionByRef,
  markPromotedDraftThreadByRef,
  resolveDraftPromotionNavigationTarget,
  restoreFailedDraftThread,
  subscribeDraftThreadPromotion,
  subscribeMovedComposerDrafts,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  composerFileNeedsReattach,
  hydrateImagesFromPersisted,
  partializeComposerDraftStoreState,
  queuedRunEditDraftId,
  useComposerDraftStore,
  DraftId,
} from "./composerDraftStore";
import { waitForDraftHeroTransition } from "./components/chat/draftHeroTransition";
import {
  addPreparingComposerImages,
  getPreparingComposerImages,
} from "./components/chat/preparingComposerImages";
import { insertInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { buildMessageContext, terminalContextReference } from "./lib/composerContextRecords";
import {
  environmentContextRecord,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import { formatTerminalContextReference, type TerminalContextDraft } from "./lib/terminalContext";
import { createDeferredStorage } from "./lib/storage";
import { questionAttachmentDraftId } from "./questionAttachments";

function makeImage(input: {
  id: string;
  previewUrl: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  lastModified?: number;
}): ComposerImageAttachment {
  const name = input.name ?? "image.png";
  const mimeType = input.mimeType ?? "image/png";
  const sizeBytes = input.sizeBytes ?? 4;
  const lastModified = input.lastModified ?? 1_700_000_000_000;
  const file = new File([new Uint8Array(sizeBytes).fill(1)], name, {
    type: mimeType,
    lastModified,
  });
  return {
    type: "image",
    id: input.id,
    name,
    mimeType,
    sizeBytes: file.size,
    previewUrl: input.previewUrl,
    file,
  };
}

function makeFile(id: string): ComposerFileAttachment {
  const file = new File(["report"], "report.pdf", { type: "application/pdf" });
  return {
    type: "file",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    file,
  };
}

function makeTerminalContext(input: {
  id: string;
  text?: string;
  terminalId?: string;
  terminalLabel?: string;
  lineStart?: number;
  lineEnd?: number;
}): TerminalContextDraft {
  return {
    id: input.id,
    threadId: ThreadId.make("thread-dedupe"),
    terminalId: input.terminalId ?? "default",
    terminalLabel: input.terminalLabel ?? "Terminal 1",
    lineStart: input.lineStart ?? 4,
    lineEnd: input.lineEnd ?? 5,
    text: input.text ?? "git status\nOn branch main",
    createdAt: "2026-03-13T12:00:00.000Z",
  };
}

function resetComposerDraftStore() {
  useComposerDraftStore.setState({
    rewindingThreadKeys: new Set(),
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    backgroundSubmissionThreadKeys: {},
    promotedDraftRedirects: {},
    stickyModelSelectionByProvider: {},
    stickyOptionsByModelByProvider: {},
    stickyActiveProvider: null,
    lastRunDestinationByProject: {},
  });
}

function modelSelection(
  provider: ProviderDriverKind,
  model: string,
  options?: Record<string, string | boolean | undefined>,
): ModelSelection {
  return createModelSelection(defaultInstanceIdForDriver(provider), model, toSelections(options));
}

const TEST_ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const OTHER_TEST_ENVIRONMENT_ID = EnvironmentId.make("environment-remote");
const LEGACY_TEST_ENVIRONMENT_ID = EnvironmentId.make("__legacy__");

function threadKeyFor(
  threadId: ThreadId,
  environmentId: EnvironmentId = LEGACY_TEST_ENVIRONMENT_ID,
): string {
  if (environmentId === LEGACY_TEST_ENVIRONMENT_ID) {
    return threadId;
  }
  return scopedThreadKey(scopeThreadRef(environmentId, threadId));
}

function draftFor(threadId: ThreadId, environmentId: EnvironmentId = LEGACY_TEST_ENVIRONMENT_ID) {
  const store = useComposerDraftStore.getState().draftsByThreadKey;
  return store[threadKeyFor(threadId, environmentId)] ?? store[threadId] ?? undefined;
}

function draftByKey(key: string) {
  return useComposerDraftStore.getState().draftsByThreadKey[key] ?? undefined;
}

describe("composerDraftStore addImages", () => {
  const threadId = ThreadId.make("thread-dedupe");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  let originalRevokeObjectUrl: typeof URL.revokeObjectURL;
  let revokeSpy: ReturnType<typeof vi.fn<(url: string) => void>>;

  beforeEach(() => {
    resetComposerDraftStore();
    originalRevokeObjectUrl = URL.revokeObjectURL;
    revokeSpy = vi.fn();
    URL.revokeObjectURL = revokeSpy;
  });

  afterEach(() => {
    URL.revokeObjectURL = originalRevokeObjectUrl;
  });

  it("deduplicates byte-identical images across calls and keeps distinct bytes", () => {
    // Hydrated copies get fresh lastModified values, like a restored stash or draft.
    const persisted = (id: string, fill: number) => ({
      id,
      name: "same.png",
      mimeType: "image/png",
      sizeBytes: 9,
      dataUrl: `data:image/png;base64,${btoa(String.fromCharCode(...new Uint8Array(9).fill(fill)))}`,
    });
    const [first, repeat, different] = hydrateImagesFromPersisted([
      persisted("img-a", 1),
      persisted("img-b", 1),
      persisted("img-c", 2),
    ]);
    const store = useComposerDraftStore.getState();

    expect(store.addImage(threadRef, first!)).toBe(true);
    expect(store.addImage(threadRef, { ...repeat!, previewUrl: "blob:b" })).toBe(false);
    expect(store.addImage(threadRef, different!)).toBe(true);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.images.map((image) => image.id)).toEqual(["img-a", "img-c"]);
    expect(revokeSpy).toHaveBeenCalledWith("blob:b");
  });

  it("keeps images in the order they were added when an earlier one is ready last", () => {
    const store = useComposerDraftStore.getState();
    const slow = beginAttachmentAddition();
    const fast = beginAttachmentAddition();
    store.addImages(threadRef, [makeImage({ id: "fast", previewUrl: "blob:fast" })], {
      addition: fast,
    });
    endAttachmentAddition(fast);
    store.addImages(threadRef, [makeImage({ id: "slow", previewUrl: "blob:slow", sizeBytes: 6 })], {
      addition: slow,
    });
    endAttachmentAddition(slow);
    // No addition, like the preview element picker's screenshot: appended.
    store.addImage(threadRef, makeImage({ id: "picked", previewUrl: "blob:picked", sizeBytes: 7 }));

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.images.map((image) => image.id)).toEqual([
      "slow",
      "fast",
      "picked",
    ]);
  });

  it("replaces an edited image in place and keeps its last save on disk when moved", () => {
    const store = useComposerDraftStore.getState();
    const first = makeImage({ id: "first", previewUrl: "blob:first" });
    const second = makeImage({ id: "second", previewUrl: "blob:second", sizeBytes: 6 });
    const threadKey = queuedRunEditDraftId(threadRef, "run:edit");
    store.addImages(threadKey, [first, second]);
    useComposerDraftStore.setState((state) => ({
      draftsByThreadKey: {
        ...state.draftsByThreadKey,
        [threadKey]: {
          ...state.draftsByThreadKey[threadKey]!,
          persistedAttachments: [first, second].map(({ id, name, mimeType, sizeBytes }) => ({
            id,
            name,
            mimeType,
            sizeBytes,
            dataUrl: `data:${mimeType};base64,AA==`,
          })),
        },
      },
    }));
    const edited = new File([new Uint8Array(12).fill(3)], "second.png", { type: "image/png" });

    const saved = partializeComposerDraftStoreState(useComposerDraftStore.getState());
    expect(store.replaceImageFile(threadKey, "second", edited)).toBe(true);
    store.moveComposerContent(threadKey, threadRef);

    const draft = store.getComposerDraft(threadRef);
    expect(draft?.images.map((image) => image.id)).toEqual(["first", "second"]);
    expect(draft?.images[1]).toMatchObject({ file: edited, sizeBytes: 12 });
    expect(draft?.images[1]?.previewUrl).not.toBe("blob:second");
    expect(draft?.persistedAttachments.map((attachment) => attachment.id)).toEqual(["first"]);
    const moved = partializeComposerDraftStoreState(useComposerDraftStore.getState(), saved);
    expect(moved.draftsByThreadKey[threadKey]).toBeUndefined();
    expect(moved.draftsByThreadKey[scopedThreadKey(threadRef)]?.attachments).toEqual(
      saved.draftsByThreadKey[threadKey]?.attachments,
    );
    expect(revokeSpy).toHaveBeenCalledWith("blob:second");
    expect(store.replaceImageFile(threadRef, "missing", edited)).toBe(false);
  });
});

describe("composerDraftStore file attachments", () => {
  const threadId = ThreadId.make("thread-files");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("persists uploaded file references without including file contents", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadRef, [
      { ...makeFile("file-1"), source: { _tag: "pasted-text" as const } },
    ]);
    store.setFileUpload(threadRef, "file-1", TEST_ENVIRONMENT_ID, "pending-report-pdf");

    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const options = persistApi.getOptions();
    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());

    expect(persisted.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual(
      [
        {
          id: "file-1",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 6,
          attachmentId: "pending-report-pdf",
          environmentId: TEST_ENVIRONMENT_ID,
          source: { _tag: "pasted-text" },
        },
      ],
    );

    const hydrated = options.merge(persisted, useComposerDraftStore.getState());
    expect(hydrated.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual([
      {
        type: "file",
        id: "file-1",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 6,
        file: null,
        uploadedAttachmentId: "pending-report-pdf",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
        source: { _tag: "pasted-text" },
      },
    ]);
  });

  it("persists a pending file as a needs-reattach marker instead of dropping it", () => {
    const store = useComposerDraftStore.getState();
    store.addFiles(threadRef, [makeFile("file-pending")]);

    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const options = persistApi.getOptions();
    const persisted = partializeComposerDraftStoreState(useComposerDraftStore.getState());

    expect(persisted.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files).toEqual(
      [
        {
          id: "file-pending",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 6,
        },
      ],
    );

    const hydrated = options.merge(persisted, useComposerDraftStore.getState());
    const hydratedFiles =
      hydrated.draftsByThreadKey[threadKeyFor(threadId, TEST_ENVIRONMENT_ID)]?.files;
    expect(hydratedFiles).toEqual([
      {
        type: "file",
        id: "file-pending",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 6,
        file: null,
      },
    ]);
    expect(hydratedFiles?.every(composerFileNeedsReattach)).toBe(true);
  });

  it("enforces the combined file and image limit across separate updates", () => {
    const store = useComposerDraftStore.getState();
    const images = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) =>
      makeImage({
        id: `image-${index}`,
        name: `image-${index}.png`,
        previewUrl: `blob:image-${index}`,
      }),
    );
    store.addImages(threadRef, images);
    store.addFiles(threadRef, [
      makeFile("file-accepted"),
      { ...makeFile("file-overflow"), name: "other.pdf" },
    ]);
    expect(
      store.addImage(
        threadRef,
        makeImage({ id: "image-overflow", name: "overflow.png", previewUrl: "blob:overflow" }),
      ),
    ).toBe(false);

    const draft = store.getComposerDraft(threadRef);
    expect(draft?.images).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1);
    expect(draft?.files.map((file) => file.id)).toEqual(["file-accepted"]);
  });

  it("replaces a needs-reattach marker when the same file is picked again", () => {
    const store = useComposerDraftStore.getState();
    const marker: ComposerFileAttachment = { ...makeFile("file-marker"), file: null };
    store.addFiles(threadRef, [marker]);
    expect(store.getComposerDraft(threadRef)?.files.every(composerFileNeedsReattach)).toBe(true);

    const repicked = makeFile("file-repicked");
    store.addFiles(threadRef, [repicked]);

    const files = store.getComposerDraft(threadRef)?.files;
    expect(files?.map((file) => file.id)).toEqual(["file-repicked"]);
    expect(files?.[0]?.file).not.toBeNull();
    expect(files?.some(composerFileNeedsReattach)).toBe(false);
  });
});

describe("composerDraftStore terminal contexts", () => {
  const threadId = ThreadId.make("thread-dedupe");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

  beforeEach(() => {
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
      stickyModelSelectionByProvider: {},
      stickyActiveProvider: null,
    });
  });

  it("keeps two selections of the same terminal rows that hold different text", () => {
    const first = makeTerminalContext({
      id: "ctx-1",
      lineStart: 7,
      lineEnd: 7,
      text: "error: foo",
    });
    const second = makeTerminalContext({
      id: "ctx-2",
      lineStart: 7,
      lineEnd: 7,
      text: "hint: bar",
    });

    const store = useComposerDraftStore.getState();
    expect(store.insertTerminalContext(threadRef, "", first, 0)).toBe(true);
    expect(store.insertTerminalContext(threadRef, "", second, 1)).toBe(true);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.terminalContexts.map((context) => context.text)).toEqual([
      "error: foo",
      "hint: bar",
    ]);
  });

  it("inserts terminal contexts at the requested inline prompt position", () => {
    const first = makeTerminalContext({ id: "ctx-1" });
    const second = makeTerminalContext({
      id: "ctx-2",
      terminalLabel: "Terminal 2",
      lineStart: 9,
      lineEnd: 10,
    });
    const firstInsertion = insertInlineContextReference(
      "alpha beta",
      6,
      terminalContextReference(first),
    );
    const secondInsertion = insertInlineContextReference(
      firstInsertion.prompt,
      0,
      terminalContextReference(second),
    );

    expect(
      useComposerDraftStore
        .getState()
        .insertTerminalContext(threadRef, firstInsertion.prompt, first, 0),
    ).toBe(true);
    expect(
      useComposerDraftStore
        .getState()
        .insertTerminalContext(threadRef, secondInsertion.prompt, second, 0),
    ).toBe(true);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.prompt).toBe(
      `${formatTerminalContextReference(second)} alpha ${formatTerminalContextReference(first)} beta`,
    );
    expect(draft?.terminalContexts.map((context) => context.id)).toEqual(["ctx-2", "ctx-1"]);
  });

  it("sanitizes malformed persisted drafts during merge", () => {
    const persistApi = useComposerDraftStore.persist as unknown as {
      getOptions: () => {
        merge: (
          persistedState: unknown,
          currentState: ReturnType<typeof useComposerDraftStore.getState>,
        ) => ReturnType<typeof useComposerDraftStore.getState>;
      };
    };
    const mergedState = persistApi.getOptions().merge(
      {
        draftsByThreadId: {
          [threadId]: {
            prompt: "",
            attachments: "not-an-array",
            terminalContexts: "not-an-array",
            provider: "bogus-provider",
            modelOptions: "not-an-object",
          },
        },
        draftThreadsByThreadId: "not-an-object",
        projectDraftThreadIdByProjectKey: "not-an-object",
      },
      useComposerDraftStore.getInitialState(),
    );

    expect(mergedState.draftsByThreadKey[threadKeyFor(threadId)]).toBeUndefined();
    expect(mergedState.draftThreadsByThreadKey).toEqual({});
    expect(mergedState.logicalProjectDraftThreadKeyByLogicalProjectKey).toEqual({});
  });
});

/** The saved drafts, with each picture read from the entry its draft names. */
function readSavedDrafts(storage: ReturnType<typeof createMemoryStorage>) {
  const { state } = JSON.parse(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY) as string);
  for (const draft of Object.values<{ attachments: Array<{ dataUrl: unknown }> }>(
    state.draftsByThreadKey,
  )) {
    for (const attachment of draft.attachments) {
      attachment.dataUrl = storage.getItem(attachment.dataUrl as string);
    }
  }
  return state.draftsByThreadKey;
}

describe("composerDraftStore context persistence", () => {
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("context-persistence"));
  const annotation: PreviewAnnotationPayload = {
    id: "retry-note",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    comment: "Keep the cart after a failed payment",
    elements: [],
    regions: [{ id: "error-region", rect: { x: 10, y: 20, width: 100, height: 50 } }],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: "2026-09-06T10:00:00.000Z",
  };

  beforeEach(resetComposerDraftStore);

  it("preserves snapshots and inline positions through repeated persistence and hydration", () => {
    const terminal = {
      ...makeTerminalContext({ id: "checkout-console" }),
      threadId: threadRef.threadId,
    };
    const store = useComposerDraftStore.getState();
    store.addTerminalContexts(threadRef, [terminal]);
    store.addPreviewAnnotation(threadRef, annotation);
    const terminalLink = formatTerminalContextReference(terminal);
    const prompt = `Inspect ${terminalLink}. Apply [Retry note](t3-context://v1/preview-annotation/preview-annotation_retry-note). Compare ${terminalLink} again.`;
    store.setPrompt(threadRef, prompt);
    let state = useComposerDraftStore.getState();
    const merge = useComposerDraftStore.persist.getOptions().merge!;

    for (let reload = 0; reload < 3; reload++) {
      state = merge(
        JSON.parse(JSON.stringify(partializeComposerDraftStoreState(state))),
        useComposerDraftStore.getInitialState(),
      );
      const draft = state.draftsByThreadKey[scopedThreadKey(threadRef)];
      expect(draft?.prompt).toBe(prompt);
      expect(draft?.terminalContexts).toEqual([terminal]);
      expect(draft?.previewAnnotations).toEqual([annotation]);
    }
  });

  // regression: #65349 a desktop crash brought back an older draft Chromium had already committed
  it("asks the desktop app to commit a draft once it is saved", async () => {
    const storage = createMemoryStorage();
    const committed: unknown[] = [];
    const flushLocalStorage = async () => {
      committed.push(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY));
    };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), { desktopBridge: { flushLocalStorage } }),
    );
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const { useComposerDraftStore: store } = await import("./composerDraftStore");
      const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("crash-thread"));
      store.getState().setPrompt(threadRef, "the new text");
      await vi.advanceTimersByTimeAsync(300);
      expect(committed.at(-1)).toContain("the new text");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  // regression: #35010 typing a draft in one tab erased drafts another tab saved after it loaded
  it("keeps a draft another tab saved after this tab loaded", async () => {
    const sharedStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", sharedStorage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const thisTab = await import("./composerDraftStore");
      vi.resetModules();
      const otherTab = await import("./composerDraftStore");
      const betaRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("beta-new-thread"));
      const alphaRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("alpha-new-thread"));

      otherTab.useComposerDraftStore.getState().setPrompt(betaRef, "beta draft");
      await vi.advanceTimersByTimeAsync(300);
      window.dispatchEvent(
        Object.assign(new Event("storage"), { key: COMPOSER_DRAFT_STORAGE_KEY }),
      );
      const before = sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY);
      thisTab.useComposerDraftStore.getState().setPrompt(alphaRef, "alpha draft");
      vi.spyOn(sharedStorage, "getItem").mockImplementationOnce(() => {
        throw new Error("Storage temporarily unavailable");
      });
      await vi.advanceTimersByTimeAsync(300);
      expect(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toBe(before);

      window.dispatchEvent(new Event("beforeunload"));
      const saved = JSON.parse(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY) as string);
      expect(saved.state.draftsByThreadKey[scopedThreadKey(betaRef)]?.prompt).toBe("beta draft");
      expect(saved.state.draftsByThreadKey[scopedThreadKey(alphaRef)]?.prompt).toBe("alpha draft");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  describe("a draft open in two tabs", () => {
    type DraftStore = typeof useComposerDraftStore;
    type DraftActions = ReturnType<DraftStore["getState"]>;
    const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("two-tab-thread"));
    const image = {
      id: "first",
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 1,
      dataUrl: "data:image/png;base64,AA==",
    };
    let sharedStorage: ReturnType<typeof createMemoryStorage>;

    beforeEach(() => {
      sharedStorage = createMemoryStorage();
      vi.stubGlobal("localStorage", sharedStorage);
      vi.stubGlobal("window", new EventTarget());
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    });

    const openStore = async (): Promise<DraftStore> => {
      vi.resetModules();
      return (await import("./composerDraftStore")).useComposerDraftStore;
    };
    const savedDraft = () => readSavedDrafts(sharedStorage)[scopedThreadKey(threadRef)];
    const saveFirstImage = async (uploader: DraftActions) => {
      uploader.setPrompt(threadRef, "uploader draft");
      uploader.addImages(threadRef, hydrateImagesFromPersisted([image]));
      await uploader.syncPersistedAttachments(threadRef, [image]);
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "uploader draft", attachments: [image] });
    };
    /** Both tabs load what `seed` saved. */
    const openTabs = async (seed: (uploader: DraftActions) => void) => {
      const uploader = (await openStore()).getState();
      seed(uploader);
      await vi.advanceTimersByTimeAsync(300);
      const editorStore = await openStore();
      return { uploader, editor: editorStore.getState(), editorStore };
    };
    const openEditorBeforeUpload = async (seed: (uploader: DraftActions) => void) => {
      const { uploader, editor } = await openTabs(seed);
      await saveFirstImage(uploader);
      return editor;
    };
    const seedText = (uploader: DraftActions) => uploader.setPrompt(threadRef, "draft");
    const seedSettings = (uploader: DraftActions) =>
      uploader.setRuntimeMode(threadRef, "approval-required");

    it("keeps the first image the other tab saved when this tab edits the prompt", async () => {
      const editor = await openEditorBeforeUpload(seedText);
      editor.setPrompt(threadRef, "edited draft");
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "edited draft", attachments: [image] });
    });

    it.each([
      ["a saved draft", seedText, "follow-up"],
      ["no saved draft", () => {}, "follow-up"],
      ["only a runtime mode saved", seedSettings, "follow-up"],
    ])(
      "does not give the other tab's image to a follow-up typed right after a send: %s",
      async (_name, seed, followUp) => {
        const editor = await openEditorBeforeUpload(seed);
        editor.setPrompt(threadRef, "sent message");
        editor.clearComposerContent(threadRef);
        editor.setPrompt(threadRef, followUp);
        await vi.advanceTimersByTimeAsync(300);
        expect(savedDraft()).toMatchObject({ prompt: followUp, attachments: [] });
      },
    );

    it.each([
      ["during", false],
      ["after", true],
    ])(
      "does not give an image saved while a message uploads to a follow-up typed %s the upload",
      async (_name, finishUpload) => {
        const { uploader, editor } = await openTabs(seedText);
        const upload = Promise.withResolvers<void>();
        editor.clearComposerContent(threadRef, { keepSavedUntil: upload.promise });
        await vi.advanceTimersByTimeAsync(300);
        await saveFirstImage(uploader);
        if (finishUpload) {
          upload.resolve();
          await upload.promise;
        }
        editor.setPrompt(threadRef, "follow-up");
        await vi.advanceTimersByTimeAsync(300);
        expect(savedDraft()).toMatchObject({ prompt: "follow-up", attachments: [] });
      },
    );

    it("does not give the other tab's image to a follow-up typed after an upload finishes", async () => {
      const editor = await openEditorBeforeUpload(seedText);
      const upload = Promise.withResolvers<void>();
      editor.clearComposerContent(threadRef, { keepSavedUntil: upload.promise });
      await vi.advanceTimersByTimeAsync(300);
      upload.resolve();
      await upload.promise;
      editor.setPrompt(threadRef, "follow-up");
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "follow-up", attachments: [] });
    });

    it("keeps the other tab's image when a discarded draft is restored before it is saved", async () => {
      const { uploader, editor, editorStore } = await openTabs(seedText);
      await saveFirstImage(uploader);
      const key = scopedThreadKey(threadRef);
      const discarded = editorStore.getState().draftsByThreadKey[key]!;
      editor.clearComposerContent(threadRef);
      editorStore.setState((state) => ({
        draftsByThreadKey: { ...state.draftsByThreadKey, [key]: discarded },
      }));
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "uploader draft", attachments: [image] });
    });

    // regression: #65246 every pause in typing wrote the pictures of all unsent drafts again
    it("moves pictures out of an older save once, then writes only text", async () => {
      const key = scopedThreadKey(threadRef);
      const otherRef = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("no-picture"));
      const older = JSON.stringify({
        version: 9,
        state: {
          draftsByThreadKey: { [key]: { prompt: "older", attachments: [image] } },
          draftThreadsByThreadKey: {},
          logicalProjectDraftThreadKeyByLogicalProjectKey: {},
        },
      });
      sharedStorage.setItem(COMPOSER_DRAFT_STORAGE_KEY, older);
      const save = sharedStorage.setItem;
      const write = vi.spyOn(sharedStorage, "setItem");
      const pictureWrites = () =>
        write.mock.calls.filter(([, value]) => value.includes(image.dataUrl));
      const editor = (await openStore()).getState();

      // A full storage refuses the picture's own entry: the older save must stay whole.
      write.mockImplementation((name, value) => {
        if (value === image.dataUrl) throw new Error("QuotaExceededError");
        save(name, value);
      });
      editor.setPrompt(otherRef, "a");
      await vi.advanceTimersByTimeAsync(300);
      expect(sharedStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toBe(older);

      write.mockClear();
      write.mockImplementation(save);
      for (const prompt of ["ab", "abc", "abcd"]) {
        editor.setPrompt(otherRef, prompt);
        await vi.advanceTimersByTimeAsync(300);
      }
      expect(pictureWrites()).toHaveLength(1);
      expect(savedDraft()).toMatchObject({ prompt: "older", attachments: [image] });

      const [pictureKey] = pictureWrites()[0]!;
      const reloaded = (await openStore()).getState();
      expect(reloaded.getComposerDraft(threadRef)?.persistedAttachments).toEqual([image]);
      reloaded.clearComposerContent(threadRef);
      await vi.advanceTimersByTimeAsync(300);
      expect(sharedStorage.getItem(pictureKey)).toBeNull();
    });

    it("leaves the other tab's draft alone after a send with no follow-up", async () => {
      const editor = await openEditorBeforeUpload(seedSettings);
      editor.setPrompt(threadRef, "sent message");
      editor.clearComposerContent(threadRef);
      await vi.advanceTimersByTimeAsync(300);
      expect(savedDraft()).toMatchObject({ prompt: "uploader draft", attachments: [image] });
    });
  });

  it("keeps a new image saved when its verification flush cannot read storage", async () => {
    const sharedStorage = createMemoryStorage();
    vi.stubGlobal("localStorage", sharedStorage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const tab = await import("./composerDraftStore");
      const store = tab.useComposerDraftStore.getState();
      store.setPrompt(threadRef, "with image");
      await vi.advanceTimersByTimeAsync(300);

      const image = makeImage({ id: "img-retry", previewUrl: "blob:img-retry" });
      store.addImage(threadRef, image);
      const attachment = {
        id: image.id,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
        dataUrl: "data:image/png;base64,AA==",
      };
      vi.spyOn(sharedStorage, "getItem").mockImplementationOnce(() => {
        throw new Error("Storage temporarily unavailable");
      });
      expect(await store.syncPersistedAttachments(threadRef, [attachment])).toBe(false);

      const draft = () =>
        tab.useComposerDraftStore.getState().draftsByThreadKey[scopedThreadKey(threadRef)];
      expect(draft()?.persistedAttachments).toEqual([attachment]);
      expect(draft()?.nonPersistedImageIds).toEqual([image.id]);
      window.dispatchEvent(new Event("beforeunload"));
      expect(draft()?.nonPersistedImageIds).toEqual([]);
      expect(readSavedDrafts(sharedStorage)[scopedThreadKey(threadRef)]?.attachments).toEqual([
        attachment,
      ]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

describe("composerDraftStore thread contexts", () => {
  const threadId = ThreadId.make("thread-with-context");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const attached = threadContextRecord(
    scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("attached-thread")),
    "Fix [login] flow",
  );

  beforeEach(resetComposerDraftStore);

  it("attaches once per thread, appends one chip, and survives persistence", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Compare with");
    store.addThreadContexts(threadRef, [attached]);
    store.addThreadContexts(threadRef, [attached, { ...attached, title: "renamed" }]);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.threadContexts).toEqual([attached]);
    expect(attached.label).toBe("Fix login flow");
    expect(draft?.prompt).toBe(
      `Compare with [${attached.label}](t3-context://v1/thread/${attached.contextId}) `,
    );

    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const hydrated = merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    );
    expect(hydrated.draftsByThreadKey[scopedThreadKey(threadRef)]?.threadContexts).toEqual([
      attached,
    ]);
    expect(hydrated.draftsByThreadKey[scopedThreadKey(threadRef)]?.prompt).toBe(draft?.prompt);
  });
});

describe("composerDraftStore environment contexts", () => {
  const threadId = ThreadId.make("thread-with-machine");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const vps = environmentContextRecord(EnvironmentId.make("environment-vps"), "Hetzner [vps]");

  beforeEach(resetComposerDraftStore);

  it("mentions a machine once, survives persistence, and sends only its identity", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "Run it on");
    store.addEnvironmentContexts(threadRef, [vps]);
    store.addEnvironmentContexts(threadRef, [{ ...vps, label: "renamed" }]);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.environmentContexts).toEqual([vps]);
    expect(vps.label).toBe("Hetzner vps");
    expect(draft?.prompt).toBe(
      `Run it on [${vps.label}](t3-context://v1/environment/${vps.contextId}) `,
    );

    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const hydrated = merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    );
    const restored = hydrated.draftsByThreadKey[scopedThreadKey(threadRef)];
    expect(restored?.environmentContexts).toEqual([vps]);
    expect(restored?.prompt).toBe(draft?.prompt);

    expect(
      buildMessageContext({
        terminalContexts: [],
        reviewComments: [],
        previewAnnotations: [],
        environmentContexts: restored?.environmentContexts ?? [],
      })?.records,
    ).toEqual([
      {
        version: 1,
        kind: "environment",
        contextId: vps.contextId,
        label: "Hetzner vps",
        environmentId: "environment-vps",
      },
    ]);
  });
});

describe("composerDraftStore project draft thread mapping", () => {
  const projectId = ProjectId.make("project-a");
  const otherProjectId = ProjectId.make("project-b");
  const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, projectId);
  const otherProjectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, otherProjectId);
  const remoteProjectRef = scopeProjectRef(OTHER_TEST_ENVIRONMENT_ID, projectId);
  const threadId = ThreadId.make("thread-a");
  const otherThreadId = ThreadId.make("thread-b");
  const draftId = DraftId.make("draft-a");
  const otherDraftId = DraftId.make("draft-b");
  const localDraftId = DraftId.make("draft-local");
  const remoteDraftId = DraftId.make("draft-remote");

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("clears composer data for one environment without touching another", () => {
    const store = useComposerDraftStore.getState();
    const localThreadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
    const remoteThreadRef = scopeThreadRef(OTHER_TEST_ENVIRONMENT_ID, otherThreadId);
    const localQueuedEditDraftId = queuedRunEditDraftId(localThreadRef, "run:local");
    const remoteQueuedEditDraftId = queuedRunEditDraftId(remoteThreadRef, "run:remote");
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const revokeSpy = vi.fn<(url: string) => void>();
    URL.revokeObjectURL = revokeSpy;

    try {
      store.setProjectDraftThreadId(projectRef, localDraftId, { threadId });
      store.setProjectDraftThreadId(remoteProjectRef, remoteDraftId, {
        threadId: otherThreadId,
      });
      store.setPrompt(localDraftId, "local draft");
      store.setPrompt(remoteDraftId, "remote draft");
      store.addImage(localDraftId, makeImage({ id: "img-local", previewUrl: "blob:local-draft" }));
      store.setPrompt(localThreadRef, "local thread draft");
      store.setPrompt(remoteThreadRef, "remote thread draft");
      store.setPrompt(localQueuedEditDraftId, "local queued edit");
      store.addImage(
        localQueuedEditDraftId,
        makeImage({ id: "img-local-queued", previewUrl: "blob:local-queued-edit" }),
      );
      store.setPrompt(remoteQueuedEditDraftId, "remote queued edit");
      useComposerDraftStore.setState({
        rewindingThreadKeys: new Set([
          threadKeyFor(threadId, TEST_ENVIRONMENT_ID),
          threadKeyFor(otherThreadId, OTHER_TEST_ENVIRONMENT_ID),
        ]),
      });

      onTestFinished(clearAllComposerDraftHistory);
      const cachedChips = (draftKey: string) =>
        getOrCreateComposerDraftPayloads(
          draftKey,
          () => new Set(["deleted chip"]),
          (chips) => chips.clear(),
        );
      // An emptied draft keeps its undo history without a store row.
      const emptiedLocalChips = cachedChips(
        composerTargetKey(scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("thread-emptied"))),
      );
      const localDraftChips = cachedChips(localDraftId);
      const remoteThreadChips = cachedChips(composerTargetKey(remoteThreadRef));

      clearComposerDraftsEnvironment(TEST_ENVIRONMENT_ID);

      expect(emptiedLocalChips.size).toBe(0);
      expect(localDraftChips.size).toBe(0);
      expect(remoteThreadChips.size).toBe(1);

      const next = useComposerDraftStore.getState();
      expect([...next.rewindingThreadKeys]).toEqual([
        threadKeyFor(otherThreadId, OTHER_TEST_ENVIRONMENT_ID),
      ]);
      expect(next.getDraftThreadByProjectRef(projectRef)).toBeNull();
      expect(next.getDraftThreadByProjectRef(remoteProjectRef)).not.toBeNull();
      expect(next.getComposerDraft(localDraftId)).toBeNull();
      expect(next.getComposerDraft(remoteDraftId)?.prompt).toBe("remote thread draft");
      expect(next.getComposerDraft(localThreadRef)).toBeNull();
      expect(next.getComposerDraft(remoteThreadRef)?.prompt).toBe("remote thread draft");
      expect(next.getComposerDraft(localQueuedEditDraftId)).toBeNull();
      expect(next.getComposerDraft(remoteQueuedEditDraftId)?.prompt).toBe("remote queued edit");
      expect(revokeSpy).toHaveBeenCalledWith("blob:local-draft");
      expect(revokeSpy).toHaveBeenCalledWith("blob:local-queued-edit");
    } finally {
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it("clears an environment's question attachment drafts", () => {
    const store = useComposerDraftStore.getState();
    const localQuestionDraftId = questionAttachmentDraftId(
      TEST_ENVIRONMENT_ID,
      threadId,
      "request-1",
      "question-1",
    );
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const revokeSpy = vi.fn<(url: string) => void>();
    URL.revokeObjectURL = revokeSpy;

    try {
      store.setPrompt(localQuestionDraftId, "question answer");
      store.addImages(localQuestionDraftId, [
        makeImage({ id: "img-question", previewUrl: "blob:local-question" }),
      ]);

      clearComposerDraftsEnvironment(TEST_ENVIRONMENT_ID);

      const next = useComposerDraftStore.getState();
      expect(next.getComposerDraft(localQuestionDraftId)).toBeNull();
      expect(partializeComposerDraftStoreState(next).draftsByThreadKey).not.toHaveProperty(
        localQuestionDraftId,
      );
      expect(revokeSpy).toHaveBeenCalledWith("blob:local-question");
    } finally {
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it("does not save an environment's message that is still uploading after it is removed", () => {
    const store = useComposerDraftStore.getState();
    const localThreadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
    const localThreadKey = threadKeyFor(threadId, TEST_ENVIRONMENT_ID);
    const upload = Promise.withResolvers<void>();
    store.setPrompt(localThreadRef, "message being sent");
    store.clearComposerContent(localThreadRef, { keepSavedUntil: upload.promise });
    expect(useComposerDraftStore.getState().sendingDraftsByThreadKey).toHaveProperty(
      localThreadKey,
    );

    clearComposerDraftsEnvironment(TEST_ENVIRONMENT_ID);

    const next = useComposerDraftStore.getState();
    expect(next.sendingDraftsByThreadKey).not.toHaveProperty(localThreadKey);
    expect(partializeComposerDraftStoreState(next).draftsByThreadKey).not.toHaveProperty(
      localThreadKey,
    );
    upload.resolve();
  });

  it("keeps a group draft apart from the project's ordinary draft, through a reload", () => {
    const store = useComposerDraftStore.getState();
    const group = { id: "group-1", name: "Launch" };
    const logicalKey = scopedProjectKey(projectRef);
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setPrompt(draftId, "ordinary draft");
    store.setLogicalProjectDraftThreadId(logicalKey, projectRef, otherDraftId, {
      threadId: otherThreadId,
      group,
    });

    // An ordinary New thread still opens its own draft, and never the group's.
    const next = useComposerDraftStore.getState();
    expect(next.getDraftSessionByLogicalProjectKey(logicalKey)?.draftId).toBe(draftId);
    expect(next.getComposerDraft(draftId)?.prompt).toBe("ordinary draft");
    expect(next.getDraftSessionByLogicalProjectKey(logicalKey, group.id)?.draftId).toBe(
      otherDraftId,
    );

    // The empty group draft keeps its group when it moves machine and when the app reloads.
    next.setDraftThreadContext(otherDraftId, { projectRef: remoteProjectRef });
    const state = useComposerDraftStore.getState();
    const hydrated = useComposerDraftStore.persist.getOptions().merge!(
      JSON.parse(JSON.stringify(partializeComposerDraftStoreState(state))),
      useComposerDraftStore.getInitialState(),
    );
    expect(hydrated.draftThreadsByThreadKey[otherDraftId]).toMatchObject({
      environmentId: OTHER_TEST_ENVIRONMENT_ID,
      logicalProjectKey: logicalKey,
      group,
    });
    expect(hydrated.draftThreadsByThreadKey[draftId]?.group).toBeUndefined();
    expect(hydrated.logicalProjectDraftThreadKeyByLogicalProjectKey[logicalKey]).toBe(draftId);
  });

  it("rotates a failed bootstrap thread id without losing its draft", () => {
    const store = useComposerDraftStore.getState();
    const retryThreadId = ThreadId.make("thread-retry");
    store.setProjectDraftThreadId(projectRef, draftId, {
      threadId,
      branch: "feature/test",
      worktreePath: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      envMode: "worktree",
      startFromOrigin: true,
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    store.setPrompt(draftId, "keep this prompt");
    markPromotedDraftThreadByRef(scopeThreadRef(TEST_ENVIRONMENT_ID, threadId));

    store.setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), projectRef, draftId, {
      threadId: retryThreadId,
      createdAt: "2026-01-01T00:01:00.000Z",
    });

    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      threadId: retryThreadId,
      branch: "feature/test",
      worktreePath: null,
      createdAt: "2026-01-01T00:01:00.000Z",
      envMode: "worktree",
      startFromOrigin: true,
      runtimeMode: "approval-required",
      interactionMode: "plan",
      promotedTo: null,
    });
    expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(
      "keep this prompt",
    );
  });

  it("keeps invested composer drafts alive unmapped when remapping a project to a new draft thread", () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setPrompt(draftId, "keep me around");

    store.setProjectDraftThreadId(projectRef, otherDraftId, { threadId: otherThreadId });

    expect(useComposerDraftStore.getState().getDraftThreadByProjectRef(projectRef)?.threadId).toBe(
      otherThreadId,
    );
    expect(useComposerDraftStore.getState().getDraftThread(draftId)?.threadId).toBe(threadId);
    expect(draftByKey(draftId)?.prompt).toBe("keep me around");
  });

  it("does not clear composer drafts for existing server threads during promotion cleanup", () => {
    const store = useComposerDraftStore.getState();
    const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
    store.setPrompt(threadRef, "keep me");

    markPromotedDraftThreadByRef(scopeThreadRef(TEST_ENVIRONMENT_ID, threadId));

    expect(useComposerDraftStore.getState().getDraftThread(threadRef)).toBeNull();
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("keep me");
  });

  it("restores a failed draft without changing the fresh draft", () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    const sentDraft = useComposerDraftStore.getState().getDraftSession(draftId)!;
    markPromotedDraftThreadByRef(scopeThreadRef(TEST_ENVIRONMENT_ID, threadId));
    const freshId = DraftId.make("fresh-background-draft");
    store.setProjectDraftThreadId(projectRef, freshId, { threadId: ThreadId.make("fresh-thread") });
    store.setPrompt(freshId, "new work");
    store.setDraftThreadContext(draftId, { branch: "retry-base" });
    restoreFailedDraftThread(draftId, sentDraft, ThreadId.make("retry-thread"));
    store.setPrompt(draftId, "retry work");
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toBeNull();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.threadId).toBe(
      "retry-thread",
    );
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.branch).toBe("retry-base");
    expect(draftByKey(freshId)?.prompt).toBe("new work");
    expect(draftByKey(draftId)?.prompt).toBe("retry work");
  });

  it("restores a sent draft unpromoted when reloaded before its uploads finish", async () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setPrompt(draftId, "unsent message");
    markPromotedDraftThreadByRef(scopeThreadRef(TEST_ENVIRONMENT_ID, threadId));
    const upload = Promise.withResolvers<void>();
    store.clearComposerContent(draftId, { keepSavedUntil: upload.promise });
    const reload = () =>
      useComposerDraftStore.persist.getOptions().merge!(
        JSON.parse(
          JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
        ),
        useComposerDraftStore.getInitialState(),
      );

    const duringUpload = reload();
    expect(duringUpload.draftThreadsByThreadKey[draftId]?.promotedTo).toBeNull();
    expect(duringUpload.draftsByThreadKey[draftId]?.prompt).toBe("unsent message");

    upload.resolve();
    await upload.promise;
    expect(reload().draftThreadsByThreadKey[draftId]?.promotedTo).toEqual(
      scopeThreadRef(TEST_ENVIRONMENT_ID, threadId),
    );
  });

  it("clears branch and worktree but keeps env mode when remapping a draft to another environment", () => {
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, {
      threadId,
      branch: "feature/local-only",
      worktreePath: "/tmp/local-worktree",
      envMode: "worktree",
      startFromOrigin: true,
    });

    store.setLogicalProjectDraftThreadId(scopedProjectKey(projectRef), remoteProjectRef, draftId, {
      threadId,
    });

    expect(useComposerDraftStore.getState().getDraftThread(draftId)).toMatchObject({
      environmentId: OTHER_TEST_ENVIRONMENT_ID,
      projectId,
      branch: null,
      worktreePath: null,
      envMode: "worktree",
      startFromOrigin: true,
    });
  });

  it.each(["setProjectDraftThreadId"] as const)(
    "clears stale upload metadata when retargeting a draft to another environment via %s",
    (method) => {
      const store = useComposerDraftStore.getState();
      const hydratedFile: ComposerFileAttachment = {
        ...makeFile("file-cross-environment"),
        file: null,
        uploadedAttachmentId: "local-environment-upload",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      };
      const retarget = (target: typeof projectRef) => {
        if (method === "setProjectDraftThreadId") {
          store.setProjectDraftThreadId(target, draftId, { threadId });
        } else {
          store.setDraftThreadContext(draftId, { projectRef: target });
        }
      };

      store.setProjectDraftThreadId(projectRef, draftId, { threadId });
      store.addFiles(draftId, [hydratedFile]);

      retarget(otherProjectRef);
      expect(store.getComposerDraft(draftId)?.files[0]).toMatchObject({
        uploadedAttachmentId: "local-environment-upload",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      });

      retarget(remoteProjectRef);

      const file = store.getComposerDraft(draftId)?.files[0];
      expect(file).toMatchObject({
        id: hydratedFile.id,
        file: null,
      });
      expect(file?.uploadedAttachmentId).toBeUndefined();
      expect(file?.uploadEnvironmentId).toBeUndefined();
      expect(file && composerFileNeedsReattach(file)).toBe(true);
    },
  );
});

function modelReconciliationHarness(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  initialStatus: EnvironmentShellStatus = "live",
) {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  onTestFinished(() => registry.dispose());
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const selectedThreadId = ThreadId.make("another-selected-thread");
  const thread: OrchestrationV2ThreadShell = {
    ...makeThreadProjectionFixture().thread,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
  };
  const initialSnapshot: OrchestrationV2ShellSnapshot = {
    schemaVersion: 1,
    snapshotSequence: 0,
    projects: [],
    archivedThreads: [],
    threads: [
      { ...thread, id: threadId },
      { ...thread, id: selectedThreadId },
    ],
  };
  const shellStateAtom = Atom.make<EnvironmentShellState>({
    ...EMPTY_SHELL_STATE,
    snapshot: Option.some(initialSnapshot),
    status: initialStatus,
  });
  const shellResultAtom = Atom.map(shellStateAtom, AsyncResult.success);
  const snapshotAtom = createEnvironmentSnapshotAtom(() => shellResultAtom)(environmentId);
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map([
      [
        environmentId,
        {
          target: new PrimaryConnectionTarget({
            environmentId,
            label: "Environment",
            httpBaseUrl: "https://example.test",
            wsBaseUrl: "wss://example.test",
          }),
          profile: Option.none(),
          enabled: true,
        },
      ],
    ]),
  });
  // A pick sent to the thread: shown over the durable snapshot until it settles.
  const inFlightPickAtom = Atom.make<ModelSelection | null>(null);
  const visibleSnapshotAtom = Atom.make((get) => {
    const snapshot = get(snapshotAtom);
    const pick = get(inFlightPickAtom);
    if (!snapshot || !pick) return snapshot;
    return {
      ...snapshot,
      threads: snapshot.threads.map((candidate) =>
        candidate.id === threadId ? { ...candidate, modelSelection: pick } : candidate,
      ),
    };
  });
  const pendingThreadIdsAtom = Atom.map(
    inFlightPickAtom,
    (pick): ReadonlySet<ThreadId> => new Set(pick ? [threadId] : []),
  );
  const shells = createEnvironmentThreadShellAtoms({
    catalogValueAtom,
    connectionPhaseAtom: () => Atom.make("connected" as const),
    snapshotAtom: () => visibleSnapshotAtom,
    shellStateAtom: () => Atom.make({ status: "live" as const, removedAt: new Map() }),
    threadFamilyAtom: () => Atom.make(AsyncResult.initial()),
    hiddenThreadTagsAtom: () => Atom.make(null),
    threadGroupsEnabledAtom: () => Atom.make(true),
  });
  const selectedShell = shells.threadShellAtom({ environmentId, threadId: selectedThreadId });
  onTestFinished(registry.mount(selectedShell));
  onTestFinished(
    subscribeComposerDraftModelReconciliation({
      registry,
      threadShellAtom: shells.threadShellAtom,
      threadRefsAtom: shells.threadRefsAtom,
      shellStateAtom: () => shellResultAtom,
      pendingThreadIdsAtom: () => pendingThreadIdsAtom,
    }),
  );
  flush();
  return {
    flush,
    showInFlightPick(pick: ModelSelection | null) {
      registry.set(inFlightPickAtom, pick);
      flush();
    },
    setStatus(status: EnvironmentShellStatus) {
      registry.set(shellStateAtom, { ...registry.get(shellStateAtom), status });
      flush();
    },
    update(changes: Partial<OrchestrationV2ThreadShell>, status?: EnvironmentShellStatus) {
      const state = registry.get(shellStateAtom);
      const snapshot = Option.getOrThrow(state.snapshot);
      registry.set(shellStateAtom, {
        ...state,
        status: status ?? state.status,
        snapshot: Option.some(
          applyShellStreamEvent(snapshot, {
            kind: "thread.updated",
            location: "active",
            sequence: snapshot.snapshotSequence + 1,
            thread: { ...snapshot.threads[0]!, ...changes },
          }),
        ),
      });
      flush();
      expect(registry.get(selectedShell)?.id).toBe(selectedThreadId);
    },
    model: () => registry.get(shells.threadShellAtom({ environmentId, threadId }))!.modelSelection,
  };
}

type PromotionShell = NonNullable<
  Parameters<typeof resolveDraftPromotionNavigationTarget>[0]["serverThread"]
>;

function draftPromotionHarness() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  onTestFinished(() => registry.dispose());
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const threadRefsAtom = Atom.make<ReadonlyArray<ScopedThreadRef>>([]);
  const shellAtoms = new Map<string, Atom.Writable<PromotionShell | null>>();
  const shellAtom = (ref: ScopedThreadRef) => {
    const key = scopedThreadKey(ref);
    let atom = shellAtoms.get(key);
    if (!atom) {
      atom = Atom.make<PromotionShell | null>(null);
      shellAtoms.set(key, atom);
    }
    return atom;
  };
  onTestFinished(
    subscribeDraftThreadPromotion({ registry, threadRefsAtom, threadShellAtom: shellAtom }),
  );
  flush();
  return {
    flush,
    arrive(ref: ScopedThreadRef, shell: PromotionShell | null = null) {
      registry.set(shellAtom(ref), shell);
      registry.set(threadRefsAtom, [...registry.get(threadRefsAtom), ref]);
      flush();
    },
    updateShell(ref: ScopedThreadRef, shell: PromotionShell) {
      registry.set(shellAtom(ref), shell);
      flush();
    },
  };
}

it("takes an unsent draft along when its thread moves to another machine", async () => {
  resetComposerDraftStore();
  const here = scopeThreadRef(TEST_ENVIRONMENT_ID, ThreadId.make("thread-moving"));
  const there = scopeThreadRef(EnvironmentId.make("environment-there"), ThreadId.make("moved"));
  type Shell = Pick<EnvironmentThreadShell, "handoff">;
  const move = { handoffId: "handoff", environmentId: there.environmentId, label: "There" };
  const shellAtom = Atom.make<Shell | null>({ handoff: { ...move, state: "departing" } });
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      task();
      return () => {};
    },
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(
    subscribeMovedComposerDrafts({
      registry,
      threadRefsAtom: Atom.make<ReadonlyArray<ScopedThreadRef>>([here]),
      threadShellAtom: () => shellAtom,
      catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
    }),
  );
  const store = useComposerDraftStore.getState();
  store.setPrompt(here, "Half-written message");
  const preparing = {
    id: "preparing",
    name: "shot.png",
    file: new File(["image"], "shot.png", { type: "image/png" }),
    hidden: false,
  };
  addPreparingComposerImages(composerTargetKey(here), [preparing]);
  expect(store.getComposerDraft(here)?.prompt).toBe("Half-written message");

  registry.set(shellAtom, {
    handoff: { ...move, state: "departed", threadId: there.threadId },
  });

  expect(store.getComposerDraft(there)?.prompt).toBe("Half-written message");
  expect(store.getComposerDraft(here)).toBeNull();
  // The placeholder follows in a microtask, after any finished image has joined.
  await Promise.resolve();
  expect(getPreparingComposerImages(composerTargetKey(here))).toEqual([]);
  expect(getPreparingComposerImages(composerTargetKey(there))).toEqual([preparing]);
});

describe("composerDraftStore draft promotion", () => {
  const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("project-promotion"));
  const draftId = DraftId.make("draft-promotion");
  const threadId = ThreadId.make("thread-promotion");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const preparingRun = {
    runId: RunId.make("run-promotion"),
    status: "preparing" as const,
    requestedAt: "2026-03-29T00:00:00.000Z",
    startedAt: null,
    completedAt: null,
    assistantMessageId: null,
  };

  beforeEach(resetComposerDraftStore);

  it("stays on the draft until the server owns the send", () => {
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: threadRef,
        serverThread: { latestRun: preparingRun, latestUserMessageAt: null },
        backgroundSubmissionPending: false,
      }),
    ).toBeNull();
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: threadRef,
        serverThread: { latestRun: null, latestUserMessageAt: null },
        backgroundSubmissionPending: false,
      }),
    ).toBeNull();
    const persisted = { latestRun: preparingRun, latestUserMessageAt: "2026-03-29T00:00:00.000Z" };
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: threadRef,
        serverThread: persisted,
        backgroundSubmissionPending: false,
      }),
    ).toBe(threadRef);
    expect(
      resolveDraftPromotionNavigationTarget({
        serverThreadRef: threadRef,
        serverThread: persisted,
        backgroundSubmissionPending: true,
      }),
    ).toBeNull();
  });

  it("marks a draft promoting when its reserved thread arrives, then finalizes into it", async () => {
    const h = draftPromotionHarness();
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    store.setPrompt(draftId, "typed during setup");
    h.flush();
    expect(store.getDraftSession(draftId)?.promotedTo).toBeNull();

    h.arrive(threadRef, { latestRun: preparingRun, latestUserMessageAt: null });
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toEqual(
      threadRef,
    );

    h.updateShell(threadRef, {
      latestRun: preparingRun,
      latestUserMessageAt: "2026-03-29T00:00:00.000Z",
    });
    await waitForDraftHeroTransition();

    const state = useComposerDraftStore.getState();
    expect(state.getDraftSession(draftId)).toBeNull();
    expect(state.getPromotedDraftRedirect(draftId)).toEqual(threadRef);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("typed during setup");
  });

  it("holds a background submission on its draft until the send settles", async () => {
    const h = draftPromotionHarness();
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    beginBackgroundDraftSubmissionByRef(threadRef);
    h.arrive(threadRef, {
      latestRun: preparingRun,
      latestUserMessageAt: "2026-03-29T00:00:00.000Z",
    });
    await waitForDraftHeroTransition();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toEqual(
      threadRef,
    );

    clearBackgroundDraftSubmissionByRef(threadRef);
    h.flush();
    await waitForDraftHeroTransition();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)).toBeNull();
  });

  it("does not finalize a draft whose send failed and was restored", async () => {
    const h = draftPromotionHarness();
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(projectRef, draftId, { threadId });
    const sent = useComposerDraftStore.getState().getDraftSession(draftId)!;
    h.arrive(threadRef, {
      latestRun: { ...preparingRun, status: "failed" as const },
      latestUserMessageAt: null,
    });
    restoreFailedDraftThread(draftId, sent, ThreadId.make("retry-thread"));
    h.flush();
    await waitForDraftHeroTransition();
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.threadId).toBe(
      "retry-thread",
    );
  });
});

describe("composerDraftStore modelSelection", () => {
  const threadId = ThreadId.make("thread-model-options");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("follows a saved provider migration when a sent choice missed the mounted acknowledgement", () => {
    const store = useComposerDraftStore.getState();
    const sent = createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4", [
      { id: "reasoningEffort", value: "xhigh" },
    ]);
    const migrated = createModelSelection(CODEX_INSTANCE, "gpt-5.4");
    store.setModelSelection(threadRef, sent, { explicit: true });
    store.setModelSelection(scopeThreadRef(OTHER_TEST_ENVIRONMENT_ID, threadId), sent, {
      explicit: true,
    });
    store.setPrompt(threadRef, "sent before navigating away");
    store.clearComposerContent(threadRef);
    store.acknowledgeSubmittedModelSelection(threadRef, sent);

    // The view never observes the accepted `sent` selection before the
    // server changes the thread to `migrated`.
    store.syncThreadModelSelection(threadRef, migrated);

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.activeProvider).toBe(migrated.instanceId);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBeUndefined();
    expect(draftFor(threadId, OTHER_TEST_ENVIRONMENT_ID)?.activeProvider).toBe(sent.instanceId);
    expect(draftFor(threadId, OTHER_TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBe(true);
  });

  it("holds an accepted queued choice through stale shells, remount, and later migration", async () => {
    vi.useFakeTimers();
    try {
      const store = useComposerDraftStore.getState();
      const old = createModelSelection(CODEX_INSTANCE, "gpt-5.4");
      const chosen = createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4");
      const migrated = createModelSelection(CLAUDE_AGENT_INSTANCE, "claude-opus-4-6");
      const messageId = MessageId.make("accepted-queued-choice");
      const acceptedRunId = RunId.make("accepted-queued-run");
      const queued = {
        runs: [{ id: acceptedRunId, ordinal: 2, userMessageId: messageId, status: "queued" }],
      } as unknown as import("@t3tools/contracts/orchestrationV2").OrchestrationV2ThreadProjection;
      const completed = {
        runs: [{ id: acceptedRunId, ordinal: 2, userMessageId: messageId, status: "completed" }],
      } as unknown as import("@t3tools/contracts/orchestrationV2").OrchestrationV2ThreadProjection;
      store.setModelSelection(threadRef, chosen, { explicit: true });
      store.acknowledgeSubmittedModelSelection(threadRef, chosen, {
        messageId,
        sequence: 10,
        selection: chosen,
      });

      // Unrelated shell metadata may change after admission while its model stays old.
      store.syncThreadModelSelection(threadRef, old, {
        shellSequence: 11,
        projection: queued,
        projectionSequence: 10,
      });
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.activeProvider).toBe(chosen.instanceId);
      await vi.advanceTimersByTimeAsync(300);
      resetComposerDraftStore();
      await useComposerDraftStore.persist.rehydrate();
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.acceptedModelSelection?.messageId).toBe(
        messageId,
      );

      // The run starts ahead of the shell. A stale shell still must not reset the draft.
      store.syncThreadModelSelection(threadRef, old, {
        shellSequence: 11,
        shellLatestRun: { runId: RunId.make("previous-run"), status: "completed" },
        projection: completed,
        projectionSequence: 12,
      });
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.activeProvider).toBe(chosen.instanceId);
      store.syncThreadModelSelection(threadRef, migrated, {
        shellSequence: 12,
        shellLatestRun: { runId: acceptedRunId, status: "completed" },
        projection: completed,
        projectionSequence: 13,
      });
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.activeProvider).toBe(migrated.instanceId);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.acceptedModelSelection).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a newer unsent choice when an earlier accepted queue later migrates", () => {
    const store = useComposerDraftStore.getState();
    const submitted = createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4");
    const newer = createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4", [
      { id: "reasoningEffort", value: "high" },
    ]);
    const migrated = createModelSelection(CLAUDE_AGENT_INSTANCE, "claude-opus-4-6");
    const messageId = MessageId.make("earlier-accepted-choice");
    store.setModelSelection(threadRef, submitted, { explicit: true });
    store.acknowledgeSubmittedModelSelection(threadRef, submitted, {
      messageId,
      sequence: 10,
      selection: submitted,
    });
    store.setModelSelection(threadRef, newer, { explicit: true, replaceOptions: true });
    store.syncThreadModelSelection(threadRef, migrated, {
      shellSequence: 14,
      projection: {
        runs: [{ userMessageId: messageId, status: "completed" }],
      } as unknown as import("@t3tools/contracts/orchestrationV2").OrchestrationV2ThreadProjection,
      projectionSequence: 13,
    });
    expect(
      draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider[newer.instanceId],
    ).toEqual(newer);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBe(true);
  });

  it("keeps the effective sent provider when an obsolete explicit choice fell back", () => {
    const store = useComposerDraftStore.getState();
    const obsolete = createModelSelection(CODEX_SECONDARY_INSTANCE, "old-model");
    const effective = createModelSelection(CODEX_INSTANCE, "gpt-5.4");
    store.setModelSelection(threadRef, obsolete, { explicit: true });
    store.acknowledgeSubmittedModelSelection(threadRef, obsolete, {
      messageId: MessageId.make("fallback-send"),
      sequence: 10,
      selection: effective,
    });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.activeProvider).toBe(effective.instanceId);
    expect(
      draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider[effective.instanceId],
    ).toEqual(effective);
  });

  it("keeps a newer unsent provider or option change after the earlier send succeeds", () => {
    const store = useComposerDraftStore.getState();
    const sent = createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4", [
      { id: "reasoningEffort", value: "xhigh" },
    ]);
    const migrated = createModelSelection(CODEX_INSTANCE, "gpt-5.4");
    for (const newer of [
      createModelSelection(CLAUDE_AGENT_INSTANCE, "claude-opus-4-6"),
      createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4", [
        { id: "reasoningEffort", value: "high" },
      ]),
    ]) {
      store.setModelSelection(threadRef, sent, { explicit: true, replaceOptions: true });
      store.clearComposerContent(threadRef);
      store.setModelSelection(threadRef, newer, { explicit: true, replaceOptions: true });

      store.acknowledgeSubmittedModelSelection(threadRef, sent);
      store.syncThreadModelSelection(threadRef, migrated);

      const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
      expect(draft?.activeProvider).toBe(newer.instanceId);
      expect(draft?.modelSelectionByProvider[newer.instanceId]).toEqual(newer);
      expect(draft?.modelSelectionExplicit).toBe(true);
    }
  });

  it("follows an agent provider switch after a sent selection without losing draft content", () => {
    const store = useComposerDraftStore.getState();
    const direct = createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4", [
      { id: "reasoningEffort", value: "xhigh" },
    ]);
    const proxy = createModelSelection(CODEX_INSTANCE, "gpt-5.4");
    store.setModelSelection(threadRef, direct, { explicit: true });
    store.setStickyModelSelection(direct);
    store.clearComposerContent(threadRef);
    store.syncThreadModelSelection(threadRef, direct);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBeUndefined();
    store.setPrompt(threadRef, "continue");
    store.setModelSelection(scopeThreadRef(OTHER_TEST_ENVIRONMENT_ID, threadId), direct);

    store.syncThreadModelSelection(threadRef, proxy);

    const draft = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(draft?.activeProvider).toBe(proxy.instanceId);
    expect(draft?.modelSelectionByProvider[proxy.instanceId]).toEqual(proxy);
    expect(draft?.prompt).toBe("continue");
    expect(draft?.modelSelectionExplicit).toBeUndefined();
    expect(draftFor(threadId, OTHER_TEST_ENVIRONMENT_ID)?.activeProvider).toBe(direct.instanceId);
    expect(useComposerDraftStore.getState().stickyActiveProvider).toBe(direct.instanceId);
  });

  it("keeps the retry provider after a failed send and reopening the thread", () => {
    const store = useComposerDraftStore.getState();
    const saved = createModelSelection(CODEX_INSTANCE, "gpt-5.4");
    const retry = createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4");
    store.setModelSelection(threadRef, retry, { explicit: true });
    store.clearComposerContent(threadRef);
    store.setPrompt(threadRef, "retry the rejected send");

    // A rejected send leaves the saved thread selection unchanged. Mounting
    // the thread again must preserve the user's rejected provider choice.
    store.syncThreadModelSelection(threadRef, saved);

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.activeProvider).toBe(retry.instanceId);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBe(true);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("retry the rejected send");
  });

  it("preserves an unsent user selection until the server accepts it", () => {
    const store = useComposerDraftStore.getState();
    const direct = createModelSelection(CODEX_SECONDARY_INSTANCE, "gpt-5.4");
    const proxy = createModelSelection(CODEX_INSTANCE, "gpt-5.4");
    store.setModelSelection(threadRef, direct, { explicit: true });

    store.syncThreadModelSelection(threadRef, proxy);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.activeProvider).toBe(direct.instanceId);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBe(true);

    store.syncThreadModelSelection(threadRef, direct);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBeUndefined();
    store.syncThreadModelSelection(threadRef, proxy);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.activeProvider).toBe(proxy.instanceId);
  });

  it("replaces stale options on the same provider with the saved thread selection", () => {
    const store = useComposerDraftStore.getState();
    store.setModelSelection(
      threadRef,
      modelSelection(CODEX_DRIVER, "gpt-5.4", {
        reasoningEffort: "xhigh",
        fastMode: true,
      }),
    );
    const reported = modelSelection(CODEX_DRIVER, "gpt-5.3-codex");

    store.syncThreadModelSelection(threadRef, reported);

    expect(
      draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider[CODEX_INSTANCE],
    ).toEqual(reported);
    const synchronized = useComposerDraftStore.getState();
    store.syncThreadModelSelection(threadRef, reported);
    expect(useComposerDraftStore.getState()).toBe(synchronized);
  });

  it("retains a pick matching cached state until the live shell confirms it", () => {
    const h = modelReconciliationHarness(TEST_ENVIRONMENT_ID, threadId, "cached");
    const pick = h.model();
    useComposerDraftStore.getState().setModelSelection(threadRef, pick, { explicit: true });
    h.flush();
    const before = draftFor(threadId, TEST_ENVIRONMENT_ID);
    expect(before?.modelSelectionByProvider[pick.instanceId]).toEqual(pick);

    for (const status of ["empty", "synchronizing", "cached"] as const) {
      h.setStatus(status);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    }
    h.update({ modelSelection: { ...pick, model: "remote-model" } }, "live");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    h.update({ modelSelection: pick }, "synchronizing");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    h.setStatus("live");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBeUndefined();
  });

  it.each(["consecutive model", "consecutive options", "returning model"] as const)(
    "releases only the latest accepted pick after %s picks",
    (kind) => {
      const store = useComposerDraftStore.getState();
      store.setPrompt(threadRef, "keep this follow-up");
      const select = () => {
        if (kind === "consecutive options") {
          store.setProviderModelOptions(
            threadRef,
            CODEX_DRIVER,
            toSelections({ reasoningEffort: "high" }),
            { instanceId: CODEX_INSTANCE, model: "gpt-5.5" },
          );
        } else {
          store.setModelSelection(threadRef, modelSelection(CODEX_DRIVER, "gpt-5.5"), {
            explicit: true,
          });
        }
      };
      select();
      const first = draftFor(threadId, TEST_ENVIRONMENT_ID)!.modelSelectionByProvider[
        CODEX_INSTANCE
      ]!;
      if (kind === "returning model") {
        store.setModelSelection(threadRef, modelSelection(CODEX_DRIVER, "gpt-5.4"), {
          explicit: true,
        });
      }
      select();
      const latest = draftFor(threadId, TEST_ENVIRONMENT_ID)!;

      store.releaseModelSelection(threadRef, first);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toBe(latest);
      store.releaseModelSelection(threadRef, latest.modelSelectionByProvider[CODEX_INSTANCE]!);
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionExplicit).toBeUndefined();
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider).toEqual({});
      expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("keep this follow-up");
    },
  );

  it("releases an inactive thread pick only after its queued model becomes durable", () => {
    const store = useComposerDraftStore.getState();
    const pick = modelSelection(CODEX_DRIVER, "gpt-5.5", { fastMode: false });
    store.setPrompt(threadRef, "keep this unsent follow-up");
    store.addImage(threadRef, makeImage({ id: "image", previewUrl: "blob:keep-image" }));
    store.setTerminalContexts(threadRef, [makeTerminalContext({ id: "terminal" })]);
    store.setRuntimeMode(threadRef, "approval-required");
    store.setInteractionMode(threadRef, "plan");
    store.setModelSelection(threadRef, pick, { explicit: true });
    const before = draftFor(threadId, TEST_ENVIRONMENT_ID)!;
    const remoteRef = scopeThreadRef(OTHER_TEST_ENVIRONMENT_ID, threadId);
    store.setModelSelection(remoteRef, pick, { explicit: true });
    const remoteBefore = draftFor(threadId, OTHER_TEST_ENVIRONMENT_ID);
    const h = modelReconciliationHarness(TEST_ENVIRONMENT_ID, threadId);

    h.update({ status: "queued" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual(before);
    h.update({ status: "running", modelSelection: modelSelection(CODEX_DRIVER, "gpt-5.5") });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toEqual({
      ...before,
      activeProvider: null,
      modelSelectionByProvider: {},
      modelSelectionExplicit: undefined,
    });
    expect(draftFor(threadId, OTHER_TEST_ENVIRONMENT_ID)).toEqual(remoteBefore);

    const remoteModel = DEFAULT_MODEL_BY_PROVIDER[CLAUDE_AGENT_DRIVER]!;
    h.update({ modelSelection: modelSelection(CLAUDE_AGENT_DRIVER, remoteModel) });
    const effective = deriveEffectiveComposerModelState({
      threadStarted: false,
      draft: draftFor(threadId, TEST_ENVIRONMENT_ID),
      providers: [
        {
          instanceId: CLAUDE_AGENT_INSTANCE,
          driver: CLAUDE_AGENT_DRIVER,
          enabled: true,
          installed: true,
          version: null,
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-01-01T00:00:00.000Z",
          models: [{ slug: remoteModel, name: remoteModel, isCustom: false, capabilities: {} }],
          slashCommands: [],
          skills: [],
        },
      ],
      selectedProvider: CLAUDE_AGENT_DRIVER,
      selectedInstanceId: CLAUDE_AGENT_INSTANCE,
      threadModelSelection: h.model(),
      projectModelSelection: null,
      settings: DEFAULT_UNIFIED_SETTINGS,
    });
    expect(effective.selectedModel).toBe(remoteModel);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider).toEqual({});
  });

  it("replaces only the targeted provider options on the current model selection", () => {
    const store = useComposerDraftStore.getState();

    store.setModelSelection(
      threadRef,
      modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6", {
        effort: "max",
        fastMode: true,
      }),
    );
    store.setStickyModelSelection(
      modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6", {
        effort: "max",
        fastMode: true,
      }),
    );

    store.setProviderModelOptions(
      threadRef,
      CLAUDE_AGENT_DRIVER,
      toSelections({ thinking: false }),
      {
        persistSticky: true,
      },
    );

    expect(
      draftFor(threadId, TEST_ENVIRONMENT_ID)?.modelSelectionByProvider[CLAUDE_AGENT_INSTANCE],
    ).toEqual(
      modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6", {
        thinking: false,
      }),
    );
    expect(
      useComposerDraftStore.getState().stickyModelSelectionByProvider[CLAUDE_AGENT_INSTANCE],
    ).toEqual(
      modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6", {
        thinking: false,
      }),
    );
  });

  describe("seeded draft model on a started thread", () => {
    const providers: ReadonlyArray<ServerProvider> = [
      {
        instanceId: CODEX_INSTANCE,
        driver: CODEX_DRIVER,
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: ["gpt-5.4", "gpt-5.3-codex"].map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: {},
        })),
        slashCommands: [],
        skills: [],
      },
    ];
    const threadSelection = modelSelection(CODEX_DRIVER, "gpt-5.3-codex", {
      reasoningEffort: "low",
    });
    const effective = (threadStarted: boolean, baseSelection = threadSelection) => {
      const state = deriveEffectiveComposerModelState({
        draft: useComposerDraftStore.getState().getComposerDraft(threadRef),
        threadStarted,
        providers,
        selectedProvider: CODEX_DRIVER,
        selectedInstanceId: CODEX_INSTANCE,
        threadModelSelection: baseSelection,
        projectModelSelection: null,
        settings: DEFAULT_UNIFIED_SETTINGS,
      });
      return {
        model: state.selectedModel,
        options: state.modelOptions?.[CODEX_INSTANCE] ?? [],
      };
    };

    it("applies the seed only until the thread starts, then only an explicit pick wins", () => {
      const store = useComposerDraftStore.getState();
      store.setModelSelection(
        threadRef,
        modelSelection(CODEX_DRIVER, "gpt-5.4", { reasoningEffort: "high" }),
      );

      expect(effective(false)).toEqual({
        model: "gpt-5.4",
        options: toSelections({ reasoningEffort: "high" }),
      });
      expect(effective(true)).toEqual({
        model: "gpt-5.3-codex",
        options: toSelections({ reasoningEffort: "low" }),
      });

      store.setModelSelection(
        threadRef,
        modelSelection(CODEX_DRIVER, "gpt-5.4", { reasoningEffort: "high" }),
        { explicit: true },
      );
      expect(effective(true)).toEqual({
        model: "gpt-5.4",
        options: toSelections({ reasoningEffort: "high" }),
      });
    });

    it("keeps the thread's model when traits change over a seed", () => {
      const store = useComposerDraftStore.getState();
      store.setModelSelection(threadRef, modelSelection(CODEX_DRIVER, "gpt-5.4"));
      store.setProviderModelOptions(
        threadRef,
        CODEX_DRIVER,
        toSelections({ reasoningEffort: "high" }),
        { instanceId: CODEX_INSTANCE, model: "gpt-5.3-codex" },
      );

      expect(effective(true)).toEqual({
        model: "gpt-5.3-codex",
        options: toSelections({ reasoningEffort: "high" }),
      });
    });
  });
});

describe("composerDraftStore per-model sticky options", () => {
  const threadId = ThreadId.make("thread-per-model-options");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("remembers sticky options per model and restores them on model switch", () => {
    const store = useComposerDraftStore.getState();

    store.setProviderModelOptions(
      threadRef,
      CODEX_DRIVER,
      toSelections({ reasoningEffort: "xhigh" }),
      { instanceId: CODEX_INSTANCE, model: "gpt-5.3-codex", persistSticky: true },
    );
    store.setProviderModelOptions(
      threadRef,
      CODEX_DRIVER,
      toSelections({ reasoningEffort: "high" }),
      { instanceId: CODEX_INSTANCE, model: "gpt-5.4", persistSticky: true },
    );

    expect(useComposerDraftStore.getState().stickyOptionsByModelByProvider[CODEX_INSTANCE]).toEqual(
      {
        "gpt-5.3-codex": toSelections({ reasoningEffort: "xhigh" }),
        "gpt-5.4": toSelections({ reasoningEffort: "high" }),
      },
    );
  });
});

describe("composerDraftStore sticky composer settings", () => {
  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("applies sticky activeProvider to new drafts", () => {
    const store = useComposerDraftStore.getState();
    const threadId = ThreadId.make("thread-sticky-active-provider");
    const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);

    store.setStickyModelSelection(modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6"));
    store.applyStickyState(threadRef);

    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)).toMatchObject({
      modelSelectionByProvider: {
        claudeAgent: modelSelection(CLAUDE_AGENT_DRIVER, "claude-opus-4-6"),
      },
      activeProvider: "claudeAgent",
    });
  });
});

describe("composerDraftStore model seed migration", () => {
  const staleDraftId = DraftId.make("draft-legacy-stale-model");
  const explicitDraftId = DraftId.make("draft-legacy-explicit-model");
  const typedDraftId = DraftId.make("draft-legacy-typed-model");
  const staleThreadId = ThreadId.make("thread-legacy-stale-model");
  const explicitThreadId = ThreadId.make("thread-legacy-explicit-model");
  const typedThreadId = ThreadId.make("thread-legacy-typed-model");
  const serverThreadId = ThreadId.make("thread-server-model");
  const serverThreadKey = scopedThreadKey(scopeThreadRef(TEST_ENVIRONMENT_ID, serverThreadId));
  const projectId = ProjectId.make("project-model-migration");
  const logicalProjectKey = `${TEST_ENVIRONMENT_ID}:/tmp/project-model-migration`;

  const draftThread = (threadId: ThreadId) => ({
    threadId,
    environmentId: TEST_ENVIRONMENT_ID,
    projectId,
    logicalProjectKey,
    createdAt: "2026-08-01T00:00:00.000Z",
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    envMode: "local",
    startFromOrigin: false,
    promotedTo: null,
  });

  beforeEach(async () => {
    resetComposerDraftStore();
    await useComposerDraftStore.persist.clearStorage();
  });

  afterEach(async () => {
    await useComposerDraftStore.persist.clearStorage();
  });

  it("strips seeded models only from empty draft sessions when upgrading storage", async () => {
    vi.useFakeTimers();
    try {
      const staleSelection = modelSelection(CODEX_DRIVER, "gpt-5.4");
      const stickySelection = modelSelection(CODEX_DRIVER, "gpt-5.6-terra", {
        reasoningEffort: "xhigh",
      });
      const storage = useComposerDraftStore.persist.getOptions().storage;
      expect(storage).toBeDefined();
      storage?.setItem(COMPOSER_DRAFT_STORAGE_KEY, {
        version: 8,
        state: {
          draftsByThreadKey: {
            [staleDraftId]: {
              prompt: "",
              attachments: [],
              modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
              activeProvider: CODEX_INSTANCE,
              runtimeMode: "approval-required",
            },
            [typedDraftId]: {
              prompt: "keep this prompt",
              attachments: [],
              modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
              activeProvider: CODEX_INSTANCE,
            },
            [explicitDraftId]: {
              prompt: "",
              attachments: [],
              modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
              activeProvider: CODEX_INSTANCE,
              modelSelectionExplicit: true,
            },
            [serverThreadKey]: {
              prompt: "",
              attachments: [],
              modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
              activeProvider: CODEX_INSTANCE,
            },
          },
          draftThreadsByThreadKey: {
            [staleDraftId]: draftThread(staleThreadId),
            [explicitDraftId]: draftThread(explicitThreadId),
            [typedDraftId]: draftThread(typedThreadId),
          },
          logicalProjectDraftThreadKeyByLogicalProjectKey: {
            [logicalProjectKey]: staleDraftId,
          },
          stickyModelSelectionByProvider: { [CODEX_INSTANCE]: stickySelection },
          stickyActiveProvider: CODEX_INSTANCE,
        },
      } as never);
      await vi.advanceTimersByTimeAsync(300);

      await useComposerDraftStore.persist.rehydrate();

      expect(draftByKey(staleDraftId)).toMatchObject({
        modelSelectionByProvider: {},
        activeProvider: null,
        runtimeMode: "approval-required",
      });
      expect(draftByKey(typedDraftId)).toMatchObject({
        prompt: "keep this prompt",
        modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
        activeProvider: CODEX_INSTANCE,
      });
      expect(draftByKey(explicitDraftId)).toMatchObject({
        modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
        activeProvider: CODEX_INSTANCE,
        modelSelectionExplicit: true,
      });
      expect(draftByKey(serverThreadKey)).toMatchObject({
        modelSelectionByProvider: { [CODEX_INSTANCE]: staleSelection },
        activeProvider: CODEX_INSTANCE,
      });
      expect(useComposerDraftStore.getState().draftThreadsByThreadKey[staleDraftId]).toMatchObject({
        environmentId: TEST_ENVIRONMENT_ID,
        projectId,
        logicalProjectKey,
      });
      expect(useComposerDraftStore.getState()).toMatchObject({
        stickyModelSelectionByProvider: { [CODEX_INSTANCE]: stickySelection },
        stickyActiveProvider: CODEX_INSTANCE,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

function createMockStorage() {
  const store = new Map<string, string>();
  return {
    getItem: vi.fn((name: string) => store.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => {
      store.set(name, value);
    }),
    removeItem: vi.fn((name: string) => {
      store.delete(name);
    }),
  };
}

describe("createDeferredStorage", () => {
  const serialize = vi.fn((value: string) => `s:${value}`);

  beforeEach(() => {
    vi.useFakeTimers();
    serialize.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("flush serializes and writes the pending value immediately", () => {
    const base = createMockStorage();
    const storage = createDeferredStorage(base, serialize);

    storage.setItem("key", "v1");
    expect(base.setItem).not.toHaveBeenCalled();

    storage.flush();
    expect(base.setItem).toHaveBeenCalledWith("key", "s:v1");

    vi.advanceTimersByTime(300);
    expect(serialize).toHaveBeenCalledTimes(1);
    expect(base.setItem).toHaveBeenCalledTimes(1);
  });
});

describe("composerDraftStore inline context references", () => {
  const threadId = ThreadId.make("thread-inline-context");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const reviewComment = {
    id: "rc-1",
    sectionId: "file:a/b.ts",
    sectionTitle: "File comment",
    filePath: "a/b.ts",
    startIndex: 3,
    endIndex: 3,
    rangeLabel: "L4",
    text: "Why?",
    diff: "const x = 1;",
  };
  const reviewLink = "[b.ts L4](t3-context://v1/review-comment/review-comment_rc-1)";

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("appends a link when a review comment is added and strips it on removal", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, "look");
    store.addReviewComment(threadRef, reviewComment);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`look ${reviewLink} `);
    store.addReviewComment(threadRef, { ...reviewComment, text: "edited" });
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`look ${reviewLink} `);
    store.removeReviewComment(threadRef, "rc-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("look");

    store.setPrompt(threadRef, "```ts\nconst x = 1;\n```");
    store.addReviewComment(threadRef, reviewComment);
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(
      `\`\`\`ts\nconst x = 1;\n\`\`\`\n${reviewLink} `,
    );
    store.removeReviewComment(threadRef, "rc-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("```ts\nconst x = 1;\n```");
  });
});

describe("composerDraftStore attachment references", () => {
  const threadId = ThreadId.make("thread-attachment-refs");
  const threadRef = scopeThreadRef(TEST_ENVIRONMENT_ID, threadId);
  const fileLink = "[notes.txt](t3-context://v1/file/file_file-1)";
  const imageLink = "[shot.png](t3-context://v1/image/image_img-1)";

  beforeEach(() => {
    resetComposerDraftStore();
  });

  it("strips references when an image or file is removed", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(threadRef, `see ${imageLink} and ${fileLink} ok`);
    store.addImages(threadRef, [
      makeImage({ id: "img-1", previewUrl: "blob:img-1", name: "shot.png" }),
    ]);
    store.addFiles(threadRef, [
      {
        type: "file",
        id: "file-1",
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
        file: null,
        uploadedAttachmentId: "pending-1",
        uploadEnvironmentId: TEST_ENVIRONMENT_ID,
      },
    ]);
    store.removeImage(threadRef, "img-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe(`see and ${fileLink} ok`);
    store.removeFile(threadRef, "file-1");
    expect(draftFor(threadId, TEST_ENVIRONMENT_ID)?.prompt).toBe("see and ok");
  });
});

describe("remembered run destination", () => {
  beforeEach(resetComposerDraftStore);
  it.each(["new", "reused", "retargeted"] as const)(
    "uses the selected project for a %s draft after its remembered project was deleted",
    (kind) => {
      const deleted = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("deleted-project"));
      const selected = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("selected-project"));
      const first = DraftId.make("draft-before-project-deletion");
      const next = kind === "reused" ? first : DraftId.make("draft-after-project-deletion");
      const store = useComposerDraftStore.getState();
      store.setLogicalProjectDraftThreadId("shared-project", deleted, first);
      store.setDraftThreadContext(first, {
        environmentSelection: "manual",
        branch: "old-branch",
        worktreePath: "/old-worktree",
        envMode: "worktree",
        runDestination: {
          kind: "codexCloud",
          accountId: "account",
          environmentConfigId: "cloud-workspace",
          name: "Cloud",
          cwd: "/workspace",
        },
      });
      store.setPrompt(first, "Keep my saved prompt");
      if (kind === "retargeted") {
        store.setLogicalProjectDraftThreadId("other-project", selected, next);
        store.setPrompt(next, "Keep my current prompt");
      }
      const merge = useComposerDraftStore.persist.getOptions().merge!;
      useComposerDraftStore.setState(
        merge(
          JSON.parse(
            JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
          ),
          useComposerDraftStore.getInitialState(),
        ),
      );

      store.setLogicalProjectDraftThreadId("shared-project", selected, next, {
        isProjectMissing: (ref) => ref.projectId === deleted.projectId,
      });

      expect(store.getDraftSession(next)).toMatchObject({
        ...selected,
        runDestination: null,
        branch: null,
        worktreePath: null,
      });
      expect(store.getDraftSession(next)?.environmentSelection).not.toBe("manual");
      expect(store.getComposerDraft(first)?.prompt).toBe("Keep my saved prompt");
      if (kind === "retargeted") {
        expect(store.getComposerDraft(next)?.prompt).toBe("Keep my current prompt");
      }
    },
  );

  it.each([TEST_ENVIRONMENT_ID, OTHER_TEST_ENVIRONMENT_ID])(
    "checks uploads against the remembered destination when moving a draft from %s",
    (sourceEnvironmentId) => {
      const source = scopeProjectRef(sourceEnvironmentId, ProjectId.make("source-project"));
      const localTarget = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("target-local"));
      const remoteTarget = scopeProjectRef(
        OTHER_TEST_ENVIRONMENT_ID,
        ProjectId.make("target-remote"),
      );
      const saved = DraftId.make("saved-target");
      const moving = DraftId.make("moving-upload");
      const store = useComposerDraftStore.getState();
      store.setLogicalProjectDraftThreadId("target", remoteTarget, saved);
      store.setDraftThreadContext(saved, { environmentSelection: "manual" });
      store.setLogicalProjectDraftThreadId("source", source, moving);
      store.addFiles(moving, [
        {
          ...makeFile("uploaded-file"),
          file: null,
          uploadedAttachmentId: "source-upload",
          uploadEnvironmentId: sourceEnvironmentId,
        },
      ]);
      store.setLogicalProjectDraftThreadId("target", localTarget, moving);
      expect(store.getDraftSession(moving)?.environmentId).toBe(OTHER_TEST_ENVIRONMENT_ID);
      const file = store.getComposerDraft(moving)?.files[0];
      if (sourceEnvironmentId === OTHER_TEST_ENVIRONMENT_ID) {
        expect(file?.uploadedAttachmentId).toBe("source-upload");
      } else {
        expect(file?.uploadedAttachmentId).toBeUndefined();
        expect(file?.uploadEnvironmentId).toBeUndefined();
        expect(file && composerFileNeedsReattach(file)).toBe(true);
      }
    },
  );

  it("does not carry Cloud routing into a different project without saved choices", () => {
    const source = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("cloud-source"));
    const target = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("unconfigured-target"));
    const draft = DraftId.make("cloud-project-switch");
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(source, draft);
    store.setDraftThreadContext(draft, {
      environmentSelection: "manual",
      runDestination: {
        kind: "codexCloud",
        accountId: "account",
        environmentConfigId: "cloud-env",
        name: "Cloud",
        cwd: "/workspace",
      },
    });
    store.setPrompt(draft, "Keep this prompt");
    store.setProjectDraftThreadId(target, draft, { envMode: "worktree", startFromOrigin: true });
    expect(store.getDraftSession(draft)).toMatchObject({
      ...target,
      runDestination: null,
      environmentSelection: "auto",
      envMode: "worktree",
      startFromOrigin: true,
      branch: null,
      worktreePath: null,
    });
    expect(store.getComposerDraft(draft)?.prompt).toBe("Keep this prompt");
  });

  it("keeps a selected machine when reopening its empty draft from another project member", () => {
    const local = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("local-project"));
    const remote = scopeProjectRef(EnvironmentId.make("remote"), ProjectId.make("remote-project"));
    const draft = DraftId.make("machine-draft");
    const store = useComposerDraftStore.getState();
    store.setLogicalProjectDraftThreadId("shared-project", local, draft);
    store.setDraftThreadContext(draft, {
      projectRef: remote,
      runDestination: null,
      environmentSelection: "manual",
    });
    store.setLogicalProjectDraftThreadId("shared-project", local, draft, {
      envMode: "local",
      isProjectMissing: () => false,
    });
    expect(store.getDraftSession(draft)).toMatchObject(remote);
  });

  it.each([false, true])(
    "lets a prepared checkout retarget an existing draft with Cloud=%s",
    (cloud) => {
      const local = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("checkout-local"));
      const remote = scopeProjectRef(OTHER_TEST_ENVIRONMENT_ID, ProjectId.make("checkout-remote"));
      const draft = DraftId.make("prepared-checkout");
      const store = useComposerDraftStore.getState();
      store.setLogicalProjectDraftThreadId("checkout-project", remote, draft);
      store.setDraftThreadContext(draft, {
        environmentSelection: "manual",
        ...(cloud
          ? {
              runDestination: {
                kind: "codexCloud" as const,
                accountId: "account",
                environmentConfigId: "cloud",
                name: "Cloud",
                cwd: "/workspace",
              },
            }
          : {}),
      });
      store.setPrompt(draft, "Keep this prompt");
      store.setLogicalProjectDraftThreadId("checkout-project", local, draft, {
        branch: "pr-7",
        worktreePath: "/local/pr-7",
        envMode: "worktree",
        environmentSelection: "manual",
        runDestination: null,
      });
      expect(store.getDraftSession(draft)).toMatchObject({
        ...local,
        runDestination: null,
        branch: "pr-7",
        worktreePath: "/local/pr-7",
      });
      expect(store.getComposerDraft(draft)?.prompt).toBe("Keep this prompt");
    },
  );

  it("restores each project's workspace after persistence without reusing a newly created worktree", () => {
    const project = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("workspace-project"));
    const other = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("other-project"));
    const first = DraftId.make("workspace-first");
    const otherDraft = DraftId.make("other-draft");
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(project, first);
    store.setDraftThreadContext(first, {
      envMode: "worktree",
      startFromOrigin: true,
      rememberWorkspace: true,
    });
    // The launched task's path is not a new workspace preference.
    store.setDraftThreadContext(first, { branch: "t3/task", worktreePath: "/new-task" });
    store.setProjectDraftThreadId(other, otherDraft, { envMode: "worktree" });
    store.setDraftThreadContext(otherDraft, { envMode: "local", rememberWorkspace: true });
    const hydrated = useComposerDraftStore.persist.getOptions().merge!(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    );
    useComposerDraftStore.setState(hydrated);
    const restored = useComposerDraftStore.getState();
    const next = DraftId.make("workspace-next");
    const nextOther = DraftId.make("other-next");
    restored.setProjectDraftThreadId(project, next, { envMode: "local" });
    restored.setProjectDraftThreadId(other, nextOther, { envMode: "worktree" });
    expect(restored.getDraftSession(next)).toMatchObject({
      envMode: "worktree",
      startFromOrigin: true,
      branch: null,
      worktreePath: null,
    });
    expect(restored.getDraftSession(nextOther)?.envMode).toBe("local");
  });

  it("restores an explicitly selected existing worktree when changing the draft's project", () => {
    const project = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("previous-project"));
    const other = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("other-project"));
    const first = DraftId.make("previous-first");
    const moving = DraftId.make("moving-draft");
    const store = useComposerDraftStore.getState();
    store.setLogicalProjectDraftThreadId("previous-project", project, first);
    store.setDraftThreadContext(first, {
      envMode: "worktree",
      branch: "t3/existing",
      worktreePath: "/existing",
      rememberWorkspace: true,
    });
    store.setLogicalProjectDraftThreadId("other-project", other, moving);
    store.setPrompt(moving, "Keep this prompt");
    store.setLogicalProjectDraftThreadId("previous-project", project, moving);
    expect(store.getDraftSession(moving)).toMatchObject({
      envMode: "worktree",
      branch: "t3/existing",
      worktreePath: "/existing",
    });
    expect(store.getComposerDraft(moving)?.prompt).toBe("Keep this prompt");
  });

  it("remembers selecting the current workspace even when the draft itself does not change", () => {
    const project = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("unchanged-workspace"));
    const first = DraftId.make("unchanged-first");
    const next = DraftId.make("unchanged-next");
    const store = useComposerDraftStore.getState();
    store.setProjectDraftThreadId(project, first, { envMode: "local" });
    store.setDraftThreadContext(first, { envMode: "local", rememberWorkspace: true });
    store.setProjectDraftThreadId(project, next, { envMode: "worktree" });
    expect(store.getDraftSession(next)?.envMode).toBe("local");
  });

  it("lets explicit workspace actions override saved routing and keeps paths on their machine", () => {
    const local = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("local-project"));
    const remote = scopeProjectRef(EnvironmentId.make("remote"), ProjectId.make("remote-project"));
    const first = DraftId.make("explicit-first");
    const next = DraftId.make("explicit-next");
    const store = useComposerDraftStore.getState();
    store.setLogicalProjectDraftThreadId("shared-project", remote, first);
    store.setDraftThreadContext(first, {
      envMode: "worktree",
      worktreePath: "/remote-worktree",
      branch: "remote-branch",
      environmentSelection: "manual",
      rememberWorkspace: true,
    });
    store.setLogicalProjectDraftThreadId("shared-project", local, next, {
      environmentSelection: "manual",
      runDestination: null,
      envMode: "worktree",
      worktreePath: null,
      branch: "main",
    });
    expect(store.getDraftSession(next)).toMatchObject({
      ...local,
      envMode: "worktree",
      worktreePath: null,
      branch: "main",
    });
    const later = DraftId.make("explicit-later");
    store.setLogicalProjectDraftThreadId("shared-project", local, later);
    expect(store.getDraftSession(later)?.worktreePath).toBeNull();
  });

  it("remembers returning to automatic routing without pinning the last machine or worktree", () => {
    const local = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("local-project"));
    const remote = scopeProjectRef(EnvironmentId.make("remote"), ProjectId.make("remote-project"));
    const first = DraftId.make("auto-first");
    const next = DraftId.make("auto-next");
    const store = useComposerDraftStore.getState();
    store.setLogicalProjectDraftThreadId("shared-project", remote, first);
    store.setDraftThreadContext(first, {
      envMode: "worktree",
      worktreePath: "/remote-worktree",
      branch: "remote-branch",
      environmentSelection: "manual",
      rememberWorkspace: true,
    });
    store.setDraftThreadContext(first, {
      environmentSelection: "auto",
      loadBalancedEnvironmentId: null,
      runDestination: null,
      branch: null,
      worktreePath: null,
    });
    store.setLogicalProjectDraftThreadId("shared-project", local, next);
    expect(store.getDraftSession(next)).toMatchObject({
      ...local,
      environmentSelection: "auto",
      envMode: "worktree",
      branch: null,
      worktreePath: null,
    });
  });

  it("restores the explicit Cloud destination after persistence, and remembers returning to a machine", () => {
    const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("project-destination"));
    const key = scopedProjectKey(projectRef);
    const first = DraftId.make("draft-destination-first");
    const second = DraftId.make("draft-destination-second");
    const cloud = {
      kind: "codexCloud" as const,
      accountId: "account",
      environmentConfigId: "cloud-workspace",
      name: "Cloud",
      cwd: "/workspace",
    };
    const store = useComposerDraftStore.getState();
    store.setLogicalProjectDraftThreadId(key, projectRef, first);
    store.setDraftThreadContext(first, { envMode: "worktree", rememberWorkspace: true });
    store.setDraftThreadContext(first, {
      runDestination: cloud,
      environmentSelection: "manual",
      branch: null,
      worktreePath: null,
      envMode: "local",
    });
    const merge = useComposerDraftStore.persist.getOptions().merge!;
    const hydrated = merge(
      JSON.parse(
        JSON.stringify(partializeComposerDraftStoreState(useComposerDraftStore.getState())),
      ),
      useComposerDraftStore.getInitialState(),
    );
    useComposerDraftStore.setState(hydrated);
    useComposerDraftStore.getState().setLogicalProjectDraftThreadId(key, projectRef, second, {
      isProjectMissing: () => false,
      envMode: "worktree",
      branch: "main",
    });
    expect(useComposerDraftStore.getState().getDraftSession(second)).toMatchObject({
      runDestination: cloud,
      envMode: "local",
      branch: null,
      worktreePath: null,
    });
    useComposerDraftStore
      .getState()
      .setDraftThreadContext(second, { runDestination: null, environmentSelection: "manual" });
    const third = DraftId.make("draft-destination-third");
    useComposerDraftStore.getState().setLogicalProjectDraftThreadId(key, projectRef, third);
    expect(useComposerDraftStore.getState().getDraftSession(third)).toMatchObject({
      runDestination: null,
      envMode: "worktree",
      worktreePath: null,
    });
  });
});

describe("composerDraftStore checkout pull request", () => {
  const projectId = ProjectId.make("project-checkout");
  const projectRef = scopeProjectRef(TEST_ENVIRONMENT_ID, projectId);
  const threadId = ThreadId.make("thread-checkout");
  const draftId = DraftId.make("draft-checkout");
  const url = "https://github.com/acme/widgets/pull/42";
  const checkout = { url, branch: "feature/pr-42" };

  beforeEach(() => {
    resetComposerDraftStore();
  });

  const store = () => useComposerDraftStore.getState();
  const toLink = () => checkoutPullRequestUrlToLink(store().getDraftSession(draftId));

  function draftOnMain() {
    store().setProjectDraftThreadId(projectRef, draftId, { threadId, branch: "main" });
  }

  // GitActionsControl's live branch sync writes the git status branch onto the draft. The status
  // refresh after a checkout is forked server-side, so the prepare response lands first and the
  // sync replays the stale pre-checkout branch before the fresh status corrects it.
  function liveBranchSync(branch: string) {
    store().setDraftThreadContext(draftId, {
      branch,
      worktreePath: null,
      environmentSelection: "manual",
    });
  }

  it("still links after a local checkout the live branch sync briefly reverts", () => {
    draftOnMain();
    store().setDraftThreadContext(draftId, {
      branch: checkout.branch,
      worktreePath: null,
      envMode: "local",
      checkoutPullRequest: checkout,
    });
    liveBranchSync("main");
    liveBranchSync(checkout.branch);

    expect(toLink()).toBe(url);
  });

  it("does not link once the draft has moved to another branch", () => {
    draftOnMain();
    store().setDraftThreadContext(draftId, {
      branch: checkout.branch,
      checkoutPullRequest: checkout,
    });
    liveBranchSync("main");

    expect(toLink()).toBeNull();
  });
});

describe("remembered destinations through the storage serializer", () => {
  it("retains different project choices across tabs, repeated writes and rehydration", async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const firstTab = await import("./composerDraftStore");
      const project = scopeProjectRef(TEST_ENVIRONMENT_ID, ProjectId.make("serialized-cloud"));
      const workspaceProject = scopeProjectRef(
        TEST_ENVIRONMENT_ID,
        ProjectId.make("serialized-workspace"),
      );
      const firstDraft = DraftId.make("serialized-cloud-first");
      const cloud = {
        kind: "codexCloud" as const,
        accountId: "account",
        environmentConfigId: "cloud",
        name: "Cloud",
        cwd: "/remote",
      };
      firstTab.useComposerDraftStore
        .getState()
        .setLogicalProjectDraftThreadId("cloud-project", project, firstDraft);
      firstTab.useComposerDraftStore.getState().setDraftThreadContext(firstDraft, {
        runDestination: cloud,
        environmentSelection: "manual",
      });
      await vi.advanceTimersByTimeAsync(300);
      vi.resetModules();
      const secondTab = await import("./composerDraftStore");
      const localDraft = DraftId.make("serialized-workspace-first");
      secondTab.useComposerDraftStore
        .getState()
        .setLogicalProjectDraftThreadId("workspace-project", workspaceProject, localDraft);
      secondTab.useComposerDraftStore.getState().setDraftThreadContext(localDraft, {
        environmentSelection: "manual",
        envMode: "worktree",
        branch: "saved-branch",
        worktreePath: "/saved-worktree",
        rememberWorkspace: true,
      });
      await vi.advanceTimersByTimeAsync(300);
      firstTab.useComposerDraftStore.getState().setPrompt(firstDraft, "Another write");
      await vi.advanceTimersByTimeAsync(300);
      const saved = JSON.parse(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY) as string);
      expect(saved.state.lastRunDestinationByProject["cloud-project"].runDestination).toEqual(
        cloud,
      );
      expect(
        saved.state.lastRunDestinationByProject["workspace-project"].workspace.worktreePath,
      ).toBe("/saved-worktree");
      vi.resetModules();
      const reloaded = await import("./composerDraftStore");
      await reloaded.useComposerDraftStore.persist.rehydrate();
      const cloudNext = DraftId.make("serialized-cloud-next");
      const localNext = DraftId.make("serialized-workspace-next");
      reloaded.useComposerDraftStore
        .getState()
        .setLogicalProjectDraftThreadId("cloud-project", project, cloudNext);
      reloaded.useComposerDraftStore
        .getState()
        .setLogicalProjectDraftThreadId("workspace-project", workspaceProject, localNext);
      expect(
        reloaded.useComposerDraftStore.getState().getDraftSession(cloudNext)?.runDestination,
      ).toEqual(cloud);
      expect(reloaded.useComposerDraftStore.getState().getDraftSession(localNext)).toMatchObject({
        envMode: "worktree",
        branch: "saved-branch",
        worktreePath: "/saved-worktree",
      });
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
