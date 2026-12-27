import { AsyncLocalStorage } from "node:async_hooks";
import type { RequestListener } from "node:http";
import type { BackupProgress } from "../shared/backup.js";
import type { SpotifyLimit } from "../shared/spotify-stats.js";
import type { AppConfig } from "./config.js";
import type { SyncSchedule } from "../runtime/sync-schedule.js";
import type { Logger, PlaybackSnapshot } from "../shared/types.js";

export interface Cycle {
  phase: "queued" | "running" | "done" | "error";
  total: number;
  updated?: number;
  spotifyRequests?: number;
  at?: number;
  playlistNames?: string[];
  lastSuccessAt?: number;
  nextAt?: number;
}

export type Availability = "absent" | "checking" | "available" | "unavailable";
export interface Connections {
  database: Availability;
  proxy: Availability;
  proxyRequired: boolean;
  spotify: "unknown" | "checking" | "reachable" | "available" | "unavailable" | "no-response";
}

export interface Status {
  connections: Connections;
  catalogOnly?: boolean;
  phase: "stopped" | "starting" | "authorizing" | "running" | "stopping" | "error";
  authenticated: boolean;
  transport: "direct" | "proxy" | null;
  database: boolean;
  track?: PlaybackSnapshot | null;
  polledAt?: number;
  pollFailed?: boolean;
  cycles: Record<string, Cycle>;
  blockedUntil: number;
  limitKind?: SpotifyLimit["kind"];
  spotifyRetryAt?: number;
  error?: string;
}

export interface Run {
  panelOAuth?: { origin: string; pending?: { authorizeUrl: string; callback: RequestListener } };
  spotifyUserId?: string;
  schedule?: SyncSchedule;
  syncGroups?: Map<string, () => boolean>;
  backup?: BackupProgress;
  config: AppConfig;
  stateFile: string;
  signal: AbortSignal;
  log: Logger;
  fetch: typeof fetch;
  interactive: boolean;
  status: Status;
  changed(): void;
  diagnostic?(entry: Record<string, unknown>): void;
  checkProxy?(): void;
  blocked(until: number, limit?: SpotifyLimit): void;
}

// Bind a configuration snapshot to the Nest context and all timers it creates.
// The HTTP listener stays outside it, including while a worker is draining.
export const runs = new AsyncLocalStorage<Run>();
// Only requests issued by this cycle, excluding concurrent playback and catalog calls.
export const cycleRequests = new AsyncLocalStorage<{ count: number }>();
export const currentRun = () => runs.getStore();

export function progress(patch: Partial<Status>): void {
  const run = currentRun();
  if (!run || run.signal.aborted) return;
  Object.assign(run.status, patch);
  run.changed();
}

export function connectionProgress(patch: Partial<Connections>): void {
  const run = currentRun();
  if (!run || run.signal.aborted) return;
  const state = run.status.connections;
  if (Object.keys(patch).every(key => state[key as keyof Connections] === patch[key as keyof Connections])) return;
  Object.assign(state, patch);
  run.changed();
}
