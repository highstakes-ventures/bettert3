import { T, Var, useGT, plural, part } from "gt-react";
import { newThreadId, randomUUID } from "~/lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  DEFAULT_MODEL,
  MessageId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ResolvedKeybindingsConfig,
  RuntimeMode,
  ThreadId,
  WorkflowConfiguration,
  WorkflowConnection,
  BetterT3WorkflowRun,
  WorkflowListResult,
} from "@t3tools/contracts";
import { useParams } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { ListFilterIcon, TicketPlusIcon } from "lucide-react";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { resolveShortcutCommand, shortcutLabelForCommand } from "~/keybindings";
import { useShortcutModifierState } from "~/shortcutModifierState";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useProject, useProjects } from "~/state/entities";
import { usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Kbd } from "../ui/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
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

export function formatFactoryIntakePrompt(request: string): string {
  const trimmed = request.trim();
  if (/^(?:\/f|\$f)(?:\s|$)/i.test(trimmed)) {
    return trimmed.replace(/^\/f(?=\s|$)/i, "$f");
  }
  return `$f\n\n${trimmed}`;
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
  const primary = usePrimaryEnvironment();
  const projects = useProjects();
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
  if (!thread || !threadId || !project) {
    const fallback = projects.find((entry) => entry.environmentId === primary?.environmentId);
    return fallback ? (
      <SidebarWorkflowSlots environmentId={fallback.environmentId} projectId={fallback.id} />
    ) : null;
  }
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

function SidebarWorkflowSlots(props: { environmentId: EnvironmentId; projectId: ProjectId }) {
  const live = useEnvironmentQuery(
    serverEnvironment.workflowLive({
      environmentId: props.environmentId,
      input: { projectId: props.projectId },
    }),
  );
  return (
    <SidebarMenuItem className="shrink-0">
      <WorkflowSlots environmentId={props.environmentId} slots={live.data?.implementationSlots} />
    </SidebarMenuItem>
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
  const [text, setText] = useState("");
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
  async function submit() {
    const trimmed = text.trim();
    if (busy || !canIntake || !trimmed) return;
    setBusy(true);
    const attempt = intakeAttempt ?? { id: randomUUID(), threadId: newThreadId() };
    setIntakeAttempt(attempt);
    const title = (trimmed.replace(/^(?:\/f|\$f)\s+/i, "").split(/\r?\n/, 1)[0] ?? trimmed).slice(
      0,
      100,
    );
    const createdAt = new Date().toISOString();
    const result = await startFactoryIntake({
      environmentId: props.environmentId,
      input: {
        commandId: CommandId.make(`factory-intake:${attempt.id}`),
        threadId: attempt.threadId,
        message: {
          messageId: MessageId.make(`factory-intake:${attempt.id}`),
          role: "user",
          text: formatFactoryIntakePrompt(trimmed),
          attachments: [],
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
      setText("");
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
          <DialogPanel>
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
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              <T>Cancel</T>
            </Button>
            {!settings && (
              <Button disabled={busy || !canIntake || !text.trim()} onClick={() => void submit()}>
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
      <WorkflowSlots environmentId={props.environmentId} slots={live.data?.implementationSlots} />
    </SidebarMenuItem>
  );
}

function WorkflowSlots({
  environmentId,
  slots,
}: {
  environmentId: EnvironmentId;
  slots: WorkflowListResult["implementationSlots"] | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState("");
  const [busy, setBusy] = useState(false);
  const canSave = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const save = useAtomCommand(serverEnvironment.updateSettings);
  const value = Number(limit);
  const valid = limit.trim() !== "" && Number.isSafeInteger(value) && value >= 0;
  const label = slots
    ? gt`Ticket slots: ${{ used: slots.used }} of ${{ limit: slots.limit }} in use`
    : gt`Loading ticket slots`;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setLimit(String(slots?.limit ?? 8));
        setOpen(next);
      }}
    >
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger
          render={
            <PopoverTrigger render={<Button size="xs" variant="ghost" aria-label={label} />} />
          }
        >
          <span className="whitespace-nowrap text-(--sidebar-icon-color) tabular-nums">
            {slots ? `${slots.used} / ${slots.limit}` : "…"}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">{label}</TooltipPopup>
      </Tooltip>
      <PopoverPopup side="top" align="end" width="auto">
        <form
          className="w-64 space-y-3 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || busy || !canSave) return;
            setBusy(true);
            void save({
              environmentId,
              input: { patch: { ticketImplementationSlots: value } },
            }).then((result) => {
              setBusy(false);
              if (result._tag === "Success") setOpen(false);
            });
          }}
        >
          <h2 className="text-sm font-medium">
            <T>Ticket implementation slots</T>
          </h2>
          <p className="text-xs text-muted-foreground">
            <T>
              <Var>{slots?.used ?? "…"}</Var> in use across all projects. Your own chats and other
              automations do not count.
            </T>
          </p>
          <label className="block space-y-1 text-xs text-muted-foreground">
            <span>
              <T>Maximum active tickets</T>
            </span>
            <Input
              type="number"
              min={0}
              step={1}
              value={limit}
              disabled={busy || !canSave}
              onChange={(event) => setLimit(event.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            <T>Set 0 to pause new starts. Existing chats can always resume.</T>
          </p>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={!valid || busy || !canSave}>
              {busy ? gt`Saving…` : gt`Save`}
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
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
