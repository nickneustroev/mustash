import { randomUUID } from "node:crypto";
import type { PlaylistOption } from "../shared/playlist-ref.js";
import { PlaylistSearch } from "./playlist-search.js";
import { readBackupPlaylist } from "./backup-reader.js";
import type { BackupPlaylist } from "../shared/backup.js";
import { withSpotifyAttempts } from "../core/network-diagnostics.js";
import { ProxyAgent } from "undici";
import { connectionProgress, currentRun, cycleRequests, progress } from "../core/run.js";
import { setTimeout as delay } from "node:timers/promises";
import type {
  Logger,
  PlaybackSnapshot,
  PlaylistItem,
  RecentlyPlayedItem,
  SavedTrackItem,
  SpotifyClientConfig,
} from "../shared/types.js";
import { recordRateLimit, SpotifyAccessError, SpotifyRateLimitError } from "./errors.js";
import { recoverSpotify, UnconfirmedWrite } from "./recovery.js";
import type { AuthManager } from "./auth-manager.js";
import { t } from "../i18n/index.js";

interface SpotifyArtist {
  name?: string;
}

interface SpotifyTrackItem {
  id?: string;
  uri?: string;
  name?: string;
  artists?: SpotifyArtist[];
}

interface SpotifyCurrentlyPlayingResponse {
  is_playing?: boolean;
  currently_playing_type?: string;
  progress_ms?: number;
  item?: SpotifyTrackItem | null;
}

interface SpotifyCurrentUserResponse {
  id: string;
}

interface SpotifyPlaylist {
  tracks?: { total?: number };
  items?: { total?: number };
  description?: string | null;
  owner?: { display_name?: string | null; id?: string };
  id: string;
  name: string;
}

interface SpotifyPlaylistsPage {
  items: SpotifyPlaylist[];
  next: string | null;
  total?: number;
  offset?: number;
}

interface SpotifyPlaylistItemsPage {
  items: Array<{
    added_at?: string | null;
    track?: SpotifyTrackItem | null;
    item?: SpotifyTrackItem | null;
  }>;
  next: string | null;
}

interface SpotifyRecentlyPlayedPage {
  items: Array<{
    played_at?: string;
    track?: SpotifyTrackItem | null;
  }>;
}

interface SpotifySavedTracksPage {
  items: Array<{
    added_at?: string;
    track?: SpotifyTrackItem | null;
  }>;
  total?: number;
}

type TransportMode = "direct" | "proxy";

export class SpotifyClient {
  private static readonly RATE_LIMIT_RETRY_ATTEMPTS = 2;
  private static readonly LONG_RATE_LIMIT_WARN_THRESHOLD_SECONDS = 300;
  private static readonly TRANSPORT_RETRY_ATTEMPTS = 1;
  private static readonly TRANSPORT_RETRY_DELAY_MS = 1000;
  private readonly auth: AuthManager;
  private readonly cfg: SpotifyClientConfig;
  private readonly log: Logger;
  private readonly fetchImpl: typeof fetch;
  private proxyDispatcher: ProxyAgent | null;
  private transportMode: TransportMode;
  private rateLimitedUntilEpochMs = 0;
  private lastRequestStartedAtEpochMs = 0;
  private requestQueue: Promise<void> = Promise.resolve();
  private currentUserId: string | null = null;
  private readonly successfulSearches = new Map<string, PlaylistSearch>();

  constructor(auth: AuthManager, cfg: SpotifyClientConfig, log: Logger, fetchImpl: typeof fetch = fetch) {
    this.auth = auth;
    this.cfg = cfg;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.proxyDispatcher = cfg.spotifyProxyUrl ? new ProxyAgent(cfg.spotifyProxyUrl) : null;
    if (cfg.spotifyProxyRequired && !this.proxyDispatcher) throw new Error("Не указан обязательный прокси.");
    this.transportMode = cfg.spotifyProxyRequired ? "proxy" : "direct";
    this.rateLimitedUntilEpochMs = currentRun()?.status.blockedUntil ?? 0;
  }

  public async close(): Promise<void> {
    await this.proxyDispatcher?.close();
  }

