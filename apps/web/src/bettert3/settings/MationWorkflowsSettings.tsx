import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Button } from "~/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "~/components/ui/dialog";
import { usePrimaryEnvironment } from "~/state/environments";

interface ScheduledTaskOwnerEnvironment {
  readonly serverConfig?:
    | {
        readonly environment: {
          readonly capabilities: {
            readonly scheduledTaskOwner?: string | undefined;
          };
        };
      }
    | null
    | undefined;
}

export function isMationScheduledTaskOwner(
  environment: ScheduledTaskOwnerEnvironment | null | undefined,
): boolean {
  return environment?.serverConfig?.environment.capabilities.scheduledTaskOwner === "mation";
}

export function isScheduledTaskManagedInMation(
  environment: ScheduledTaskOwnerEnvironment | null | undefined,
  task?: { readonly schedule: { readonly type: string } } | null | undefined,
): boolean {
  return isMationScheduledTaskOwner(environment) || task?.schedule.type === "once";
}

export function MationManagedScheduledTasksRow() {
  const gt = useGT();
  return (
    <SettingsRow
      title={gt`Managed in Mation`}
      description={gt`View triggers and change automations through Mation. T3's local schedule editor is disabled for this environment.`}
    />
  );
}

export function MationManagedScheduledTaskDialogHeader() {
  return (
    <DialogHeader>
      <DialogTitle>
        <T>Managed in Mation</T>
      </DialogTitle>
      <DialogDescription>
        <T>Use Mation to view this trigger or ask your agent to change it.</T>
      </DialogDescription>
    </DialogHeader>
  );
}

export function useMationOwnsSchedules(): boolean {
  const scope = useOptionalSettingsScope();
  const primary = usePrimaryEnvironment();
  return (scope ? scope.connectedEnvironments : primary ? [primary] : []).some(
    (environment) =>
      environment.serverConfig?.environment.capabilities.scheduledTaskOwner === "mation",
  );
}

export function MationWorkflowsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("workflows-beta")}
      settingKeys={["workflowsEnabled"]}
      description={gt`Mation manages automations on this server.`}
      control={
        <Button size="sm" variant="outline" render={<Link to="/mation" />}>
          <T>Open Mation</T>
        </Button>
      }
    />
  );
}
