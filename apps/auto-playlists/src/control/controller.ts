import { EventEmitter } from "node:events";
import { dirname, resolve } from "node:path";
import { BackupJob } from "./backup-job.js";
import { BackupStore } from "./backup-store.js";
import type { BackupProgress } from "../shared/backup.js";
import { createDiagnosticLog } from "../core/diagnostic-log.js";
import { NetworkDiagnostics } from "../core/network-diagnostics.js";
import { SpotifyStats } from "../core/spotify-stats.js";
import type { SpotifyLimit, SpotifyStatsSnapshot } from "../shared/spotify-stats.js";
import { setTimeout as delay } from "node:timers/promises";
import type { INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { AppModule } from "../core/app.module.js";
import { SPOTIFY_CLIENT } from "../core/nest.tokens.js";
import type { SpotifyClient } from "../spotify/spotify-client.js";
import { SpotifyRateLimitError } from "../spotify/errors.js";
import type { PlaylistOption } from "../shared/playlist-ref.js";
import { logger } from "../core/logger.js";
import { connectionProgress, runs, type Connections, type Run, type Status } from "../core/run.js";
import { initLocale } from "../i18n/index.js";
import { AutoPlaylistsOrchestratorService } from "../runtime/auto-playlists-orchestrator.service.js";
import type { Logger } from "../shared/types.js";
import { InputError, type Settings } from "./settings.js";
import { checks } from "./availability.js";

type Entry = { level: keyof Logger; time: number; message: string };

function stopped(settings: Settings, connections: Connections): Status {
  return { phase: "stopped", authenticated: false, transport: null, database: false, cycles: {}, connections,
    blockedUntil: settings.blockedUntil, ...(settings.lastLimit && { limitKind: settings.lastLimit.kind }) };
}

export class Controller {
  panelOAuth: Run["panelOAuth"];
  readonly events = new EventEmitter();
  readonly journal: Entry[] = [];
  status: Status;
  private active?: { abort: AbortController; ready: Promise<void>; run: Run } | undefined;
  private spotify: SpotifyClient | undefined;
  private catalog: PlaylistOption[] | null = null;
  private loading: Promise<PlaylistOption[]> | undefined;
  private backup: BackupJob | undefined;
  private backupWork: Promise<void> | undefined;
  private busy = false;
  private closing = false;
  private stopping?: Promise<void> | undefined;
  private panelStarted = false;
  private checkingNetwork?: AbortController;
  private proxyRetry: NodeJS.Timeout | undefined;
  private databaseCheck = 0;
  private readonly diagnostic: ReturnType<typeof createDiagnosticLog>;
  private readonly diagnostics: NetworkDiagnostics;
  private readonly stats: SpotifyStats;
  private readonly network: typeof fetch;
  private readonly availabilityFetch: typeof fetch;

  // Use the same Undici release for fetch and ProxyAgent, including token requests.
  constructor(readonly settings: Settings, network = undiciFetch as unknown as typeof fetch,
    private readonly probes = checks, readonly backups = new BackupStore(resolve("backups"))) {
    const directory = dirname(settings.stateFile);
    this.diagnostic = createDiagnosticLog(directory);
    this.stats = new SpotifyStats(directory);
    this.diagnostics = new NetworkDiagnostics(this.diagnostic, () => settings.detailedDiagnostics, this.stats);
    this.network = this.diagnostics.wrap(network);
    this.availabilityFetch = this.diagnostics.wrap(network, true);
    this.status = stopped(settings, {
      database: settings.databaseUrl ? "checking" : "absent",
      proxy: settings.proxyUrl ? "checking" : "absent",
      proxyRequired: settings.proxyRequired, spotify: "unknown",
    });
  }

  private notify = () => { this.events.emit("status", this.status); };

  spotifyStats(): SpotifyStatsSnapshot {
    const { lastLimit } = this.settings;
    return { ...this.stats.snapshot(), ...(lastLimit && { lastLimit }) };
  }

  private blockSpotify(status: Status, until: number, limit?: SpotifyLimit) {
    status.blockedUntil = until;
    status.limitKind = limit?.kind ?? "unknown";
    for (const cycle of Object.values(status.cycles)) {
      if (cycle.nextAt && cycle.nextAt < until) cycle.nextAt = until;
    }
    try { this.settings.block(until, limit); }
    catch { this.log("error", "Не удалось сохранить срок ограничения Spotify"); }
    this.notify();
  }

  private async checkDatabase() {
    const id = ++this.databaseCheck;
    const address = this.settings.databaseUrl;
    const state = this.status.connections;
    state.database = address ? "checking" : "absent";
    this.notify();
    if (!address) return;
    const ok = await this.diagnostics.probe("database", () => this.probes.database(address)).then(() => true, () => false);
    if (this.closing || id !== this.databaseCheck || state.database !== "checking") return;
    state.database = ok ? "available" : "unavailable";
    this.notify();
  }

  private async probeProxy(address: string, signal: AbortSignal) {
    const state = this.status.connections;
    const previous = state.proxy;
    const ok = await this.diagnostics.probe("proxy", () => this.probes.proxy(address, signal)).then(() => true, () => false);
    // A real response through this proxy takes precedence over a delayed probe.
    if (signal.aborted || this.closing || state.proxy !== previous || address !== this.settings.proxyUrl) return;
    state.proxy = ok ? "available" : "unavailable";
    clearTimeout(this.proxyRetry);
    if (!ok && this.panelStarted) {
      this.proxyRetry = setTimeout(() => {
        if (!signal.aborted && state.proxy === "unavailable") void this.probeProxy(address, signal);
      }, 30_000).unref();
    }
    this.notify();
    return ok;
  }

  private async checkNetwork(workerStarting = false) {
    clearTimeout(this.proxyRetry);
    this.checkingNetwork?.abort();
    this.checkingNetwork = new AbortController();
    const { signal } = this.checkingNetwork;
    const state = this.status.connections;
    const address = this.settings.proxyUrl;
    state.proxyRequired = this.settings.proxyRequired;
    state.proxy = address ? "checking" : "absent";
    state.spotify = this.settings.blockedUntil > Date.now() || workerStarting ? "unknown" : "checking";
    this.notify();
    const proxyAvailable = address ? await this.probeProxy(address, signal) : false;
    if (signal.aborted || proxyAvailable === undefined) return;
    if (state.proxyRequired && !proxyAvailable) {
      state.spotify = "unknown";
      this.notify();
      return;
    }
    // A worker already validates the authenticated profile through its own request queue.
    if (workerStarting || this.settings.blockedUntil > Date.now()) return;
    const via = proxyAvailable ? address : "";
    let result = await this.probes.spotify(via, this.availabilityFetch, signal).catch(() => null);
    if (!result && via && !signal.aborted && !state.proxyRequired && this.settings.blockedUntil <= Date.now()) {
      result = await this.probes.spotify("", this.availabilityFetch, signal).catch(() => null);
    }
    if (signal.aborted) return;
    if (result?.limitedUntil) {
      state.spotify = "unknown";
      return this.blockSpotify(this.status, result.limitedUntil, result.limit);
    }
    state.spotify = !result ? "no-response" : result.reachable ? "reachable" : "unavailable";
    this.notify();
  }

  private log(level: keyof Logger, text: string) {
    const message = text.slice(0, 2048);
    logger[level](message);
    const entry = { level, time: Date.now(), message };
    this.journal.push(entry);
    if (this.journal.length > 200) this.journal.shift();
    this.events.emit("log", entry);
  }

  async boot(setup: boolean, cli: boolean) {
    this.panelStarted = !cli;
    if (!cli) void this.checkDatabase();
    if (setup || (!cli && (this.settings.enabled === false || Object.keys(this.settings.view().errors).length))) {
      void this.checkNetwork();
      return;
    }
    if (!cli) void this.checkNetwork(true);
    this.start(cli || this.settings.enabled === undefined, false);
    if (cli) {
      await this.active?.ready;
      if (this.status.phase === "error") throw new Error(this.status.error);
    }
  }

  async command(action: string, payload: unknown) {
    if (this.closing) throw new InputError("Mustash завершает работу");
    if (this.backupWork && action !== "stop") throw new InputError("Дождитесь завершения бэкапа или отмените его.");
    if (this.busy) throw new InputError("Дождитесь завершения предыдущей команды");
    this.busy = true;
    try {
      if (action === "save") {
        if (this.active && this.status.catalogOnly) throw new InputError("Дождитесь загрузки плейлистов или остановите её");
        const restart = !!this.active;
        const { connectionChanged, proxyChanged, databaseChanged, diagnosticsOnly } = this.settings.save(payload);
        if (connectionChanged) this.catalog = null;
        if (restart && !diagnosticsOnly) {
          await this.stop();
          if (Object.keys(this.settings.view().errors).length) this.settings.setEnabled(false);
          else if (!this.closing) this.start(false, true);
        }
        this.events.emit("revision", this.settings.view().revision);
        if (this.panelStarted && databaseChanged) void this.checkDatabase();
        if (this.panelStarted && proxyChanged) void this.checkNetwork(!!this.active);
        this.log("info", "Настройки сохранены");
      } else if (action === "sync") {
        const run = this.active?.run;
        if (!run || run.signal.aborted || this.status.phase !== "running" || this.status.catalogOnly) {
          throw new InputError("Сначала запустите синхронизацию.");
        }
        if (this.status.blockedUntil > Date.now() || this.status.spotifyRetryAt) {
          throw new InputError("Дождитесь восстановления доступа к Spotify.");
        }
        const mode = payload && typeof payload === "object" && "mode" in payload ? payload.mode : undefined;
        const start = typeof mode === "string" && run.syncGroups?.get(mode);
        if (!start) throw new InputError("Группа синхронизации не настроена.");
        if (!runs.run(run, start)) throw new InputError("Группа уже в очереди, выполняется или временно приостановлена.");
      } else if (action === "start") {
        if (this.active && this.status.catalogOnly) throw new InputError("Дождитесь загрузки плейлистов");
        if (!this.active) this.start(false, true);
      } else if (action === "stop") {
        if (!this.status.catalogOnly) this.settings.setEnabled(false);
        await this.stop();
      } else {
        throw new InputError("Неизвестная команда");
      }
    } finally {
      this.busy = false;
    }
  }

  async playlists(refresh: boolean, includeLiked = false): Promise<PlaylistOption[] | null> {
    if (this.closing || this.busy || this.stopping) throw new InputError("Дождитесь завершения команды");
    if (this.backupWork && this.status.catalogOnly) {
      if (!refresh) return this.catalog;
      throw new InputError("Дождитесь завершения бэкапа.");
    }
    if (this.status.spotifyRetryAt) {
      if (!refresh) return this.catalog;
      throw new InputError("Spotify недоступен. Дождитесь восстановления соединения.");
    }
    if (this.loading) {
      const items = await this.loading;
      if (!includeLiked) return items.filter(item => item.id !== "liked");
      if (items[0]?.id === "liked") return items;
      return this.playlists(true, true);
    }
    const limited = this.settings.blockedUntil > Date.now();
    if (!refresh && (this.catalog || limited || this.status.phase !== "running")) return this.catalog;
    if (limited) throw new InputError("Не удалось загрузить плейлисты");
    if (this.active && this.status.phase !== "running") throw new InputError("Дождитесь подключения к Spotify");
    this.loading = this.loadCatalog(includeLiked).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async loadCatalog(includeLiked: boolean) {
    // A one-off connection reuses OAuth, the request queue and proxy without starting any sync jobs.
    const active = this.active ?? this.start(false, false, true);
    try {
      await active.ready;
      const client = this.spotify;
      if (!client || active.abort.signal.aborted) throw new Error();
      const items = await runs.run(active.run, () => client.listPlaylists());
      active.abort.signal.throwIfAborted();
      this.catalog = items;
      if (includeLiked) {
        const total = await runs.run(active.run, () => client.savedTrackCount()).catch(() => undefined);
        active.abort.signal.throwIfAborted();
        return [{ id: "liked", name: "Избранное", owner: "", ...(total !== undefined && { total }) }, ...items];
      }
      return items;
    } catch {
      if (active.run.status.blockedUntil > Date.now()) throw new InputError("Не удалось загрузить плейлисты");
      throw new InputError(active.abort.signal.aborted ? "Загрузка отменена" :
        "Не удалось получить плейлисты Spotify. Проверьте подключение и повторите загрузку.");
    } finally {
      if (active.run.status.catalogOnly && this.active === active) await this.stop();
    }
  }

  get backupProgress() { return this.backup?.progress ?? null; }

  startBackup(ids: unknown) {
    if (this.backupWork) throw new InputError("Бэкап уже создаётся.");
    if (this.busy || this.stopping || this.closing || this.loading || (this.active && this.status.phase !== "running")) {
      throw new InputError("Дождитесь завершения текущей команды.");
    }
    if (this.settings.blockedUntil > Date.now() || this.status.spotifyRetryAt) {
      throw new InputError("Дождитесь восстановления доступа к Spotify.");
    }
    const job = new BackupJob(ids, this.catalog);
    const active = this.active ?? this.start(false, false, true, job.progress);
    this.backup = job;
    const signal = AbortSignal.any([active.abort.signal, job.abort.signal]);
    const run = { ...active.run, signal, backup: job.progress };
    const work = runs.run(run, async () => {
      await active.ready;
      if (!this.spotify && !signal.aborted) throw new Error("Spotify connection failed");
      const file = await job.collect(this.spotify, signal);
      await this.backups.save(file);
      const label = file.status === "complete" ? "Бэкап создан" : file.status === "partial" ? "Бэкап неполный" : "Бэкап отменён";
      this.log(file.status === "complete" ? "info" : "warn",
        label + ". Треков: " + file.trackCount + ". Запросы к Spotify API: " + file.spotifyRequests + ".");
    }).catch(() => {
      job.progress.phase = "error";
      job.progress.error = "Не удалось создать бэкап. Проверьте подключение к Spotify и доступ к папке backups.";
      this.log("error", job.progress.error);
    });
    this.backupWork = work;
    void work.then(async () => {
      if (active.run.status.catalogOnly && this.active === active) await this.stop();
    }).catch(() => this.log("error", "Не удалось закрыть подключение после бэкапа.")).finally(() => {
      if (job.progress.phase !== "error") this.backup = undefined;
      this.backupWork = undefined;
    });
  }

  cancelBackup() {
    if (!this.backupWork || !this.backup) return;
    this.backup.cancel();
    if (this.active?.run.status.catalogOnly) this.active.abort.abort();
  }

  private start(interactive: boolean, remember: boolean, catalogOnly = false, backup?: BackupProgress) {
    const config = this.settings.config();
    if (!catalogOnly) this.catalog = null;
    if (remember) this.settings.setEnabled(true);
    const abort = new AbortController();
    const connections = this.status.connections;
    if (connections.spotify === "checking") {
      void this.checkNetwork(true);
    }
    this.status = { ...stopped(this.settings, connections), phase: "starting", catalogOnly };
    const status = this.status;
    const sensitive = [config.spotifyClientSecret, config.databaseUrl, config.spotifyProxyUrl];
    for (const address of [config.databaseUrl, config.spotifyProxyUrl]) {
      if (!address) continue;
      const password = new URL(address).password;
      sensitive.push(password);
      try { sensitive.push(decodeURIComponent(password)); } catch { /* opaque password */ }
    }
    const clean = (message: string) => {
      for (const value of sensitive) if (value) message = message.replaceAll(value, "[скрыто]");
      return message.replace(/(https?|postgres(?:ql)?):\/\/[^/\s]+@/gi, "$1://***@")
        .replace(/(bearer\s+|(?:access_token|refresh_token|code|state)["'\s:=]+)[^\s,}"'&]+/gi, "$1***");
    };
    const log: Logger = {
      info: message => this.log("info", clean(message)),
      warn: message => this.log("warn", clean(message)),
      error: message => this.log("error", clean(message)),
    };
    let nextProxyCheck = 0;
    const run: Run = {
      ...(this.panelOAuth && { panelOAuth: this.panelOAuth }),
      syncGroups: new Map(),
      ...(backup && { backup }),
      config, log, interactive, status, signal: abort.signal, stateFile: this.settings.stateFile,
      changed: this.notify,
      diagnostic: this.diagnostic,
      checkProxy: () => {
        if (abort.signal.aborted || connections.proxy === "checking" || Date.now() < nextProxyCheck) return;
        nextProxyCheck = Date.now() + 30000;
        connectionProgress({ proxy: "checking" });
        void this.probeProxy(config.spotifyProxyUrl, this.checkingNetwork?.signal ?? abort.signal);
      },
      blocked: (until, limit) => this.blockSpotify(status, until, limit),
      fetch: this.network,
    };
    this.notify();
    // Enter asynchronously so stop() can always observe the same launch.
    const ready = runs.run(run, () => Promise.resolve().then(() => this.launch(run, clean)));
    this.active = { abort, ready, run };
    return this.active;
  }

  private closeContext: (() => Promise<void>) | undefined;

  private async launch(run: Run, clean: (message: string) => string) {
    const { config, signal, status } = run;
    let app: INestApplicationContext | undefined;
    let proxy: ProxyAgent | undefined;
    const close = async () => {
      try { await app?.close(); } finally { await proxy?.close(); }
    };
    try {
      initLocale(config.appLocale);
      // A restart must not bypass Retry-After, even during startup validation.
      while (status.blockedUntil > Date.now()) {
        await delay(Math.min(2_147_483_647, status.blockedUntil - Date.now()), undefined, { signal });
      }
      signal.throwIfAborted();
      if (config.spotifyProxyRequired) {
        proxy = new ProxyAgent(config.spotifyProxyUrl);
        const dispatcher = proxy;
        run.fetch = async (url, init) => {
          // The API client owns its rotating proxy pool. Only OAuth needs this default.
          if (init && "dispatcher" in init && init.dispatcher instanceof ProxyAgent) return this.network(url, init);
          const options: RequestInit = { ...init };
          Object.assign(options, { dispatcher });
          try {
            const response = await this.network(url, options);
            connectionProgress({ proxy: "available" });
            return response;
          } catch (error) {
            run.checkProxy?.();
            throw error;
          }
        };
      }
      app = await NestFactory.createApplicationContext(AppModule, { logger: false, abortOnError: false });
      await app.get(AutoPlaylistsOrchestratorService).start();
      this.spotify = app.get<SpotifyClient>(SPOTIFY_CLIENT);
      this.closeContext = close;
    } catch (error) {
      await close();
      if (!signal.aborted) {
        // The requesting page owns a one-off error. loadCatalog() drains this run.
        if (status.catalogOnly) {
          if (!(error instanceof SpotifyRateLimitError)) run.log.error((error as Error).message);
          return;
        }
        status.phase = "error";
        status.error = error instanceof SpotifyRateLimitError ? "После снятия ограничения запустите обработку повторно." : clean((error as Error).message);
        run.log.error(status.error);
        this.active = undefined;
        this.notify();
      }
    }
  }

  shutdown() {
    this.closing = true;
    clearTimeout(this.proxyRetry);
    this.checkingNetwork?.abort();
    return this.stop().finally(() => this.stats.flush());
  }

  stop() {
    this.stopping ??= this.drain().finally(() => { this.stopping = undefined; });
    return this.stopping;
  }

  private async drain() {
    const active = this.active;
    if (active) {
      this.status.phase = "stopping";
      this.notify();
      active.abort.abort();
      await active.ready;
      await this.backupWork;
      this.spotify = undefined;
      await this.closeContext?.();
      this.closeContext = undefined;
      this.active = undefined;
    }
    this.status = stopped(this.settings, this.status.connections);
    this.notify();
  }
}
