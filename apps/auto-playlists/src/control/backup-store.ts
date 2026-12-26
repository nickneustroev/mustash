import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { backupNotes, type BackupFile, type BackupSummary } from "../shared/backup.js";
import { InputError } from "./settings.js";

const idPattern = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const count = z.int().nonnegative();
const text = z.string().nullable();
const header = z.strictObject({
  version: z.literal(1),
  id: z.string().regex(idPattern),
  createdAt: z.iso.datetime({ offset: true }),
  status: z.enum(["complete", "partial", "cancelled"]),
  playlistCount: count,
  trackCount: count,
  spotifyRequests: count,
  noteCount: count.optional(),
});
const backup = header.extend({
  playlists: z.array(z.strictObject({
    id: z.string(),
    name: z.string(),
    description: text,
    total: count.nullable(),
    error: z.string().optional(),
    tracks: z.array(z.strictObject({
      id: text, name: text, artists: z.array(z.string()), album: text, addedAt: text, isrc: text,
    })),
  })),
});

function invalid() {
  return new InputError("Резервная копия не найдена или повреждена.");
}

export class BackupStore {
  constructor(private readonly directory: string) {}

  private async checkDirectory() {
    if (!(await lstat(this.directory)).isDirectory()) throw invalid();
  }

  async save(file: BackupFile): Promise<void> {
    const parsed = backup.safeParse(file);
    if (!parsed.success) throw invalid();
    const { playlists, ...metadata } = parsed.data;
    // Keep playlists last so history can read just the metadata prefix.
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.checkDirectory();
    const temp = join(this.directory, randomUUID() + ".tmp");
    const handle = await open(temp, "wx", 0o600);
    try {
      try {
        await handle.writeFile(JSON.stringify({ ...metadata, playlists }, null, 2) + "\n");
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Publish without replacing a concurrent save or following an existing link.
      await link(temp, join(this.directory, metadata.id + ".json"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new InputError("Копия с таким именем уже существует.");
      throw error;
    } finally {
      await unlink(temp);
    }
  }

  private async load(id: string, summaryOnly: boolean): Promise<BackupSummary | BackupFile> {
    if (!idPattern.test(id)) throw invalid();
    const path = join(this.directory, id + ".json");
    try {
      await this.checkDirectory();
      const before = await lstat(path);
      if (!before.isFile() || before.nlink !== 1) throw invalid();
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const after = await handle.stat();
        if (after.dev !== before.dev || after.ino !== before.ino || after.nlink !== 1) throw invalid();
        if (summaryOnly) {
          const bytes = Buffer.alloc(512);
          const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
          const line = bytes.toString("utf8", 0, bytesRead);
          const end = line.search(/,\s*"playlists":\s*\[/);
          if (end < 0) throw invalid();
          const { version, ...summary } = header.parse(JSON.parse(line.slice(0, end) + "}"));
          if (summary.id !== id || version !== 1) throw invalid();
          if (summary.noteCount !== undefined || summary.status !== "partial") return summary;
        }
        const file: BackupFile = JSON.parse(await handle.readFile("utf8"));
        if (!backup.safeParse(file).success || file.id !== id) throw invalid();
        if (file.noteCount === undefined && file.status === "partial") {
          // Old copies treated missing metadata as a failed playlist download.
          for (const playlist of file.playlists) {
            if (playlist.error !== "Spotify не вернул данные некоторых треков.") continue;
            if (playlist.total !== null && playlist.total !== playlist.tracks.length) {
              playlist.error = "Количество полученных треков не совпадает с указанным Spotify.";
            } else {
              delete playlist.error;
            }
          }
          file.noteCount = backupNotes(file.playlists).length;
          if (!file.playlists.some(p => p.error)) file.status = "complete";
        }
        if (summaryOnly) {
          const { playlists, version, ...summary } = file;
          return summary;
        }
        return file;
      } finally {
        await handle.close();
      }
    } catch {
      throw invalid();
    }
  }

  async list(): Promise<BackupSummary[]> {
    const history: BackupSummary[] = [];
    try {
      await this.checkDirectory();
      for (const name of await readdir(this.directory)) {
        if (!name.endsWith(".json") || !idPattern.test(name.slice(0, -5))) continue;
        try {
          history.push(await this.load(name.slice(0, -5), true));
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    return history.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  async read(id: string): Promise<BackupFile> {
    const file = await this.load(id, false);
    if (!("playlists" in file)) throw invalid();
    return file;
  }

  async remove(id: string): Promise<void> {
    await this.read(id);
    await unlink(join(this.directory, id + ".json"));
  }
}
