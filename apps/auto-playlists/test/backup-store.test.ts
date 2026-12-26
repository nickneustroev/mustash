import { randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BackupStore } from "../src/control/backup-store.js";
import { InputError } from "../src/control/settings.js";
import type { BackupFile } from "../src/shared/backup.js";

let root: string;
let directory: string;
let store: BackupStore;

function fixture(day = "01"): BackupFile {
  return {
    version: 1,
    id: "2026-01-" + day + "_12-30-00-" + randomUUID(),
    createdAt: "2026-01-" + day + "T12:30:00.000Z",
    status: "complete", playlistCount: 1, trackCount: 1, spotifyRequests: 2,
    playlists: [{
      id: "p", name: "Избранное", description: null, total: 1,
      tracks: [{ id: "t", name: "Трек", album: null, artists: ["A"], addedAt: null, isrc: null }],
    }],
  };
}

beforeEach(async () => {
  await mkdir("temp", { recursive: true });
  root = await mkdtemp(join("temp", "backup-store-"));
  directory = join(root, "backups");
  store = new BackupStore(directory);
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

it("preserves valid JSON and lists only summaries newest first across restarts", async () => {
  expect(await store.list()).toEqual([]);
  const first = fixture();
  const second = fixture("02");
  await store.save(second);
  await store.save(first);
  const reopened = new BackupStore(directory);
  expect(await reopened.read(first.id)).toEqual(first);
  const json = await readFile(join(directory, second.id + ".json"), "utf8");
  expect(json).toBe(JSON.stringify(JSON.parse(json), null, 2) + "\n");
  expect(JSON.parse(json)).toEqual(second);
  const summaries = await reopened.list();
  expect(summaries.map((s) => s.id)).toEqual([second.id, first.id]);
  expect(summaries[0]).not.toHaveProperty("playlists");
  expect(summaries[0]).not.toHaveProperty("version");
  await store.remove(second.id);
  await expect(store.read(second.id)).rejects.toThrow(InputError);
  expect(await readdir(directory)).toEqual([first.id + ".json"]);
});

it.each([
  { total: 5, expected: "complete" },
  { total: 6, expected: "partial" },
])("normalizes legacy metadata errors in history and details when Spotify reports $total tracks", async ({ total, expected }) => {
  const file = fixture();
  file.status = "partial";
  const playlist = file.playlists[0]!;
  playlist.error = "Spotify не вернул данные некоторых треков.";
  playlist.total = total;
  const song = playlist.tracks[0]!;
  song.album = "Album";
  playlist.tracks.push(
    { ...song, id: null },
    { ...song, name: null },
    { ...song, artists: [] },
    { ...song, id: null, name: null, artists: [] },
  );
  file.trackCount = playlist.tracks.length;
  const { playlists, ...header } = file;
  await mkdir(directory);
  const legacy = JSON.stringify(header).slice(0, -1) + ',\n"playlists":' + JSON.stringify(playlists) + "}\n";
  await writeFile(join(directory, file.id + ".json"), legacy);
  const [summary] = await store.list();
  const restored = await store.read(file.id);
  expect(summary).toMatchObject({ status: expected, trackCount: 5 });
  expect(restored).toMatchObject({ status: expected, trackCount: 5 });
  expect(restored.playlists[0]!.tracks).toEqual(playlist.tracks);
  if (expected === "complete") {
    expect(summary.noteCount).toBe(4);
    expect(restored.noteCount).toBe(4);
    expect(restored.playlists[0]!.error).toBeUndefined();
  }
});

it("allows only one concurrent save for an id and cleans temporary files", async () => {
  const file = fixture();
  const results = await Promise.allSettled([store.save(file), store.save(file)]);
  expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await readdir(directory)).toEqual([file.id + ".json"]);
  expect(await store.read(file.id)).toEqual(file);
});

it("rejects traversal, hard links and unrelated or mismatched files", async () => {
  const file = fixture();
  await mkdir(directory);
  const target = join(root, file.id + ".json");
  await writeFile(target, JSON.stringify(file));
  await link(target, join(directory, file.id + ".json"));
  const corrupted = fixture().id;
  const mismatched = fixture().id;
  await writeFile(join(directory, corrupted + ".json"), '{"secret":"private"}');
  await writeFile(join(directory, mismatched + ".json"), JSON.stringify(file));
  for (const id of ["../" + file.id, "..\\" + file.id, file.id, corrupted, mismatched]) {
    await expect(store.read(id)).rejects.toThrow(InputError);
    await expect(store.remove(id)).rejects.toThrow(InputError);
    await expect(store.save({ ...file, id })).rejects.toThrow(InputError);
  }
  expect(await store.list()).toEqual([]);
  expect(JSON.parse(await readFile(target, "utf8"))).toEqual(file);
});

it("rejects a linked backup directory", async () => {
  const target = resolve(root, "other");
  await mkdir(target);
  await symlink(target, directory, "junction");
  await expect(store.save(fixture())).rejects.toThrow(InputError);
  await expect(store.list()).rejects.toThrow(InputError);
  expect(await readdir(target)).toEqual([]);
});
