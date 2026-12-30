import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { FACTORY_ISSUE_TRACKER_KIND, parseFactoryScreenshotPath } from "@t3tools/contracts/factory";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { IssueTrackerCredential } from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import { resolveFactoryApiUrl } from "./FactoryIssueTracker.ts";

const REQUEST_TIMEOUT = "15 seconds";
const NO_STORE = "private, no-store";

export const factoryScreenshotResponse = Effect.fn(
  "FactoryMediaResponse.factoryScreenshotResponse",
)(function* (asset: { readonly path: string; readonly expiresAt: number }) {
  const baseHeaders: Record<string, string> = {
    "cache-control": NO_STORE,
    "x-content-type-options": "nosniff",
  };
  const parsed = parseFactoryScreenshotPath(asset.path);
  if (parsed === null) {
    return HttpServerResponse.empty({ status: 404, headers: baseHeaders });
  }

  const hostEnv = yield* Effect.serviceOption(HostProcess.Environment);
  const env: Readonly<Record<string, string | undefined>> = Option.isSome(hostEnv)
    ? hostEnv.value
    : process.env;
  const trackerHost = yield* Effect.serviceOption(IssueTrackerHost.IssueTrackerHost);
  const credential = Option.isSome(trackerHost)
    ? yield* trackerHost.value.credentials
        .get(FACTORY_ISSUE_TRACKER_KIND)
        .pipe(Effect.orElseSucceed(() => Option.none<IssueTrackerCredential>()))
    : Option.none<IssueTrackerCredential>();
  const apiUrl = resolveFactoryApiUrl(env, credential);
  const target = new URL(parsed.path, apiUrl).href;

  const existingClient = yield* Effect.serviceOption(HttpClient.HttpClient);
  const fetchWithClient = Effect.fn("FactoryMediaResponse.fetchWithClient")(function* (
    client: HttpClient.HttpClient,
  ) {
    const req = HttpClientRequest.get(target).pipe(
      HttpClientRequest.setHeader("accept", "image/png"),
    );
    const response = yield* client.execute(req).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.timeout(REQUEST_TIMEOUT),
    );
    if (response.status === 404) {
      return HttpServerResponse.empty({ status: 404, headers: baseHeaders });
    }
    if (response.status < 200 || response.status >= 300) {
      return HttpServerResponse.empty({
        status: response.status >= 500 ? 502 : response.status,
        headers: baseHeaders,
      });
    }
    const contentType =
      response.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    if (contentType !== "image/png") {
      return HttpServerResponse.empty({ status: 415, headers: baseHeaders });
    }
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    return HttpServerResponse.uint8Array(bytes, {
      status: 200,
      contentType: "image/png",
      headers: {
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
      },
    });
  });

  const run = Option.isSome(existingClient)
    ? fetchWithClient(existingClient.value)
    : Effect.flatMap(HttpClient.HttpClient, fetchWithClient).pipe(
        Effect.provide(FetchHttpClient.layer),
      );

  return yield* run.pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Failed to fetch Factory ticket screenshot.", {
        path: parsed.path,
        cause,
      }),
    ),
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 502, headers: baseHeaders })),
  );
});
