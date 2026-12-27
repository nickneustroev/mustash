import { z } from "zod";

export const knownOperation = /^(GET|POST|PUT|PATCH|DELETE|other) (availability|\/api\/token|\/other|\/v1\/me(?:\/tracks|\/playlists|\/player\/(?:currently-playing|recently-played))?|\/v1\/playlists\/:id(?:\/items|\/tracks|\/images|\/followers)?)$/;

export function spotifyEndpoint(path: string) {
  const normalized = path.replace(/^\/v1\/playlists\/[^/]+/, "/v1/playlists/:id");
  return knownOperation.test("GET " + normalized) ? normalized : "/other";
}

export const spotifyLimitSchema = z.object({
  kind: z.enum(["quota", "rate", "unknown"]),
  at: z.number(),
  until: z.number(),
  operation: z.string().regex(knownOperation),
  retryAfterSeconds: z.number(),
});
export type SpotifyLimit = z.infer<typeof spotifyLimitSchema>;

export interface SpotifyStatsSnapshot {
  since: number;
  hour: number;
  day: number;
  operations: { operation: string; hour: number; day: number }[];
  storageError: boolean;
  lastLimit?: SpotifyLimit;
}
