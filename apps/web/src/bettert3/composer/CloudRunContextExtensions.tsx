import type { CodexCloudDestination } from "@t3tools/contracts/cloudChats";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { CloudIcon, ScaleIcon } from "lucide-react";
import type { ReactNode } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { ThreadExecutionIcon, executionLocationLabel } from "~/components/ThreadExecutionIcon";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "~/components/chat/threadDetailsPanelStyles";
import { MenuRadioItem } from "~/components/ui/menu";
import { SelectItem } from "~/components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";

export interface CloudRunContextProps {
  cloudDestinations?: readonly CodexCloudDestination[] | undefined;
  runDestination?: CodexCloudDestination | null | undefined;
  onCloudDestinationChange?: ((destination: CodexCloudDestination) => void) | undefined;
}

export interface CloudRunContextSelectorProps extends CloudRunContextProps {
  executionLocation?:
    | { readonly executionDestination?: CodexCloudDestination | null | undefined }
    | undefined;
}

function resolveCloudRunContextLabel(input: {
  executionLocation:
    | { readonly executionDestination?: CodexCloudDestination | null | undefined }
    | undefined;
  runDestination: CodexCloudDestination | null | undefined;
  activeEnvironmentLabel: string | undefined;
  autoEnvironmentLabel: string | undefined;
  showEnvironmentIndicator: boolean;
  workspaceLabel: string;
  runOnFallbackLabel: string;
}): string {
  const runtimeLabel = input.executionLocation
    ? executionLocationLabel(
        input.executionLocation.executionDestination,
        input.activeEnvironmentLabel,
      )
    : undefined;
  return (
    runtimeLabel ??
    (input.runDestination
      ? executionLocationLabel(input.runDestination)
      : (input.autoEnvironmentLabel ??
        (input.showEnvironmentIndicator
          ? (input.activeEnvironmentLabel ?? input.runOnFallbackLabel)
          : input.workspaceLabel)))
  );
}

function CloudRunContextIcon({
  showEnvironmentIndicator,
  executionLocation,
  runDestination,
  autoEnvironmentLabel,
  activeEnvironment,
  isPanel,
  workspaceIcon,
}: {
  showEnvironmentIndicator: boolean;
  executionLocation:
    | { readonly executionDestination?: CodexCloudDestination | null | undefined }
    | undefined;
  runDestination: CodexCloudDestination | null | undefined;
  autoEnvironmentLabel: string | undefined;
  activeEnvironment: { label: string; machine: EnvironmentMachineKind } | null;
  isPanel: boolean;
  workspaceIcon: ReactNode;
}) {
  const gt = useGT();
  if (!showEnvironmentIndicator && !executionLocation) {
    return <>{workspaceIcon}</>;
  }
  const runtimeLabel = executionLocation
    ? executionLocationLabel(executionLocation.executionDestination, activeEnvironment?.label)
    : undefined;
  return (
    // Button's base styles apply `-mx-0.5` to descendant SVGs, which eats 4px
    // out of whatever gap we set. mx-0! cancels that so gap-0.5 reads as 2px.
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <Tooltip>
        <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
          {executionLocation ? (
            <ThreadExecutionIcon
              destination={executionLocation.executionDestination}
              machine={activeEnvironment?.machine ?? "server"}
              className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0 mx-0!"}
            />
          ) : runDestination ? (
            <CloudIcon
              className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0 mx-0!"}
              aria-hidden="true"
            />
          ) : autoEnvironmentLabel ? (
            <ScaleIcon
              className={isPanel ? THREAD_DETAILS_PANEL_ICON_CLASS : "size-3 shrink-0 mx-0!"}
              aria-hidden="true"
            />
          ) : (
            <EnvironmentMachineIcon
              kind={activeEnvironment?.machine ?? "server"}
              className={
                isPanel
                  ? cn(THREAD_DETAILS_PANEL_ICON_CLASS, "-mx-px size-4.5")
                  : "size-3 shrink-0 mx-0!"
              }
            />
          )}
        </TooltipTrigger>
        <TooltipPopup>
          {runtimeLabel ??
            (runDestination
              ? executionLocationLabel(runDestination)
              : (autoEnvironmentLabel ?? activeEnvironment?.label ?? gt`Run on`))}
        </TooltipPopup>
      </Tooltip>
      {!(executionLocation ? executionLocation.executionDestination !== null : runDestination)
        ? workspaceIcon
        : null}
    </span>
  );
}

export function useCloudBranchToolbarState(input: {
  threadRef: ScopedThreadRef;
  cloudDestinations?: readonly CodexCloudDestination[] | undefined;
  runDestination?: CodexCloudDestination | null | undefined;
  onCloudDestinationChange?: ((destination: CodexCloudDestination) => void) | undefined;
}) {
  const serverThread = useThreadShell(input.threadRef);
  const cloudSelectorProps: CloudRunContextSelectorProps = {
    cloudDestinations: input.cloudDestinations,
    runDestination: input.runDestination,
    executionLocation: serverThread?.source,
    onCloudDestinationChange: input.onCloudDestinationChange,
  };
  return {
    hasCloudDestination:
      (input.cloudDestinations?.length ?? 0) > 0 || Boolean(input.runDestination),
    hasActiveCloudDestination: Boolean(input.runDestination),
    cloudSelectorProps,
  };
}

