import { currentRun } from "../core/run.js";

export class SpotifyAccessError extends Error {}

export class SpotifyRateLimitError extends Error {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(`Spotify rate limit reached. Retry after ${retryAfterSeconds}s`);
    this.name = "SpotifyRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function recordRateLimit(response: Response) {
  const seconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
  const until = Date.now() + seconds * 1000 + 250;
  const run = currentRun();
  if (run && until > run.status.blockedUntil) run.blocked(until);
  return { seconds, until };
}

function parseRetryAfterSeconds(retryAfterHeader: string | null): number {
  if (!retryAfterHeader) {
    return 2;
  }

  const asNumber = Number(retryAfterHeader);
  if (!Number.isNaN(asNumber) && asNumber >= 0) {
    return Math.ceil(asNumber);
  }

  const asDateMs = Date.parse(retryAfterHeader);
  if (!Number.isNaN(asDateMs)) {
    return Math.max(1, Math.ceil((asDateMs - Date.now()) / 1000));
  }

  return 2;
}
