import { T, useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  ProjectId,
  WorkflowDelayDuration,
  WorkflowDecisionInput,
  WorkflowDetail,
  BetterT3WorkflowRun,
} from "@t3tools/contracts";
import { RefinementPanel } from "@t3tools/workflows/tickets/panel";
import { workflowDelayOptions } from "@t3tools/workflows/tickets";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useEffect, useState } from "react";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentQuery } from "~/state/query";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { threadEnvironment } from "~/state/threads";
import { useRightPanelStore } from "~/rightPanelStore";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import ChatMarkdown from "../ChatMarkdown";
import { useOpenWorkflowRun } from "./useOpenWorkflowRun";
import {
  lastOpenedRefinementRunByEnvironment,
  nextRefinementRun,
  readyRefinementQueue,
  stageWorkflowDecision,
  hasPendingWorkflowDecision,
  useWorkflowDecisions,
} from "./workflowActions";

export function WorkflowTicketPanel(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  runId: string;
  cwd: string | undefined;
  visible: boolean;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(
    serverEnvironment.workflowLive({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, includeAllProjects: true },
    }),
  );
  const run = live.data?.runs.find((entry) => entry.id === props.runId);
  const detail = useEnvironmentQuery(
    serverEnvironment.workflowDetail({
      environmentId: props.environmentId,
      input: { runId: props.runId, ...(run ? { revision: run.updatedAt } : {}) },
    }),
  );
  const connection = useEnvironmentQuery(
    serverEnvironment.workflowConnection({ environmentId: props.environmentId, input: {} }),
  );
  function refresh() {
    detail.refresh();
    connection.refresh();
  }
  useLiveRefresh(detail.isPending ? null : refresh, {
    enabled: props.visible,
    key: `workflow-ticket:${props.environmentId}:${props.runId}`,
  });
  if (!detail.data)
    return (
      <div role="status" className="p-5 text-sm text-muted-foreground">
        {detail.error ?? gt`Loading ticket…`}
        <Button variant="ghost" size="xs" onClick={refresh}>
          <T>Refresh</T>
        </Button>
      </div>
    );
  return (
    <Ticket
      key={`${detail.data.ticket?.id}:${detail.data.ticket?.updatedAt}`}
      {...props}
      detail={detail.data}
      projects={connection.data?.projects ?? []}
      projectError={connection.error}
      projectsLoading={connection.isPending || (connection.data === null && !connection.error)}
      intakeProjectId={live.data?.configuration?.intakeProjectId}
      queue={live.data?.runs ?? []}
      refresh={refresh}
    />
  );
}
function Ticket({
  environmentId,
  detail,
  projects,
  projectError,
  projectsLoading,
  intakeProjectId,
  queue,
  cwd,
  refresh,
}: {
  environmentId: EnvironmentId;
  detail: WorkflowDetail;
  projects: ReadonlyArray<{ id: string; name: string; teamIds: ReadonlyArray<string> }>;
  projectError: string | null;
  projectsLoading: boolean;
  intakeProjectId: string | null | undefined;
  queue: ReadonlyArray<BetterT3WorkflowRun>;
  cwd: string | undefined;
  refresh: () => void;
}) {
  const gt = useGT();
  const [target, setTarget] = useState(detail.ticket?.project?.id ?? "");
  const [delayDuration, setDelayDuration] = useState<WorkflowDelayDuration>("1-week");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records directly opened refinement routes in the session navigation registry
  useEffect(() => {
    // Also remember refinement chats opened directly from the sidebar.
    if (detail.run.phase === "review") {
      lastOpenedRefinementRunByEnvironment.set(environmentId, detail.run.id);
    }
  }, [environmentId, detail.run.id, detail.run.phase]);
  const deliveryProjects = projects.filter(
    (project) =>
      project.id !== intakeProjectId && project.teamIds.includes(detail.ticket?.teamId ?? ""),
  );
  const selectedTarget =
    intakeProjectId === undefined || projectsLoading || projectError !== null
      ? undefined
      : deliveryProjects.find((project) => project.id === target);
  const projectNotice =
    projectError ??
    (projectsLoading
      ? gt`Loading delivery projects…`
      : deliveryProjects.length === 0
        ? gt`No delivery projects are available for this ticket's team.`
        : null);
  const busy = useWorkflowDecisions((state) =>
    hasPendingWorkflowDecision(environmentId, detail.run, state.decisions),
  );
  const canDecide = useAtomValue(serverEnvironment.decideWorkflow.permissionAtom(environmentId));
  const decide = useAtomCommand(serverEnvironment.decideWorkflow);
  const settle = useOrchestrationCommand(threadEnvironment.settle, "settle refinement chat");
  const openRun = useOpenWorkflowRun(environmentId);
  async function submit(decision: WorkflowDecisionInput["decision"]) {
    if (busy || !canDecide || !detail.ticket || (decision === "approve" && !selectedTarget)) return;
    const ticket = detail.ticket;
    const staged = stageWorkflowDecision({
      environmentId,
      run: detail.run,
      decision,
      delayDuration,
      commit: async () => {
        const result = await decide({
          environmentId,
          input: {
            runId: detail.run.id,
            decision,
            expectedUpdatedAt: ticket.updatedAt,
            targetProjectId: selectedTarget?.id ?? null,
            ...(decision === "delay" ? { delayDuration } : {}),
          },
        });
        if (
          result._tag === "Success" &&
          (decision === "approve"
            ? ["approved", "implementing", "done"].includes(result.value.phase)
            : decision === "reject"
              ? result.value.phase === "rejected"
              : result.value.phase === "review" && result.value.delayedAt != null) &&
          detail.run.threadId
        ) {
          await settle({ environmentId, input: { threadId: detail.run.threadId } });
        }
        return result;
      },
      restore: async () => {
        refresh();
        await openRun(detail.run);
      },
    });
    if (!staged) return;
    const nextQueue = readyRefinementQueue(environmentId, queue);
    const next = nextRefinementRun(queue, detail.run.id, nextQueue);
    // Closing this surface unmounts the hook and cancels its pending navigation.
    if (next && !(await openRun(next))) return;
    // Undo can restore this surface while navigation finishes.
    if (!hasPendingWorkflowDecision(environmentId, detail.run)) return;
    if (detail.run.threadId)
      useRightPanelStore
        .getState()
        .closeSurface(
          scopeThreadRef(environmentId, detail.run.threadId),
          `ticket:${detail.run.id}`,
        );
    if (!next) {
      toastManager.add({ type: "info", title: gt`No tickets ready to refine` });
      refresh();
    }
  }
  return (
    <RefinementPanel
      detail={
        detail.run.phase === "review" && !selectedTarget
          ? {
              ...detail,
              questions: [gt`Choose a delivery project before approval.`, ...detail.questions],
            }
          : detail
      }
      renderMarkdown={(text) => (
        <ChatMarkdown
          text={text}
          cwd={cwd}
          environmentId={environmentId}
          {...(detail.run.threadId
            ? { threadRef: scopeThreadRef(environmentId, detail.run.threadId) }
            : {})}
        />
      )}
      refreshControl={
        <Button variant="ghost" size="xs" onClick={refresh}>
          <T>Refresh</T>
        </Button>
      }
      projectControl={
        <div className="space-y-2">
          <Select
            value={selectedTarget?.id ?? ""}
            onValueChange={(value) => setTarget(value ?? "")}
            disabled={
              busy ||
              detail.run.phase !== "review" ||
              !canDecide ||
              intakeProjectId === undefined ||
              projectsLoading ||
              projectError !== null ||
              deliveryProjects.length === 0
            }
          >
            <SelectTrigger size="sm" aria-label={gt`Target project`}>
              <SelectValue>
                {(value: string) =>
                  deliveryProjects.find((project) => project.id === value)?.name ??
                  gt`Choose delivery project`
                }
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="">
                <T>Choose delivery project</T>
              </SelectItem>
              {deliveryProjects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {projectNotice && (
            <p role={projectError ? "alert" : "status"} className="text-xs text-muted-foreground">
              {projectNotice}
            </p>
          )}
        </div>
      }
      actions={
        detail.run.phase === "review" ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !canDecide}
              onClick={() => void submit("reject")}
            >
              <T>Reject</T>
            </Button>
            <div className="flex items-center gap-1">
              <Select
                value={delayDuration}
                onValueChange={(value) => {
                  if (value) setDelayDuration(value);
                }}
                disabled={busy || !canDecide}
              >
                <SelectTrigger size="sm" aria-label={gt`Delay duration`}>
                  <SelectValue>
                    {(value: WorkflowDelayDuration) =>
                      workflowDelayOptions.find((option) => option.value === value)?.label
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {workflowDelayOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !canDecide}
                onClick={() => void submit("delay")}
              >
                <T>Delay</T>
              </Button>
            </div>
            <Button
              size="sm"
              disabled={busy || !canDecide || !selectedTarget || detail.questions.length > 0}
              onClick={() => void submit("approve")}
            >
              {busy ? gt`Pending…` : gt`Approve`}
            </Button>
          </>
        ) : (
          <span className="text-xs text-muted-foreground">
            {detail.run.phase === "rejected"
              ? gt`Canceled`
              : detail.run.phase === "approved"
                ? gt`Waiting to implement`
                : detail.run.phase}
          </span>
        )
      }
    />
  );
}
