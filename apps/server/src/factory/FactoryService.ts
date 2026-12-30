import * as NodeOS from "node:os";

import { FactoryFleetSnapshot, type FactoryFleetResponse } from "@t3tools/contracts/factory";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

const DEFAULT_FACTORY_API_URL = "http://127.0.0.1:4380";
const DEFAULT_FACTORY_DASHBOARD_URL = "http://factory.localhost:4380";
const MAX_OVERVIEW_BYTES = 4 * 1024 * 1024;

const decodeOverview = Schema.decodeUnknownEffect(Schema.fromJsonString(FactoryFleetSnapshot));

function parseValidHttpUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password) return null;
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]";
}

function resolveDashboardUrl(apiUrl: URL, configuredPublicUrl: URL | null): string {
  if (configuredPublicUrl !== null) return configuredPublicUrl.origin;
  if (!isLoopbackHost(apiUrl.hostname)) return apiUrl.origin;
  return DEFAULT_FACTORY_DASHBOARD_URL;
}

export class FactoryService extends Context.Service<
  FactoryService,
  {
    readonly overview: Effect.Effect<FactoryFleetResponse>;
  }
>()("t3/factory/FactoryService") {}

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const variables = yield* HostProcess.Environment;
  const configuredApiUrl = parseValidHttpUrl(variables.FACTORY_URL);
  const apiUrl = configuredApiUrl ?? new URL(DEFAULT_FACTORY_API_URL);
  const dashboardUrl = resolveDashboardUrl(apiUrl, parseValidHttpUrl(variables.FACTORY_PUBLIC_URL));
  const serverHostname = NodeOS.hostname();

  const unavailableResponse = (): FactoryFleetResponse => ({
    available: false,
    dashboardUrl,
    serverHostname,
    overview: null,
  });

  const overview = Effect.gen(function* () {
    const endpoint = new URL("/api/v1/overview?window=1h", apiUrl).href;
    const response = yield* http
      .execute(
        HttpClientRequest.get(endpoint).pipe(
          HttpClientRequest.setHeader("accept", "application/json"),
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.timeout("3 seconds"),
        Effect.option,
      );

    if (response._tag === "None" || response.value.status !== 200) {
      return unavailableResponse();
    }

    if (Number(response.value.headers["content-length"] ?? 0) > MAX_OVERVIEW_BYTES) {
      return unavailableResponse();
    }

    const buffer = yield* response.value.arrayBuffer.pipe(Effect.option);
    if (buffer._tag === "None" || buffer.value.byteLength > MAX_OVERVIEW_BYTES) {
      return unavailableResponse();
    }

    const body = new TextDecoder().decode(buffer.value);
    const decoded = yield* decodeOverview(body).pipe(Effect.option);
    if (decoded._tag === "None") {
      return unavailableResponse();
    }

    return {
      available: true,
      dashboardUrl,
      serverHostname,
      overview: decoded.value,
    } satisfies FactoryFleetResponse;
  }).pipe(Effect.withSpan("factory.overview"));

  return FactoryService.of({ overview });
});

export const layer = Layer.effect(FactoryService, make);
