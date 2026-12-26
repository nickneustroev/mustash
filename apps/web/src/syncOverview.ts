import { playlistLabel } from "../../auto-playlists/src/shared/playlist-ref";
import type { Field } from "./model";

function numbers(raw = "", min = 1, max = 1000) {
  const values = raw.split(",").map(Number).filter(n => Number.isInteger(n) && n >= min && n <= max);
  return [...new Set(values)].sort((a, b) => a - b);
}

// Show saved targets before the worker starts or when connected to an older worker.
export function configuredPlaylists(values: Partial<Record<Field, string>> = {}) {
  const prefix = values.AUTO_PLAYLISTS_PLAYLIST_PREFIX?.trim() ?? "";
  const suffix = values.AUTO_PLAYLISTS_PLAYLIST_SUFFIX?.trim() || "[AUTO]";
  const target = (name: string) => [prefix, name, suffix].join(" ").replace(/\s+/g, " ").trim();
  return {
    frequent: numbers(values.SAVED_RECENT_WINDOWS).map(n => target("RECENT " + n)),
    rare: numbers(values.SAVED_IN_YEAR_YEARS, 2006, new Date().getUTCFullYear() + 1).map(year => target(String(year))),
    merged: (values.AUTO_PLAYLISTS_MERGED_PLAYLISTS ?? "").split(";")
      .map(rule => rule.split("=", 1)[0].trim().replace(/^sortBySaved:/, "").trim()).filter(Boolean).map(target),
    "playlist-recent": (values.AUTO_PLAYLISTS_RECENT_FROM_PLAYLISTS ?? "").split(";").flatMap(rule => {
      const [source, sizes] = rule.split(":");
      let name = playlistLabel(source.trim());
      if (prefix && name.startsWith(prefix)) name = name.slice(prefix.length);
      if (name.endsWith(suffix)) name = name.slice(0, -suffix.length);
      return numbers(sizes).map(n => target(name.trim() + " " + n));
    }),
  };
}
