import { setTimeout as delay } from "node:timers/promises";
import { currentRun } from "../core/run.js";
import type { Logger } from "../shared/types.js";
import { recordRateLimit } from "./errors.js";

const pauses = [10, 30, 60, 120];

// Keep the single Spotify request queue slot until recovery. OAuth refresh runs
// inside that slot, or during startup before any background jobs can start.
export async function recoverSpotify(
  request: () => Promise<Response>,
  log: Logger,
  probe = request,
): Promise<Response> {
  const run = currentRun();
  if (!run || (run.status.catalogOnly && !run.backup)) return request();
  const { status, signal } = run;
  let failures = 0;
  try {
    for (;;) {
      let response: Response | undefined;
      try {
        response = await (failures ? probe : request)();
      } catch (error) {
        if (signal.aborted) throw error;
      }
      if (response && (response.ok || response.status < 500)) {
        if (!failures) return response;
        status.connections.spotify = response.ok ? "available" : "reachable";
        if (response.ok) log.info("Соединение со Spotify восстановлено. Работа продолжена.");
        else log.info("Spotify снова отвечает. Сервер отклонил запрос (HTTP " + response.status + ").");
        if (probe === request) return response;
        if (response.status === 429) await recordRateLimit(response);
        else void response.body?.cancel().catch(() => undefined);
        throw new UnconfirmedWrite();
      }
      signal.throwIfAborted();
      void response?.body?.cancel().catch(() => undefined);
      status.connections.spotify = response ? "unavailable" : "no-response";
      const wait = (pauses[failures] ?? 300) * 1000;
      status.spotifyRetryAt = Date.now() + wait;
      if (failures === 0) log.error("Spotify недоступен. Автоматические запросы приостановлены.");
      failures++;
      run.changed();
      await delay(wait, undefined, { signal });
      signal.throwIfAborted();
    }
  } finally {
    if (failures) {
      delete status.spotifyRetryAt;
      run.changed();
    }
  }
}

export class UnconfirmedWrite extends Error {
  constructor() {
    super("Spotify не подтвердил запись. Чтобы избежать дубликатов, запрос не повторён.");
  }
}
