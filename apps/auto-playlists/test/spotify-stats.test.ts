import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SpotifyStats } from "../src/core/spotify-stats.js";
import { NetworkDiagnostics, withSpotifyAttempts } from "../src/core/network-diagnostics.js";

const start = Date.UTC(2026, 11, 31, 23, 55);
const hour = 3_600_000;
let directory: string;
let file: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  mkdirSync("temp", { recursive: true });
  directory = mkdtempSync(join("temp", "spotify-stats-"));
  file = join(directory, "spotify-requests.log");
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

it("counts retries, playback, OAuth and checks once per fetch without counting CONNECT or database probes", async () => {
  const stats = new SpotifyStats(directory);
  const diagnostics = new NetworkDiagnostics(vi.fn(), () => false, stats);
  const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("network"))
    .mockImplementation(async () => Response.json({}));
  const network = diagnostics.wrap(fetchImpl);
  const me = "https://api.spotify.com/v1/me";
  await withSpotifyAttempts(async () => {
    await expect(network(me + "/player/currently-playing")).rejects.toThrow("network");
    await network(me + "/player/currently-playing");
  });
  await network(me + "/player/recently-played?before=secret");
  await network("https://accounts.spotify.com/api/token", { method: "POST" });
  await diagnostics.wrap(fetchImpl, true)(me);
  await diagnostics.probe("proxy", async () => {});
  await diagnostics.probe("database", async () => {});
  await stats.flush();
  expect(fetchImpl).toHaveBeenCalledTimes(5);
  expect(new SpotifyStats(directory).snapshot()).toMatchObject({
    hour: 5, day: 5, operations: expect.arrayContaining([
      { operation: "GET /v1/me/player/currently-playing", hour: 2, day: 2 },
      { operation: "GET /v1/me/player/recently-played", hour: 1, day: 1 },
      { operation: "POST /api/token", hour: 1, day: 1 },
      { operation: "GET availability", hour: 1, day: 1 },
    ]),
  });
  expect(readFileSync(file, "utf8")).not.toContain("secret");
});

it("counts every attempt, including simultaneous retries, over exact rolling windows after restart", async () => {
  const stats = new SpotifyStats(directory);
  expect(stats.snapshot()).toEqual({ since: start, hour: 0, day: 0, operations: [], storageError: false });
  stats.record("GET availability");
  stats.record("GET /v1/me");
  stats.record("GET /v1/me");
  await stats.flush();
  vi.setSystemTime(start + 1);
  stats.record("POST /api/token");
  vi.setSystemTime(start + hour - 1);
  expect(stats.snapshot()).toMatchObject({ hour: 4, day: 4 });
  await stats.flush();
  vi.setSystemTime(start + hour);
  const restored = new SpotifyStats(directory);
  expect(restored.snapshot()).toEqual({
    since: start, hour: 1, day: 4, storageError: false,
    operations: [
      { operation: "GET /v1/me", hour: 0, day: 2 },
      { operation: "POST /api/token", hour: 1, day: 1 },
      { operation: "GET availability", hour: 0, day: 1 },
    ],
  });
  vi.setSystemTime(start + 24 * hour);
  expect(restored.snapshot()).toMatchObject({ hour: 0, day: 1 });
  vi.setSystemTime(start + 24 * hour + 1);
  expect(restored.snapshot()).toMatchObject({ hour: 0, day: 0, operations: [] });
});

it("compacts expired history without dropping requests from the last 24 hours", async () => {
  const stats = new SpotifyStats(directory);
  stats.record("GET availability");
  await stats.flush();
  vi.setSystemTime(start + 23 * hour);
  stats.record("GET /v1/playlists/:id/items");
  await stats.flush();
  vi.setSystemTime(start + 24 * hour);
  stats.record("PUT /v1/playlists/:id/images");
  await stats.flush();
  expect(readFileSync(file, "utf8")).not.toContain("availability");
  expect(new SpotifyStats(directory).snapshot()).toEqual(stats.snapshot());
  expect(stats.snapshot()).toMatchObject({ since: start, hour: 1, day: 2 });
});

it("never stores raw credentials or exposes invalid history, and recovers from a partial write", async () => {
  const stats = new SpotifyStats(directory);
  stats.record("GET /v1/me?token=secret");
  stats.record("GET /v1/playlists/secret/items");
  stats.record("GET /v1/me\nsecret");
  await stats.flush();
  expect(readFileSync(file, "utf8")).not.toContain("secret");
  appendFileSync(file, start + " GET /secret");
  const restored = new SpotifyStats(directory);
  expect(restored.snapshot()).toMatchObject({ day: 3, storageError: true });
  expect(JSON.stringify(restored.snapshot())).not.toContain("secret");
  restored.record("GET /v1/me");
  await restored.flush();
  expect(new SpotifyStats(directory).snapshot()).toMatchObject({ day: 4, storageError: false });
  expect(readFileSync(file, "utf8")).not.toContain("secret");
});

it("continues counting on disk failure and recovers the missed attempts on the next successful write", async () => {
  const blocked = join(directory, "blocked");
  writeFileSync(blocked, "");
  const stats = new SpotifyStats(blocked);
  stats.record("GET /v1/me");
  await stats.flush();
  expect(stats.snapshot()).toMatchObject({ hour: 1, storageError: true });
  unlinkSync(blocked);
  stats.record("GET /v1/me/player/recently-played");
  await stats.flush();
  expect(stats.snapshot()).toMatchObject({ hour: 2, storageError: true });
  vi.setSystemTime(start + 60_000);
  stats.record("POST /api/token");
  await stats.flush();
  expect(stats.snapshot()).toMatchObject({ hour: 3, storageError: false });
  expect(stats.snapshot().operations).toContainEqual({ operation: "GET /v1/me/player/recently-played", hour: 1, day: 1 });
  expect(new SpotifyStats(blocked).snapshot()).toEqual(stats.snapshot());
});

it("rejects oversized history before reading and replaces it on the next attempt", async () => {
  writeFileSync(file, "");
  truncateSync(file, 16 * 1024 * 1024 + 1);
  const stats = new SpotifyStats(directory);
  expect(stats.snapshot()).toMatchObject({ hour: 0, storageError: true });
  stats.record("GET /v1/me");
  await stats.flush();
  expect(new SpotifyStats(directory).snapshot()).toMatchObject({ hour: 1, storageError: false });
});
