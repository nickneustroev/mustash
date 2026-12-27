import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger, SpotifyClientConfig } from "../src/shared/types.js";
import { SpotifyClient } from "../src/spotify/spotify-client.js";
import { cycleRequests, runs, type Run } from "../src/core/run.js";
import { SpotifyRateLimitError } from "../src/spotify/errors.js";
import type { AuthManager } from "../src/spotify/auth-manager.js";

// The named node:timers/promises import otherwise retains the real clock.
vi.mock("node:timers/promises", async importOriginal => ({
  ...await importOriginal(),
  setTimeout: (ms: number, _: undefined, { signal }: { signal: AbortSignal }) => new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  }),
}));

const log: Logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

const cfg: SpotifyClientConfig = {
  requestTimeoutMs: 5000,
  minRequestGapMs: 25,
  spotifyProxyUrl: "",
};

function createClient(fetchImpl: typeof fetch, overrides: Partial<SpotifyClientConfig> = {}): SpotifyClient {
  const auth = {
    getAccessToken: vi.fn().mockResolvedValue("token"),
    handleUnauthorized: vi.fn().mockResolvedValue(undefined),
  } as unknown as AuthManager;

  return new SpotifyClient(auth, { ...cfg, ...overrides }, log, fetchImpl);
}

function requiredProxyClient() {
  vi.useFakeTimers();
  const controller = new AbortController();
  const fetchImpl = vi.fn<typeof fetch>();
  const client = createClient(fetchImpl, {
    spotifyProxyUrl: "http://127.0.0.1:8888",
    spotifyProxyRequired: true,
  });
  const run = {
    signal: controller.signal,
    log,
    status: {
      phase: "running",
      blockedUntil: 0,
      connections: { proxy: "available", proxyRequired: true, spotify: "available" },
    },
    changed: vi.fn(),
    checkProxy: vi.fn().mockResolvedValue(undefined),
  } as unknown as Run;
  return { client, fetchImpl, run, controller };
}

