import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  ProviderInstanceId,
  type BugfixLaneConfiguration,
  type BugfixLaneRun,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type RuntimeMode,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const modelFields = [
  ["frontend", "builder", msg("Frontend builder"), "claudeAgent/claude-opus-5-5"],
  ["frontend", "reviewer", msg("Frontend reviewer"), "claudeAgent/claude-fable-5-2"],
  ["backend", "builder", msg("Backend builder"), "codex/gpt-6.2-sol"],
  ["backend", "reviewer", msg("Backend reviewer"), "codex/gpt-6.2-astra"],
] as const;

const formatModel = (selection: ModelSelection) => `${selection.instanceId}/${selection.model}`;
function parseModel(value: string): ModelSelection | null {
  const slash = value.indexOf("/");
  const instanceId = value.slice(0, slash).trim();
  const model = value.slice(slash + 1).trim();
  return slash > 0 && model ? { instanceId: ProviderInstanceId.make(instanceId), model } : null;
}

/** Linear bugs with the lane label become builder and reviewer chats that merge reviewed PRs. */
export function BugfixLaneSettings(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  runtimeMode: RuntimeMode;
}) {
  const lane = useEnvironmentQuery(
    serverEnvironment.bugfixLane({
      environmentId: props.environmentId,
      input: { projectId: props.projectId },
    }),
  );
  if (!lane.data) return null;
  return (
    <>
      <BugfixLaneForm
        key={lane.data.configuration?.label ?? "new"}
        {...props}
        configuration={lane.data.configuration}
        onSaved={lane.refresh}
      />
      <BugfixLaneRuns
        environmentId={props.environmentId}
        runs={lane.data.runs}
        onChanged={lane.refresh}
      />
    </>
  );
}

function BugfixLaneForm(props: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  runtimeMode: RuntimeMode;
  configuration: BugfixLaneConfiguration | null;
  onSaved: () => void;
}) {
  const current = props.configuration;
  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [label, setLabel] = useState(current?.label ?? "factory:bugfix");
  const [repository, setRepository] = useState(current?.repository ?? "");
  const [targetBranch, setTargetBranch] = useState(current?.targetBranch ?? "integration");
  const [models, setModels] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      modelFields.map(([area, role, , fallback]) => [
        `${area}.${role}`,
        current ? formatModel(current[area][role]) : fallback,
      ]),
    ),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canConfigure = useAtomValue(
    serverEnvironment.configureBugfixLane.permissionAtom(props.environmentId),
  );
  const configure = useAtomCommand(serverEnvironment.configureBugfixLane);
  const gt = useGT();
  const m = useMessages();
  return (
    <form
      className="space-y-3 border-t pt-3 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !canConfigure) return;
        const parsed = Object.fromEntries(
          Object.entries(models).map(([key, value]) => [key, parseModel(value)]),
        );
        if (Object.values(parsed).some((value) => value === null)) {
          setError(gt("Write each model as instance/model, for example codex/gpt-6.2-sol."));
          return;
        }
        const pick = (key: string) => parsed[key]!;
        setBusy(true);
        setError(null);
        void configure({
          environmentId: props.environmentId,
          input: {
            projectId: props.projectId,
            enabled,
            label: label.trim(),
            repository: repository.trim(),
            targetBranch: targetBranch.trim(),
            runtimeMode: current?.runtimeMode ?? props.runtimeMode,
            maxActiveRuns: current?.maxActiveRuns ?? 1,
            frontend: { builder: pick("frontend.builder"), reviewer: pick("frontend.reviewer") },
            backend: { builder: pick("backend.builder"), reviewer: pick("backend.reviewer") },
          },
        }).then((result) => {
          setBusy(false);
          if (result._tag === "Success") props.onSaved();
          else {
            const failure = squashAtomCommandFailure(result);
            setError(
              failure instanceof Error ? failure.message : gt("Could not save the bugfix lane."),
            );
          }
        });
      }}
    >
      <p className="pt-2 font-medium">
        <T>Bugfix lane</T>
      </p>
      <p className="text-muted-foreground">
        <T>
          Open Linear bugs with this label and exactly one frontend or backend label start a
          builder. A reviewer checks its pull request, and the lane merges only the head that passed
          review. Turning it off stops new pickups.
        </T>
      </p>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        <T>Pick up labelled bugs</T>
      </label>
      <label className="block space-y-1">
        <span>
          <T>Linear label</T>
        </span>
        <Input
          size="sm"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          required
        />
      </label>
      <label className="block space-y-1">
        <span>
          <T>Repository (owner/name)</T>
        </span>
        <Input
          size="sm"
          value={repository}
          onChange={(event) => setRepository(event.target.value)}
          required
        />
      </label>
      <label className="block space-y-1">
        <span>
          <T>Target branch</T>
        </span>
        <Input
          size="sm"
          value={targetBranch}
          onChange={(event) => setTargetBranch(event.target.value)}
          required
        />
      </label>
      {modelFields.map(([area, role, name]) => (
        <label key={`${area}.${role}`} className="block space-y-1">
          <span>{m(name)}</span>
          <Input
            size="sm"
            value={models[`${area}.${role}`]}
            onChange={(event) =>
              setModels((previous) => ({ ...previous, [`${area}.${role}`]: event.target.value }))
            }
            required
          />
        </label>
      ))}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button size="sm" type="submit" disabled={busy || !canConfigure}>
        {busy ? <T>Saving…</T> : <T>Save bugfix lane</T>}
      </Button>
    </form>
  );
}

