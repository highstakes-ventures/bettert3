import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import { Button } from "~/components/ui/button";
import { usePrimaryEnvironment } from "~/state/environments";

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