describe("SpotifyClient rate limiting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries after 429 and honors retry-after before succeeding", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("{}", {
          status: 429,
          headers: {
            "retry-after": "1",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "user-1" }), {
          status: 200,
          headers: {
            "content-type": "application/json",
          },
        }),
      );

    const client = createClient(fetchImpl);
    const counter = { count: 0 };
    const request = cycleRequests.run(counter, () => client.getCurrentUserId());

    await vi.advanceTimersByTimeAsync(1249);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    await expect(request).resolves.toBe("user-1");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(counter.count).toBe(2);
  });

  it("does not automatically repeat a request that exhausted the Spotify quota", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json(
      { error: { status: 429, reason: "QUOTA_EXCEEDED" } },
      { status: 429, headers: { "Retry-After": "7200" } },
    ));
    const client = createClient(fetchImpl);
    await expect(client.getCurrentUserId()).rejects.toMatchObject({ retryAfterSeconds: 7200 });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("quota exceeded"));
  });

  it("serializes concurrent requests and spaces them out", async () => {
    vi.useFakeTimers();
    const startedAt: number[] = [];
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => {
      startedAt.push(Date.now());
      return new Response(JSON.stringify({ id: `user-${startedAt.length}` }), {
        status: 200,
        headers: {
          "content-type": "application/json",
        },
      });
    });

    const client = createClient(fetchImpl);
    const counter = { count: 0 };
    const requests = [
      client.getCurrentUserId(),
      cycleRequests.run(counter, () => client.getCurrentUserId()),
      client.getCurrentUserId(),
    ];

    await vi.runAllTimersAsync();
    expect(counter.count).toBe(1);
    await expect(Promise.all(requests)).resolves.toEqual(["user-1", "user-2", "user-3"]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(startedAt[1] - startedAt[0]).toBeGreaterThanOrEqual(cfg.minRequestGapMs);
    expect(startedAt[2] - startedAt[1]).toBeGreaterThanOrEqual(cfg.minRequestGapMs);
  });

  it("throws SpotifyRateLimitError after retry budget is exhausted", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("{}", {
        status: 429,
        headers: {
          "retry-after": "1",
        },
      }),
    );

    const client = createClient(fetchImpl);
    const request = expect(client.getCurrentUserId()).rejects.toBeInstanceOf(SpotifyRateLimitError);

    await vi.runAllTimersAsync();
    await request;
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("warns with a resume timestamp when retry-after is long", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("{}", {
        status: 429,
        headers: {
          "retry-after": "76814",
        },
      }),
    );

    const client = createClient(fetchImpl);
    const request = expect(client.getCurrentUserId()).rejects.toBeInstanceOf(SpotifyRateLimitError);

    await vi.runAllTimersAsync();
    await request;

    expect(log.warn).toHaveBeenCalledWith(
      expect.stringMatching(/Requests are paused until \d{4}-\d{2}-\d{2}T/),
    );
  });

  it("backs off in the same queue, renews the proxy and reports an outage and recovery once", async () => {
    const { client, fetchImpl, run } = requiredProxyClient();
    const delays = [10, 30, 60, 120, 300, 300];
    for (let i = 0; i < delays.length; i++) {
      fetchImpl.mockRejectedValueOnce(new DOMException("Request timeout", "TimeoutError"));
    }
    fetchImpl
      .mockResolvedValueOnce(Response.json({ id: "user-1" }))
      .mockResolvedValueOnce(Response.json({ id: "user-2" }));

    try {
      const firstRequest = runs.run(run, () => client.getCurrentUserId());
      const queued = runs.run(run, () => client.getCurrentUserId());
      await vi.advanceTimersByTimeAsync(0);
      for (const [index, seconds] of delays.entries()) {
        expect(run.status.spotifyRetryAt).toBe(Date.now() + seconds * 1000);
        expect(run.status.connections).toMatchObject({ proxy: "available", spotify: "no-response" });
        expect(run.checkProxy).toHaveBeenCalledTimes(index + 1);
        expect(log.error).toHaveBeenCalledTimes(1);
        expect(log.info).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
        expect(fetchImpl).toHaveBeenCalledTimes(index + 1);
        await vi.advanceTimersByTimeAsync(1);
      }
      await expect(firstRequest).resolves.toBe("user-1");
      expect(run.status.spotifyRetryAt).toBeUndefined();
      await vi.advanceTimersByTimeAsync(cfg.minRequestGapMs);
      await expect(queued).resolves.toBe("user-2");
      expect(fetchImpl).toHaveBeenCalledTimes(delays.length + 2);
      expect(log.error).toHaveBeenCalledTimes(1);
      expect(log.info).toHaveBeenCalledTimes(1);
      const [first, retry] = fetchImpl.mock.calls.map(([, init]) => (init as { dispatcher?: unknown }).dispatcher);
      expect(first).toBeTruthy();
      expect(retry).toBeTruthy();
      expect(retry).not.toBe(first);
      expect(run.status.connections).toMatchObject({ proxy: "available", spotify: "available" });
    } finally {
      await client.close();
    }
  });

  it("resets the 5xx backoff after recovery and cancels pending retries on stop", async () => {
    const { client, fetchImpl, run, controller } = requiredProxyClient();
    fetchImpl
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("", { status: 502 }))
      .mockResolvedValueOnce(Response.json({ id: "user-1" }))
      .mockResolvedValueOnce(new Response("", { status: 500 }));

    try {
      const request = runs.run(run, () => client.getCurrentUserId());
      await vi.advanceTimersByTimeAsync(10_000);
      expect(run.status.spotifyRetryAt).toBe(Date.now() + 30_000);
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(request).resolves.toBe("user-1");
      expect(run.status.spotifyRetryAt).toBeUndefined();
      await vi.advanceTimersByTimeAsync(cfg.minRequestGapMs);
      const pending = runs.run(run, () => client.getCurrentlyPlaying());
      await vi.advanceTimersByTimeAsync(0);
      expect(run.status.spotifyRetryAt).toBe(Date.now() + 10_000);
      expect(run.checkProxy).not.toHaveBeenCalled();
      const cancelled = expect(pending).rejects.toThrow();
      controller.abort();
      await cancelled;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetchImpl).toHaveBeenCalledTimes(4);
      expect(log.info).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
    }
  });

  it("probes with GET instead of replaying an unconfirmed playlist creation", async () => {
    const { client, fetchImpl, run } = requiredProxyClient();
    fetchImpl.mockRejectedValueOnce(new TypeError("disconnected")).mockResolvedValueOnce(Response.json({ id: "me" }));
    try {
      const request = runs.run(run, () => client.createPlaylist("demo", ""));
      const failed = expect(request).rejects.toThrow("не подтвердил запись");
      await vi.advanceTimersByTimeAsync(10_000);
      await failed;
      expect(fetchImpl.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
        ["https://api.spotify.com/v1/me/playlists", "POST"],
        ["https://api.spotify.com/v1/me", "GET"],
      ]);
    } finally { await client.close(); }
  });

  it.each([401, 403])("limits authorization retries for HTTP %s", async status => {
    vi.useFakeTimers();
    const auth = { getAccessToken: vi.fn(async () => "token"), handleUnauthorized: vi.fn(async () => {}) };
    const network = vi.fn(async () => new Response("denied", { status }));
    const client = new SpotifyClient(auth as unknown as AuthManager, cfg, log, network);
    const result = expect(client.getCurrentlyPlaying()).rejects.toThrow(String(status));
    await vi.advanceTimersByTimeAsync(60_000);
    await result;
    expect(auth.handleUnauthorized).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
    expect(network).toHaveBeenCalledTimes(status === 401 ? 2 : 1);
  });

  it("uses configured proxy when startup validation succeeds", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      expect(init && "dispatcher" in init && init.dispatcher).toBeTruthy();
      return new Response(JSON.stringify({ id: "user-1" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
        },
      });
    });

    const client = createClient(fetchImpl, {
      spotifyProxyUrl: "http://user:pass@127.0.0.1:8080",
    });

    await expect(client.initializeTransport()).resolves.toBeUndefined();
    await expect(client.getCurrentUserId()).resolves.toBe("user-1");
    expect(log.info).toHaveBeenCalledWith("A proxy is configured and validated, so it will be used.");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("falls back to direct connection when configured proxy validation fails", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      if (init && "dispatcher" in init && init.dispatcher) {
        throw new Error("proxy unreachable");
      }

      return new Response(JSON.stringify({ id: "user-1" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
        },
      });
    });

    const client = createClient(fetchImpl, {
      spotifyProxyUrl: "http://user:pass@127.0.0.1:8080",
    });

    await expect(client.initializeTransport()).resolves.toBeUndefined();
    await expect(client.getCurrentUserId()).resolves.toBe("user-1");
    expect(log.warn).toHaveBeenCalledWith(
      "A proxy is configured but not working, so a direct connection will be used. Reason: Spotify request GET /v1/me failed before response: proxy unreachable",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it("stops startup when direct Spotify connection is not fully available", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('{"error":{"message":"Spotify is unavailable in this country"}}', {
        status: 403,
        headers: {
          "content-type": "application/json",
        },
      }),
    );

    const client = createClient(fetchImpl);

    await expect(client.initializeTransport()).rejects.toThrow(
      "Direct Spotify connection validation failed. Spotify is not responding fully or access is region-blocked. The application is stopping.",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("creates playlists through POST /v1/me/playlists", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ id: "playlist-1", name: "Test" }), {
        status: 201,
        headers: {
          "content-type": "application/json",
        },
      }),
    );

    const client = createClient(fetchImpl);
    await expect(client.createPlaylist("Test", "Description", true)).resolves.toEqual({
      id: "playlist-1",
      name: "Test",
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.spotify.com/v1/me/playlists",
      expect.objectContaining({
        method: "POST",
      }),
    );
  });

  it("replaces playlist items through /items endpoints", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response("{}", {
          status: 200,
          headers: {
            "content-type": "application/json",
          },
        }),
      );

    const client = createClient(fetchImpl);
    await expect(
      client.replacePlaylistItems("playlist-1", ["spotify:track:a", "spotify:track:b"]),
    ).resolves.toBeUndefined();

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.spotify.com/v1/playlists/playlist-1/items",
      expect.objectContaining({
        method: "PUT",
      }),
    );
  });

  it("loads playlist items across pages and normalizes missing data", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                added_at: "2026-01-02T03:04:05Z",
                item: { uri: "spotify:track:uri-a" },
              },
              {
                added_at: "not-a-date",
                item: { id: "id-b" },
              },
              {
                added_at: "2026-02-01T00:00:00Z",
                item: null,
              },
            ],
            next: "https://api.spotify.com/v1/playlists/playlist-1/items?offset=50",
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                added_at: null,
                track: { uri: "spotify:track:uri-c" },
              },
            ],
            next: null,
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
            },
          },
        ),
      );

    const client = createClient(fetchImpl);

    await expect(client.getPlaylistItems("playlist-1")).resolves.toEqual([
      { trackUri: "spotify:track:uri-a", addedAt: new Date("2026-01-02T03:04:05Z") },
      { trackUri: "spotify:track:id-b", addedAt: null },
      { trackUri: "spotify:track:uri-c", addedAt: null },
    ]);

    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      "https://api.spotify.com/v1/playlists/playlist-1/items?limit=50&fields=next,items(added_at,item(id,uri))",
      expect.objectContaining({
        method: "GET",
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.spotify.com/v1/playlists/playlist-1/items?offset=50",
      expect.objectContaining({
        method: "GET",
      }),
    );
  });
});
