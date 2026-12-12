import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { AppModule } from "../core/app.module.js";
import { logger } from "../core/logger.js";
import { runs, type Run, type Status } from "../core/run.js";
import { initLocale } from "../i18n/index.js";
import { AutoPlaylistsOrchestratorService } from "../runtime/auto-playlists-orchestrator.service.js";
import type { Logger } from "../shared/types.js";
import { InputError, type Settings } from "./settings.js";

type Entry = { level: keyof Logger; time: number; message: string };

function stopped(blockedUntil: number): Status {
  return { phase: "stopped", authenticated: false, transport: null, database: false, cycles: {}, blockedUntil };
}

export class Controller {
  readonly events = new EventEmitter();
  readonly journal: Entry[] = [];
  status: Status;
  private active?: { abort: AbortController; ready: Promise<void> } | undefined;
  private busy = false;
  private closing = false;
  private stopping?: Promise<void> | undefined;

  // Use the same Undici release for fetch and ProxyAgent, including token requests.
  constructor(readonly settings: Settings, private readonly network = undiciFetch as unknown as typeof fetch) {
    this.status = stopped(settings.blockedUntil);
  }

  private notify = () => { this.events.emit("status", this.status); };

  private log(level: keyof Logger, text: string) {
    const message = text.slice(0, 2048);
    logger[level](message);
    const entry = { level, time: Date.now(), message };
    this.journal.push(entry);
    if (this.journal.length > 200) this.journal.shift();
    this.events.emit("log", entry);
  }

  async boot(setup: boolean, cli: boolean) {
    if (setup) return;
    if (!cli && (this.settings.enabled === false || Object.keys(this.settings.view().errors).length)) return;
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
        const restart = !!this.active;
        this.settings.save(payload);
        if (restart) {
          await this.stop();
          if (Object.keys(this.settings.view().errors).length) this.settings.setEnabled(false);
          else if (!this.closing) this.start(false, true);
        }
        this.events.emit("revision", this.settings.view().revision);
        this.log("info", "Настройки сохранены");
      } else if (action === "start") {
        if (!this.active) this.start(false, true);
      } else if (action === "stop") {
        this.settings.setEnabled(false);
        await this.stop();
      } else {
        throw new InputError("Неизвестная команда");
      }
    } finally {
      this.busy = false;
    }
  }

  private start(interactive: boolean, remember: boolean) {
    const config = this.settings.config();
    if (remember) this.settings.setEnabled(true);
    const abort = new AbortController();
    this.status = { ...stopped(this.settings.blockedUntil), phase: "starting" };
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
    this.active = { abort, ready };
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
        run.fetch = (url, init) => {
          const options: RequestInit = { ...init };
          Object.assign(options, { dispatcher });
          return this.network(url, options);
        };
      }
      app = await NestFactory.createApplicationContext(AppModule, { logger: false, abortOnError: false });
      await app.get(AutoPlaylistsOrchestratorService).start();
      this.closeContext = close;
    } catch (error) {
      await close();
      if (!signal.aborted) {
        status.phase = "error";
        status.error = clean((error as Error).message);
        run.log.error(status.error);
        this.active = undefined;
        this.notify();
      }
    }
  }

  shutdown() {
    this.closing = true;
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
      await this.closeContext?.();
      this.closeContext = undefined;
      this.active = undefined;
    }
    this.status = stopped(this.settings.blockedUntil);
    this.notify();
  }
}
