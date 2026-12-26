import { expect, it, vi } from "vitest";
import { runs, type Run } from "../src/core/run.js";
import type { AuthManager } from "../src/spotify/auth-manager.js";
import { SpotifyRateLimitError } from "../src/spotify/errors.js";
import { SpotifyClient } from "../src/spotify/spotify-client.js";

const first = "https://api.spotify.com/v1/me/playlists?limit=50";
const second = first + "&offset=50";
const other = { id: "1", name: "Other" };
const mix = { id: "2", name: "Mix" };
const exclude = { id: "3", name: "Exclude" };

function page(item: typeof other, total = 1, next: string | null = null) {
  return Response.json({
    items: [{ ...item, owner: { id: "private-owner" }, token: "private-token" }],
    total,
    next,
  });
}

function setup(...responses: Response[]) {
  const fetchImpl = vi.fn<typeof fetch>();
  for (const response of responses) fetchImpl.mockResolvedValueOnce(response);
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const auth = { getAccessToken: vi.fn().mockResolvedValue("private-access-token") } as unknown as AuthManager;
  const client = new SpotifyClient(auth, { requestTimeoutMs: 5000, minRequestGapMs: 0, spotifyProxyUrl: "" }, log, fetchImpl);
  const diagnostic = vi.fn();
  const run = {
    diagnostic,
    signal: new AbortController().signal,
    log,
    status: {
      phase: "running",
      blockedUntil: 0,
      connections: { proxy: "absent", proxyRequired: false, spotify: "available" },
    },
    changed: vi.fn(),
    blocked: vi.fn(),
  } as unknown as Run;
  return { client, run, diagnostic, fetchImpl };
}

it("stops at the first match without logging a playlist search", async () => {
  const { client, run, diagnostic, fetchImpl } = setup(page(exclude, 2, second));
  await expect(runs.run(run, () => client.findPlaylistByName("Exclude"))).resolves.toMatchObject(exclude);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(diagnostic).not.toHaveBeenCalled();
});

it("restarts at page one after a full miss and records only playlist IDs and names", async () => {
  const { client, run, diagnostic, fetchImpl } = setup(page(other, 2, second), page(mix, 2), page(exclude));
  await expect(runs.run(run, () => client.findPlaylistByName("Exclude"))).resolves.toMatchObject(exclude);
  expect(fetchImpl.mock.calls.map(([url]) => String(url))).toEqual([first, second, first]);
  expect(diagnostic.mock.calls.map(([entry]) => entry)).toEqual([
    expect.objectContaining({
      operation: "playlist-search", attempt: 1, found: false, total: 2, received: 2, pageCount: 2, items: [other, mix],
    }),
    expect.objectContaining({
      operation: "playlist-search", attempt: 2, found: true, total: 1, received: 1, pageCount: 1, items: [exclude],
    }),
  ]);
  expect(JSON.stringify(diagnostic.mock.calls)).not.toMatch(/owner|token|private-/i);
});

it("returns null after exactly two completed misses", async () => {
  const { client, run, diagnostic, fetchImpl } = setup(page(other), page(mix));
  await expect(runs.run(run, () => client.findPlaylistByName("Exclude"))).resolves.toBeNull();
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(diagnostic.mock.calls.map(([entry]) => entry)).toMatchObject([
    { operation: "playlist-search", attempt: 1, found: false, items: [other] },
    { operation: "playlist-search", attempt: 2, found: false, items: [mix] },
  ]);
});

it("does not repeat an expected miss when searching for a new playlist", async () => {
  const { client, run, diagnostic, fetchImpl } = setup(page(other));
  await expect(runs.run(run, () => client.findPlaylistByName("new", false))).resolves.toBeNull();
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(diagnostic).not.toHaveBeenCalled();
});

it("propagates a 429 on retry and distinguishes it from a completed miss", async () => {
  const limited = new Response(null, { status: 429, headers: { "retry-after": "1" } });
  const { client, run, diagnostic, fetchImpl } = setup(page(other), limited);
  await expect(runs.run(run, () => client.findPlaylistByName("Exclude"))).rejects.toBeInstanceOf(SpotifyRateLimitError);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(run.blocked).toHaveBeenCalledTimes(1);
  expect(diagnostic).toHaveBeenCalledTimes(2);
  expect(diagnostic).toHaveBeenLastCalledWith(expect.objectContaining({ attempt: 2, outcome: "interrupted", pageCount: 0 }));
  expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ operation: "playlist-search", attempt: 1, found: false }));
});

it("distinguishes renamed playlists, incomplete pagination and duplicates from a successful lookup", async () => {
  const renamed = { ...exclude, name: "Exclude " };
  const { client, run, diagnostic } = setup(
    page(exclude, 60, second),
    Response.json({ items: [renamed, renamed, null], offset: 0, total: 60, next: null }),
    page(exclude, 60, second),
  );
  await runs.run(run, () => client.findPlaylistByName("Exclude"));
  await runs.run(run, () => client.findPlaylistByName("Exclude"));
  const [miss, retry] = diagnostic.mock.calls.map(([entry]) => entry);
  expect(miss).toMatchObject({
    total: 60, received: 2, unique: 1, pages: [{ offset: 0, received: 3, hasNext: false }],
    sinceSuccess: { previousHasMore: true, renamed: [{ id: "3", from: "Exclude", to: "Exclude " }] },
  });
  expect(retry).toMatchObject({
    searchId: miss.searchId, outcome: "found", sinceSuccess: { renamed: [] },
    sinceFirstAttempt: { renamed: [{ id: "3", from: "Exclude ", to: "Exclude" }] },
  });
});
