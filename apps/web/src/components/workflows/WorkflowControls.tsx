import { T, msg, useGT, useMessages } from "gt-react";
import { newThreadId, randomUUID } from "~/lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL } from "@t3tools/contracts/model";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  isProviderSendTurnSupportedImageMimeType,
} from "@t3tools/contracts/chatAttachment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { UploadChatAttachment } from "@t3tools/contracts/chatAttachment";
import { useParams } from "@tanstack/react-router";
import { type ClipboardEvent, type DragEvent, useEffect, useRef, useState } from "react";
import { ImagePlusIcon, TicketPlusIcon, XIcon } from "lucide-react";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import {
  isHeicImageFile,
  prepareImageForAttachment,
  readFileAsDataUrl,
} from "~/lib/imageCompression";
import { useShortcutModifierState } from "~/shortcutModifierState";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useProject } from "~/state/entities";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { normalizeComposerImageFileMimeType } from "../chat/composerAttachmentFiles";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Kbd } from "../ui/kbd";
import {
  Dialog,
  DialogTrigger,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  peekWorkflowAction,
  requestWorkflowAction,
  takeWorkflowAction,
  WORKFLOW_ACTION_EVENT,
} from "./workflowActions";

function formatFactoryIntakePrompt(request: string): string {
  const trimmed = request.trim();
  if (trimmed.length === 0) {
    return "$f";
  }
  if (/^(?:\/f|\$f)(?:\s|$)/i.test(trimmed)) {
    return trimmed.replace(/^\/f(?=\s|$)/i, "$f");
  }
  return `$f\n\n${trimmed}`;
}

interface TicketImageAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly dataUrl: string;
}

function isSupportedTicketImageFile(file: File): boolean {
  return isProviderSendTurnSupportedImageMimeType(file.type) || isHeicImageFile(file);
}