  public async initializeTransport(): Promise<void> {
    if (this.isProxyConfigured()) {
      const proxyValidation = await this.validateConnection("proxy");
      if (proxyValidation.ok) {
        this.transportMode = "proxy";
        progress({ transport: "proxy" });
        this.log.info(t("spotifyProxyValidatedUsingProxy"));
        return;
      }

      if (this.cfg.spotifyProxyRequired) {
        throw new Error("Нет доступа к Spotify через обязательный прокси. Прямое подключение отключено.");
      }
      this.transportMode = "direct";
      this.log.warn(t("spotifyProxyConfiguredButFailedUsingDirect", proxyValidation.message));
    }

    const directValidation = await this.validateConnection("direct");
    if (!directValidation.ok) {
      throw new Error(t("spotifyDirectConnectionFailed", directValidation.message));
    }
    progress({ transport: this.transportMode });
  }

  public async getCurrentlyPlaying(): Promise<PlaybackSnapshot | null> {
    const response = await this.requestWithAuth(
      "https://api.spotify.com/v1/me/player/currently-playing",
      { method: "GET" },
      true,
    );

    if (response.status === 204) {
      return null;
    }

    const payload = (await response.json()) as SpotifyCurrentlyPlayingResponse;
    return normalizeCurrentlyPlaying(payload);
  }

  public async getCurrentUserId(): Promise<string> {
    if (this.currentUserId) {
      return this.currentUserId;
    }

    const response = await this.requestWithAuth("https://api.spotify.com/v1/me", { method: "GET" }, true);
    const payload = (await response.json()) as SpotifyCurrentUserResponse;
    this.currentUserId = payload.id;
    return payload.id;
  }

  private async *libraryPages(retries = SpotifyClient.RATE_LIMIT_RETRY_ATTEMPTS, search?: PlaylistSearch) {
    let nextUrl: string | null = "https://api.spotify.com/v1/me/playlists?limit=50";
    const seen = new Set<string>();
    while (nextUrl) {
      if (seen.has(nextUrl)) throw new Error("Spotify повторил ссылку на страницу плейлистов.");
      seen.add(nextUrl);
      const response = await this.requestWithAuth(nextUrl, { method: "GET" }, true, retries);
      const payload = (await response.json()) as SpotifyPlaylistsPage;
      search?.add(payload);
      yield payload.items.filter(Boolean);
      nextUrl = payload.next;
    }
  }

  public async listPlaylists(): Promise<PlaylistOption[]> {
    const items = new Map<string, PlaylistOption>();
    for await (const page of this.libraryPages(0)) {
      for (const { id, name, owner, tracks, items: contents } of page) {
        if (id && typeof name === "string") {
          const total = contents?.total ?? tracks?.total;
          items.set(id, { id, name, owner: owner?.display_name || owner?.id || "",
            ...(typeof total === "number" && Number.isSafeInteger(total) && total >= 0 && { total }) });
        }
      }
    }
    return [...items.values()];
  }

  public backupPlaylist(playlist: BackupPlaylist, changed: () => void) {
    return readBackupPlaylist(playlist, url => this.requestWithAuth(url, { method: "GET" }, true), changed);
  }

  public async hasPlaylistInLibrary(playlistId: string): Promise<boolean> {
    for await (const page of this.libraryPages()) {
      if (page.some(item => item.id === playlistId)) return true;
    }
    return false;
  }

  public async findPlaylistByName(name: string, expected = true): Promise<SpotifyPlaylist | null> {
    // A missing output playlist is normal before its first creation.
    if (!expected) {
      for await (const page of this.libraryPages()) {
        const found = page.find(item => item.name === name);
        if (found) return found;
      }
      return null;
    }
    const previous = this.successfulSearches.get(name);
    const searchId = randomUUID();
    let first: PlaylistSearch | undefined;
    for (const attempt of [1, 2]) {
      const scan = new PlaylistSearch();
      let found: SpotifyPlaylist | undefined;
      try {
        for await (const page of this.libraryPages(attempt === 1 ? undefined : 0, scan)) {
          found = page.find(item => item.name === name);
          if (found) break;
        }
      } catch (error) {
        scan.report(searchId, name, previous, first, "interrupted");
        throw error;
      }
      if (!found || first) scan.report(searchId, name, previous, first, found ? "found" : "missing");
      if (found) {
        this.successfulSearches.set(name, scan);
        return found;
      }
      first = scan;
    }
    return null;
  }

