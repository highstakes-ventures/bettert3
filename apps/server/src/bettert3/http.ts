import { BetterT3HttpApi, ExecutionHttpApi } from "@t3tools/contracts/bettert3Http";
import * as Layer from "effect/Layer";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as AuthHttp from "../auth/http.ts";
import * as FactoryHttp from "../factory/http.ts";
import * as MarketingHttp from "../marketing/http.ts";
import * as MationHttp from "../mation/http.ts";
import * as ExecutionRequestsHttp from "../orchestration-v2/executionRequestsHttp.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as PaiHttp from "../pai/http.ts";
import * as CodexCloudChats from "../provider/CodexCloudChats.ts";
import * as TodoHttp from "../todo/http.ts";

export const layer = Layer.mergeAll(
  HttpApiBuilder.layer(BetterT3HttpApi).pipe(
    Layer.provide(MationHttp.layer),
    Layer.provide(MarketingHttp.layer),
    Layer.provide(TodoHttp.layer),
    Layer.provide(FactoryHttp.layer),
    Layer.provide(PaiHttp.layer),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
  ),
  HttpApiBuilder.layer(ExecutionHttpApi).pipe(
    Layer.provide(ExecutionRequestsHttp.layer),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
  ),
);

export const layerDependencies = RuntimeLayer.layerCloudThreads.pipe(
  Layer.provideMerge(CodexCloudChats.layer),
);
