import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import { ProxyAgent } from "undici";
import { spotifyEndpoint } from "../shared/spotify-stats.js";
import { inspectSpotifyFailure } from "../spotify/errors.js";
import type { SpotifyStats } from "./spotify-stats.js";

const attempts = new AsyncLocalStorage<{ requestId: string; count: number }>();
export function withSpotifyAttempts<T>(fn: () => T) {
  return attempts.run({ requestId: randomUUID(), count: 0 }, fn);
}

class Trace {
  readonly start = performance.now();
  private since = this.start;
  readonly times: Record<string, number> = {};
  reusedSocket?: boolean;
  constructor(public stage: string) {}

  advance(next: string) {
    const now = performance.now();
    const key = this.stage + "Ms";
    this.times[key] = (this.times[key] ?? 0) + Math.round(now - this.since);
    this.stage = next;
    this.since = now;
  }
}

const active = new AsyncLocalStorage<Trace>();
// Socket callbacks can run in the context of an earlier request on the pool.
const requests = new WeakMap<object, Trace>();
const sockets = new WeakSet<object>();
type Event = { request: { method: string }; socket: object };
subscribe("undici:request:create", message => {
  const trace = active.getStore();
  if (trace) requests.set((message as Event).request, trace);
});
subscribe("undici:client:sendHeaders", message => {
  const { request, socket } = message as Event;
  const trace = requests.get(request);
  if (!trace) return;
  if (request.method === "CONNECT") return trace.advance("tunnel");
  trace.reusedSocket = sockets.has(socket);
  sockets.add(socket);
  trace.advance("send");
});
subscribe("undici:proxy:connected", () => active.getStore()?.advance("tls"));
subscribe("undici:request:bodySent", message => {
  const { request } = message as Event;
  if (request.method !== "CONNECT") requests.get(request)?.advance("waitHeaders");
});

// Only retain known technical codes. Messages and URLs may contain credentials.
function failure(error: unknown) {
  let errorCode = "UnknownError";
  let httpStatus: number | undefined;
  for (let depth = 0; depth < 8 && error instanceof Error; depth++) {
    const { code, statusCode } = error as NodeJS.ErrnoException & { statusCode?: number };
    const proxyStatus = /^Proxy response \((\d{3})\)/.exec(error.message);
    if (proxyStatus) httpStatus = Number(proxyStatus[1]);
    if (typeof statusCode === "number") httpStatus = statusCode;
    if (typeof code === "string" && /^(?:E[A-Z0-9_]{2,48}|UND_ERR_[A-Z_]{1,48}|[0-9A-Z]{5}|CERT_[A-Z_]+|DEPTH_ZERO_SELF_SIGNED_CERT)$/.test(code)) errorCode = code;
    else if (["TimeoutError", "AbortError", "TypeError"].includes(error.name)) errorCode = error.name;
    error = error.cause ?? (error instanceof AggregateError ? error.errors[0] : undefined);
  }
  return { errorCode, httpStatus };
}

export class NetworkDiagnostics {
  constructor(private readonly write: (entry: Record<string, unknown>) => void,
    private readonly detailed: () => boolean = () => false,
    private readonly stats?: SpotifyStats) {}

  private async measure<T>(stage: string, fields: Record<string, unknown>, run: () => Promise<T>,
    status: (value: T) => number, expected401 = false,
    inspect?: (value: T) => Promise<Record<string, unknown>>): Promise<T> {
    const trace = new Trace(stage);
    const time = new Date().toISOString();
    const finish = (result: Record<string, unknown>) => {
      const last = trace.stage;
      trace.advance("done");
      this.write({ time, ...fields, ...result, stage: last, elapsedMs: Math.round(performance.now() - trace.start),
        reusedSocket: trace.reusedSocket, ...trace.times });
    };
    let value: T;
    try {
      value = await active.run(trace, run);
    } catch (error) {
      finish({ ok: false, ...failure(error) });
      throw error;
    }
    const httpStatus = status(value);
    const ok = httpStatus < 400 || (expected401 && httpStatus === 401);
    if (!ok || this.detailed() || Number(fields.attempt) > 1) {
      const details = !ok && inspect ? await inspect(value) : {};
      const usage = httpStatus === 429 ? this.stats?.snapshot() : undefined;
      finish({ ok, httpStatus: httpStatus || undefined, ...details, ...(usage && { usage }) });
    }
    return value;
  }

  probe(service: "proxy" | "database", run: () => Promise<void>) {
    const proxy = service === "proxy";
    return this.measure(proxy ? "proxyConnect" : "database", { service, operation: proxy ? "CONNECT" : "SELECT 1",
      attempt: 1, retries: 0 }, run, () => proxy ? 200 : 0);
  }

  wrap(network: typeof fetch, probe = false): typeof fetch {
    return (input, init) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      const oauth = url.hostname === "accounts.spotify.com";
      const group = attempts.getStore();
      const attempt = group ? ++group.count : 1;
      const proxy = !!init && "dispatcher" in init && init.dispatcher instanceof ProxyAgent;
      const rawMethod = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
      const method = ["GET", "POST", "PUT", "DELETE", "PATCH"].includes(rawMethod) ? rawMethod : "other";
      const operation = probe ? "availability" : oauth ? "/api/token" : spotifyEndpoint(url.pathname);
      const name = method + " " + operation;
      this.stats?.record(name);
      return this.measure(proxy ? "proxyConnect" : "connect", {
        service: oauth ? "spotify-oauth" : "spotify", method, operation,
        route: proxy ? "proxy" : "direct", requestId: group?.requestId ?? randomUUID(), attempt, retries: attempt - 1,
      }, () => network(input, init), response => response.status, probe,
      response => inspectSpotifyFailure(response, name));
    };
  }
}
