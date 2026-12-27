import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { configSchema, parseConfig } from "../core/config.js";
import { spotifyLimitSchema, type SpotifyLimit } from "../shared/spotify-stats.js";

export type Field = keyof typeof configSchema.shape;
type Values = Partial<Record<Field, string>>;
export const keys = configSchema.keyof().options;
const secrets = new Set<Field>(["SPOTIFY_CLIENT_SECRET", "SPOTIFY_PROXY_URL", "DATABASE_URL"]);
const overrides = z.partialRecord(configSchema.keyof(), z.string());
const persisted = z.object({
  values: overrides,
  enabled: z.boolean().optional(),
  blockedUntil: z.number().default(0),
  lastLimit: spotifyLimitSchema.optional().catch(undefined),
  revision: z.number().int().default(0),
});
export const changes = z.object({
  revision: z.number().int(),
  values: z.partialRecord(configSchema.keyof(), z.string().max(65536).nullable()),
}).strict();

export class InputError extends Error {
  constructor(message: string, readonly fields: Values = {}) {
    super(message);
  }
}

function validateUrl(key: Field, value: string) {
  if (!value) return;
  const protocols = key === "DATABASE_URL" ? ["postgres:", "postgresql:"] : ["http:", "https:"];
  const url = new URL(value);
  if (!protocols.includes(url.protocol) || !url.hostname) throw new Error();
  if (key === "SPOTIFY_REDIRECT_URI" && (url.username || url.password || url.search || url.hash)) {
    throw new Error();
  }
}

export class Settings {
  private record: z.output<typeof persisted>;
  private readonly base: Values = {};
  private readonly launchFlags: Record<string, string> = {};

