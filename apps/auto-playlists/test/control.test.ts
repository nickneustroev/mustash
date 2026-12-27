import "reflect-metadata";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../src/control/settings.js";
import { Controller } from "../src/control/controller.js";
import { BackupStore } from "../src/control/backup-store.js";
import { checks } from "../src/control/availability.js";
import { panel } from "../src/control/server.js";
import { SyncSchedule } from "../src/runtime/sync-schedule.js";
import { SpotifyClient } from "../src/spotify/spotify-client.js";
import { playlistValue } from "../src/shared/playlist-ref.js";
import { createPlaylistRecentDefinitions } from "../src/features/playlist-recent/playlist-recent-definition.js";
import { createMergedPlaylistDefinitions } from "../src/features/merged-playlists/merged-playlists-definition.js";
import type { AuthManager } from "../src/spotify/auth-manager.js";

vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal(),
  exec: vi.fn(() => { throw Error("Unexpected browser launch"); }),
}));

const env = { SPOTIFY_CLIENT_ID: "fake-client", SPOTIFY_CLIENT_SECRET: "fake-credential", TRACK_MONITORING_ENABLED: "false" };
let dir: string;
let file: string;
let controller: Controller;
let server: Server;
let origin: string;

async function listen(target: Server) {
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  return "http://127.0.0.1:" + (target.address() as AddressInfo).port;
}

beforeEach(async () => {
  mkdirSync("temp", { recursive: true });
  dir = mkdtempSync("temp/panel-");
  file = join(dir, "mustash.json");
  controller = new Controller(new Settings(file, {}, 3030), vi.fn(() => { throw Error("No network"); }),
    { ...checks, database: async () => { throw Error("No database"); } });
  origin = await listen(server = panel(controller, undefined, join(dir, ".env")));
});
afterEach(async () => {
  server.close();
  server.closeAllConnections();
  await controller.shutdown();
  rmSync(dir, { recursive: true, force: true });
});