  public async createPlaylist(
    name: string,
    description: string,
    isPrivate = true,
  ): Promise<SpotifyPlaylist> {
    const response = await this.requestWithAuth(
      "https://api.spotify.com/v1/me/playlists",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          public: !isPrivate,
          description,
        }),
      },
      true,
    );

    const payload = (await response.json()) as SpotifyPlaylist;
    return payload;
  }

  public async getPlaylist(playlistId: string): Promise<SpotifyPlaylist> {
    const response = await this.requestWithAuth(
      `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}?fields=id,name`,
      { method: "GET" },
      true,
    );

    const payload = (await response.json()) as SpotifyPlaylist;
    return payload;
  }

  public async getPlaylistItems(playlistId: string, maxItems?: number): Promise<PlaylistItem[]> {
    const items: PlaylistItem[] = [];
    let nextUrl: string | null =
      `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/items?limit=50&fields=next,items(added_at,item(id,uri))`;

    while (nextUrl) {
      const response = await this.requestWithAuth(nextUrl, { method: "GET" }, true);
      const payload = (await response.json()) as SpotifyPlaylistItemsPage;

      for (const item of payload.items) {
        const uri = item.item?.uri ?? item.track?.uri ?? deriveUriFromTrackId(item.item?.id ?? item.track?.id);
        if (!uri) {
          continue;
        }

        const addedAt = item.added_at ? new Date(item.added_at) : null;
        items.push({
          trackUri: uri,
          addedAt: addedAt && !Number.isNaN(addedAt.getTime()) ? addedAt : null,
        });
      }

      if (maxItems !== undefined && items.length >= maxItems) {
        break;
      }

      nextUrl = payload.next;
    }

    return maxItems !== undefined ? items.slice(0, maxItems) : items;
  }

  public async replacePlaylistItems(playlistId: string, trackUris: string[]): Promise<void> {
    const playlistUrl = `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/items`;
    const head = trackUris.slice(0, 100);
    const tail = trackUris.slice(100);

    await this.requestWithAuth(
      playlistUrl,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ uris: head }),
      },
      true,
    );

    for (let i = 0; i < tail.length; i += 100) {
      const batch = tail.slice(i, i + 100);
      await this.requestWithAuth(
        playlistUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ uris: batch }),
        },
        true,
      );
    }
  }

  public async uploadPlaylistCoverImage(playlistId: string, jpegBase64: string): Promise<void> {
    await this.requestWithAuth(
      `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/images`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "image/jpeg",
        },
        body: jpegBase64,
      },
      true,
    );
  }

  public async getRecentlyPlayed(limit: number): Promise<RecentlyPlayedItem[]> {
    const beforeEpochMs = Date.now();
    const url = `https://api.spotify.com/v1/me/player/recently-played?limit=${encodeURIComponent(String(limit))}&before=${encodeURIComponent(String(beforeEpochMs))}`;
    const response = await this.requestWithAuth(url, { method: "GET" }, true);
    const payload = (await response.json()) as SpotifyRecentlyPlayedPage;

    return payload.items
      .map((item) => {
        const playedAt = item.played_at ? new Date(item.played_at) : null;
        const uri = item.track?.uri ?? deriveUriFromTrackId(item.track?.id);
        if (!uri || !playedAt || Number.isNaN(playedAt.getTime())) {
          return null;
        }
        return {
          trackUri: uri,
          trackName: item.track?.name ?? null,
          artistName: item.track?.artists?.[0]?.name ?? null,
          playedAt,
        } satisfies RecentlyPlayedItem;
      })
      .filter((item): item is RecentlyPlayedItem => item !== null);
  }

  public async getRecentSavedTrackUris(limit: number): Promise<string[]> {
    const target = Math.max(0, limit);
    if (target === 0) {
      return [];
    }

    const uris: string[] = [];
    let offset = 0;

    while (uris.length < target) {
      const pageLimit = Math.min(50, target - uris.length);
      const url = `https://api.spotify.com/v1/me/tracks?limit=${pageLimit}&offset=${offset}`;
      const response = await this.requestWithAuth(url, { method: "GET" }, true);
      const payload = (await response.json()) as SpotifySavedTracksPage;

      for (const item of payload.items) {
        const uri = item.track?.uri ?? deriveUriFromTrackId(item.track?.id);
        if (!uri) {
          continue;
        }
        uris.push(uri);
        if (uris.length >= target) {
          break;
        }
      }

      if (payload.items.length < pageLimit) {
        break;
      }
      offset += pageLimit;
    }

    return uris;
  }

  public async savedTrackCount(): Promise<number | undefined> {
    const response = await this.requestWithAuth("https://api.spotify.com/v1/me/tracks?limit=1", { method: "GET" }, true, 0);
    const { total } = await response.json() as SpotifySavedTracksPage;
    return typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : undefined;
  }

  public async getSavedTracksPage(limit: number, offset: number): Promise<{ tracks: SavedTrackItem[]; total: number }> {
    const url = `https://api.spotify.com/v1/me/tracks?limit=${encodeURIComponent(String(limit))}&offset=${encodeURIComponent(String(offset))}`;
    const response = await this.requestWithAuth(url, { method: "GET" }, true);
    const payload = (await response.json()) as SpotifySavedTracksPage;

    const tracks: SavedTrackItem[] = [];
    for (const item of payload.items) {
      const track = item.track;
      if (!track?.id) {
        continue;
      }

      const addedAt = item.added_at ? new Date(item.added_at) : new Date();
      const trackId = track.id;
      const trackUri = track.uri ?? deriveUriFromTrackId(trackId);

      if (!trackUri) {
        continue;
      }

      tracks.push({
        trackId,
        trackUri,
        trackName: track.name ?? null,
        artistName: track.artists?.[0]?.name ?? null,
        addedAt,
      });
    }

    return {
      tracks,
      total: payload.total ?? tracks.length,
    };
  }

  private async requestWithAuth(
    url: string,
    init: RequestInit,
    allowRetryOnUnauthorized: boolean,
    rateLimitRetryAttempts = SpotifyClient.RATE_LIMIT_RETRY_ATTEMPTS,
  ): Promise<Response> {
    return this.runInRequestQueue(() => withSpotifyAttempts(() =>
      this.requestWithAuthInternal(url, init, allowRetryOnUnauthorized, rateLimitRetryAttempts),
    ));
  }

  private async requestWithAuthInternal(
    url: string,
    init: RequestInit,
    allowRetryOnUnauthorized: boolean,
    rateLimitRetryAttempts = SpotifyClient.RATE_LIMIT_RETRY_ATTEMPTS,
    modeOverride?: TransportMode,
  ): Promise<Response> {
    if (init.method === "GET") currentRun()?.signal.throwIfAborted();
    await this.waitForRateLimitWindow();
    await this.waitForRequestGap();

    const accessToken = await this.auth.getAccessToken();
    const headers = new Headers(init.headers ?? {});
    headers.set("Authorization", `Bearer ${accessToken}`);

    const requestDescription = describeRequest(init.method, url);
    const transport = modeOverride ?? this.transportMode;
    let response: Response;
    try {
      const request = () => this.fetchWithTransportWithRetry(url, init, headers, transport);
      const optionalProxyTest = modeOverride === "proxy" && !this.cfg.spotifyProxyRequired;
      const probe = init.method === "GET" ? request : async () => {
        const result = await this.fetchWithTransportWithRetry(
          "https://api.spotify.com/v1/me", { method: "GET" }, headers, transport,
        );
        if (transport === "proxy") connectionProgress({ proxy: "available" });
        return result;
      };
      response = optionalProxyTest ? await request() : await recoverSpotify(request, this.log, probe);
    } catch (error) {
      if (error instanceof UnconfirmedWrite || currentRun()?.signal.aborted) throw error;
      connectionProgress({ spotify: "no-response" });
      throw new Error(buildSpotifyTransportErrorMessage(requestDescription, error, this.cfg.requestTimeoutMs));
    }
    connectionProgress({
      spotify: response.ok ? "available" : response.status >= 500 ? "unavailable" : "reachable",
      ...(transport === "proxy" && { proxy: "available" }),
    });

    if (response.status === 401 && allowRetryOnUnauthorized) {
      this.log.warn(t("spotifyApi401"));
      await this.auth.handleUnauthorized();
      return this.requestWithAuthInternal(url, init, false, rateLimitRetryAttempts, modeOverride);
    }

    if (response.status === 429) {
      const { seconds: retryAfterSeconds, until } = recordRateLimit(response);
      this.rateLimitedUntilEpochMs = Math.max(this.rateLimitedUntilEpochMs, until);

      if (retryAfterSeconds >= SpotifyClient.LONG_RATE_LIMIT_WARN_THRESHOLD_SECONDS) {
        const resumeAtIso = new Date(Date.now() + retryAfterSeconds * 1000).toISOString();
        this.log.warn(t("spotifyRateLimitLongBan", retryAfterSeconds, resumeAtIso));
      }

      if (rateLimitRetryAttempts <= 0) {
        throw new SpotifyRateLimitError(retryAfterSeconds);
      }

      this.log.warn(
        t("spotifyApi429", describeRequest(init.method, url), retryAfterSeconds, rateLimitRetryAttempts),
      );
      await sleep(retryAfterSeconds * 1000);
      return this.requestWithAuthInternal(
        url,
        init,
        allowRetryOnUnauthorized,
        rateLimitRetryAttempts - 1,
        modeOverride,
      );
    }

    if (!response.ok) {
      const payload = await response.text();

      if (transport === "direct" && this.shouldRetryWithProxy(response.status, payload)) {
        this.transportMode = "proxy";
        progress({ transport: "proxy" });
        this.log.warn(t("spotifyGeoBlockProxy"));
        return this.requestWithAuthInternal(
          url,
          init,
          allowRetryOnUnauthorized,
          rateLimitRetryAttempts,
          modeOverride,
        );
      }

      if (isSpotifyGeoBlock(response.status, payload) && !this.canUseProxy()) {
        this.log.warn(t("spotifyGeoBlockNoProxy"));
      }

      const message = buildSpotifyApiErrorMessage(requestDescription, response.status, payload);
      if (response.status === 403 || response.status === 401) throw new SpotifyAccessError(message);
      throw new Error(message);
    }

    return response;
  }

  private async runInRequestQueue<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.requestQueue;
    let release!: () => void;
    this.requestQueue = new Promise<void>((resolve) => {
      release = resolve;
    });

    const run = currentRun();
    if (run?.backup) {
      // Cancellation must not release the next queued request ahead of its predecessor.
      const { signal } = run;
      try {
        await new Promise<void>((resolve, reject) => {
          const cancel = () => reject(signal.reason);
          if (signal.aborted) return cancel();
          signal.addEventListener("abort", cancel, { once: true });
          void previous.then(() => {
            signal.removeEventListener("abort", cancel);
            resolve();
          });
        });
      } catch (error) {
        void previous.then(release);
        throw error;
      }
    } else await previous;

    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async fetchWithTransport(
    url: string,
    init: RequestInit,
    headers: Headers,
    mode: TransportMode,
  ): Promise<Response> {
    const run = currentRun();
    const timeout = AbortSignal.timeout(this.cfg.requestTimeoutMs);
    if (run?.backup) run.signal.throwIfAborted();
    const requestInit: RequestInit = {
      ...init,
      headers,
      signal: run?.backup ? AbortSignal.any([timeout, run.signal]) : timeout,
    };

    if (mode === "proxy" && this.proxyDispatcher) {
      (requestInit as { dispatcher?: unknown }).dispatcher = this.proxyDispatcher;
    }

    this.lastRequestStartedAtEpochMs = Date.now();
    const counter = cycleRequests.getStore();
    if (run?.backup) run.backup.spotifyRequests++;
    else if (counter) counter.count++;
    return this.fetchImpl(url, requestInit);
  }

  private async fetchWithTransportWithRetry(
    url: string,
    init: RequestInit,
    headers: Headers,
    mode: TransportMode,
  ): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= SpotifyClient.TRANSPORT_RETRY_ATTEMPTS; attempt += 1) {
      try {
        return await this.fetchWithTransport(url, init, headers, mode);
      } catch (error) {
        lastError = error;
        if (mode === "proxy" && this.proxyDispatcher && !currentRun()?.signal.aborted) {
          // A fresh tunnel for the retry, even if the previous pool still has idle sockets.
          const previous = this.proxyDispatcher;
          this.proxyDispatcher = new ProxyAgent(this.cfg.spotifyProxyUrl);
          void previous.close().catch(() => undefined);
          currentRun()?.checkProxy?.();
        }
        if (currentRun() || init.method !== "GET") throw error;
        if (attempt < SpotifyClient.TRANSPORT_RETRY_ATTEMPTS) {
          this.log.warn(
            t("spotifyTransportRetry", describeRequest(init.method, url), attempt + 1, (error as Error).message),
          );
          await sleep(SpotifyClient.TRANSPORT_RETRY_DELAY_MS * (attempt + 1));
        }
      }
    }
    throw lastError;
  }

  private canUseProxy(): boolean {
    return this.isProxyConfigured() && Boolean(this.proxyDispatcher);
  }

  private isProxyConfigured(): boolean {
    return this.cfg.spotifyProxyUrl.trim().length > 0;
  }

  private shouldRetryWithProxy(status: number, payload: string): boolean {
    return this.transportMode === "direct" && this.canUseProxy() && isSpotifyGeoBlock(status, payload);
  }

  private async validateConnection(mode: TransportMode): Promise<{ ok: true } | { ok: false; message: string }> {
    try {
      const response = await withSpotifyAttempts(() => this.requestWithAuthInternal(
        "https://api.spotify.com/v1/me",
        { method: "GET" },
        true,
        currentRun()?.status.catalogOnly ? 0 : SpotifyClient.RATE_LIMIT_RETRY_ATTEMPTS,
        mode,
      ));
      const payload = (await response.json()) as Partial<SpotifyCurrentUserResponse>;
      if (!payload.id) {
        return {
          ok: false,
          message: t("spotifyConnectionValidationMissingUserId"),
        };
      }

      const run = currentRun();
      if (run) run.spotifyUserId = payload.id;
      return { ok: true };
    } catch (error) {
      if (error instanceof SpotifyRateLimitError || currentRun()?.signal.aborted) throw error;
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async waitForRequestGap(): Promise<void> {
    const waitMs = this.lastRequestStartedAtEpochMs + this.cfg.minRequestGapMs - Date.now();
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    this.lastRequestStartedAtEpochMs = Date.now();
  }

  private async waitForRateLimitWindow(): Promise<void> {
    const waitMs = Math.max(this.rateLimitedUntilEpochMs, currentRun()?.status.blockedUntil ?? 0) - Date.now();
    if (waitMs <= 0) {
      return;
    }
    await sleep(waitMs);
  }
}

export function normalizeCurrentlyPlaying(payload: SpotifyCurrentlyPlayingResponse): PlaybackSnapshot {
  const rawType = payload.currently_playing_type ?? "unknown";
  const itemType = toItemType(rawType);
  const track = payload.item ?? null;
  const trackId = itemType === "track" ? track?.id ?? null : null;
  const trackUri = itemType === "track" ? track?.uri ?? deriveUriFromTrackId(track?.id) : null;

  return {
    isPlaying: Boolean(payload.is_playing),
    itemType,
    trackId,
    trackUri,
    trackName: itemType === "track" ? track?.name ?? null : null,
    artists:
      itemType === "track"
        ? (track?.artists ?? []).map((artist) => artist.name).filter((name): name is string => Boolean(name))
        : [],
    progressMs: typeof payload.progress_ms === "number" ? payload.progress_ms : null,
    fetchedAtEpochMs: Date.now(),
  };
}

function toItemType(type: string): PlaybackSnapshot["itemType"] {
  if (type === "track" || type === "episode" || type === "ad") {
    return type;
  }
  return "unknown";
}

function deriveUriFromTrackId(trackId: string | undefined): string | null {
  return trackId ? `spotify:track:${trackId}` : null;
}

function isSpotifyGeoBlock(status: number, payload: string): boolean {
  if (status !== 403) {
    return false;
  }

  if (payload.toLowerCase().includes("spotify is unavailable in this country")) {
    return true;
  }

  try {
    const parsed = JSON.parse(payload) as {
      error?: {
        message?: string;
      };
    };
    return parsed.error?.message?.toLowerCase().includes("spotify is unavailable in this country") ?? false;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  const signal = currentRun()?.signal;
  if (signal) return delay(ms, undefined, { signal });
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function describeRequest(method: string | undefined, url: string): string {
  const normalizedMethod = (method ?? "GET").toUpperCase();

  try {
    const parsed = new URL(url);
    return `${normalizedMethod} ${parsed.pathname}`;
  } catch {
    return `${normalizedMethod} ${url}`;
  }
}

function buildSpotifyApiErrorMessage(
  requestDescription: string,
  status: number,
  payload: string,
): string {
  return `Spotify API error during ${requestDescription} (${status}): ${payload}`;
}

function buildSpotifyTransportErrorMessage(
  requestDescription: string,
  error: unknown,
  requestTimeoutMs: number,
): string {
  const message = error instanceof Error ? error.message : String(error);
  const lowerMessage = message.toLowerCase();
  const timeoutLike =
    lowerMessage.includes("aborted due to timeout") ||
    lowerMessage.includes("timeout") ||
    lowerMessage.includes("timed out");

  if (timeoutLike) {
    return `Spotify request ${requestDescription} timed out after ${requestTimeoutMs}ms.`;
  }

  return `Spotify request ${requestDescription} failed before response: ${message}`;
}