  constructor(private readonly file: string, env: NodeJS.ProcessEnv, private readonly port: number) {
    for (const flag of ["MUSTASH_CLI", "MUSTASH_SETUP"]) {
      if (env[flag] !== undefined) this.launchFlags[flag] = env[flag];
    }
    for (const key of keys) {
      const value = env[key];
      if (value !== undefined) this.base[key] = value;
    }
    try {
      this.record = persisted.parse(JSON.parse(readFileSync(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error("Не удалось прочитать настройки Mustash. Проверьте файл " + file);
      }
      this.record = { values: {}, blockedUntil: 0, revision: 0 };
    }
  }

  get enabled() { return this.record.enabled; }
  get databaseUrl() { return this.merged.DATABASE_URL?.trim(); }
  get proxyUrl() { return this.merged.SPOTIFY_PROXY_URL?.trim() || ""; }
  get proxyRequired() { return this.merged.SPOTIFY_PROXY_REQUIRED === "true"; }
  get detailedDiagnostics() { return this.merged.NETWORK_DIAGNOSTICS === "true"; }
  get stateFile() { return join(dirname(this.file), "app-state.json"); }
  get blockedUntil() { return this.record.blockedUntil; }
  get lastLimit() { return this.record.lastLimit; }
  // Only for the dedicated ENV view. Never include these in view(), logs or SSE.
  launchEnvironment() { return { ...this.base, ...this.launchFlags }; }
  private get merged() { return { ...this.base, ...this.record.values }; }

  private write(patch: Partial<typeof this.record>) {
    const next = { ...this.record, ...patch };
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = this.file + "." + process.pid + ".tmp";
    writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    renameSync(temp, this.file);
    this.record = next;
  }

  setEnabled(enabled: boolean) { this.write({ enabled }); }
  block(blockedUntil: number, lastLimit?: SpotifyLimit) {
    // Keep the pause in this process even when persisting it fails.
    const pause = { blockedUntil, lastLimit };
    Object.assign(this.record, pause);
    this.write(pause);
  }

  private errors(input: Values, forStart: boolean) {
    const errors: Values = {};
    for (const key of keys) {
      const value = input[key]?.trim();
      if (!value && (key === "SPOTIFY_CLIENT_ID" || key === "SPOTIFY_CLIENT_SECRET")) {
        if (forStart) errors[key] = "Заполните для запуска";
        continue;
      }
      try {
        if (value && ["SPOTIFY_REDIRECT_URI", "SPOTIFY_PROXY_URL", "DATABASE_URL"].includes(key)) {
          validateUrl(key, value);
        }
        const parsed = configSchema.shape[key].parse(input[key]);
        if (typeof parsed === "number" && parsed > 2147483647) throw new Error();
      } catch {
        errors[key] = "Проверьте формат и допустимые значения";
      }
    }
    if (input.SPOTIFY_PROXY_REQUIRED === "true" && !input.SPOTIFY_PROXY_URL?.trim()) {
      errors.SPOTIFY_PROXY_URL = "Укажите адрес обязательного прокси";
    }
    if (!errors.SPOTIFY_REDIRECT_URI) {
      const uri = configSchema.shape.SPOTIFY_REDIRECT_URI.parse(input.SPOTIFY_REDIRECT_URI);
      if ((Number(input.PORT) || Number(new URL(uri).port) || 3000) === this.port) {
        errors.PORT = "Этот порт занят панелью Mustash";
      }
    }
    return errors;
  }

  config() {
    const errors = this.errors(this.merged, true);
    if (Object.keys(errors).length) throw new InputError("Проверьте настройки подключения — " + Object.keys(errors).join(", "), errors);
    return parseConfig(this.merged);
  }

  save(payload: unknown) {
    const parsed = changes.safeParse(payload);
    if (!parsed.success) throw new InputError("Неверные параметры запроса");
    if (parsed.data.revision !== this.record.revision) {
      throw new InputError("Настройки изменились в другой вкладке. Обновите страницу.");
    }
    const values = { ...this.record.values };
    for (const key of keys) {
      const value = parsed.data.values[key];
      if (value === null) delete values[key];
      else if (value !== undefined) values[key] = value;
    }
    const errors = this.errors({ ...this.base, ...values }, this.enabled === true);
    if (Object.keys(errors).length) throw new InputError("Проверьте выделенные поля", errors);
    this.write({ values, revision: this.record.revision + 1, enabled: this.enabled ?? false });
    const changed = parsed.data.values;
    return {
      diagnosticsOnly: Object.keys(changed).length === 1 && "NETWORK_DIAGNOSTICS" in changed,
      connectionChanged: "SPOTIFY_CLIENT_ID" in changed || "SPOTIFY_CLIENT_SECRET" in changed ||
        "SPOTIFY_REDIRECT_URI" in changed || "DATABASE_URL" in changed,
      databaseChanged: "DATABASE_URL" in changed,
      proxyChanged: "SPOTIFY_PROXY_URL" in changed || "SPOTIFY_PROXY_REQUIRED" in changed,
    };
  }

  connection() {
    const input = this.merged;
    const values: Values = {};
    for (const key of secrets) values[key] = input[key] ?? "";
    return { values, revision: this.record.revision };
  }

  view() {
    const input = this.merged;
    const errors = this.errors(input, true);
    const values: Values = {};
    const sources: Values = {};
    const hidden: Field[] = [];
    for (const key of keys) {
      sources[key] = key in this.record.values ? "Панель" : key in this.base ? "ENV" : "По умолчанию";
      if (secrets.has(key)) {
        if (input[key]?.trim()) hidden.push(key);
        values[key] = "";
        continue;
      }
      const raw = input[key];
      if (key === "SPOTIFY_REDIRECT_URI" && errors[key]) {
        values[key] = "";
      } else if (key === "TRACK_MONITORING_ENABLED") {
        values[key] = String(configSchema.shape[key].parse(raw));
      } else if (raw?.trim()) {
        values[key] = raw;
      } else {
        const result = configSchema.shape[key].safeParse(undefined);
        values[key] = result.success && !Array.isArray(result.data) ? String(result.data ?? "") : "";
      }
    }
    return { values, hidden, sources, revision: this.record.revision, errors };
  }
}
