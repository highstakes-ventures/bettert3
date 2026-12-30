import * as NodeDns from "node:dns";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import * as NetService from "./Net.ts";

vi.mock("node:os", { spy: true });

const closeServer = (server: NodeNet.Server) =>
  Effect.sync(() => {
    try {
      server.close();
    } catch {}
  });

const getPort = (server: NodeNet.Server): number => {
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};

const openServer = (host?: string): Effect.Effect<NodeNet.Server, NetService.NetError> =>
  Effect.callback<NodeNet.Server, NetService.NetError>((resume) => {
    const server = NodeNet.createServer();
    let settled = false;

    const settle = (effect: Effect.Effect<NodeNet.Server, NetService.NetError>) => {
      if (settled) return;
      settled = true;
      resume(effect);
    };

    server.once("error", (cause) => {
      settle(
        Effect.fail(new NetService.NetError({ message: "Failed to open test server", cause })),
      );
    });

    if (host) {
      server.listen(0, host, () => settle(Effect.succeed(server)));
    } else {
      server.listen(0, () => settle(Effect.succeed(server)));
    }

    return closeServer(server);
  });

const ownIpv4 = Object.values(NodeOS.networkInterfaces())
  .flatMap((entries) => entries ?? [])
  .find((entry) => entry.family === "IPv4" && !entry.internal)?.address;

