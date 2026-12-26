import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDiagnosticLog } from "../src/core/diagnostic-log.js";
import { logger } from "../src/core/logger.js";

let root: string;

beforeEach(() => {
  mkdirSync("temp", { recursive: true });
  root = mkdtempSync(join("temp", "diagnostic-log-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it("writes JSON lines in order and skips entries that cannot be serialized", async () => {
  const directory = join(root, "logs");
  const log = createDiagnosticLog(directory);
  log({ id: 1, reason: "a\nb" });
  log({ unsupported: 1n });
  log({ id: 2 });
  await vi.waitFor(() => {
    expect(readFileSync(join(directory, "network.jsonl"), "utf8")).toBe(
      '{"id":1,"reason":"a\\nb"}\n{"id":2}\n',
    );
  });
});

it("rotates before exceeding 5 MiB and replaces the previous archive", async () => {
  const current = join(root, "network.jsonl");
  const previous = join(root, "network.1.jsonl");
  writeFileSync(previous, "old");
  writeFileSync(current, "recent");
  const line = '{"name":"прокси"}\n';
  const size = 5 * 1024 * 1024 - line.length;
  truncateSync(current, size);
  createDiagnosticLog(root)({ name: "прокси" });
  await vi.waitFor(() => {
    expect(statSync(previous).size).toBe(size);
    expect(readFileSync(current, "utf8")).toBe(line);
  });
});

it("limits warnings on disk errors without exposing entry data", async () => {
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  const file = join(root, "file");
  writeFileSync(file, "");
  const log = createDiagnosticLog(file);
  log({ reason: "private" });
  log({ reason: "private" });
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
});
