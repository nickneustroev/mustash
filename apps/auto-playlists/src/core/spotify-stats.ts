import { readFileSync, statSync } from "node:fs";
import { appendFile, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { knownOperation, type SpotifyStatsSnapshot } from "../shared/spotify-stats.js";

const hourMs = 3_600_000;
const dayMs = 24 * hourMs;
const maxBytes = 16 * 1024 * 1024;

// Each operation has a sorted list of timestamps. Reading the dashboard needs
// two binary searches per operation, even after a day of frequent polling.
function countAfter(times: number[], cutoff: number) {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (times[mid]! <= cutoff) low = mid + 1;
    else high = mid;
  }
  return times.length - low;
}

export class SpotifyStats {
  private readonly file: string;
  private readonly times = new Map<string, number[]>();
  private since = Date.now();
  private storageError = false;
  private pending = Promise.resolve();
  private queued = false;
  private buffer = "";
  private bytes = 0;
  private compactAt = 0;
  private retryAt = 0;

  constructor(private readonly directory: string) {
    this.file = join(directory, "spotify-requests.log");
    const now = this.since;
    try {
      this.bytes = statSync(this.file).size;
      if (this.bytes > maxBytes) throw new Error("Oversized history");
      const [header, ...lines] = readFileSync(this.file, "utf8").split("\n");
      if (!header || !Number.isSafeInteger(+header) || +header < 0 || +header > now) throw new Error("Invalid history");
      this.since = +header;
      for (const line of lines) {
        if (!line) continue;
        const separator = line.indexOf(" ");
        const time = Number(line.slice(0, separator));
        const operation = line.slice(separator + 1);
        if (separator <= 0 || !Number.isSafeInteger(time) || time < this.since || time > now || !knownOperation.test(operation)) {
          this.storageError = true;
          continue;
        }
        if (time > now - dayMs) this.add(operation, time);
      }
    } catch (error) {
      this.storageError = (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  private add(operation: string, time: number) {
    const times = this.times.get(operation) ?? [];
    if (time < (times.at(-1) ?? 0)) times.splice(times.length - countAfter(times, time), 0, time);
    else times.push(time);
    this.times.set(operation, times);
  }

  record(operation: string): void {
    const now = Date.now();
    if (!knownOperation.test(operation)) operation = "other /other";
    this.add(operation, now);
    if (now < this.retryAt) return;
    this.buffer += `${now} ${operation}\n`;
    if (this.queued) return;
    this.queued = true;
    this.pending = this.pending.then(() => this.save());
  }

  private async save() {
    this.queued = false;
    let data = this.buffer;
    this.buffer = "";
    const now = Date.now();
    const compact = now >= this.compactAt || this.bytes + data.length > maxBytes;
    try {
      // Rewrite atomically on the first write after startup and once a day.
      // Later writes only append attempts received since the last batch.
      if (compact) {
        data = this.since + "\n";
        for (const [operation, times] of this.times) {
          const retained = times.filter(time => time > now - dayMs);
          this.times.set(operation, retained);
          for (const time of retained) data += `${time} ${operation}\n`;
        }
        if (data.length > maxBytes) throw new Error("Oversized history");
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        await writeFile(this.file + ".tmp", data, { mode: 0o600 });
        await rename(this.file + ".tmp", this.file);
        this.bytes = data.length;
        this.compactAt = now + dayMs;
      } else {
        await appendFile(this.file, data, { mode: 0o600 });
        this.bytes += data.length;
      }
      this.storageError = false;
    } catch {
      this.storageError = true;
      this.retryAt = now + 60_000;
      this.compactAt = 0;
    }
  }

  async flush(): Promise<void> {
    await this.pending;
  }

  snapshot(): SpotifyStatsSnapshot {
    const now = Date.now();
    let hour = 0;
    let day = 0;
    const operations = [];
    for (const [operation, times] of this.times) {
      const recent = countAfter(times, now - dayMs);
      if (!recent) continue;
      const lastHour = countAfter(times, now - hourMs);
      day += recent;
      hour += lastHour;
      operations.push({ operation, hour: lastHour, day: recent });
    }
    operations.sort((a, b) => b.day - a.day || b.hour - a.hour || a.operation.localeCompare(b.operation));
    return { since: this.since, hour, day, operations, storageError: this.storageError };
  }
}
