import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { Client, fetch as undiciFetch, ProxyAgent } from "undici";
import { expect, it, vi } from "vitest";
import { NetworkDiagnostics, withSpotifyAttempts } from "../src/core/network-diagnostics.js";

const endpoint = "https://api.spotify.com/v1/me";

it("reports socket reuse and response waiting on a local server", async () => {
  const entries: unknown[] = [];
  const network = new NetworkDiagnostics(entry => entries.push(entry), () => true).wrap(undiciFetch as unknown as typeof fetch);
  const server = createServer((_, res) => res.end("ok"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const dispatcher = new Client(origin);
  try {
    const options = { method: "GET", dispatcher };
    for (let i = 0; i < 2; i++) await (await network(origin + "/v1/me", options)).text();
    expect(entries).toMatchObject([
      { reusedSocket: false, route: "direct", waitHeadersMs: expect.any(Number) },
      { reusedSocket: true, stage: "waitHeaders" },
    ]);
  } finally {
    await dispatcher.destroy();
    server.close();
  }
});

it("skips first-attempt successes when detailed logging is disabled", async () => {
  const write = vi.fn();
  const diag = new NetworkDiagnostics(write, () => false);
  const network = diag.wrap(vi.fn<typeof fetch>().mockResolvedValue(Response.json({})));
  await network(endpoint);
  expect(write).not.toHaveBeenCalled();
});

it("groups retries by request and records only the transport error code", async () => {
  const entries: unknown[] = [];
  const diag = new NetworkDiagnostics(entry => entries.push(entry), () => false);
  const error = new TypeError("secret-message", {
    cause: Object.assign(new Error("secret-cause"), { code: "ECONNRESET" }),
  });
  const network = diag.wrap(vi.fn<typeof fetch>().mockRejectedValueOnce(error).mockResolvedValueOnce(Response.json({})));
  await withSpotifyAttempts(async () => {
    await expect(network(endpoint)).rejects.toBe(error);
    await network(endpoint);
  });
  expect(entries).toMatchObject([
    { attempt: 1, errorCode: "ECONNRESET", requestId: expect.anything() },
    { attempt: 2, requestId: (entries[0] as { requestId: unknown }).requestId },
  ]);
  expect(JSON.stringify(entries)).not.toContain("secret-");
});

it.each([
  { status: 407, stage: "tunnel" },
  { status: 200, stage: "tls" },
])("distinguishes $stage failures after CONNECT $status", async ({ status, stage }) => {
  const entries: unknown[] = [];
  const diag = new NetworkDiagnostics(entry => entries.push(entry), () => true);
  const network = diag.wrap(undiciFetch as unknown as typeof fetch);
  const proxy = createServer();
  const sockets = new Set<Socket>();
  proxy.on("connection", socket => sockets.add(socket));
  let target: string | undefined;
  proxy.on("connect", (req, socket) => {
    target = req.url;
    if (status === 407) {
      socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n");
    } else {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.resume();
    }
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const { port } = proxy.address() as AddressInfo;
  const dispatcher = new ProxyAgent("http://secret-user:secret-password@127.0.0.1:" + port);
  try {
    const init = {
      dispatcher,
      signal: AbortSignal.timeout(750),
      headers: { authorization: "Bearer secret-token" },
    };
    await expect(network(endpoint + "?code=secret-query", init)).rejects.toThrow();
    expect(target).toBe("api.spotify.com:443");
    expect(entries).toMatchObject([status === 407 ? { stage, httpStatus: 407 } : { stage }]);
    const logged = JSON.stringify(entries);
    expect(logged).not.toContain("secret-");
    expect(logged).not.toContain(Buffer.from("secret-user:secret-password").toString("base64"));
  } finally {
    for (const socket of sockets) socket.destroy();
    await dispatcher.destroy();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
});
