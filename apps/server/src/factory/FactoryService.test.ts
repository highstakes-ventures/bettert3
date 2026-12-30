import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { BetterT3HttpApi } from "@t3tools/contracts/bettert3Http";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Etag from "effect/http/Etag";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as Auth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as Factory from "./FactoryService.ts";
import { layer as factoryHttpLayer } from "./http.ts";

class FactoryTestApi extends HttpApi.make(BetterT3HttpApi.identifier).add(
  BetterT3HttpApi.groups.factory,
) {}

const sampleFactoryOverview = {
  generatedAt: 1797447941000,
  window: "1h",
  windowSeconds: 3600,
  masterNodeId: "1996caa4195e5f56",
  summary: {
    totalMachines: 2,
    onlineMachines: 2,
    totalActiveChats: 4,
    activeBuilderRuns: 1,
    builderCap: 2,
    readyQueueCount: 0,
    needsAttentionCount: 0,
  },
  pools: [
    {
      kind: "builder",
      label: "Builders",
      maxConcurrent: 2,
      activeCount: 1,
      queuedCount: 0,
      paused: false,
    },
  ],
  machines: [
    {
      id: "1996caa4195e5f56",
      name: "Leaseweb",
      role: "master+worker",
      isLocal: true,
      status: "online",
      draining: false,
      tailscaleIp: "100.70.99.84",
      lastSeen: 1797447935,
      diskScanning: false,
      meta: {
        hostname: "VM-leaseweb",
        os: "linux",
        osLabel: "Ubuntu 24.04.5 LTS",
        arch: "x86_64",
        cores: 6,
        model: null,
        version: "0.3.0",
      },
      uptime: 694151,
      capabilities: ["linux", "docker"],
      battery: null,
      maxLocalSlots: 4,
      resourceThresholds: {
        maxRamPercent: 85,
        maxCpuPercent: 90,
        pauseOnBattery: false,
      },
      admissionBlockedReason: null,
      chats: {
        running: 1,
        queued: 0,
        waiting: 0,
        serverRunning: true,
      },
      cpu: {
        percent: 15.3,
        user: 4.4,
        system: 10.8,
        iowait: 1,
        load: [0.56, 0.36, 0.38],
        cores: 6,
      },
      ram: {
        time: 1797447930,
        total: 16769347584,
        used: 3060469760,
        percent: 18.3,
        headroom: 82,
        pressure: "Normal",
        swap: 0,
        swapTotal: 0,
        compressed: null,
        cached: 10904055808,
      },
      disk: {
        time: 1797444879,
        total: 211271204864,
        used: 45557022720,
        free: 157054238720,
        percent: 21.6,
        usedChange: null,
      },
      dbCount: 0,
      series: [{ time: 1797447930, cpu: 15.3, ramPercent: 18.3 }],
      activeRuns: [],
    },
  ],
  activeRuns: [],
  tickets: [{ id: "ticket-1", title: "Should be stripped" }],
  recentEvents: [{ id: "evt-1", message: "Should be stripped" }],
  warnings: [],
};