function resolveCloudRunContextMenuProps(input: {
  runDestination?: CodexCloudDestination | null | undefined;
  autoEnvironmentLabel?: string | undefined;
  environmentId: EnvironmentId;
  cloudDestinations?: readonly CodexCloudDestination[] | undefined;
  onCloudDestinationChange?: ((destination: CodexCloudDestination) => void) | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
}) {
  return {
    value: input.runDestination
      ? `cloud:${input.runDestination.environmentConfigId}`
      : input.autoEnvironmentLabel
        ? "auto"
        : input.environmentId,
    onValueChange: (value: string) => {
      if (
        handleCloudDestinationSelectValue(
          value,
          input.cloudDestinations,
          input.onCloudDestinationChange,
        )
      ) {
        return;
      }
      if (value === "auto") input.onAutoEnvironment?.();
      else input.onEnvironmentChange?.(value as EnvironmentId);
    },
  };
}

export function handleCloudDestinationSelectValue(
  value: string | null,
  cloudDestinations: readonly CodexCloudDestination[] | undefined,
  onCloudDestinationChange: ((destination: CodexCloudDestination) => void) | undefined,
): boolean {
  const cloud = cloudDestinations?.find(
    (destination) => `cloud:${destination.environmentConfigId}` === value,
  );
  if (!cloud) return false;
  onCloudDestinationChange?.(cloud);
  return true;
}

export function resolveCloudEnvironmentSelector(input: {
  cloudDestinations?: readonly CodexCloudDestination[] | undefined;
  runDestination?: CodexCloudDestination | null | undefined;
  executionLocation?:
    | { readonly executionDestination?: CodexCloudDestination | null | undefined }
    | undefined;
  activeEnvironment: { label: string; machine: EnvironmentMachineKind } | null;
  autoEnvironmentLabel?: string | undefined;
  environmentId: EnvironmentId;
  fallbackLabel: string;
  autoValue: string;
  environmentValue: (id: EnvironmentId) => string;
}) {
  const destinationLabel = input.executionLocation
    ? executionLocationLabel(
        input.executionLocation.executionDestination,
        input.activeEnvironment?.label,
      )
    : input.runDestination
      ? executionLocationLabel(input.runDestination)
      : (input.autoEnvironmentLabel ?? input.activeEnvironment?.label ?? input.fallbackLabel);
  const destinationIcon = input.executionLocation ? (
    <ThreadExecutionIcon
      destination={input.executionLocation.executionDestination}
      machine={input.activeEnvironment?.machine ?? "server"}
      className="size-3 shrink-0"
    />
  ) : input.runDestination ? (
    <CloudIcon className="size-3 shrink-0" aria-hidden="true" />
  ) : (
    <EnvironmentMachineIcon
      kind={input.activeEnvironment?.machine ?? "server"}
      className="size-3 shrink-0"
    />
  );
  const items = (input.cloudDestinations ?? []).map((destination) => ({
    value: `cloud:${destination.environmentConfigId}`,
    label: executionLocationLabel(destination),
  }));
  const selectValue = input.runDestination
    ? `cloud:${input.runDestination.environmentConfigId}`
    : input.autoEnvironmentLabel
      ? input.autoValue
      : input.environmentValue(input.environmentId);
  return { destinationLabel, destinationIcon, items, selectValue };
}

export function CloudDestinationSelectItems({
  cloudDestinations,
}: {
  cloudDestinations?: readonly CodexCloudDestination[] | undefined;
}) {
  if (!cloudDestinations?.length) return null;
  return (
    <>
      {cloudDestinations.map((destination) => (
        <SelectItem
          key={destination.environmentConfigId}
          value={`cloud:${destination.environmentConfigId}`}
        >
          <span className="inline-flex items-center gap-1.5">
            <CloudIcon className="size-3" />
            {executionLocationLabel(destination)}
          </span>
        </SelectItem>
      ))}
    </>
  );
}

export function useCloudRunContextBinding(
  input: CloudRunContextSelectorProps & {
    showEnvironmentIndicator: boolean;
    autoEnvironmentLabel: string | undefined;
    activeEnvironment: { label: string; machine: EnvironmentMachineKind } | null;
    environmentId: EnvironmentId;
    isPanel: boolean;
    workspaceIcon: ReactNode;
    workspaceLabel: string;
    onAutoEnvironment?: (() => void) | undefined;
    onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
  },
) {
  const gt = useGT();
  const icon = (
    <CloudRunContextIcon
      showEnvironmentIndicator={input.showEnvironmentIndicator}
      executionLocation={input.executionLocation}
      runDestination={input.runDestination}
      autoEnvironmentLabel={input.autoEnvironmentLabel}
      activeEnvironment={input.activeEnvironment}
      isPanel={input.isPanel}
      workspaceIcon={input.workspaceIcon}
    />
  );
  const label = resolveCloudRunContextLabel({
    executionLocation: input.executionLocation,
    runDestination: input.runDestination,
    activeEnvironmentLabel: input.activeEnvironment?.label,
    autoEnvironmentLabel: input.autoEnvironmentLabel,
    showEnvironmentIndicator: input.showEnvironmentIndicator,
    workspaceLabel: input.workspaceLabel,
    runOnFallbackLabel: gt`Run on`,
  });
  const menuProps = resolveCloudRunContextMenuProps(input);
  return { icon, label, menuProps };
}

export function CloudDestinationMenuItems({
  cloudDestinations,
  envLocked,
}: {
  cloudDestinations?: readonly CodexCloudDestination[] | undefined;
  envLocked: boolean;
}) {
  if (!cloudDestinations?.length) return null;
  return (
    <>
      {cloudDestinations.map((destination) => (
        <MenuRadioItem
          key={destination.environmentConfigId}
          value={`cloud:${destination.environmentConfigId}`}
          disabled={envLocked}
          closeOnClick
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <CloudIcon className="size-3" />
            <span className="min-w-0 truncate">{executionLocationLabel(destination)}</span>
          </span>
        </MenuRadioItem>
      ))}
    </>
  );
}
