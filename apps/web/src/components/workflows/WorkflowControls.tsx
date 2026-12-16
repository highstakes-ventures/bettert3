import { T, msg, useGT, plural, part } from "gt-react";
import { newThreadId, randomUUID } from "~/lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  DEFAULT_MODEL,
  MessageId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ProviderInstanceId,
  isProviderSendTurnSupportedImageMimeType,
} from "@t3tools/contracts";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ResolvedKeybindingsConfig,
  RuntimeMode,
  ThreadId,
  UploadChatAttachment,
  WorkflowConfiguration,
  WorkflowConnection,
  BetterT3WorkflowRun,
} from "@t3tools/contracts";
import { useParams } from "@tanstack/react-router";
import { type ClipboardEvent, type DragEvent, useEffect, useId, useRef, useState } from "react";
import { ImagePlusIcon, ListFilterIcon, TicketPlusIcon, XIcon } from "lucide-react";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import {
  isHeicImageFile,
  prepareImageForAttachment,
  readFileAsDataUrl,
} from "~/lib/imageCompression";
import { useShortcutModifierState } from "~/shortcutModifierState";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useProject } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { normalizeComposerImageFileMimeType } from "../chat/composerAttachmentFiles";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Kbd } from "../ui/kbd";
import {
  Dialog,
  DialogTrigger,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { toastManager } from "../ui/toast";
import { WorkflowActivity } from "./WorkflowActivity";
import { useOpenWorkflowRun } from "./useOpenWorkflowRun";
import {
  lastOpenedRefinementRunByEnvironment,
  nextRefinementRun,
  peekWorkflowAction,
  readyRefinementQueue,
  requestWorkflowAction,
  takeWorkflowAction,
  useRefinementQueue,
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
  threadId: ThreadId;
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
      if (command !== "workflow.ticket" && command !== "workflow.refine") return;
      event.preventDefault();
      requestWorkflowAction(command === "workflow.ticket" ? "ticket" : "refine");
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
      threadId={threadId}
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
  const [settings, setSettings] = useState(false);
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
  const [refreshing, setRefreshing] = useState(false);
  const live = useEnvironmentQuery(
    serverEnvironment.workflowLive({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, includeAllProjects: true },
    }),
  );
  const canIntake = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const canRefresh = useAtomValue(
    serverEnvironment.refreshWorkflows.permissionAtom(props.environmentId),
  );
  const startFactoryIntake = useOrchestrationCommand(threadEnvironment.startTurn);
  const refreshWorkflows = useAtomCommand(serverEnvironment.refreshWorkflows);
  const openWorkflowRun = useOpenWorkflowRun(props.environmentId);
  const { isMobile, setOpenMobile } = useSidebar();
  const modifiers = useShortcutModifierState();
  const queue = useRefinementQueue(props.environmentId, live.data?.runs ?? []);
  async function openRun(run: BetterT3WorkflowRun) {
    if (!(await openWorkflowRun(run))) return;
    setOpen(false);
    if (isMobile) setOpenMobile(false);
  }
  const openIntake = () => setOpen(true);
  const refine = () => {
    const tickets = live.data?.runs ?? [];
    const ready = readyRefinementQueue(props.environmentId, tickets);
    const current = tickets.find(
      (entry) => entry.phase === "review" && entry.threadId === props.threadId,
    );
    const lastRunId = lastOpenedRefinementRunByEnvironment.get(props.environmentId);
    const run = current
      ? nextRefinementRun(tickets, current.id, ready)
      : (ready.find((entry) => entry.id === lastRunId) ??
        nextRefinementRun(tickets, lastRunId ?? "", ready));
    if (run) void openRun(run);
    else toastManager.add({ type: "info", title: gt`No tickets ready to refine` });
  };
  const refreshFromLinear = async () => {
    if (refreshing || !canRefresh || !live.data?.connected) return;
    setRefreshing(true);
    const result = await refreshWorkflows({
      environmentId: props.environmentId,
      input: {},
    });
    setRefreshing(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: error instanceof Error ? error.message : gt`Could not refresh Linear tickets.`,
      });
    }
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers workflow keyboard and window-event listeners while controls are mounted
  useEffect(() => {
    const handleAction = () => {
      const pending = peekWorkflowAction();
      if (pending === null) return;
      if ((pending === "refine" || pending === "refresh") && !live.data) return;
      const action = takeWorkflowAction();
      if (action === "ticket") openIntake();
      else if (action === "refine") refine();
      else if (action === "refresh") void refreshFromLinear();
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
    try {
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
    } finally {
      if (intakeGenerationRef.current === generation) {
        const pendingIdSet = new Set(pendingIds);
        setPreparingImageIds((current) => current.filter((id) => !pendingIdSet.has(id)));
      }
    }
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
    if (settings || busy || !canIntake) return;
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
    if (settings || busy || !canIntake) return;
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
  const refineShortcut = shortcutLabelForCommand(props.keybindings, "workflow.refine");
  const refineLabel = gt`Refine ${plural({ count: queue.length }, { one: part`${{ count: queue.length }} ticket`, other: part`${{ count: queue.length }} tickets` })}`;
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
          <div className="flex items-center justify-between gap-4">
            <span>
              <T>Refine</T>
            </span>
            <Kbd>{refineShortcut}</Kbd>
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
            <div className="flex items-center justify-between gap-4">
              <DialogTitle>
                <T>Add a ticket</T>
              </DialogTitle>
              <div className="flex items-center gap-1">
                {live.data?.connected && !settings && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void refreshFromLinear()}
                    disabled={busy || refreshing || !canRefresh}
                  >
                    {refreshing ? gt`Refreshing…` : gt`Refresh`}
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setSettings(!settings)}
                  disabled={busy}
                >
                  {settings ? gt`Back` : gt`Workflow settings`}
                </Button>
              </div>
            </div>
            <DialogDescription>
              <T>
                An agent checks existing work, prepares the ticket in Linear, and puts it in your
                refinement queue.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {settings ? (
              <WorkflowSetup
                {...props}
                configuration={live.data?.configuration ?? null}
                onSaved={() => {
                  live.refresh();
                  setSettings(false);
                }}
              />
            ) : (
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
            )}
            {live.error && (
              <p role="alert" className="text-sm text-destructive">
                {live.error}
              </p>
            )}
            <WorkflowActivity
              environmentId={props.environmentId}
              projectId={props.projectId}
              onOpenRun={(run) => void openRun(run)}
            />
          </DialogPanel>
          <DialogFooter>
            {!settings && (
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
            )}
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              <T>Cancel</T>
            </Button>
            {!settings && (
              <Button disabled={!canSubmitIntake} onClick={() => void submit()}>
                {busy ? gt`Adding…` : gt`Add ticket`}
              </Button>
            )}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <div className="relative">
        <Tooltip open={showShortcuts ? false : undefined}>
          <TooltipTrigger
            render={
              <SidebarMenuButton
                size="icon"
                onClick={refine}
                aria-label={refineLabel}
                data-workflow-action="refine"
              />
            }
          >
            <ListFilterIcon />
          </TooltipTrigger>
          <TooltipPopup side="top">
            <span className="flex items-center gap-2">
              {refineLabel} <Kbd>{refineShortcut}</Kbd>
            </span>
          </TooltipPopup>
        </Tooltip>
        {queue.length > 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-sidebar-control-surface px-0.5 text-3xs font-medium text-sidebar-foreground tabular-nums"
          >
            {queue.length > 99 ? "99+" : queue.length}
          </span>
        )}
      </div>
    </SidebarMenuItem>
  );
}

