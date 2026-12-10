import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";

import type { DraftSessionState } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { cloudChats } from "~/state/cloudChats";
import { useEnvironmentThreadRefs, useQuietThreadShell } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ThreadRouteTarget } from "~/threadRoutes";

export function useThreadRouteExtensions(
  target: ThreadRouteTarget,
  draftSession: DraftSessionState | null,
): void {
  const threadRefs = useEnvironmentThreadRefs(draftSession?.environmentId ?? null);
  // Promotion can begin before the server creates the reserved thread.
  const inferredThreadRef = draftSession
    ? (threadRefs.find(
        (ref) =>
          ref.environmentId === draftSession.environmentId &&
          ref.threadId === draftSession.threadId,
      ) ?? null)
    : null;
  const contextThreadRef: ScopedThreadRef | null =
    target.kind === "server" ? target.threadRef : inferredThreadRef;
  const serverThread = useQuietThreadShell(contextThreadRef);
  const ticketWorkflowId = serverThread?.source.ticketWorkflowId;
  const ticketProjectId = serverThread?.projectId;
  const ticketEnvironmentId = contextThreadRef?.environmentId;
  const ticketThreadId = contextThreadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the persistent thread panel and Cloud refresh subscription aligned with external route changes
  useEffect(() => {
    if (!ticketWorkflowId || !ticketProjectId || !ticketEnvironmentId || !ticketThreadId) return;
    useRightPanelStore
      .getState()
      .openTicket(
        scopeThreadRef(ticketEnvironmentId, ticketThreadId),
        ticketWorkflowId,
        ticketProjectId,
      );
  }, [ticketEnvironmentId, ticketThreadId, ticketWorkflowId, ticketProjectId]);

  const openCloud = useAtomCommand(cloudChats.open, { reportFailure: false });
  const cloudDestination = serverThread?.source.runDestination;
  const cloudAccountId = cloudDestination?.accountId;
  const cloudNativeId = cloudDestination?.existingThreadId;
  const cloudEnvironmentId = contextThreadRef?.environmentId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the persistent thread panel and Cloud refresh subscription aligned with external route changes
  useEffect(() => {
    if (!cloudEnvironmentId || !cloudAccountId || !cloudNativeId) return;
    const refresh = () => {
      void openCloud({
        environmentId: cloudEnvironmentId,
        input: { accountId: cloudAccountId, threadId: cloudNativeId },
      });
    };
    refresh();
    const timer = setInterval(refresh, 10_000);
    return () => clearInterval(timer);
  }, [cloudEnvironmentId, cloudAccountId, cloudNativeId, openCloud]);
}