it.layer(NetService.layer)("NetService", (it) => {
  describe("Net helpers", () => {
    it.effect.each(["0.0.0.0", "::", "[::]"])(
      "uses only local interfaces and one normalized bind for wildcard %s",
      (host) =>
        Effect.gen(function* () {
          const preferred = 3773;
          const interfaces = vi.mocked(NodeOS.networkInterfaces);
          const originalInterfaces = interfaces.getMockImplementation()!;
          interfaces.mockReturnValue({
            en0: [
              {
                address: "192.0.2.10",
                family: "IPv4",
                internal: false,
                netmask: "255.255.255.0",
                cidr: "192.0.2.10/24",
                mac: "00:00:00:00:00:00",
              },
              {
                address: "fe80::abcd",
                family: "IPv6",
                scopeid: 7,
                internal: false,
                netmask: "ffff:ffff:ffff:ffff::",
                cidr: "fe80::abcd/64",
                mac: "00:00:00:00:00:00",
              },
            ],
          });
          try {
            using dns = vi.spyOn(NodeDns.promises, "lookup").mockImplementation((async (
              _hostname: string,
              options: NodeDns.LookupOptions | number = {},
            ) => {
              const address = { address: "203.0.113.250", family: 4 };
              return typeof options === "object" && options.all ? [address] : address;
            }) as typeof NodeDns.promises.lookup);
            const connections: string[] = [];
            using _connect = vi
              .spyOn(NodeNet.Socket.prototype, "connect")
              .mockImplementation(function (this: NodeNet.Socket, ...args) {
                const raw = args[0];
                const options = Array.isArray(raw) ? raw[0] : raw;
                const target =
                  options && typeof options === "object" && "host" in options
                    ? String(options.host)
                    : "";
                const port =
                  options && typeof options === "object" && "port" in options
                    ? Number(options.port)
                    : 0;
                connections.push(target);
                process.nextTick(() =>
                  target === "203.0.113.250" && port === preferred
                    ? this.emit("connect")
                    : this.emit(
                        "error",
                        Object.assign(new Error("No listener"), { code: "ECONNREFUSED" }),
                      ),
                );
                return this;
              });
            const binds: string[] = [];
            const listen = NodeNet.Server.prototype.listen;
            using _listen = vi
              .spyOn(NodeNet.Server.prototype, "listen")
              .mockImplementation(function (this: NodeNet.Server, ...args) {
                const [options] = args;
                if (options?.port === preferred) {
                  binds.push(String(options.host));
                  process.nextTick(() =>
                    String(options.host).includes("[")
                      ? this.emit(
                          "error",
                          Object.assign(new Error("Invalid host"), { code: "EINVAL" }),
                        )
                      : this.emit("listening"),
                  );
                  return this;
                }
                return listen.apply(this, args);
              });
            const net = yield* NetService.NetService;
            assert.equal(yield* net.findAvailablePort(preferred, host), preferred);
            assert.notInclude(connections, "203.0.113.250");
            assert.include(connections, "fe80::abcd%7");
            assert.equal(dns.mock.calls.length, 0);
            assert.deepEqual(binds, [host === "[::]" ? "::" : host]);
          } finally {
            interfaces.mockImplementation(originalInterfaces);
          }
        }),
    );

    it.effect.each(["EAFNOSUPPORT", "EADDRNOTAVAIL"])(
      "keeps optional IPv6 probes available on %s while failing explicit bind hosts",
      (code) =>
        Effect.gen(function* () {
          const net = yield* NetService.NetService;
          const port = yield* net.reserveLoopbackPort();
          const listen = NodeNet.Server.prototype.listen;
          const spy = vi.spyOn(NodeNet.Server.prototype, "listen").mockImplementation(function (
            this: NodeNet.Server,
            ...args
          ) {
            const [options] = args;
            if (
              options?.host === "::1" ||
              options?.host === "::" ||
              options?.host === "192.0.2.123" ||
              options?.host === "2001:db8::1"
            ) {
              process.nextTick(() => this.emit("error", Object.assign(new Error(code), { code })));
              return this;
            }
            return listen.apply(this, args);
          });
          try {
            assert.equal(yield* net.isPortAvailableOnLoopback(port), true);
            assert.equal(yield* net.canListenOnHost(port, "::"), true);
            for (const host of ["192.0.2.123", "2001:db8::1"]) {
              assert.equal(yield* net.canListenOnHost(port, host), false);
              const error = yield* net.probeListenOnHost(port, host).pipe(Effect.flip);
              assert.deepStrictEqual(
                [error._tag, error.host, error.code],
                ["NetListenError", host, code],
              );
            }
          } finally {
            spy.mockRestore();
          }
        }),
    );

    it.effect("isPortAvailableOnLoopback reports false for an occupied port", () =>
      Effect.acquireUseRelease(
        openServer("127.0.0.1"),
        (server) =>
          Effect.gen(function* () {
            const net = yield* NetService.NetService;
            const port = getPort(server);

            const available = yield* net.isPortAvailableOnLoopback(port);
            assert.equal(available, false);
          }),
        closeServer,
      ),
    );

    it.effect("findAvailablePort falls back when a wildcard listener occupies IPv4", () =>
      Effect.acquireUseRelease(
        openServer("0.0.0.0"),
        (server) =>
          Effect.gen(function* () {
            const net = yield* NetService.NetService;
            const preferred = getPort(server);

            const resolved = yield* net.findAvailablePort(preferred);
            assert.ok(resolved > 0);
            assert.notEqual(resolved, preferred);
            assert.notEqual(yield* net.findAvailablePort(preferred, ownIpv4), preferred);
          }),
        closeServer,
      ),
    );

    it.each([
      ["[::1]", "::1"],
      [" [::] ", "::"],
      ["[fe80::1%eth0]", "fe80::1%eth0"],
      ["[not-an-ip]", "[not-an-ip]"],
      ["[127.0.0.1]", "[127.0.0.1]"],
      ["[fe80::1%]", "[fe80::1%]"],
      ["example.com.", "example.com."],
    ])("unwrapBracketedIpv6Host(%j) is %j", (input, expected) => {
      assert.equal(NetService.unwrapBracketedIpv6Host(input), expected);
    });

    it.effect("binds a bracketed IPv6 loopback literal instead of resolving it through DNS", () =>
      Effect.gen(function* () {
        const net = yield* NetService.NetService;
        const listen = vi.spyOn(NodeNet.Server.prototype, "listen");
        try {
          yield* net.probeListenOnHost(0, "[::1]");
          yield* Effect.ignore(net.reserveLoopbackPort("[::1]"));
          const hosts = listen.mock.calls.map(([options, host]) =>
            typeof options === "object" && options !== null && "host" in options
              ? options.host
              : host,
          );
          assert.deepStrictEqual(hosts, ["::1", "::1"]);
        } finally {
          listen.mockRestore();
        }
      }),
    );
  });
});