function post(action: string, body: unknown, from = origin) {
  return fetch(origin + "/api/" + action, {
    method: "POST", headers: { Origin: from, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

describe("Mustash panel", () => {
  it("runs just the requested group before its restored deadline and rejects duplicate starts", async () => {
    const probe = createServer();
    const callback = await listen(probe);
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const settings = new Settings(file, {
      ...env, SPOTIFY_REDIRECT_URI: callback + "/callback", SPOTIFY_MIN_REQUEST_GAP_MS: "0",
      SAVED_RECENT_WINDOWS: "1", SAVED_IN_YEAR_YEARS: "2025",
    }, 3030);
    const schedule = new SyncSchedule(join(dir, "sync-schedule.json"), "me", settings.config(),
      { info: vi.fn(), warn: vi.fn(), error: vi.fn() });
    const at = Date.now() - 60000;
    for (const mode of ["frequent", "rare"]) schedule.save(mode, { at, updated: 0, spotifyRequests: 2 });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const writes: string[] = [];
    const network = vi.fn<typeof fetch>(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/token") return Response.json({ access_token: "mock", refresh_token: "refresh", expires_in: 3600 });
      if (path === "/v1/me") return Response.json({ id: "me" });
      if (path === "/v1/me/playlists") return Response.json({ items: [{ id: "target", name: "RECENT 1 [AUTO]" }] });
      if (path === "/v1/me/tracks") return Response.json({ items: [{ track: { id: "sample" } }], total: 1 });
      if (init?.method === "PUT") {
        writes.push(path);
        await pending;
        return Response.json({});
      }
      throw new Error("Unexpected request " + path);
    });
    server.close();
    controller = new Controller(settings, network);
    origin = await listen(server = panel(controller));
    const sync = () => post("sync", { mode: "frequent" });
    expect((await sync()).status).toBe(400);
    await controller.command("start", {});
    await vi.waitFor(() => expect(controller.status.phase).toBe("authorizing"));
    const redirect = await fetch(callback, { redirect: "manual" });
    const state = new URL(redirect.headers.get("location")!).searchParams.get("state");
    await fetch(callback + "/callback?state=" + state + "&code=test");
    try {
      await vi.waitFor(() => expect(controller.status.cycles.rare?.lastSuccessAt).toBe(at));
      const { cycles } = controller.status;
      const rare = { ...cycles.rare };
      expect(cycles.frequent.lastSuccessAt).toBe(at);
      expect((await post("sync", { mode: "unknown" })).status).toBe(400);
      expect((await post("sync", { mode: "merged" })).status).toBe(400);
      const response = await sync();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(writes).toEqual(["/v1/playlists/target/items"]));
      expect(cycles.frequent.phase).toBe("running");
      expect((await sync()).status).toBe(400);
      release();
      await vi.waitFor(() => expect(cycles.frequent.phase).toBe("done"));
      expect(cycles.frequent.lastSuccessAt).toBeGreaterThan(at);
      expect(cycles.frequent.nextAt).toBe(cycles.frequent.lastSuccessAt! + settings.config().autoPlaylistsFrequentSyncIntervalMs);
      expect(cycles.rare).toEqual(rare);
    } finally { release(); }
  });

  it("counts only this backup's API calls including retries, preserves partial results and supports cancellation", async () => {
    const probe = createServer();
    const callback = await listen(probe);
    await new Promise<void>(resolve => probe.close(() => resolve()));
    let attempts = 0;
    let hang = false;
    const network = vi.fn<typeof fetch>(async (url, init) => {
      const { pathname } = new URL(String(url));
      if (pathname === "/api/token") return Response.json({ access_token: "mock", refresh_token: "refresh", expires_in: 3600 });
      if (pathname === "/v1/me") return Response.json({ id: "me" });
      if (pathname === "/v1/me/playlists") return Response.json({
        items: [{ id: "a", name: "Mix", items: { total: 1 } }, { id: "b", name: "Other" }], next: null,
      });
      if (pathname === "/v1/playlists/b") return new Response("denied", { status: 403 });
      if (pathname === "/v1/me/tracks" && new URL(String(url)).searchParams.get("limit") === "1") {
        return Response.json({ total: 1234, items: [] });
      }
      if (pathname === "/v1/playlists/a") return Response.json({ name: "Mix", description: "Test" });
      if (pathname === "/v1/me/tracks" && hang) return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
      });
      if (pathname === "/v1/me/tracks" && !attempts++) return new Response(null, { status: 401 });
      return Response.json({ items: [{ track: { id: "x", name: "Song" } }], total: 1, next: null });
    });
    const settings = new Settings(file, {
      ...env, SPOTIFY_REDIRECT_URI: callback + "/callback", SPOTIFY_MIN_REQUEST_GAP_MS: "0",
      SPOTIFY_PROXY_URL: "http://127.0.0.1:8888", SPOTIFY_PROXY_REQUIRED: "true",
    }, 3030);
    server.close();
    controller = new Controller(settings, network, checks, new BackupStore(join(dir, "backups")));
    origin = await listen(server = panel(controller));
    const request = post("playlists", { refresh: true, includeLiked: true });
    await vi.waitFor(() => expect(controller.status.phase).toBe("authorizing"));
    const redirect = await fetch(callback, { redirect: "manual" });
    const state = new URL(redirect.headers.get("location")!).searchParams.get("state");
    await fetch(callback + "/callback?state=" + state + "&code=test");
    const sources = (await (await request).json()).items;
    expect(sources[0]).toMatchObject({ id: "liked", name: "Избранное", total: 1234 });
    expect(sources[1].total).toBe(1);
    expect(await controller.playlists(false)).toEqual(sources.slice(1));
    expect((await post("backups/start", { ids: ["unknown"] })).status).toBe(400);
    expect((await post("backups/start", { ids: ["liked"] }, "https://example.com")).status).toBe(403);
    expect((await post("backups/start", { ids: ["b", "liked", "a"] })).status).toBe(200);
    await vi.waitFor(() => expect(controller.backupProgress).toBeNull());
    expect(controller.status.phase).toBe("stopped");
    const history = async () => (await (await fetch(origin + "/api/backups")).json()).history;
    const [entry] = await history();
    // Profile validation, forbidden playlist, two attempts for liked, metadata and tracks for Mix.
    expect(entry).toMatchObject({ status: "partial", spotifyRequests: 6, playlistCount: 3, trackCount: 2, noteCount: 2 });
    const path = origin + "/api/backups/" + entry.id;
    const backup = await (await fetch(path)).json();
    expect(backup.playlists.map((p: { id: string }) => p.id)).toEqual(["b", "liked", "a"]);
    expect(backup.playlists[0].error).toBeTruthy();
    expect(backup.spotifyRequests).toBe(6);
    const download = await fetch(path + "/download");
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(await download.text()).toBe(JSON.stringify(backup, null, 2) + "\n");
    expect(await (await fetch(path + "/notes")).json()).toHaveLength(2);
    expect((await post("backups/delete", { id: entry.id })).ok).toBe(true);
    expect(await history()).toEqual([]);
    await controller.command("start", {});
    await vi.waitFor(() => expect(controller.status.phase).toBe("running"));
    // The catalog uses the same queue but belongs to a different operation.
    controller.startBackup(["liked"]);
    await controller.playlists(true);
    await vi.waitFor(() => expect(controller.backupProgress).toBeNull());
    expect((await history())[0]).toMatchObject({ status: "complete", spotifyRequests: 1, trackCount: 1, noteCount: 1 });
    hang = true;
    await post("backups/start", { ids: ["liked"] });
    await vi.waitFor(() => expect(controller.backupProgress?.spotifyRequests).toBe(1));
    expect((await post("backups/start", { ids: ["liked"] })).status).toBe(400);
    await post("backups/cancel", {});
    await vi.waitFor(() => expect(controller.backupProgress).toBeNull());
    expect((await history())[0]).toMatchObject({ status: "cancelled", spotifyRequests: 1 });
    expect(controller.status.phase).toBe("running");
    expect(network.mock.calls.every(([, options]) => options?.dispatcher)).toBe(true);
  });

  it("probes only the proxy tunnel and database during a saved limit without delaying setup or contacting Spotify", async () => {
    const proxy = createServer();
    const address = await listen(proxy);
    let target: string | undefined;
    let auth: string | undefined;
    proxy.on("connect", (req, socket) => {
      target = req.url;
      auth = req.headers["proxy-authorization"];
      socket.end("HTTP/1.1 200 Connection Established\r\n\r\n");
    });
    const settings = new Settings(file, {
      SPOTIFY_PROXY_URL: address.replace("http://", "http://person:hello%23world@"),
      SPOTIFY_PROXY_REQUIRED: "true", DATABASE_URL: "postgresql://test:secret@localhost/example",
    }, 3030);
    settings.block(Date.now() + 60000);
    const network = vi.fn<typeof fetch>();
    let finish!: () => void;
    const database = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    controller = new Controller(settings, network, { ...checks, database });
    try {
      await controller.boot(true, false);
      expect(controller.status.phase).toBe("stopped");
      expect(controller.status.connections).toMatchObject({ database: "checking", proxy: "checking" });
      await vi.waitFor(() => expect(controller.status.connections.proxy).toBe("available"));
      expect(target).toBe("api.spotify.com:443");
      expect(auth).toBe("Basic " + Buffer.from("person:hello#world").toString("base64"));
      expect(database).toHaveBeenCalledOnce();
      finish();
      await vi.waitFor(() => expect(controller.status.connections.database).toBe("available"));
      expect(controller.status.blockedUntil).toBe(settings.blockedUntil);
      expect(controller.status.database).toBe(false);
      expect(JSON.stringify(controller.status)).not.toMatch(/secret|person|hello/);
      expect(network).not.toHaveBeenCalled();
    } finally { proxy.close(); }
  });

  it("recovers a failed proxy badge without a Spotify request or an active worker", async () => {
    const settings = new Settings(file, {
      SPOTIFY_PROXY_URL: "http://127.0.0.1:8888", SPOTIFY_PROXY_REQUIRED: "true",
    }, 3030);
    const network = vi.fn<typeof fetch>();
    const proxy = vi.fn(async () => {}).mockRejectedValueOnce(Error("offline"));
    controller = new Controller(settings, network, { ...checks, proxy });
    vi.useFakeTimers();
    try {
      await controller.boot(true, false);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(controller.status.connections.proxy).toBe("unavailable");
      await vi.advanceTimersByTimeAsync(1);
      expect(controller.status.connections.proxy).toBe("available");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(proxy).toHaveBeenCalledTimes(2);
      expect(network).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each([true, false])("respects the required proxy flag during a failed startup probe (%s)", async required => {
    const settings = new Settings(file, {
      SPOTIFY_PROXY_URL: "http://127.0.0.1:8888", SPOTIFY_PROXY_REQUIRED: String(required),
      DATABASE_URL: "postgresql://app:password@localhost/db",
    }, 3030);
    const network = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 }));
    const failure = vi.fn(async () => { throw Error("secret"); });
    controller = new Controller(settings, network, { ...checks, proxy: failure, database: failure });
    await controller.boot(true, false);
    await vi.waitFor(() => expect(controller.status.connections).toEqual({
      proxyRequired: required, proxy: "unavailable", database: "unavailable", spotify: required ? "unknown" : "reachable",
    }));
    expect(network).toHaveBeenCalledTimes(required ? 0 : 1);
    expect(network.mock.calls[0]?.[1]?.dispatcher).toBeUndefined();
    expect(JSON.stringify([controller.status, controller.journal])).not.toMatch(/secret|password/);
    expect(controller.status.phase).toBe("stopped");
  });

  it("uses the direct route after an optional request fails without invalidating a successful CONNECT", async () => {
    const settings = new Settings(file, { SPOTIFY_PROXY_URL: "http://127.0.0.1:8888" }, 3030);
    const network = vi.fn<typeof fetch>().mockRejectedValueOnce(Error("Tunnel closed"))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    controller = new Controller(settings, network, { ...checks, proxy: async () => {} });
    await controller.boot(true, false);
    await vi.waitFor(() => expect(controller.status.connections).toMatchObject({ proxy: "available", spotify: "reachable" }));
    expect(network.mock.calls[0]?.[1]?.dispatcher).toBeTruthy();
    expect(network.mock.calls[1]?.[1]?.dispatcher).toBeUndefined();
    await controller.command("save", { revision: 0, values: { SPOTIFY_PROXY_URL: "http://127.0.0.1:8999" } });
    await vi.waitFor(() => expect(controller.status.connections).toMatchObject({ proxy: "available", spotify: "unavailable" }));
    expect(network).toHaveBeenCalledTimes(3);
  });

  it("keeps a verified mandatory tunnel separate from an API timeout", async () => {
    const settings = new Settings(file, {
      SPOTIFY_PROXY_URL: "http://127.0.0.1:8888", SPOTIFY_PROXY_REQUIRED: "true",
    }, 3030);
    const network = vi.fn<typeof fetch>().mockRejectedValue(new DOMException("timeout", "TimeoutError"));
    controller = new Controller(settings, network, { ...checks, proxy: async () => {} });
    await controller.boot(true, false);
    await vi.waitFor(() => expect(controller.status.connections).toMatchObject({ proxy: "available", spotify: "no-response" }));
    expect(network).toHaveBeenCalledOnce();
    expect(network.mock.calls[0]?.[1]?.dispatcher).toBeTruthy();
  });

  it("reports a 429 from the startup API check without marking the working proxy as failed", async () => {
    const settings = new Settings(file, {
      SPOTIFY_PROXY_URL: "http://127.0.0.1:8888", SPOTIFY_PROXY_REQUIRED: "true",
    }, 3030);
    const network = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 429, headers: { "Retry-After": "100" } }));
    controller = new Controller(settings, network, { ...checks, proxy: async () => {} });
    await controller.boot(true, false);
    await vi.waitFor(() => expect(settings.blockedUntil).toBeGreaterThan(Date.now()));
    expect(controller.status.connections).toMatchObject({ proxy: "available", database: "absent" });
    expect(network).toHaveBeenCalledOnce();
    expect(network.mock.calls[0]?.[1]?.dispatcher).toBeTruthy();
    expect(network.mock.calls[0]?.[1]?.headers).toBeUndefined();
    expect(new Settings(file, {}, 3030).blockedUntil).toBe(controller.status.blockedUntil);
    expect(controller.spotifyStats()).toMatchObject({
      hour: 1, day: 1, operations: [{ operation: "GET availability", hour: 1, day: 1 }],
      lastLimit: { kind: "unknown", retryAfterSeconds: 100, until: settings.blockedUntil },
    });
  });

  it("keeps quota details and request counts after restart with detailed logging off", async () => {
    const network = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      error: { status: 429, message: "do-not-store", reason: "QUOTA_EXCEEDED" },
    }, { status: 429, headers: { "Retry-After": "12338" } }));
    controller = new Controller(new Settings(file, {}, 3030), network);
    await controller.boot(true, false);
    await vi.waitFor(() => expect(controller.status.limitKind).toBe("quota"));
    await controller.shutdown();
    const snapshot = controller.spotifyStats();
    expect(snapshot).toMatchObject({
      day: 1, hour: 1, storageError: false,
      lastLimit: { operation: "GET availability", kind: "quota", retryAfterSeconds: 12338, until: controller.status.blockedUntil },
    });
    const logFile = join(dir, "network.jsonl");
    await vi.waitFor(() => expect(JSON.parse(readFileSync(logFile, "utf8"))).toMatchObject({
      httpStatus: 429, reason: "QUOTA_EXCEEDED", limitKind: "quota", retryAfterSeconds: 12338,
      blockedUntil: new Date(controller.status.blockedUntil).toISOString(),
      usage: { day: 1, hour: 1, operations: [{ operation: "GET availability", day: 1, hour: 1 }] },
    }));
    for (const path of [file, logFile, join(dir, "spotify-requests.log")]) expect(readFileSync(path, "utf8")).not.toContain("do-not-store");
    controller = new Controller(new Settings(file, {}, 3030), network);
    await controller.boot(true, false);
    expect(controller.status.limitKind).toBe("quota");
    expect(controller.spotifyStats()).toEqual(snapshot);
    expect(network).toHaveBeenCalledOnce();
  });

  it("checks only changed connections and discards stale results after removing their addresses", async () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const database = vi.fn(() => wait);
    const proxy = vi.fn(() => wait);
    const network = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 503 }));
    controller = new Controller(new Settings(file, {}, 3030), network, { ...checks, database, proxy });
    await controller.boot(true, false);
    await vi.waitFor(() => expect(controller.status.connections.spotify).toBe("unavailable"));
    expect(database).not.toHaveBeenCalled();
    expect(proxy).not.toHaveBeenCalled();
    const save = (values: Record<string, string>) => controller.command("save", { revision: controller.settings.view().revision, values });
    await save({ DATABASE_URL: "postgresql://app:mock@localhost/db", SPOTIFY_PROXY_URL: "http://127.0.0.1:8888" });
    await save({ POLL_INTERVAL_MS: "6000" });
    expect(database).toHaveBeenCalledOnce();
    expect(proxy).toHaveBeenCalledOnce();
    await save({ DATABASE_URL: "", SPOTIFY_PROXY_URL: "" });
    release();
    await vi.waitFor(() => expect(controller.status.connections.spotify).toBe("unavailable"));
    expect(controller.status.connections).toMatchObject({ proxy: "absent", database: "absent" });
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("loads the paginated Spotify library on demand through OAuth and the mandatory proxy without starting jobs", async () => {
    const probe = createServer();
    const callback = await listen(probe);
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const network = vi.fn<typeof fetch>().mockImplementation(async url => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname === "/api/token") return Response.json({ access_token: "mock", refresh_token: "refresh", expires_in: 3600 });
      if (pathname === "/v1/me") return Response.json({ id: "mock-user" });
      if (pathname !== "/v1/me/playlists") throw Error("Unexpected request");
      if (searchParams.has("offset")) return Response.json({ items: [null, { id: "b", name: "Mix", owner: { id: "Bob" } }], next: null });
      return Response.json({
        items: [{ id: "a", name: "Mix", owner: { display_name: "Alice" }, extra: "private" }],
        next: "https://api.spotify.com/v1/me/playlists?offset=50",
      });
    });
    const settings = new Settings(file, {
      ...env, TRACK_MONITORING_ENABLED: "true", SAVED_RECENT_WINDOWS: "10", SPOTIFY_REDIRECT_URI: callback + "/callback",
      SPOTIFY_PROXY_URL: "http://127.0.0.1:8888", SPOTIFY_PROXY_REQUIRED: "true", SPOTIFY_MIN_REQUEST_GAP_MS: "0",
    }, 3030);
    server.close();
    controller = new Controller(settings, network);
    origin = await listen(server = panel(controller));
    expect(await (await post("playlists", {})).json()).toEqual({ items: null });
    expect((await post("playlists", { refresh: true }, "https://example.com")).status).toBe(403);
    expect(network).not.toHaveBeenCalled();
    const request = post("playlists", { refresh: true });
    await vi.waitFor(() => expect(controller.status.phase).toBe("authorizing"));
    const concurrent = controller.playlists(true);
    expect((await post("save", { revision: 0, values: {} })).status).toBe(400);
    const redirect = await fetch(callback, { redirect: "manual" });
    const state = new URL(redirect.headers.get("location")!).searchParams.get("state");
    await fetch(callback + "/callback?state=" + state + "&code=test");
    const items = [{ id: "a", name: "Mix", owner: "Alice" }, { id: "b", name: "Mix", owner: "Bob" }];
    expect(await (await request).json()).toEqual({ items });
    expect(await concurrent).toEqual(items);
    expect(await controller.playlists(false)).toEqual(items);
    expect(controller.status.phase).toBe("stopped");
    expect(settings.enabled).toBeUndefined();
    expect(network).toHaveBeenCalledTimes(4);
    const stats = await (await fetch(origin + "/api/spotify/stats")).json();
    expect(stats).toMatchObject({ hour: 4, day: 4, operations: expect.arrayContaining([
      { operation: "POST /api/token", hour: 1, day: 1 },
      { operation: "GET /v1/me", hour: 1, day: 1 },
      { operation: "GET /v1/me/playlists", hour: 2, day: 2 },
    ]) });
    expect(network.mock.calls.every(([, options]) => options?.dispatcher)).toBe(true);
    network.mockImplementation(async url => String(url).includes("/api/token")
      ? Response.json({ access_token: "mock", refresh_token: "refresh", expires_in: 3600 })
      : Response.json({ error: { status: 429 } }, { status: 429, headers: { "Retry-After": "1800" } }));
    const limited = await post("playlists", { refresh: true });
    expect(limited.status).toBe(400);
    expect((await limited.json()).error).toBe("Не удалось загрузить плейлисты");
    expect(settings.blockedUntil).toBeGreaterThan(Date.now());
    expect(controller.status.phase).toBe("stopped");
    expect(controller.status.error).toBeUndefined();
    expect(controller.status.blockedUntil).toBe(settings.blockedUntil);
    expect(controller.status.limitKind).toBe("rate");
    expect(controller.spotifyStats()).toMatchObject({
      hour: 6, day: 6, lastLimit: { operation: "GET /v1/me", kind: "rate", retryAfterSeconds: 1800 },
    });
    expect(JSON.stringify(controller.journal)).not.toContain("Spotify rate limit reached");
    expect(await controller.playlists(false)).toEqual(items);
    expect((await post("playlists", { refresh: true })).status).toBe(400);
    expect(network).toHaveBeenCalledTimes(6);
    settings.block(0);
    network.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "120" } }));
    expect((await post("playlists", { refresh: true })).status).toBe(400);
    expect(controller.status.phase).toBe("stopped");
    expect(controller.status.error).toBeUndefined();
    expect(controller.status.blockedUntil).toBeGreaterThan(Date.now() + 110000);
    expect(network).toHaveBeenCalledTimes(7);
  });

  it("cancels a one-off login without changing the saved startup mode", async () => {
    const probe = createServer();
    const callback = await listen(probe);
    await new Promise<void>(resolve => probe.close(() => resolve()));
    await controller.command("save", { revision: 0, values: { ...env, SPOTIFY_REDIRECT_URI: callback + "/callback" } });
    controller.settings.setEnabled(true);
    const pending = post("playlists", { refresh: true });
    await vi.waitFor(() => expect(controller.status.phase).toBe("authorizing"));
    await controller.command("stop", {});
    expect((await pending).status).toBe(400);
    expect(controller.status.phase).toBe("stopped");
    expect(controller.settings.enabled).toBe(true);
  });

  it("uses selected IDs for merges, exclusions and recent tracks while retaining exact ENV name lookup", async () => {
    const name = "Rock:+;= Музыка";
    const source = playlistValue({ id: "second", name });
    const exclude = playlistValue({ id: "skip", name: "Skip" });
    const settings = new Settings(file, env, 3030);
    settings.save({ revision: 0, values: {
      AUTO_PLAYLISTS_MERGED_PLAYLISTS: "Mix=Legacy+" + source,
      AUTO_PLAYLISTS_RECENT_FROM_PLAYLISTS: source + ":5", EXCLUDE_PLAYLIST_TITLE: exclude,
    } });
    const cfg = new Settings(file, env, 3030).config();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const options = { logger, playlistPrefix: "", playlistSuffix: "[AUTO]" };
    const lookup = vi.fn(async () => ({ id: "first", name: "Legacy" }));
    const items = vi.fn(async (id: string) => (id === "second" ? ["remove", "keep"] : ["remove"]).map(track => ({
      trackUri: "spotify:track:" + track, addedAt: null,
    })));
    const client = { findPlaylistByName: lookup, getPlaylistItems: items } as unknown as SpotifyClient;
    const [recent] = createPlaylistRecentDefinitions({ ...options, configs: cfg.autoPlaylistsRecentFromPlaylists,
      coverColor: "000000", excludePlaylistName: cfg.excludePlaylistTitle });
    expect(recent.playlistName).toBe(name + " 5 [AUTO]");
    expect(await recent.resolveTrackUrisAsync!(client)).toEqual(["spotify:track:keep"]);
    expect(lookup).not.toHaveBeenCalled();
    const [merge] = createMergedPlaylistDefinitions({ ...options, merges: cfg.autoPlaylistsMergedPlaylists });
    expect(merge.playlistDescription).toContain(name);
    expect(await merge.resolveTrackUrisAsync!(client)).toContain("spotify:track:keep");
    expect(lookup).toHaveBeenCalledExactlyOnceWith("Legacy");
  });

  it("shows effective credentials only on connection and preserves them on unrelated edits", async () => {
    const url = origin + "/api/connection";
    const headers = { Origin: origin, "Content-Type": "application/json", "X-Mustash-View": "connection" };
    const open = () => fetch(url, { method: "POST", headers });
    expect((await fetch(url)).status).toBe(404);
    expect((await post("connection", {})).status).toBe(403);
    const variables = {
      SPOTIFY_CLIENT_SECRET: "original",
      SPOTIFY_PROXY_URL: "http://proxy:mock@127.0.0.1:8080",
      DATABASE_URL: "postgresql://app:mock@localhost/db",
    };
    const settings = new Settings(join(dir, "overrides.json"), variables, 3030);
    expect(settings.connection().values).toEqual(variables);
    settings.save({ revision: 0, values: { SPOTIFY_CLIENT_SECRET: "override", DATABASE_URL: "" } });
    expect(settings.connection().values).toEqual({ ...variables, SPOTIFY_CLIENT_SECRET: "override", DATABASE_URL: "" });
    settings.save({ revision: 1, values: { SPOTIFY_CLIENT_SECRET: null, DATABASE_URL: null } });
    expect(settings.connection().values).toEqual(variables);
    await post("save", { revision: 0, values: variables });
    await post("save", { revision: 1, values: { POLL_INTERVAL_MS: "6000" } });
    const response = await open();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ revision: 2, values: variables });
    expect(JSON.stringify(controller.journal)).not.toContain("proxy:mock");
  });

  it("only exposes the original file and launch variables to the dedicated local ENV view", async () => {
    const path = join(dir, ".env");
    const content = "# local\r\nSPOTIFY_CLIENT_SECRET=file-only\r\nDATABASE_URL=postgresql://test:mock@localhost/db\r\n";
    writeFileSync(path, content);
    await controller.command("save", { revision: 0, values: { SPOTIFY_CLIENT_SECRET: "panel-only" } });
    const headers = { Origin: origin, "Content-Type": "application/json", "X-Mustash-View": "env" };
    const url = origin + "/api/env";
    expect((await fetch(url)).status).toBe(404);
    expect((await post("env", {})).status).toBe(403);
    expect((await fetch(url, { method: "POST", headers: { ...headers, Origin: "https://example.com" } })).status).toBe(403);
    const response = await fetch(url, { method: "POST", headers, body: "{}" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ file: content, variables: {} });
    expect((await post("env/save", { text: "APP_LOCALE=RU" })).status).toBe(404);
    expect(readFileSync(path, "utf8")).toBe(content);
    const ordinary = await fetch(origin + "/api/settings").then(r => r.text());
    expect(ordinary + JSON.stringify(controller.journal)).not.toMatch(/file-only|panel-only|postgresql:\/\//);
  });

  it("shows only Mustash launch variables without creating a missing file", async () => {
    const initial = { ...env, APP_LOCALE: "EN", MUSTASH_SETUP: "true" };
    const settings = new Settings(file, { ...initial, UNRELATED_SECRET: "unrelated" }, 3030);
    settings.save({ revision: 0, values: { APP_LOCALE: "RU" } });
    expect(settings.launchEnvironment()).toEqual(initial);
    expect(settings.view().values.APP_LOCALE).toBe("RU");
    const response = await fetch(origin + "/api/env", {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "X-Mustash-View": "env" },
    });
    expect(await response.json()).toEqual({ file: null, variables: {} });
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  it("serves setup and SSE without credentials, rejects cross-site commands and invalid settings", async () => {
    await controller.boot(false, false);
    expect(controller.status.phase).toBe("stopped");
    const result = await fetch(origin + "/api/settings").then(r => r.json());
    expect(result.errors.SPOTIFY_CLIENT_ID).toBeTruthy();
    expect(result.values.SPOTIFY_REDIRECT_URI).toBe("http://127.0.0.1:3000/callback");
    const invalid = new Settings(file, { SPOTIFY_REDIRECT_URI: "https://user:private@example.com/callback" }, 3030);
    expect(invalid.view().errors.SPOTIFY_REDIRECT_URI).toBeTruthy();
    expect(JSON.stringify(invalid.view())).not.toContain("private");
    expect((await post("start", {})).status).toBe(400);
    expect((await post("save", {}, "https://example.com")).status).toBe(403);
    expect((await post("save", { revision: 0, values: { SAVED_RECENT_WINDOWS: "1001" } })).status).toBe(400);
    expect((await post("save", { revision: 0, values: { PORT: "3030" } })).status).toBe(400);
    expect((await post("save", { revision: 0, values: { NODE_OPTIONS: "x" } })).status).toBe(400);
    const stream = await fetch(origin + "/api/events");
    const reader = stream.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: snapshot");
    const response = await post("save", { revision: 0, values: { ...env, DATABASE_URL: "postgresql://test:nopass@localhost/db" } });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("nopass");
    expect(text).not.toContain(env.SPOTIFY_CLIENT_SECRET);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: revision");
    await reader.cancel();
    expect(controller.status.phase).toBe("stopped");
  });

  it("retains explicit empty/false overrides, supports reverting a single key and rejects stale edits", () => {
    const base = { ...env, SAVED_RECENT_WINDOWS: "50", TRACK_MONITORING_ENABLED: "true" };
    const settings = new Settings(file, base, 3030);
    settings.save({ revision: 0, values: { SAVED_RECENT_WINDOWS: "", TRACK_MONITORING_ENABLED: "false" } });
    const copy = new Settings(file, { ...base, APP_LOCALE: "RU", SAVED_RECENT_WINDOWS: "200" }, 3030);
    expect(copy.config()).toMatchObject({ savedRecentWindows: [], trackMonitoringEnabled: false, appLocale: "RU" });
    expect(() => copy.save({ revision: 0, values: {} })).toThrow();
    copy.save({ revision: 1, values: { SAVED_RECENT_WINDOWS: null } });
    expect(copy.config()).toMatchObject({ savedRecentWindows: [200], trackMonitoringEnabled: false });
    expect(() => copy.save({ revision: 2, values: { SPOTIFY_PROXY_REQUIRED: "true" } })).toThrow();
    expect(copy.view().revision).toBe(2);
  });

  it("never tries direct access when a mandatory proxy fails", async () => {
    const network = vi.fn<typeof fetch>().mockResolvedValue(new Response("no access", { status: 403 }));
    const client = new SpotifyClient({ getAccessToken: async () => "mock" } as AuthManager, {
      spotifyProxyRequired: true, spotifyProxyUrl: "http://127.0.0.1:8888", minRequestGapMs: 0, requestTimeoutMs: 1000,
    }, console, network);
    await expect(client.initializeTransport()).rejects.toThrow("прокси");
    expect(network).toHaveBeenCalledOnce();
    expect(network.mock.calls[0]?.[1]?.dispatcher).toBeTruthy();
    await client.close();
  });

  it("applies changes without starting a second writer or letting the old queue drain into Spotify", async () => {
    const probe = createServer();
    const callback = await listen(probe);
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const settings = new Settings(file, {
      ...env, SPOTIFY_REDIRECT_URI: callback + "/callback", SAVED_RECENT_WINDOWS: "1",
      SAVED_IN_YEAR_YEARS: "2025", SPOTIFY_MIN_REQUEST_GAP_MS: "0",
    }, 3030);
    let writing = false;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const network = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/api/token") return Response.json({ access_token: "mock", refresh_token: "refresh", expires_in: 3600 });
      if (path === "/v1/me") return Response.json({ id: "mock-user" });
      if (path === "/v1/me/playlists") return Response.json({ items: [{ id: "target", name: "RECENT 1 [AUTO]" }] });
      if (path === "/v1/me/tracks") return Response.json({ items: [{ track: { id: "sample" } }], total: 1 });
      if (path === "/v1/playlists/target/items" && init?.method === "PUT") {
        writing = true;
        await pending;
        writing = false;
        return Response.json({});
      }
      throw new Error("Unexpected request " + path);
    });
    controller = new Controller(settings, network);
    await controller.command("start", {});
    await vi.waitFor(() => expect(controller.status.phase).toBe("authorizing"));
    const redirect = await fetch(callback, { redirect: "manual" });
    const state = new URL(redirect.headers.get("location")!).searchParams.get("state");
    await fetch(callback + "/callback?state=" + state + "&code=test");
    try {
      await vi.waitFor(() => expect(writing).toBe(true));
      expect(controller.status.cycles.rare.phase).toBe("queued");
      const save = controller.command("save", { revision: 0, values: { SAVED_RECENT_WINDOWS: "", SAVED_IN_YEAR_YEARS: "" } });
      expect(controller.status.phase).toBe("stopping");
      expect(network).toHaveBeenCalledTimes(5);
      release();
      await save;
      await vi.waitFor(() => expect(controller.status.phase).toBe("running"));
      expect(writing).toBe(false);
      expect(network).toHaveBeenCalledTimes(7);
      expect(controller.status.cycles).toEqual({});
      const currentStatus = controller.status;
      await controller.command("save", { revision: 1, values: { NETWORK_DIAGNOSTICS: "true" } });
      expect(controller.settings.detailedDiagnostics).toBe(true);
      expect(controller.status).toBe(currentStatus);
      expect(network).toHaveBeenCalledTimes(7);
    } finally { release(); }
    await controller.command("stop", {});
    // CLI uses the same saved rules and refreshes the existing token without opening a browser.
    const cli = new Controller(new Settings(file, {
      ...env, SPOTIFY_REDIRECT_URI: callback + "/callback", SAVED_RECENT_WINDOWS: "1",
    }, 0), network);
    try {
      await cli.boot(false, true);
      expect(cli.status.phase).toBe("running");
      expect(cli.status.cycles).toEqual({});
      expect(network).toHaveBeenCalledTimes(9);
      expect(await cli.playlists(false)).toEqual([{ id: "target", name: "RECENT 1 [AUTO]", owner: "" }]);
      expect(await cli.playlists(false)).toHaveLength(1);
      expect(network).toHaveBeenCalledTimes(10);
      expect(cli.status.phase).toBe("running");
    } finally { await cli.shutdown(); }
  });

  it("uses mock OAuth, drains the worker and keeps a 429 across restarts without making extra requests", async () => {
    const probe = createServer();
    const callback = await listen(probe);
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const network = vi.fn<typeof fetch>().mockImplementation(async url => {
      if (String(url).includes("/api/token")) {
        return Response.json({ access_token: "mock-token", refresh_token: "refresh", expires_in: 3600 });
      }
      return Response.json({}, { status: 429, headers: { "Retry-After": "1800" } });
    });
    const settings = new Settings(file, {}, 3030);
    settings.save({ revision: 0, values: { ...env, SPOTIFY_REDIRECT_URI: callback + "/callback",
      SPOTIFY_PROXY_URL: "http://user:hidden@127.0.0.1:8888", SPOTIFY_PROXY_REQUIRED: "true" } });
    controller = new Controller(settings, network);
    await controller.command("start", {});
    await controller.command("start", {});
    await vi.waitFor(() => expect(controller.status.phase).toBe("authorizing"), { timeout: 5000 });
    const redirect = await fetch(callback, { redirect: "manual" });
    const state = new URL(redirect.headers.get("location")!).searchParams.get("state");
    expect((await fetch(callback + "/callback?state=bad&code=x")).status).toBe(400);
    expect(network).not.toHaveBeenCalled();
    await fetch(callback + "/callback?state=" + state + "&code=test");
    await vi.waitFor(() => expect(controller.status.blockedUntil).toBeGreaterThan(Date.now()));
    expect(network).toHaveBeenCalledTimes(2);
    expect(network.mock.calls.every(([, options]) => options?.dispatcher)).toBe(true);
    expect(JSON.stringify(controller.journal)).not.toMatch(/hidden|mock-token|fake-credential/);
    await controller.stop();
    const copy = new Settings(file, {}, 3030);
    expect(copy.enabled).toBe(true);
    controller = new Controller(copy, network, { ...checks, proxy: async () => {} });
    await controller.boot(false, false);
    expect(controller.status.phase).toBe("starting");
    expect(controller.status.blockedUntil).toBeGreaterThan(Date.now());
    await controller.command("stop", {});
    expect(network).toHaveBeenCalledTimes(2);
    expect(new Settings(file, {}, 3030).enabled).toBe(false);
  }, 15000);
});
