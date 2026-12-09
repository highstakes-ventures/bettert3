import { T, useGT } from "gt-react";
import type { EnvironmentId, ProjectId, BetterT3WorkflowRun } from "@t3tools/contracts";
import { useState } from "react";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentQuery } from "~/state/query";
import { Button } from "../ui/button";

export function WorkflowActivity({
  environmentId,
  projectId,
  onOpenRun,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  onOpenRun: (run: BetterT3WorkflowRun) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const activity = useEnvironmentQuery(
    expanded
      ? serverEnvironment.workflowLive({
          environmentId,
          input: { projectId, includeDelayed: true, includeAllProjects: true },
        })
      : null,
  );
  return (
    <details
      className="border-t pt-2 text-xs"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-muted-foreground">
        <T>Workflow activity</T>
      </summary>
      {expanded && (
        <div className="mt-2 max-h-48 space-y-2 overflow-x-hidden overflow-y-auto">
          {activity.error ? <p role="alert">{activity.error}</p> : null}
          {!activity.data && !activity.error ? (
            <p role="status">
              <T>Loading workflow activity…</T>
            </p>
          ) : activity.data?.runs.length === 0 ? (
            <p>
              <T>No workflow activity yet.</T>
            </p>
          ) : (
            activity.data?.runs
              .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .map((run) => (
                <div key={run.id}>
                  <Button
                    size="xs"
                    variant="ghost"
                    className="max-w-full"
                    disabled={!run.threadId && !run.implementationThreadId}
                    onClick={() => onOpenRun(run)}
                  >
                    <span className="truncate">{run.title}</span>
                  </Button>
                  <p className="text-muted-foreground">
                    {run.error ?? run.phase}
                    {run.phase === "review" && run.delayedAt
                      ? gt` · Delayed on ${{ date: new Date(run.delayedAt).toLocaleDateString() }}`
                      : ""}
                  </p>
                </div>
              ))
          )}
        </div>
      )}
    </details>
  );
}
