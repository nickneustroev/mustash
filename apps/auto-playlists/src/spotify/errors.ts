import { currentRun } from "../core/run.js";
import type { SpotifyLimit } from "../shared/spotify-stats.js";

export class SpotifyAccessError extends Error {}

export class SpotifyRateLimitError extends Error {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(`Spotify rate limit reached. Retry after ${retryAfterSeconds}s`);
    this.name = "SpotifyRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const oauthCodes = new Set(["invalid_request", "invalid_client", "invalid_grant", "unauthorized_client",
  "unsupported_grant_type", "invalid_scope", "access_denied", "server_error", "temporarily_unavailable"]);
const limits = new WeakMap<Response, SpotifyLimit>();

// Inspect only small error bodies. Neither a slow body nor a parsing error
// should hide the HTTP status, and callers can still read the original response.
async function errorBody(response: Response): Promise<unknown> {
  const maxBytes = 16_384;
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) return;
  const reader = response.clone().body?.getReader();
  if (!reader) return;
  const timer = setTimeout(() => { void reader.cancel().catch(() => undefined); }, 1000);
  try {
    let bytes = 0;
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode())?.error;
      bytes += value.byteLength;
      if (bytes > maxBytes) return;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
  }
}

export async function inspectSpotifyFailure(response: Response, operation: string) {
  const at = Date.now();
  if (response.status !== 429 && !operation.endsWith(" /api/token")) return {};
  const error = await errorBody(response).catch(() => undefined);
  if (response.status !== 429) {
    if (typeof error === "string" && oauthCodes.has(error)) return { errorCode: error };
    return {};
  }
  let kind: SpotifyLimit["kind"] = "unknown";
  if (error && typeof error === "object") {
    if ("reason" in error) {
      if (error.reason === "QUOTA_EXCEEDED") kind = "quota";
    } else if ("status" in error && error.status === 429) kind = "rate";
  }
  const delay = parseRetryAfterSeconds(response.headers.get("retry-after"), at);
  const retryAfterSeconds = delay ?? 2;
  const limit = { kind, at, operation, retryAfterSeconds, until: at + retryAfterSeconds * 1000 + 250 };
  limits.set(response, limit);
  return {
    limitKind: kind, ...(kind === "quota" && { reason: "QUOTA_EXCEEDED" }),
    retryAfterSeconds: limit.retryAfterSeconds, blockedUntil: new Date(limit.until).toISOString(),
    retryAfterSource: delay === undefined ? "fallback" : "header",
  };
}

export async function recordRateLimit(response: Response) {
  // The shared transport normally inspected the response before handing it to the client.
  if (!limits.has(response)) await inspectSpotifyFailure(response, "other /other");
  const limit = limits.get(response)!;
  const { until, retryAfterSeconds: seconds } = limit;
  const run = currentRun();
  if (run && until > run.status.blockedUntil) run.blocked(until, limit);
  void response.body?.cancel().catch(() => undefined);
  return { seconds, until, limit };
}

function parseRetryAfterSeconds(header: string | null, now: number): number | undefined {
  if (!header) return;
  const seconds = /^\d+(?:\.\d+)?$/.test(header)
    ? Math.ceil(Number(header))
    : Math.max(1, Math.ceil((Date.parse(header) - now) / 1000));
  if (Number.isFinite(new Date(now + seconds * 1000 + 250).getTime())) return seconds;
}
