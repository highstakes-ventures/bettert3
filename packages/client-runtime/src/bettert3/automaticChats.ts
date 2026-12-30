import { BETTERT3_WS_METHODS } from "@t3tools/contracts/bettert3Rpc";
import { type AutomaticChatsListResult } from "@t3tools/contracts/bettert3AutomaticChats";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadFamily } from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { scopeThreadShell, type EnvironmentThreadShell } from "../state/models.ts";
import {
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  selectEnvironmentQueryData,
} from "../state/runtime.ts";

const EMPTY_FAMILIES: ReadonlyArray<OrchestrationV2ThreadFamily> = Object.freeze([]);

export interface AutomaticChatsEnvironmentFeed {
  readonly environmentId: EnvironmentId;
  readonly data: AutomaticChatsListResult | null;
}

export interface MergedAutomaticChatFeed {
  readonly rows: ReadonlyArray<EnvironmentThreadShell>;
  readonly totalCount: number;
  readonly feedRunningCount: number;
  readonly hasAnyFeedData: boolean;
  readonly allFeedReady: boolean;
}

export function mergeAutomaticChatFeeds(input: {
  readonly feeds: ReadonlyArray<AutomaticChatsEnvironmentFeed>;
  readonly fallbackRows: ReadonlyArray<EnvironmentThreadShell>;
}): MergedAutomaticChatFeed {
  const feedEnvironmentIds = new Set(input.feeds.map((feed) => feed.environmentId));
  const merged: Array<EnvironmentThreadShell> = [];
  let totalCount = 0;
  let feedRunningCount = 0;
  let hasAnyFeedData = false;
  let allFeedReady = input.feeds.length > 0;

  for (const feed of input.feeds) {
    if (feed.data === null) {
      allFeedReady = false;
      continue;
    }
    hasAnyFeedData = true;
    totalCount += feed.data.summary.total;
    feedRunningCount += feed.data.summary.running;
    for (const thread of feed.data.threads) {
      merged.push(scopeThreadShell(feed.environmentId, thread));
    }
  }

  for (const thread of input.fallbackRows) {
    if (feedEnvironmentIds.has(thread.environmentId)) continue;
    merged.push(thread);
    totalCount += 1;
  }

  merged.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  return {
    rows: merged,
    totalCount,
    feedRunningCount,
    hasAnyFeedData,
    allFeedReady,
  };
}

export function createAutomaticChatAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:automatic-chats:list",
    tag: BETTERT3_WS_METHODS.automaticChatsList,
    staleTimeMs: 5_000,
    idleTtlMs: 30_000,
  });
  const subscribe = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:automatic-chats:subscribe",
    tag: BETTERT3_WS_METHODS.automaticChatsSubscribe,
    idleTtlMs: 0,
  });

  const livePageAtom = Atom.family((key: string) => {
    const [environmentId, limit] = JSON.parse(key) as [EnvironmentId, number];
    const query = list({ environmentId, input: { limit } });
    const updates = subscribe({ environmentId, input: {} });
    let lastSequence: number | null = null;
    return Atom.make((get) => {
      const update = selectEnvironmentQueryData(get(updates));
      if (update !== null) {
        if (lastSequence !== null && update.snapshotSequence > lastSequence) {
          get.refresh(query);
        }
        lastSequence = update.snapshotSequence;
      }
      return get(query);
    }).pipe(Atom.withLabel(`environment-data:automatic-chats:live:${key}`));
  });

  const familyRowsAtom = Atom.family((key: string) =>
    Atom.make((get): ReadonlyArray<OrchestrationV2ThreadFamily> => {
      const data = selectEnvironmentQueryData(get(livePageAtom(key)));
      if (data === null || data.threads.length === 0) return EMPTY_FAMILIES;
      return [{ snapshotSequence: data.snapshotSequence, threads: data.threads }];
    }).pipe(Atom.withLabel(`environment-data:automatic-chats:family-rows:${key}`)),
  );

  const pageKey = (environmentId: EnvironmentId, limit: number) =>
    JSON.stringify([environmentId, limit]);

  return {
    list,
    subscribe,
    pageKey,
    livePage: (environmentId: EnvironmentId, limit: number) =>
      livePageAtom(pageKey(environmentId, limit)),
    familyRows: (environmentId: EnvironmentId, limit: number) =>
      familyRowsAtom(pageKey(environmentId, limit)),
    rowsKey: (environmentId: EnvironmentId, limit: number) =>
      `automatic-chats:${environmentId}:${limit}`,
  };
}
