import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { ListTodoIcon } from "lucide-react";
import { useState } from "react";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { readFreshThreadSnapshot } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { requestTodoCapture } from "../TodoCaptureDialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { chatTodoNote } from "./chatTodoNote";

export function ConvertChatToTodoButton({
  threadRef,
  compact = false,
}: {
  threadRef: ScopedThreadRef;
  compact?: boolean;
}) {
  const gt = useGT();
  const loadSnapshot = useAtomCommand(readFreshThreadSnapshot, { reportFailure: false });
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const [busy, setBusy] = useState(false);
  async function convert() {
    if (busy || !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope))
      return;
    setBusy(true);
    await loadSnapshot({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    })
      .catch(() => null)
      .then((snapshot) => {
        if (!snapshot || snapshot._tag !== "Success") {
          toastManager.add({
            type: "error",
            title: gt`Could not load the conversation`,
            description: gt`Reconnect and try again.`,
          });
          return;
        }
        requestTodoCapture({
          threadRef,
          title: snapshot.value.thread.title,
          context: chatTodoNote(snapshot.value.thread.title, snapshot.value.messages),
        });
      })
      .finally(() => setBusy(false));
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size={compact ? "icon-micro" : "icon"}
            aria-label={gt`Convert chat to todo`}
            disabled={busy || !canOperate}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              void convert();
            }}
          />
        }
      >
        <ListTodoIcon />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {busy ? <T>Loading conversation...</T> : <T>Convert chat to todo</T>}
      </TooltipPopup>
    </Tooltip>
  );
}
