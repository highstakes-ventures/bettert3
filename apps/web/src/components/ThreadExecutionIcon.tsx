import type { CodexCloudDestination } from "@t3tools/contracts/cloudChats";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { mSource, msg } from "gt-react";
import { CircleHelpIcon, CloudIcon, type LucideProps } from "lucide-react";
import type { MessageResolver } from "../i18n/messages";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";

export function executionLocationLabel(
  destination: CodexCloudDestination | null | undefined,
  localLabel?: string,
  resolve: MessageResolver = mSource,
) {
  if (destination === undefined) {
    return resolve(msg("Execution location unknown"));
  }
  if (destination === null) {
    return localLabel ?? resolve(msg("T3 host"));
  }
  return resolve(msg`Codex Cloud · ${{ name: destination.name }}`);
}

/** Only recorded runtime provenance can claim that a chat ran on a machine. */
export function ThreadExecutionIcon({
  destination,
  machine,
  ...props
}: LucideProps & {
  readonly destination: CodexCloudDestination | null | undefined;
  readonly machine: EnvironmentMachineKind;
}) {
  if (destination === undefined) return <CircleHelpIcon {...props} />;
  if (destination !== null) return <CloudIcon {...props} />;
  return <EnvironmentMachineIcon kind={machine} {...props} />;
}
