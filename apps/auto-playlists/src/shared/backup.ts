export interface BackupTrack {
  id: string | null;
  name: string | null;
  artists: string[];
  album: string | null;
  addedAt: string | null;
  isrc: string | null;
}

export interface BackupPlaylist {
  id: string;
  name: string;
  description: string | null;
  total: number | null;
  tracks: BackupTrack[];
  error?: string;
}

export interface BackupSummary {
  noteCount?: number | undefined;
  id: string;
  createdAt: string;
  status: "complete" | "partial" | "cancelled";
  playlistCount: number;
  trackCount: number;
  spotifyRequests: number;
}

export interface BackupNote {
  playlist: string;
  position: number;
  track: string | null;
  missing: string[];
}

export function backupNotes(playlists: BackupPlaylist[]): BackupNote[] {
  const notes: BackupNote[] = [];
  for (const playlist of playlists) {
    playlist.tracks.forEach((track, index) => {
      const missing: string[] = [];
      if (!track.id) missing.push("Spotify ID");
      if (!track.name) missing.push("название");
      if (!track.artists.length) missing.push("исполнитель");
      if (!track.album) missing.push("альбом");
      if (missing.length) notes.push({
        playlist: playlist.name, position: index + 1, track: track.name || track.id, missing,
      });
    });
  }
  return notes;
}

export interface BackupFile extends BackupSummary {
  version: 1;
  playlists: BackupPlaylist[];
}

export interface BackupProgress {
  phase: "running" | "cancelling" | "error";
  current: string;
  completed: number;
  playlistCount: number;
  trackCount: number;
  total: number | null;
  spotifyRequests: number;
  error?: string;
}
