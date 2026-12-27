import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { Client, fetch as undiciFetch, ProxyAgent } from "undici";
import { expect, it, vi } from "vitest";
import { NetworkDiagnostics, withSpotifyAttempts } from "../src/core/network-diagnostics.js";
import { recordRateLimit } from "../src/spotify/errors.js";

const endpoint = "https://api.spotify.com/v1/me";

it.each([
  ['{"error":{"status":429,"reason":"QUOTA_EXCEEDED","message":"secret-text"}}', "quota"],
  ['{"error":{"status":429,"message":"secret-text"}}', "rate"],
  ['{"error":{"status":429,"reason":"secret-code"}}', "unknown"],
  ['{"error":{"status":429,"message":"secret-text"', "unknown"],
  ["secret-html", "unknown"],
  [" ".repeat(17000) + '{"error":{"status":429}}', "unknown"],
])("distinguishes a Spotify 429 without keeping its body (case %#)", async (body, kind) => {
  const entries: unknown[] = [];
  const network = new NetworkDiagnostics(entry => entries.push(entry)).wrap(async () =>
    new Response(body, { status: 429, headers: { "Retry-After": "12338" } }));
  const response = await network("https://api.spotify.com/v1/playlists/secret-id/items?token=secret-query");
  expect(response.bodyUsed).toBe(false);
  const { limit } = await recordRateLimit(response);
  expect(limit).toMatchObject({ operation: "GET /v1/playlists/:id/items", kind, retryAfterSeconds: 12338 });
  expect(entries).toMatchObject([{
    operation: "/v1/playlists/:id/items", limitKind: kind, httpStatus: 429, retryAfterSeconds: 12338,
    blockedUntil: new Date(limit.until).toISOString(),
  }]);
  expect(JSON.stringify({ entries, limit })).not.toContain("secret-");
});

it("keeps only known OAuth error codes and never stores the raw response or query", async () => {
  const entries: unknown[] = [];
  const diagnostics = new NetworkDiagnostics(entry => entries.push(entry));
  for (const error of ["invalid_grant", "secret-error"]) {
    const network = diagnostics.wrap(async () => Response.json({
      error, error_description: "secret-description",
    }, { status: 400 }));
    await network("https://accounts.spotify.com/api/token?code=secret-code", { method: "POST" });
  }
  expect(entries).toMatchObject([{ errorCode: "invalid_grant" }, { httpStatus: 400 }]);
  expect(JSON.stringify(entries)).not.toContain("secret-");
});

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
