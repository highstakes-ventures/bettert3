import { useAtomValue } from "@effect/atom-react";
import {
  createAutomaticChatAtoms,
  type AutomaticChatsEnvironmentFeed,
} from "@t3tools/client-runtime/bettert3/automatic-chats";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentServerConfigsAtom } from "~/state/server";
import { threadFamilies } from "~/state/threads";

const MAX_FEED_PAGE_LIMIT = 100;
const MIN_FEED_PAGE_LIMIT = 25;

export const automaticChats = createAutomaticChatAtoms(connectionAtomRuntime);

const feedCapableEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const configs = get(environmentServerConfigsAtom);
  const ids: Array<EnvironmentId> = [];
  for (const [environmentId, config] of configs) {
    if (config.environment.capabilities.automaticChatsFeed === true) {
      ids.push(environmentId);
    }
  }
  ids.sort();
  return ids;
}).pipe(Atom.withLabel("bettert3:automatic-chats:capable-environments"));

const multiEnvironmentFeedsAtom = Atom.family((key: string) => {
  const [environmentIds, limit] = JSON.parse(key) as [ReadonlyArray<EnvironmentId>, number];
  return Atom.make((get): ReadonlyArray<AutomaticChatsEnvironmentFeed> =>
    environmentIds.map((environmentId) => ({
      environmentId,
      data: selectEnvironmentQueryData(get(automaticChats.livePage(environmentId, limit))),
    })),
  ).pipe(Atom.withLabel(`bettert3:automatic-chats:feeds:${key}`));
});

export function useAutomaticChatsFeed(input: { readonly visibleCount: number }) {
  const feedEnvironmentIds = useAtomValue(feedCapableEnvironmentIdsAtom);
  const limit = Math.min(MAX_FEED_PAGE_LIMIT, Math.max(MIN_FEED_PAGE_LIMIT, input.visibleCount));
  const feedsKey = JSON.stringify([feedEnvironmentIds, limit]);
  const feeds = useAtomValue(multiEnvironmentFeedsAtom(feedsKey));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts loaded automatic feed rows into the thread family registry so clicking any automatic row opens cleanly
  useEffect(() => {
    const [environmentIds, requestedLimit] = JSON.parse(feedsKey) as [
      ReadonlyArray<EnvironmentId>,
      number,
    ];
    if (environmentIds.length === 0 || threadFamilies === undefined) return;
    const releases = environmentIds.map((environmentId) =>
      threadFamilies.mountRows(
        appAtomRegistry,
        environmentId,
        automaticChats.rowsKey(environmentId, requestedLimit),
        automaticChats.familyRows(environmentId, requestedLimit),
      ),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [feedsKey]);

  return feeds;
}
