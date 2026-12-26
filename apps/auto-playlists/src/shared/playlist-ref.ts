export interface PlaylistRef {
  id: string;
  name: string;
}

export interface PlaylistOption extends PlaylistRef {
  owner: string;
  total?: number;
}

// Keep the existing string grammar. Even names containing + ; : = are a single source.
export function playlistValue(item: PlaylistRef): string {
  return "@spotify(" + item.id + ")" + encodeURIComponent(item.name);
}

export function playlistRef(value: string): PlaylistRef | undefined {
  const match = /^@spotify\(([a-zA-Z0-9_-]+)\)(.*)$/.exec(value);
  if (!match) return;
  try {
    return { id: match[1]!, name: decodeURIComponent(match[2]!) };
  } catch {
    return;
  }
}

export function playlistLabel(value: string): string {
  return playlistRef(value)?.name ?? value;
}
