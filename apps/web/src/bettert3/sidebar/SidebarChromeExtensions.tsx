import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { WorkflowIcon } from "lucide-react";

import { SidebarThreadUndoNotice } from "~/components/sidebar/SidebarThreadUndoNotice";
import { TodoSidebarButton } from "~/components/sidebar/TodoSidebarButton";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { SidebarWorkflowControls } from "~/components/workflows/WorkflowControls";

export function SidebarBetterT3UtilityItems({ onNavigate }: { onNavigate: () => void }) {
  const navigate = useNavigate();
  const gt = useGT();
  const mationLabel = gt`Mation`;
  return (
    <>
      <TodoSidebarButton onClick={onNavigate} />
      <SidebarMenuItem>
        <SharedTooltipTrigger
          render={
            <SidebarMenuButton
              aria-label={mationLabel}
              onClick={() => {
                onNavigate();
                void navigate({ to: "/mation" });
              }}
              size="icon"
            >
              <WorkflowIcon />
            </SidebarMenuButton>
          }
          label={mationLabel}
        />
      </SidebarMenuItem>
    </>
  );
}

export function SidebarBetterT3FooterControls({ showUndoNotice }: { showUndoNotice: boolean }) {
  return (
    <>
      <SidebarWorkflowControls />
      {showUndoNotice ? <SidebarThreadUndoNotice /> : null}
    </>
  );
}
