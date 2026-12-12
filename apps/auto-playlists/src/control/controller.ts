import { EventEmitter } from "node:events";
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

function stopped(blockedUntil: number, connections: Connections): Status {
  return { phase: "stopped", authenticated: false, transport: null, database: false, cycles: {}, blockedUntil, connections };
}

export class Controller {
  readonly events = new EventEmitter();
  readonly journal: Entry[] = [];
  status: Status;
  private active?: { abort: AbortController; ready: Promise<void>; run: Run } | undefined;
  private spotify: SpotifyClient | undefined;
  private catalog: PlaylistOption[] | null = null;
  private loading: Promise<PlaylistOption[]> | undefined;
  private busy = false;
  private closing = false;
  private stopping?: Promise<void> | undefined;
  private panelStarted = false;
  private checkingNetwork?: AbortController;
  private databaseCheck = 0;

  // Use the same Undici release for fetch and ProxyAgent, including token requests.
  constructor(readonly settings: Settings, private readonly network = undiciFetch as unknown as typeof fetch,
    private readonly probes = checks) {
    this.status = stopped(settings.blockedUntil, {
      database: settings.databaseUrl ? "checking" : "absent",
      proxy: settings.proxyUrl ? "checking" : "absent",
      proxyRequired: settings.proxyRequired, spotify: "unknown",
    });
  }

  private notify = () => { this.events.emit("status", this.status); };

  private async checkDatabase() {
    const id = ++this.databaseCheck;
    const address = this.settings.databaseUrl;
    const state = this.status.connections;
    state.database = address ? "checking" : "absent";
    this.notify();
    if (!address) return;
    const ok = await this.probes.database(address).then(() => true, () => false);
    if (this.closing || id !== this.databaseCheck || state.database !== "checking") return;
    state.database = ok ? "available" : "unavailable";
    this.notify();
  }

  private async checkNetwork(workerStarting = false) {
    this.checkingNetwork?.abort();
    this.checkingNetwork = new AbortController();
    const { signal } = this.checkingNetwork;
    const state = this.status.connections;
    const address = this.settings.proxyUrl;
    state.proxyRequired = this.settings.proxyRequired;
    state.proxy = address ? "checking" : "absent";
    state.spotify = this.settings.blockedUntil > Date.now() || workerStarting ? "unknown" : "checking";
    this.notify();
    if (address) {
      const ok = await this.probes.proxy(address, signal).then(() => true, () => false);
      if (signal.aborted || state.proxy !== "checking") return;
      state.proxy = ok ? "available" : "unavailable";
      this.notify();
    }
    if (state.proxyRequired && state.proxy !== "available") {
      state.spotify = "unavailable";
      this.notify();
      return;
    }
    // A worker already validates the authenticated profile through its own request queue.
    if (workerStarting || this.settings.blockedUntil > Date.now()) return;
    const via = state.proxy === "available" ? address : "";
    let result = await this.probes.spotify(via, this.network, signal).catch(() => null);
    if (!result && via && !signal.aborted) {
      state.proxy = "unavailable";
      if (!state.proxyRequired && this.settings.blockedUntil <= Date.now()) {
        result = await this.probes.spotify("", this.network, signal).catch(() => null);
      }
    }
    if (signal.aborted) return;
    if (result?.limitedUntil) {
      state.spotify = "unknown";
      this.status.blockedUntil = result.limitedUntil;
      try { this.settings.block(result.limitedUntil); }
      catch { this.log("error", "Не удалось сохранить срок ограничения Spotify"); }
    } else {
      state.spotify = result?.reachable ? "reachable" : "unavailable";
    }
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
    if (this.busy) throw new InputError("Дождитесь завершения предыдущей команды");
    this.busy = true;
    try {
      if (action === "save") {
        if (this.active && this.status.catalogOnly) throw new InputError("Дождитесь загрузки плейлистов или остановите её");
        const restart = !!this.active;
        const { connectionChanged, proxyChanged, databaseChanged } = this.settings.save(payload);
        if (connectionChanged) this.catalog = null;
        if (restart) {
          await this.stop();
          if (Object.keys(this.settings.view().errors).length) this.settings.setEnabled(false);
          else if (!this.closing) this.start(false, true);
        }
        this.events.emit("revision", this.settings.view().revision);
        if (this.panelStarted && databaseChanged) void this.checkDatabase();
        if (this.panelStarted && proxyChanged) void this.checkNetwork(!!this.active);
        this.log("info", "Настройки сохранены");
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

  async playlists(refresh: boolean) {
    if (this.closing || this.busy || this.stopping) throw new InputError("Дождитесь завершения команды");
    if (this.loading) return this.loading;
    const limited = this.settings.blockedUntil > Date.now();
    if (!refresh && (this.catalog || limited || this.status.phase !== "running")) return this.catalog;
    if (limited) throw new InputError("Не удалось загрузить плейлисты");
    if (this.active && this.status.phase !== "running") throw new InputError("Дождитесь подключения к Spotify");
    this.loading = this.loadCatalog().finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async loadCatalog() {
    // A one-off connection reuses OAuth, the request queue and proxy without starting any sync jobs.
    const active = this.active ?? this.start(false, false, true);
    try {
      await active.ready;
      const client = this.spotify;
      if (!client || active.abort.signal.aborted) throw new Error();
      const items = await runs.run(active.run, () => client.listPlaylists());
      active.abort.signal.throwIfAborted();
      this.catalog = items;
      return items;
    } catch {
      if (active.run.status.blockedUntil > Date.now()) throw new InputError("Не удалось загрузить плейлисты");
      throw new InputError(active.abort.signal.aborted ? "Загрузка отменена" :
        "Не удалось получить плейлисты Spotify. Проверьте подключение и повторите загрузку.");
    } finally {
      if (active.run.status.catalogOnly && this.active === active) await this.stop();
    }
  }

  private start(interactive: boolean, remember: boolean, catalogOnly = false) {
    const config = this.settings.config();
    if (!catalogOnly) this.catalog = null;
    if (remember) this.settings.setEnabled(true);
    const abort = new AbortController();
    const connections = this.status.connections;
    if (connections.spotify === "checking") {
      void this.checkNetwork(true);
    }
    this.status = { ...stopped(this.settings.blockedUntil, connections), phase: "starting", catalogOnly };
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
    const run: Run = {
      config, log, interactive, status, signal: abort.signal, stateFile: this.settings.stateFile,
      changed: this.notify,
      blocked: until => {
        status.blockedUntil = until;
        this.notify();
        this.settings.block(until);
      },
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
          const options: RequestInit = { ...init };
          Object.assign(options, { dispatcher });
          try {
            const response = await this.network(url, options);
            connectionProgress({ proxy: "available" });
            return response;
          } catch (error) {
            connectionProgress({ proxy: "unavailable" });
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
    this.checkingNetwork?.abort();
    return this.stop();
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
      this.spotify = undefined;
      await this.closeContext?.();
      this.closeContext = undefined;
      this.active = undefined;
    }
    this.status = stopped(this.settings.blockedUntil, this.status.connections);
    this.notify();
  }
}
