import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isBackgroundAutomaticThread } from "@t3tools/shared/threadAttention";

export function filterBetterT3VisibleThreads<T extends Pick<EnvironmentThreadShell, "source">>(
  threads: readonly T[],
): T[] {
  return threads.filter((thread) => !isBackgroundAutomaticThread(thread.source));
}
