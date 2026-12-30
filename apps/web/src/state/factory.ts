import { requestEnvironmentFactoryOverview } from "@t3tools/client-runtime/state/factory";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryFleetResponse } from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSummaries } from "./presentation";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";

const FACTORY_REFRESH_INTERVAL_MS = 5_000;

const factoryVisibilityRefreshAtom = Atom.make((get) => {
  let version = 0;
  const refresh = () => {
    if (typeof document !== "undefined" && document.hidden) return;
    version = version + 1;
    get.setSelf(version);
  };
  if (typeof window !== "undefined") {
    window.addEventListener("focus", refresh);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", refresh);
  }
  get.addFinalizer(() => {
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", refresh);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", refresh);
    }
  });
  return version;
});

const factoryOverviewQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "factory-overview",
  execute: Effect.fn("web.factory.overview")(function* (
    _input: Record<string, never>,
    _emit,
    previous: Option.Option<FactoryFleetResponse>,
  ) {
    if (typeof document !== "undefined" && document.hidden && Option.isSome(previous)) {
      return previous.value;
    }
    return yield* requestEnvironmentFactoryOverview();
  }),
  refreshIntervalMs: FACTORY_REFRESH_INTERVAL_MS,
  staleTimeMs: FACTORY_REFRESH_INTERVAL_MS,
  refreshTrigger: () => factoryVisibilityRefreshAtom,
});

export interface FactoryFleetState {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly response: FactoryFleetResponse;
}

/**
 * Resolves live Factory fleet data from the primary environment first, falling back to any other
 * connected environment that can reach `factory.localhost`. Short-circuits on the first available
 * host so secondary environments are not polled unnecessarily.
 */
const factoryFleetAtom = Atom.make((get): FactoryFleetState | null => {
  const connectedIds = get(environmentSummaries.connectedEnvironmentIdsAtom);
  if (connectedIds.length === 0) return null;
  const primaryId = get(primaryEnvironmentIdAtom);
  const orderedIds =
    primaryId !== null && connectedIds.includes(primaryId)
      ? [primaryId, ...connectedIds.filter((id) => id !== primaryId)]
      : connectedIds;

  let fallback: FactoryFleetState | null = null;
  for (const environmentId of orderedIds) {
    const response = Option.getOrNull(
      AsyncResult.value(get(factoryOverviewQuery({ environmentId, input: {} }))),
    );
    if (response === null) continue;
    if (response.available && response.overview !== null) {
      return { sourceEnvironmentId: environmentId, response };
    }
    if (fallback === null) {
      fallback = { sourceEnvironmentId: environmentId, response };
    }
  }
  return fallback;
}).pipe(Atom.withLabel("web-factory-fleet"));

export const factoryFleet = {
  fleetAtom: factoryFleetAtom,
};
