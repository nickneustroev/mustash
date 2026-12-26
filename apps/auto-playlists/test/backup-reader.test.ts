import { expect, it, vi } from "vitest";
import type { BackupPlaylist } from "../src/shared/backup.js";
import { readBackupPlaylist } from "../src/spotify/backup-reader.js";

const api = "https://api.spotify.com/v1";
const liked = `${api}/me/tracks`;
const base = `${api}/playlists/123`;
const added = "2026-03-10T12:00:00Z";
const song = {
  id: "abc", name: "One", artists: [{ name: "A" }, { name: "B" }],
  album: { name: "LP" }, external_ids: { isrc: "test" },
};

function setup(id = "liked") {
  const playlist: BackupPlaylist = { id, name: "Original", description: null, total: null, tracks: [] };
  const get = vi.fn<(url: string) => Promise<Response>>();
  const changed = vi.fn(() => playlist.tracks.length);
  return { playlist, get, changed };
}

it("reads metadata and both item formats, preserving order and duplicates across pages", async () => {
  const { playlist, get, changed } = setup("123");
  const next = `${base}/items?offset=2&limit=50`;
  get.mockResolvedValueOnce(Response.json({ id: "123", name: "New", description: "Test", snapshot_id: "v1" }))
    .mockResolvedValueOnce(Response.json({
      total: 3, next, items: [{ item: song, added_at: added }, { track: { id: "xyz", name: "Two" } }],
    }))
    .mockResolvedValueOnce(Response.json({ total: 3, next: null, items: [{ item: song }] }));
  await readBackupPlaylist(playlist, get, changed);
  expect(get.mock.calls.flat()).toEqual([
    `${base}?fields=id,name,description,snapshot_id`, `${base}/items?limit=50`, next,
  ]);
  expect(changed.mock.results.map(result => result.value)).toEqual([2, 3]);
  const one = { id: "abc", name: "One", artists: ["A", "B"], album: "LP", isrc: "test", addedAt: added };
  expect(playlist).toEqual({
    id: "123", name: "New", description: "Test", total: 3,
    tracks: [one, { id: "xyz", name: "Two", artists: [], album: null, isrc: null, addedAt: null },
      { ...one, addedAt: null }],
  });
});

it("reads liked songs directly and keeps positions for unavailable tracks", async () => {
  const { playlist, get, changed } = setup();
  const next = `${liked}?offset=2`;
  get.mockResolvedValueOnce(Response.json({ total: 3, next, items: [null, { track: null, added_at: added }] }))
    .mockResolvedValueOnce(Response.json({ total: 3, next: null, items: [{ track: song }] }));
  await readBackupPlaylist(playlist, get, changed);
  expect(get.mock.calls.flat()).toEqual([`${liked}?limit=50`, next]);
  const empty = { id: null, name: null, artists: [], album: null, addedAt: null, isrc: null };
  expect(playlist.tracks).toEqual([empty, { ...empty, addedAt: added }, expect.objectContaining({ id: "abc" })]);
  expect(playlist.error).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(2);
});

it.each([
  "https://api.spotify.com.example/v1/me/tracks",
  "http://api.spotify.com/v1/me/tracks",
  `${base}/items?offset=1`,
  `${liked}?limit=50`,
  "invalid",
])("rejects unsafe or repeated pagination without another request: %s", async next => {
  const { playlist, get, changed } = setup();
  get.mockResolvedValueOnce(Response.json({ total: 2, next, items: [{ track: song }] }));
  await readBackupPlaylist(playlist, get, changed);
  expect(get).toHaveBeenCalledTimes(1);
  expect(playlist.tracks).toHaveLength(1);
  expect(playlist.error).toBeTruthy();
});

it("marks a truncated list even when the last response has no next link", async () => {
  const { playlist, get, changed } = setup();
  get.mockResolvedValueOnce(Response.json({ total: 4, next: null, items: [{ track: null }] }));
  await readBackupPlaylist(playlist, get, changed);
  expect(playlist.error).toContain("Количество");
});

it("propagates cancellation and retains completed pages", async () => {
  const { playlist, get, changed } = setup();
  const error = new DOMException("Cancelled", "AbortError");
  get.mockResolvedValueOnce(Response.json({ total: 2, next: `${liked}?offset=1`, items: [{ track: song }] }))
    .mockRejectedValueOnce(error);
  await expect(readBackupPlaylist(playlist, get, changed)).rejects.toBe(error);
  expect(playlist.tracks).toHaveLength(1);
  expect(changed).toHaveBeenCalledTimes(1);
});
