import { AuthOrchestrationReadScope, BetterT3HttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { requireEnvironmentScope } from "../auth/http.ts";
import * as FactoryService from "./FactoryService.ts";

export const layer = HttpApiBuilder.group(
  BetterT3HttpApi,
  "factory",
  Effect.fnUntraced(function* (handlers) {
    const service = yield* FactoryService.FactoryService;
    return handlers.handle(
      "overview",
      Effect.fn("environment.factory.overview")(function* () {
        yield* requireEnvironmentScope(AuthOrchestrationReadScope);
        return yield* service.overview;
      }),
    );
  }),
);
