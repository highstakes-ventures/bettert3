import { useGT } from "gt-react";
import type { ComponentType } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";

interface AutomaticChatRetentionControlProps {
  label: string;
  value: number | null;
  onChange: (value: number | null, onFailed: () => void) => void;
  minimum?: number;
  initialDays?: number;
}

export function AutomaticChatRetentionSection({
  RetentionControl,
}: {
  RetentionControl: ComponentType<AutomaticChatRetentionControlProps>;
}) {
  const gt = useGT();
  const { connectedEnvironments, targets } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const settings = scopedSettings.storageCleanup;

  if (
    targets.length === 0 ||
    !targets.every((target) =>
      connectedEnvironments.some(
        (environment) =>
          environment.environmentId === target.environmentId &&
          environment.serverConfig?.environment.capabilities.automaticChatRetention === true,
      ),
    )
  ) {
    return null;
  }

  const automaticChatsMixed =
    targets.length > 1 &&
    targets.some(
      (target) =>
        (target.settings.storageCleanup.automaticChatsAfterDays ?? null) !==
        (settings.automaticChatsAfterDays ?? null),
    );

  return (
    <SettingsSection id="storage-automatic-chats" title={gt`Automatic chats`}>
      <SettingsRow
        title={gt`Delete inactive automatic chats`}
        description={gt`Delete finished automatic chats after this many inactive days. Chats with pending work or a bound schedule are kept.`}
        status={automaticChatsMixed ? gt`Mixed across selected machines` : undefined}
        managedPaths={["storageCleanup.automaticChatsAfterDays"]}
        serverScoped
        control={
          <RetentionControl
            label={gt`Delete inactive automatic chats`}
            value={settings.automaticChatsAfterDays ?? null}
            initialDays={7}
            onChange={(automaticChatsAfterDays, onFailed) =>
              updateSettings({ storageCleanup: { automaticChatsAfterDays } }, { onFailed })
            }
          />
        }
      />
    </SettingsSection>
  );
}
