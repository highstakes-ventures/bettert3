import type {
  CodexCloudDestination,
  EnvironmentId,
  EnvironmentMachineKind,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CloudIcon, ScaleIcon } from "lucide-react";
import type { ReactNode } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { ThreadExecutionIcon, executionLocationLabel } from "~/components/ThreadExecutionIcon";
import { THREAD_DETAILS_PANEL_ICON_CLASS } from "~/components/chat/threadDetailsPanelStyles";
import { MenuRadioItem } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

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

export function resolveCloudRunContextLabel(input: {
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

export function CloudRunContextIcon({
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

export function resolveCloudRunContextMenuValue(
  runDestination: CodexCloudDestination | null | undefined,
  autoEnvironmentLabel: string | undefined,
  environmentId: EnvironmentId,
): string {
  return runDestination
    ? `cloud:${runDestination.environmentConfigId}`
    : autoEnvironmentLabel
      ? "auto"
      : environmentId;
}

export function handleCloudRunContextMenuValueChange(
  value: string,
  handlers: {
    cloudDestinations?: readonly CodexCloudDestination[] | undefined;
    onCloudDestinationChange?: ((destination: CodexCloudDestination) => void) | undefined;
    onAutoEnvironment?: (() => void) | undefined;
    onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
  },
): void {
  const cloud = handlers.cloudDestinations?.find(
    (destination) => `cloud:${destination.environmentConfigId}` === value,
  );
  if (cloud) handlers.onCloudDestinationChange?.(cloud);
  else if (value === "auto") handlers.onAutoEnvironment?.();
  else handlers.onEnvironmentChange?.(value as EnvironmentId);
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