function extractClipboardImageFiles(clipboard: DataTransfer | null): File[] {
  if (!clipboard) return [];
  const fromItems: File[] = [];
  for (const item of Array.from(clipboard.items ?? [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (!file) continue;
    const normalized = normalizeComposerImageFileMimeType(file);
    if (isSupportedTicketImageFile(normalized)) {
      fromItems.push(normalized);
    }
  }
  if (fromItems.length > 0) return fromItems;
  return Array.from(clipboard.files ?? [])
    .map(normalizeComposerImageFileMimeType)
    .filter(isSupportedTicketImageFile);
}

type Props = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
  keybindings: ResolvedKeybindingsConfig;
};

export function WorkflowActionShortcuts() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { isMobile, setOpenMobile } = useSidebar();
  const route = useParams({
    strict: false,
    select: (params) =>
      params.draftId ??
      (params.environmentId && params.threadId
        ? `${params.environmentId}:${params.threadId}`
        : null),
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers workflow keyboard and window-event listeners while controls are mounted
  useEffect(() => {
    const showControls = () => {
      if (!route) {
        takeWorkflowAction();
        return;
      }
      if (isMobile) setOpenMobile(true);
    };
    const keydown = (event: KeyboardEvent) => {
      if (!route || event.defaultPrevented || event.repeat) return;
      const terminalFocus =
        event.target instanceof Element && event.target.closest(".xterm") !== null;
      const command = resolveShortcutCommand(event, keybindings, { context: { terminalFocus } });
      if (command !== "workflow.ticket") return;
      event.preventDefault();
      requestWorkflowAction("ticket");
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener(WORKFLOW_ACTION_EVENT, showControls);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener(WORKFLOW_ACTION_EVENT, showControls);
    };
  }, [keybindings, route, isMobile, setOpenMobile]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers workflow keyboard and window-event listeners while controls are mounted
  useEffect(() => {
    if (!route) takeWorkflowAction();
    return () => {
      takeWorkflowAction();
    };
  }, [route]);
  return null;
}

export function SidebarWorkflowControls() {
  const { activeThread, activeDraftThread, routeDraftId, routeThreadRef } = useHandleNewThread();
  const thread = activeThread ?? activeDraftThread;
  const threadId = activeThread?.id ?? activeDraftThread?.threadId;
  const composer = useComposerDraftStore((store) => {
    const target = routeDraftId ?? routeThreadRef;
    return target ? store.getComposerDraft(target) : null;
  });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const project = useProject(
    thread ? scopeProjectRef(thread.environmentId, thread.projectId) : null,
  );
  if (!thread || !threadId || !project) return null;
  return (
    <WorkflowControls
      key={`${project.environmentId}:${project.id}`}
      environmentId={project.environmentId}
      projectId={project.id}
      modelSelection={
        (composer?.activeProvider
          ? composer.modelSelectionByProvider[composer.activeProvider]
          : null) ?? activeThread?.modelSelection
      }
      runtimeMode={composer?.runtimeMode ?? thread.runtimeMode}
      keybindings={keybindings}
    />
  );
}

function WorkflowControls(
  input: Omit<Props, "modelSelection"> & { modelSelection: ModelSelection | undefined },
) {
  const gt = useGT();
  const m = useMessages();
  const environmentSettings = useEnvironmentSettings(input.environmentId);
  const project = useProject(scopeProjectRef(input.environmentId, input.projectId));
  const defaults = resolveProjectSettings(
    environmentSettings,
    input.projectId,
    project ?? undefined,
  ).settings;
  const props = {
    ...input,
    modelSelection: input.modelSelection ??
      defaults.defaultModelSelection ?? {
        instanceId: ProviderInstanceId.make("codex"),
        model: DEFAULT_MODEL,
      },
  };
  const [open, setOpen] = useState(false);
  const intakePopupRef = useRef<HTMLDivElement>(null);
  const ticketRequestRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const intakeGenerationRef = useRef(0);
  const [text, setText] = useState("");
  const [images, setImages] = useState<ReadonlyArray<TicketImageAttachment>>([]);
  const [preparingImageIds, setPreparingImageIds] = useState<ReadonlyArray<string>>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [draggingImages, setDraggingImages] = useState(false);
  const [busy, setBusy] = useState(false);
  const [intakeAttempt, setIntakeAttempt] = useState<{
    readonly id: string;
    readonly threadId: ThreadId;
  } | null>(null);
  const canIntake = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const startFactoryIntake = useOrchestrationCommand(threadEnvironment.startTurn);
  const modifiers = useShortcutModifierState();
  const openIntake = () => setOpen(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers workflow keyboard and window-event listeners while controls are mounted
  useEffect(() => {
    const handleAction = () => {
      const pending = peekWorkflowAction();
      if (pending === null) return;
      const action = takeWorkflowAction();
      if (action === "ticket") openIntake();
    };
    window.addEventListener(WORKFLOW_ACTION_EVENT, handleAction);
    handleAction();
    return () => {
      window.removeEventListener(WORKFLOW_ACTION_EVENT, handleAction);
    };
  });
  async function attachImages(rawFiles: ReadonlyArray<File>) {
    if (busy || !canIntake || rawFiles.length === 0) return;
    const normalized = rawFiles.map(normalizeComposerImageFileMimeType);
    const supported = normalized.filter(isSupportedTicketImageFile);
    if (supported.length === 0) {
      setImageError(gt`Unsupported image type`);
      return;
    }
    const availableSlots = Math.max(
      0,
      PROVIDER_SEND_TURN_MAX_ATTACHMENTS - images.length - preparingImageIds.length,
    );
    if (availableSlots === 0) {
      setImageError(
        m(
          msg`A message can have at most ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments.`,
        ),
      );
      return;
    }
    const accepted = supported.slice(0, availableSlots);
    const pendingEntries = accepted.map((file) => ({ id: randomUUID(), file }));
    const pendingIds = pendingEntries.map((entry) => entry.id);
    const limitWarning =
      supported.length > availableSlots
        ? m(
            msg`A message can have at most ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments.`,
          )
        : null;
    const generation = intakeGenerationRef.current;
    setImageError(limitWarning);
    setPreparingImageIds((current) => [...current, ...pendingIds]);
    const prepared: TicketImageAttachment[] = [];
    let firstError: string | null = limitWarning;
    const prepare = async () => {
      for (const { id, file } of pendingEntries) {
        const result = await prepareImageForAttachment(
          file,
          PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
        ).catch(() => ({ ok: false, reason: "unreadable" }) as const);
        if (intakeGenerationRef.current !== generation) return;
        if (!result.ok) {
          firstError ??=
            result.reason === "unreadable"
              ? m(msg`'${{ name: file.name }}' could not be read as an image.`)
              : m(msg`'${{ name: file.name }}' is too large to attach, even after compression.`);
          continue;
        }
        try {
          const dataUrl = await readFileAsDataUrl(result.file);
          if (intakeGenerationRef.current !== generation) return;
          prepared.push({
            id,
            name: result.file.name || file.name || "image.png",
            mimeType: result.file.type || file.type || "image/png",
            sizeBytes: result.file.size,
            dataUrl,
          });
        } catch {
          firstError ??= m(msg`'${{ name: file.name }}' could not be read as an image.`);
        }
      }
      if (intakeGenerationRef.current !== generation) return;
      if (prepared.length > 0) {
        setImages((current) =>
          [...current, ...prepared].slice(0, PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
        );
        setIntakeAttempt(null);
      }
      setImageError(firstError);
    };
    await prepare().finally(() => {
      if (intakeGenerationRef.current === generation) {
        const pendingIdSet = new Set(pendingIds);
        setPreparingImageIds((current) => current.filter((id) => !pendingIdSet.has(id)));
      }
    });
  }
  function removeImage(imageId: string) {
    setImages((current) => current.filter((image) => image.id !== imageId));
    setImageError(null);
    setIntakeAttempt(null);
  }
  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const pastedImages = extractClipboardImageFiles(event.clipboardData);
    if (pastedImages.length === 0) return;
    const plainText = event.clipboardData.getData("text/plain");
    if (!plainText) {
      event.preventDefault();
    }
    void attachImages(pastedImages);
  }
  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (busy || !canIntake) return;
    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDraggingImages(true);
  }
  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDraggingImages(false);
  }
  function handleDrop(event: DragEvent<HTMLDivElement>) {
    setDraggingImages(false);
    if (busy || !canIntake) return;
    const dropped = Array.from(event.dataTransfer.files ?? []);
    if (dropped.length === 0) return;
    event.preventDefault();
    void attachImages(dropped);
  }
  const canSubmitIntake =
    !busy &&
    canIntake &&
    preparingImageIds.length === 0 &&
    (text.trim().length > 0 || images.length > 0);
  async function submit() {
    const trimmed = text.trim();
    if (!canSubmitIntake) return;
    setBusy(true);
    const attempt = intakeAttempt ?? { id: randomUUID(), threadId: newThreadId() };
    setIntakeAttempt(attempt);
    const fallbackTitle = images[0]?.name ?? "Factory intake";
    const title = (
      (trimmed ? trimmed.replace(/^(?:\/f|\$f)\s+/i, "").split(/\r?\n/, 1)[0] : fallbackTitle) ||
      fallbackTitle
    ).slice(0, 100);
    const createdAt = new Date().toISOString();
    const attachments: ReadonlyArray<UploadChatAttachment> = images.map((image) => ({
      type: "image",
      id: image.id,
      name: image.name,
      mimeType: image.mimeType,
      sizeBytes: image.sizeBytes,
      dataUrl: image.dataUrl,
    }));
    const result = await startFactoryIntake({
      environmentId: props.environmentId,
      input: {
        commandId: CommandId.make(`factory-intake:${attempt.id}`),
        threadId: attempt.threadId,
        message: {
          messageId: MessageId.make(`factory-intake:${attempt.id}`),
          role: "user",
          text: formatFactoryIntakePrompt(trimmed),
          attachments,
        },
        modelSelection: props.modelSelection,
        titleSeed: title,
        runtimeMode: props.runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: props.projectId,
            title,
            modelSelection: props.modelSelection,
            runtimeMode: props.runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      intakeGenerationRef.current += 1;
      setText("");
      setImages([]);
      setPreparingImageIds([]);
      setImageError(null);
      setDraggingImages(false);
      setIntakeAttempt(null);
      setOpen(false);
    }
  }
  const showShortcuts = modifiers.metaKey || modifiers.ctrlKey;
  const ticketShortcut = shortcutLabelForCommand(props.keybindings, "workflow.ticket");
  return (
    <SidebarMenuItem className="flex shrink-0 items-center">
      <span aria-hidden="true" className="mr-2 ml-1 h-3.5 w-px bg-sidebar-border" />
      {showShortcuts && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 bottom-full z-50 mb-2 space-y-1 whitespace-nowrap rounded-md border border-sidebar-border bg-sidebar p-2 text-xs text-sidebar-foreground shadow-sm"
        >
          <div className="flex items-center justify-between gap-4">
            <span>
              <T>+ Ticket</T>
            </span>
            <Kbd>{ticketShortcut}</Kbd>
          </div>
        </div>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <Tooltip open={showShortcuts || open ? false : undefined}>
          <TooltipTrigger
            render={
              <DialogTrigger
                render={
                  <SidebarMenuButton
                    size="icon"
                    className="mr-1"
                    aria-label={gt`Add ticket`}
                    data-workflow-action="ticket"
                  />
                }
              />
            }
          >
            <TicketPlusIcon />
          </TooltipTrigger>
          <TooltipPopup side="top">
            <span className="flex items-center gap-2">
              <T>+ Ticket</T>
              <Kbd>{ticketShortcut}</Kbd>
            </span>
          </TooltipPopup>
        </Tooltip>
        <DialogPopup
          ref={intakePopupRef}
          initialFocus={(interactionType) => {
            if (interactionType === "touch") return intakePopupRef.current;
            const request = ticketRequestRef.current;
            return request && !request.disabled ? request : true;
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Add a ticket</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <div
              className={
                draggingImages ? "space-y-2 rounded-md p-1 ring-2 ring-primary/40" : "space-y-2"
              }
            >
              <label className="block space-y-2 text-sm">
                <T>What should we work on?</T>
                <Textarea
                  ref={ticketRequestRef}
                  aria-label={gt`Ticket request`}
                  value={text}
                  maxLength={20_000}
                  disabled={busy || !canIntake}
                  onChange={(event) => {
                    setText(event.target.value);
                    setIntakeAttempt(null);
                  }}
                  onPaste={handlePaste}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void submit();
                    }
                  }}
                />
              </label>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                aria-label={gt`Attached images`}
                onChange={(event) => {
                  const selected = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void attachImages(selected);
                }}
              />
              {(images.length > 0 || preparingImageIds.length > 0) && (
                <div className="flex flex-wrap gap-2" aria-label={gt`Attached images`}>
                  {images.map((image) => (
                    <div
                      key={image.id}
                      className="group relative size-14 overflow-hidden rounded-md border border-border bg-muted/30"
                    >
                      <img
                        src={image.dataUrl}
                        alt={image.name}
                        className="size-full object-cover"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={gt`Remove ${{ name: image.name }}`}
                        onClick={() => removeImage(image.id)}
                        className="absolute top-0.5 right-0.5 flex size-4 items-center justify-center rounded-full bg-background/85 text-foreground shadow-xs transition-opacity hover:bg-background"
                      >
                        <XIcon className="size-3" />
                      </button>
                    </div>
                  ))}
                  {preparingImageIds.map((id) => (
                    <div
                      key={id}
                      aria-hidden="true"
                      className="size-14 animate-pulse rounded-md border border-border bg-muted/50"
                    />
                  ))}
                </div>
              )}
              {imageError && (
                <p role="alert" className="text-xs text-destructive">
                  {imageError}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mr-auto"
              disabled={
                busy ||
                !canIntake ||
                images.length + preparingImageIds.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS
              }
              onClick={() => imageInputRef.current?.click()}
            >
              <ImagePlusIcon className="size-4" />
              <T>Attach files</T>
            </Button>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              <T>Cancel</T>
            </Button>
            <Button disabled={!canSubmitIntake} onClick={() => void submit()}>
              {busy ? gt`Adding…` : gt`Add ticket`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SidebarMenuItem>
  );
}