const phaseLabels = {
  waiting_label: msg("Needs an area label"),
  queued: msg("Queued", { $context: "bugfix run state" }),
  building: msg("Building", { $context: "bugfix run state" }),
  reviewing: msg("Reviewing", { $context: "bugfix run state" }),
  fixing: msg("Fixing review findings"),
  merging: msg("Merging", { $context: "bugfix run state" }),
  merged: msg("Merged", { $context: "bugfix run state" }),
  needs_user: msg("Needs you"),
  stopped: msg("Stopped", { $context: "bugfix run state" }),
} satisfies Record<BugfixLaneRun["phase"], string>;

function BugfixLaneRuns(props: {
  environmentId: EnvironmentId;
  runs: ReadonlyArray<BugfixLaneRun>;
  onChanged: () => void;
}) {
  const runAction = useAtomCommand(serverEnvironment.bugfixLaneRunAction);
  const m = useMessages();
  const canAct = useAtomValue(
    serverEnvironment.bugfixLaneRunAction.permissionAtom(props.environmentId),
  );
  if (props.runs.length === 0) return null;
  const act = (runId: string, action: "stop" | "retry") =>
    void runAction({ environmentId: props.environmentId, input: { runId, action } }).then(
      props.onChanged,
    );
  return (
    <ul className="space-y-2 text-xs">
      {props.runs.slice(0, 10).map((run) => (
        <li key={run.id} className="space-y-1">
          <div className="flex items-center gap-2">
            <a className="font-medium" href={run.issueUrl} target="_blank" rel="noreferrer">
              {run.issueIdentifier}
            </a>
            <span className="min-w-0 flex-1 truncate">{run.title}</span>
            <span className="text-muted-foreground">{m(phaseLabels[run.phase])}</span>
            {["needs_user", "stopped"].includes(run.phase) ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={!canAct}
                onClick={() => act(run.id, "retry")}
              >
                <T>Retry</T>
              </Button>
            ) : ["merged"].includes(run.phase) ? null : (
              <Button
                size="xs"
                variant="ghost"
                disabled={!canAct}
                onClick={() => act(run.id, "stop")}
              >
                <T>Stop</T>
              </Button>
            )}
          </div>
          {(run.error ?? run.reason) && (
            <p className="line-clamp-2 text-muted-foreground">{run.error ?? run.reason}</p>
          )}
        </li>
      ))}
    </ul>
  );
}
