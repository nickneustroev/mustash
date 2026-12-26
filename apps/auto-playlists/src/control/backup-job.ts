import { randomUUID } from "node:crypto";
import { backupNotes, type BackupFile, type BackupPlaylist, type BackupProgress } from "../shared/backup.js";
import type { PlaylistOption } from "../shared/playlist-ref.js";
import type { SpotifyClient } from "../spotify/spotify-client.js";
import { SpotifyAccessError, SpotifyRateLimitError } from "../spotify/errors.js";
import { InputError } from "./settings.js";

export class BackupJob {
  readonly abort = new AbortController();
  readonly progress: BackupProgress;
  private readonly playlists: BackupPlaylist[];
  private readonly createdAt = new Date().toISOString();

  constructor(ids: unknown, catalog: PlaylistOption[] | null) {
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) {
      throw new InputError("Выберите плейлисты для бэкапа.");
    }
    const available = new Map(catalog?.map(p => [p.id, p]));
    available.set("liked", { id: "liked", name: "Избранное", owner: "" });
    this.playlists = ids.map(id => {
      const source = typeof id === "string" && available.get(id);
      if (!source) throw new InputError("Обновите список плейлистов и повторите выбор.");
      return { id: source.id, name: source.name, description: null, total: source.total ?? null, tracks: [] };
    });
    this.progress = {
      phase: "running", current: "", completed: 0, playlistCount: ids.length,
      trackCount: 0, total: null, spotifyRequests: 0,
    };
    this.changed();
  }

  private changed = () => {
    this.progress.trackCount = this.playlists.reduce((n, p) => n + p.tracks.length, 0);
    this.progress.total = this.playlists.some(p => p.total === null)
      ? null : this.playlists.reduce((n, p) => n + (p.total ?? 0), 0);
  };

  cancel() {
    this.progress.phase = "cancelling";
    this.abort.abort();
  }

  async collect(client: SpotifyClient | undefined, signal: AbortSignal): Promise<BackupFile> {
    let interrupted = false;
    for (const playlist of this.playlists) {
      if (signal.aborted || interrupted || !client) {
        playlist.error = signal.aborted ? "Бэкап отменён" : "Загрузка не начата";
        continue;
      }
      this.progress.current = playlist.name;
      try {
        await client.backupPlaylist(playlist, this.changed);
      } catch (error) {
        interrupted = error instanceof SpotifyRateLimitError;
        playlist.error = signal.aborted ? "Бэкап отменён" : interrupted ? "Лимит запросов Spotify"
          : error instanceof SpotifyAccessError ? "Spotify отказал в доступе" : "Не удалось загрузить плейлист";
      }
      this.changed();
      if (!signal.aborted) this.progress.completed++;
    }
    const { playlistCount, trackCount, spotifyRequests } = this.progress;
    return {
      version: 1, id: this.createdAt.slice(0, 19).replace("T", "_").replaceAll(":", "-") + "-" + randomUUID(),
      createdAt: this.createdAt, playlistCount, trackCount, spotifyRequests, playlists: this.playlists,
      noteCount: backupNotes(this.playlists).length,
      status: signal.aborted ? "cancelled" : this.playlists.some(p => p.error) ? "partial" : "complete",
    };
  }
}
