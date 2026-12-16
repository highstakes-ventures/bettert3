import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Authorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as Supervisor from "../connection/supervisor.ts";
import * as Signer from "../relay/managedRelay.ts";
import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";

const fetchEnvironmentFactoryOverview = Effect.fn(
  "clientRuntime.state.fetchEnvironmentFactoryOverview",
)(function* (input: {
  prepared: PreparedConnection;
  signer: Option.Option<Signer.ManagedRelayDpopSigner["Service"]>;
  remoteAuthorization?: Option.Option<Authorization.RemoteEnvironmentAuthorization["Service"]>;
}) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    prepared: input.prepared,
    signer: input.signer,
    ...(input.remoteAuthorization === undefined
      ? {}
      : { remoteAuthorization: input.remoteAuthorization }),
    timeoutMs: 5_000,
    group: "factory",
    method: "GET",
    url: (urls) => urls.overview(),
    request: ({ client, headers }) => client.overview({ headers }),
  });
});

export const requestEnvironmentFactoryOverview = Effect.fn("clientRuntime.state.factory.overview")(
  function* () {
    const supervisor = yield* Supervisor.EnvironmentSupervisor;
    const prepared = yield* SubscriptionRef.get(supervisor.prepared);
    if (Option.isNone(prepared))
      return yield* new EnvironmentRpcUnavailableError({
        environmentId: supervisor.target.environmentId,
        message: "The T3 environment is disconnected.",
      });
    return yield* fetchEnvironmentFactoryOverview({
      prepared: prepared.value,
      signer: yield* Effect.serviceOption(Signer.ManagedRelayDpopSigner),
      remoteAuthorization: yield* Effect.serviceOption(
        Authorization.RemoteEnvironmentAuthorization,
      ),
    });
  },
);
