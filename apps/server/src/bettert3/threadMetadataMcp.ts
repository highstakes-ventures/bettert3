import type {
  CommandId,
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  ThreadId,
  ThreadMetadataMcpUpdateInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as McpInvocation from "../mcp/McpInvocationContext.ts";
import { assertFullAccess, readCaller } from "../mcp/threadAccess.ts";
import type * as ThreadLifecycleService from "../orchestration-v2/ThreadLifecycleService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export function metadataCommand(input: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly projectId: OrchestrationV2AppThread["projectId"];
  readonly action: Exclude<ThreadMetadataMcpUpdateInput["action"], "rename" | "regenerate_title">;
  readonly update: ThreadMetadataMcpUpdateInput;
}): Extract<OrchestrationV2Command, { readonly type: "thread.metadata.update" }> {
  switch (input.action) {
    case "move_to_project":
      throw new Error("Project moves are dispatched through ThreadLifecycleService.");
    case "set_section":
      return {
        type: "thread.metadata.update",
        commandId: input.commandId,
        threadId: input.threadId,
        sectionId: input.update.sectionId!,
      };
    case "link_pull_request":
      return {
        type: "thread.metadata.update",
        commandId: input.commandId,
        threadId: input.threadId,
        linkedPullRequest: { projectId: input.projectId, ...input.update.pullRequest! },
      };
    case "unlink_pull_request":
      return {
        type: "thread.metadata.update",
        commandId: input.commandId,
        threadId: input.threadId,
        linkedPullRequest: null,
      };
  }
}

export function authorizeMetadataUpdate(
  scope: McpInvocation.McpInvocationScope,
  threadManagement: ThreadManagementService.ThreadManagementService["Service"],
  input: ThreadMetadataMcpUpdateInput,
) {
  if (input.action !== "move_to_project") return Effect.void;
  return readCaller().pipe(
    Effect.tap((caller) =>
      assertFullAccess(caller, "Moving chats between projects requires full access."),
    ),
    Effect.provideService(McpInvocation.McpInvocationContext, scope),
    Effect.provideService(ThreadManagementService.ThreadManagementService, threadManagement),
  );
}

export const dispatchMetadataUpdate = Effect.fnUntraced(function* <A, E>(
  lifecycle: ThreadLifecycleService.ThreadLifecycleService["Service"],
  input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly update: ThreadMetadataMcpUpdateInput;
  },
  fallback: () => Effect.Effect<A, E>,
) {
  if (input.update.action === "move_to_project") {
    return yield* lifecycle.moveToProject({
      commandId: input.commandId,
      threadId: input.threadId,
      sourceProjectId: input.update.sourceProjectId!,
      targetProjectId: input.update.targetProjectId!,
    });
  }
  return yield* fallback();
});
