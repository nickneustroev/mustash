import { AsyncLocalStorage } from "node:async_hooks";
import type { AppConfig } from "./config.js";
import type { Logger, PlaybackSnapshot } from "../shared/types.js";

export interface Cycle {
  phase: "queued" | "running" | "done" | "error";
  total: number;
  updated?: number;
  operations?: number;
  at?: number;
}

export interface Status {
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
  error?: string;
}

export interface Run {
  config: AppConfig;
  stateFile: string;
  signal: AbortSignal;
  log: Logger;
  fetch: typeof fetch;
  interactive: boolean;
  status: Status;
  changed(): void;
  blocked(until: number): void;
}

// Bind a configuration snapshot to the Nest context and all timers it creates.
// The HTTP listener stays outside it, including while a worker is draining.
export const runs = new AsyncLocalStorage<Run>();
export const currentRun = () => runs.getStore();

export function progress(patch: Partial<Status>): void {
  const run = currentRun();
  if (!run || run.signal.aborted) return;
  Object.assign(run.status, patch);
  run.changed();
}
