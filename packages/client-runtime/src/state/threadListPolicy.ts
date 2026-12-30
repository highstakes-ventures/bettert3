import { isBackgroundAutomaticThread } from "@t3tools/shared/threadAttention";

type ListThread = {
  readonly environmentId: string;
  readonly id: string;
  readonly source?: Parameters<typeof isBackgroundAutomaticThread>[0];
};

export function threadListVisibility(
  thread: ListThread,
  context: {
    readonly todoThreadKeys?: ReadonlySet<string> | undefined;
  } = {},
): "keep" | "hide" | "default" {
  if (context.todoThreadKeys?.has(`${thread.environmentId}:${thread.id}`)) return "keep";
  if (isBackgroundAutomaticThread(thread.source ?? {})) return "hide";
  return "default";
}