it.effect("FactoryService fetches overview, strips heavy fields, and keeps dashboardUrl", () =>
  Effect.gen(function* () {
    const requests: string[] = [];
    const fetcher: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      requests.push(request.url);
      return new Response(JSON.stringify(sampleFactoryOverview), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const result = yield* Effect.gen(function* () {
      return yield* (yield* Factory.FactoryService).overview;
    }).pipe(
      Effect.provide(Factory.layer.pipe(Layer.provide(FetchHttpClient.layer))),
      Effect.provideService(FetchHttpClient.Fetch, fetcher),
      Effect.provideService(HostProcess.Environment, {}),
    );

    expect(requests).toEqual(["http://127.0.0.1:4380/api/v1/overview?window=1h"]);
    expect(result.available).toBe(true);
    expect(result.dashboardUrl).toBe("http://factory.localhost:4380");
    expect(result.serverHostname.length).toBeGreaterThan(0);
    expect(result.overview?.machines).toHaveLength(1);
    expect(result.overview?.machines[0]?.name).toBe("Leaseweb");
    expect("series" in (result.overview?.machines[0] ?? {})).toBe(false);
    expect("tickets" in (result.overview ?? {})).toBe(false);
    expect("recentEvents" in (result.overview ?? {})).toBe(false);
  }),
);

it.effect("FactoryService returns available: false gracefully when Factory is unreachable", () =>
  Effect.gen(function* () {
    const fetcher: typeof globalThis.fetch = async () => {
      throw new TypeError("fetch failed: ECONNREFUSED");
    };

    const result = yield* Effect.gen(function* () {
      return yield* (yield* Factory.FactoryService).overview;
    }).pipe(
      Effect.provide(Factory.layer.pipe(Layer.provide(FetchHttpClient.layer))),
      Effect.provideService(FetchHttpClient.Fetch, fetcher),
      Effect.provideService(HostProcess.Environment, {}),
    );

    expect(result.available).toBe(false);
    expect(result.overview).toBeNull();
    expect(result.dashboardUrl).toBe("http://factory.localhost:4380");
  }),
);

it("Factory HTTP route enforces orchestration:read scope", async () => {
  const bootstrapToken = "factory-test-bootstrap-token-long-enough";
  const fetcher: typeof globalThis.fetch = async () =>
    new Response(JSON.stringify(sampleFactoryOverview), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  const serverConfigLayer = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        mode: "web" as const,
        devUrl: new URL("http://127.0.0.1:5173"),
        devAuthToken: Redacted.make(bootstrapToken),
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-factory-http-test-" })));

  const authLayer = Auth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(serverConfigLayer),
    Layer.provide(NodePlatformCrypto.layer),
    Layer.provide(NodeServices.layer),
  );

  const factoryLayer = Factory.layer.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetcher)),
    Layer.provide(Layer.succeed(HostProcess.Environment, {})),
  );

  const routes = HttpApiBuilder.layer(FactoryTestApi).pipe(
    Layer.provide(factoryHttpLayer),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
    Layer.provide(factoryLayer),
    Layer.provideMerge(authLayer),
    Layer.provide(NodeHttpPlatform.layer),
    Layer.provide(Etag.layerWeak),
    Layer.provide(NodeServices.layer),
  );

  const requestMetadata = {
    deviceType: "desktop" as const,
    os: "macOS",
    browser: "Chrome",
    ipAddress: "127.0.0.1",
  };

  let readerToken = "";
  let wrongScopeToken = "";
  const mintTokensLayer = Layer.effectDiscard(
    Effect.gen(function* () {
      const serverAuth = yield* Auth.EnvironmentAuth;
      const reader = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        bootstrapToken,
        ["orchestration:read"],
        requestMetadata,
      );
      const wrongScope = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        bootstrapToken,
        ["settings:write"],
        requestMetadata,
      );
      readerToken = reader.access_token;
      wrongScopeToken = wrongScope.access_token;
    }),
  ).pipe(Layer.provide(authLayer));

  const { handler, dispose } = HttpRouter.toWebHandler(Layer.merge(routes, mintTokensLayer), {
    disableLogger: true,
  });

  const call = (token?: string) =>
    handler(
      new Request("http://t3.test/api/factory/overview", {
        method: "GET",
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
    );

  try {
    expect((await call()).status).toBe(401);
    expect((await call(wrongScopeToken)).status).toBe(403);
    const ok = await call(readerToken);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      available: boolean;
      dashboardUrl: string;
      overview: { machines: { name: string }[] } | null;
    };
    expect(body.available).toBe(true);
    expect(body.dashboardUrl).toBe("http://factory.localhost:4380");
    expect(body.overview?.machines[0]?.name).toBe("Leaseweb");
  } finally {
    await dispose();
  }
});
