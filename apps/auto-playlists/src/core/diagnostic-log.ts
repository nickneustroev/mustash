import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { logger } from "./logger.js";

const maxBytes = 5 * 1024 * 1024;

export function createDiagnosticLog(directory: string): (entry: Record<string, unknown>) => void {
  const current = join(directory, "network.jsonl");
  const previous = join(directory, "network.1.jsonl");
  let pending = Promise.resolve();
  let queuedBytes = 0;
  let retryAt = 0;

  return (entry) => {
    if (Date.now() < retryAt) return;
    let line: string;
    try {
      const json = JSON.stringify(entry);
      if (!json) return;
      line = json + "\n";
    } catch {
      return;
    }
    const bytes = Buffer.byteLength(line);
    if (queuedBytes + bytes > maxBytes) return;
    queuedBytes += bytes;
    pending = pending.then(async () => {
      try {
        if (Date.now() < retryAt) return;
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const size = await stat(current).then(
          (file) => file.size,
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return 0;
            throw error;
          },
        );
        if (size + bytes > maxBytes) await rename(current, previous);
        await appendFile(current, line, { mode: 0o600 });
      } catch {
        retryAt = Date.now() + 60_000;
        logger.warn("Не удалось записать журнал сетевых запросов. Повторим через минуту.");
      } finally {
        queuedBytes -= bytes;
      }
    });
  };
}