export function WorkflowSetup(
  props: Props & { configuration: WorkflowConfiguration | null; onSaved: () => void },
) {
  const gt = useGT();
  const connection = useEnvironmentQuery(
    serverEnvironment.workflowConnection({ environmentId: props.environmentId, input: {} }),
  );
  const connect = useAtomCommand(serverEnvironment.connectWorkflow);
  const disconnect = useAtomCommand(serverEnvironment.disconnectWorkflow);
  const canConnect = useAtomValue(
    serverEnvironment.connectWorkflow.permissionAtom(props.environmentId),
  );
  const [apiKey, setApiKey] = useState("");
  const [connectError, setConnectError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const keyId = useId();
  if (!connection.data?.connected)
    return (
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!apiKey.trim() || busy || !canConnect) return;
          setBusy(true);
          setConnectError(null);
          void connect({
            environmentId: props.environmentId,
            input: { apiKey: apiKey.trim() },
          }).then((result) => {
            setBusy(false);
            if (result._tag === "Success") {
              setApiKey("");
              connection.refresh();
              props.onSaved();
            } else {
              const error = squashAtomCommandFailure(result);
              setConnectError(
                error instanceof Error ? error.message : gt`Could not connect to Linear.`,
              );
            }
          });
        }}
      >
        <p className="text-xs text-muted-foreground">
          <T>Connect Linear to this environment. The key stays in its secret store.</T>
        </p>
        <label htmlFor={keyId} className="text-xs">
          <T>Linear API key</T>
        </label>
        <Input
          id={keyId}
          type="password"
          autoComplete="off"
          value={apiKey}
          disabled={busy || !canConnect}
          onChange={(event) => setApiKey(event.target.value)}
        />
        <Button size="sm" type="submit" disabled={busy || !canConnect || !apiKey.trim()}>
          {busy ? gt`Connecting…` : gt`Connect Linear`}
        </Button>
        {(connectError ?? connection.error) && (
          <p role="alert" className="text-xs text-destructive">
            {connectError ?? connection.error}
          </p>
        )}
      </form>
    );
  return (
    <>
      <ConfigurationForm
        key={props.configuration?.linearTeamId ?? "new"}
        {...props}
        connection={connection.data}
      />
      <Button
        size="xs"
        variant="ghost"
        disabled={!canConnect || busy}
        onClick={() => {
          setBusy(true);
          void disconnect({ environmentId: props.environmentId, input: {} }).then(() => {
            setBusy(false);
            connection.refresh();
            props.onSaved();
          });
        }}
      >
        <T>Disconnect Linear</T>
      </Button>
    </>
  );
}
function ConfigurationForm(
  props: Props & {
    configuration: WorkflowConfiguration | null;
    connection: WorkflowConnection;
    onSaved: () => void;
  },
) {
  const gt = useGT();
  const [teamId, setTeamId] = useState(
    props.configuration?.linearTeamId ?? props.connection.teams[0]?.id ?? "",
  );
  const [projectId, setProjectId] = useState(props.configuration?.intakeProjectId ?? "");
  const [baseBranch, setBaseBranch] = useState(props.configuration?.baseBranch ?? "main");
  const [performanceEnabled, setPerformanceEnabled] = useState(
    props.configuration?.performanceEnabled ?? false,
  );
  const [refactorEnabled, setRefactorEnabled] = useState(
    props.configuration?.refactorEnabled ?? false,
  );
  const [busy, setBusy] = useState(false);
  const canConfigure = useAtomValue(
    serverEnvironment.configureWorkflow.permissionAtom(props.environmentId),
  );
  const configure = useAtomCommand(serverEnvironment.configureWorkflow);
  const team = props.connection.teams.find((entry) => entry.id === teamId);
  return (
    <form
      className="space-y-3 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !canConfigure || !teamId) return;
        setBusy(true);
        void configure({
          environmentId: props.environmentId,
          input: {
            projectId: props.projectId,
            linearTeamId: teamId,
            intakeProjectId: projectId || null,
            baseBranch,
            modelSelection: props.modelSelection,
            runtimeMode: props.runtimeMode,
            performanceEnabled,
            refactorEnabled,
          },
        }).then((result) => {
          setBusy(false);
          if (result._tag === "Success") props.onSaved();
        });
      }}
    >
      <p className="text-muted-foreground">
        <T>Choose where incoming tickets wait. Each approved ticket can target another project.</T>
      </p>
      <div className="space-y-1">
        <span>
          <T>Linear team</T>
        </span>
        <Select
          value={teamId}
          onValueChange={(value) => {
            setTeamId(value ?? "");
            setProjectId("");
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Linear team`}>
            <SelectValue>
              {(value: string) =>
                props.connection.teams.find((entry) => entry.id === value)?.name ?? gt`Choose team`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {props.connection.teams.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {entry.name}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="space-y-1">
        <span>
          <T>Intake project</T>
        </span>
        <Select value={projectId} onValueChange={(value) => setProjectId(value ?? "")}>
          <SelectTrigger size="sm" aria-label={gt`Intake project`}>
            <SelectValue>
              {(value: string) =>
                props.connection.projects.find((entry) => entry.id === value)?.name ??
                gt`No project`
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="">
              <T>No project</T>
            </SelectItem>
            {props.connection.projects
              .filter((entry) => entry.teamIds.includes(teamId))
              .map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name}
                </SelectItem>
              ))}
          </SelectPopup>
        </Select>
      </div>
      <label className="block space-y-1">
        <span>
          <T>Implementation base branch</T>
        </span>
        <Input
          size="sm"
          value={baseBranch}
          onChange={(event) => setBaseBranch(event.target.value)}
          required
        />
      </label>
      <fieldset className="space-y-2 border-t pt-3">
        <legend className="pt-2 font-medium">
          <T>Daily scanners</T>
        </legend>
        <p className="text-muted-foreground">
          <T>
            07:00 Amsterdam time. A missed run starts once when this environment wakes. Every run
            opens a fresh chat.
          </T>
        </p>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={performanceEnabled}
            onChange={(event) => setPerformanceEnabled(event.target.checked)}
          />
          <T>Performance</T>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={refactorEnabled}
            onChange={(event) => setRefactorEnabled(event.target.checked)}
          />
          <T>Refactor</T>
        </label>
      </fieldset>
      {team && (!team.refinedStateId || !team.canceledStateId) && (
        <p role="status" className="text-muted-foreground">
          <T>This team needs Refined and Canceled states before review decisions can finish.</T>
        </p>
      )}
      <Button size="sm" type="submit" disabled={busy || !canConfigure || !teamId}>
        {busy ? gt`Saving…` : gt`Save workflow`}
      </Button>
    </form>
  );
}
