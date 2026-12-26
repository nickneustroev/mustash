import type { BackupPlaylist, BackupTrack } from "../shared/backup.js";

interface Track {
  id?: string | null;
  name?: string | null;
  artists?: Array<{ name?: string } | null>;
  album?: { name?: string };
  external_ids?: { isrc?: string };
}

interface Entry {
  added_at?: string | null;
  item?: Track | null;
  track?: Track | null;
}

interface Page {
  items: Array<Entry | null>;
  total?: number;
  next: string | null;
}

function backupTrack(entry: Entry | null): BackupTrack {
  const track = entry?.item ?? entry?.track;
  return {
    id: track?.id ?? null,
    name: track?.name ?? null,
    artists: track?.artists?.flatMap(artist => artist?.name ? [artist.name] : []) ?? [],
    album: track?.album?.name ?? null,
    addedAt: entry?.added_at ?? null,
    isrc: track?.external_ids?.isrc ?? null,
  };
}

export async function readBackupPlaylist(
  playlist: BackupPlaylist,
  get: (url: string) => Promise<Response>,
  changed: () => void,
): Promise<void> {
  const api = "https://api.spotify.com/v1";
  const liked = playlist.id === "liked";
  const base = `${api}/playlists/${encodeURIComponent(playlist.id)}`;
  if (!liked) {
    const response = await get(`${base}?fields=id,name,description,snapshot_id`);
    const metadata = await response.json() as { name?: string; description?: string | null };
    playlist.name = metadata.name ?? playlist.name;
    playlist.description = metadata.description ?? null;
  }

  const endpoint = liked ? `${api}/me/tracks` : `${base}/items`;
  const visited = new Set<string>();
  let url = `${endpoint}?limit=50`;
  while (true) {
    visited.add(url);
    const page = await (await get(url)).json() as Page;
    if (!Array.isArray(page.items)) {
      playlist.error = "Spotify не вернул список треков.";
      break;
    }
    if (typeof page.total === "number") {
      if (visited.size > 1 && playlist.total !== null && playlist.total !== page.total) {
        playlist.error = "Количество треков изменилось во время копирования.";
      }
      playlist.total = page.total;
    }
    for (const entry of page.items) {
      playlist.tracks.push(backupTrack(entry));
    }
    changed();
    if (!page.next) break;

    const next = URL.parse(page.next);
    if (!next || next.origin + next.pathname !== endpoint || next.username || next.password ||
        next.hash || visited.has(next.href) || !page.items.length) {
      playlist.error = "Spotify вернул некорректную ссылку на следующую страницу.";
      break;
    }
    url = next.href;
  }
  if (playlist.total !== null && playlist.tracks.length !== playlist.total) {
    playlist.error ??= "Количество полученных треков не совпадает с указанным Spotify.";
  }
}
