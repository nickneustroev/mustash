import { createServer, type ServerResponse } from "node:http";
import { lstat, readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import type { Controller } from "./controller.js";
import { InputError } from "./settings.js";
import { backupNotes } from "../shared/backup.js";
import { adminAuth } from "./admin-auth.js";

const mime: Record<string, string> = {
  ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function subscribe(res: ServerResponse, controller: Controller) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
  const send = (name: string, value: unknown) => {
    if (!res.write(`event: ` + name + "\ndata: " + JSON.stringify(value) + "\n\n")) {
      if (res.writableLength > 1_000_000) res.destroy();
    }
  };
  send("snapshot", { status: controller.status, journal: controller.journal, revision: controller.settings.view().revision });
  const listeners = ["status", "log", "revision"].map(name => {
    const listener = (value: unknown) => send(name, value);
    controller.events.on(name, listener);
    return () => controller.events.off(name, listener);
  });
  const keepAlive = setInterval(() => res.write(": ping\n\n"), 15000);
  res.once("close", () => {
    clearInterval(keepAlive);
    listeners.forEach(remove => remove());
  });
}

async function readEnvFile(path: string) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1) throw new InputError("Просмотр доступен только для обычного файла .env без ссылок.");
    if (stat.size > 1024 * 1024) throw new InputError("Файл .env больше 1 МиБ.");
    const raw = await readFile(path, "utf8");
    // Hide panel credentials even when the file differs from the launch environment.
    return raw.replace(/^[^\S\r\n]*(?:export[ \t]+)?(MUSTASH_(?:AUTH_[A-Z_]+|SESSION_SECRET))[ \t]*[=:][ \t]*(?:"(?:\\.|[^"\\])*"|'[^']*'|`[^`]*`)?[^\r\n]*/gim, "$1=[скрыто]");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function panel(controller: Controller, root = resolve("apps/web/dist"), envPath = resolve(".env"), env: NodeJS.ProcessEnv = process.env) {
  const auth = adminAuth(env, controller.settings.stateFile);
  const publicOrigin = env.MUSTASH_PUBLIC_ORIGIN;
  if (publicOrigin && (!auth || !publicOrigin.startsWith("https://") || new URL(publicOrigin).origin !== publicOrigin)) {
    throw new Error("Для MUSTASH_PUBLIC_ORIGIN нужны авторизация и адрес HTTPS без пути.");
  }
  if (publicOrigin) controller.panelOAuth = { origin: publicOrigin };
  return createServer(async (req, res) => {
    const reply = (code: number, body: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const address = req.socket.localPort;
    const host = req.headers.host;
    const origin = req.headers.origin;
    const path = req.url?.split("?")[0] ?? "";
    const landing = req.method === "GET" && (path === "/" || path === "/index.html");
    const validHost = publicOrigin ? "https://" + host === publicOrigin
      : host === "127.0.0.1:" + address || host === "localhost:" + address;
    // The Spotify redirect arrives without the admin cookie. Its one-time state is checked by AuthManager.
    const pending = controller.panelOAuth?.pending;
    if (validHost && publicOrigin && pending && req.method === "GET" && path === "/callback") {
      return pending.callback(req, res);
    }
    if (!validHost || (origin && origin !== (publicOrigin || "http://" + host))
      || (!landing && req.headers["sec-fetch-site"] === "cross-site")) {
      return reply(403, { error: "Доступ запрещён" });
    }
    try {
      const login = req.method === "POST" && path === "/api/auth/login";
      const session = auth && path.startsWith("/api/") && !login ? await auth.session(req, res) : undefined;
      if (req.method === "GET" && path === "/api/auth/session") {
        return reply(200, { enabled: !!auth, authenticated: !auth || !!session, expiresAt: session?.expiresAt });
      }
      if (auth && path.startsWith("/api/") && !login && !session) {
        return reply(401, { error: "Войдите в Mustash." });
      }
      if (req.method === "GET") {
        if (path === "/api/spotify/login" && session) {
          const target = controller.panelOAuth?.pending?.authorizeUrl;
          if (!target) return reply(404, {});
          res.writeHead(302, { Location: target });
          return res.end();
        }
        if (path === "/api/settings") return reply(200, controller.settings.view());
        if (path === "/api/status") return reply(200, controller.status);
        if (path === "/api/spotify/stats") return reply(200, controller.spotifyStats());
        if (path === "/api/events") {
          if (session) auth?.watch(res, session);
          if (!res.writableEnded) subscribe(res, controller);
          return;
        }
        if (path === "/api/backups") {
          const progress = controller.backupProgress;
          return reply(200, { history: await controller.backups.list(), progress });
        }
        const copy = /^\/api\/backups\/([0-9a-f_-]+)(\/download|\/notes)?$/.exec(path);
        if (copy) {
          const backup = await controller.backups.read(copy[1]!);
          if (copy[2] === "/notes") return reply(200, backupNotes(backup.playlists));
          if (copy[2] === "/download") {
            res.setHeader("Content-Disposition", 'attachment; filename="' + backup.id + '.json"');
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            return res.end(JSON.stringify(backup, null, 2) + "\n");
          }
          return reply(200, backup);
        }
        const file = path === "/" ? "index.html" : path.slice(1);
        if (!/^(index\.html|assets\/[\w.-]+)$/.test(file) || !mime[extname(file)]) return reply(404, {});
        const content = await readFile(resolve(root, file));
        res.writeHead(200, { "Content-Type": mime[extname(file)] + "; charset=utf-8" });
        res.end(content);
        return;
      }
      if (req.method !== "POST" || !/^\/api\/(auth\/(login|logout)|save|stop|start|sync|env|connection|playlists|backups\/(start|cancel|delete))$/.test(path)) return reply(404, {});
      if (!origin || req.headers["content-type"] !== "application/json") return reply(403, {});
      if (path === "/api/auth/logout" && auth && session) {
        auth.logout();
        session.destroy();
        return reply(200, { ok: true });
      }
      if (path === "/api/connection") {
        if (req.headers["x-mustash-view"] !== "connection") return reply(403, {});
        return reply(200, controller.settings.connection());
      }
      if (path === "/api/env") {
        if (req.headers["x-mustash-view"] !== "env") return reply(403, {});
        return reply(200, {
          file: await readEnvFile(envPath),
          variables: controller.settings.launchEnvironment(),
        });
      }
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 131072) return reply(413, { error: "Слишком большой запрос" });
      }
      const payload = JSON.parse(raw || "{}");
      if (login && auth) {
        const result = await auth.login(req, res, payload);
        return reply(result.status, result.body);
      }
      if (path.startsWith("/api/backups/")) {
        if (path === "/api/backups/start") controller.startBackup(payload?.ids);
        else if (path === "/api/backups/cancel") controller.cancelBackup();
        else {
          if (typeof payload?.id !== "string") throw new InputError("Выберите бэкап.");
          await controller.backups.remove(payload.id);
        }
        return reply(200, { ok: true });
      }
      if (path === "/api/playlists") {
        return reply(200, { items: await controller.playlists(payload?.refresh === true, payload?.includeLiked === true) });
      }
      await controller.command(path.slice(5), payload);
      if (path === "/api/sync") return reply(200, { ok: true });
      reply(200, { settings: controller.settings.view(), status: controller.status });
    } catch (error) {
      if (error instanceof InputError) return reply(400, { error: error.message, fields: error.fields });
      if (error instanceof SyntaxError) return reply(400, { error: "Некорректный JSON" });
      reply(500, { error: "Не удалось выполнить операцию. Проверьте сборку и доступ к файлам." });
    }
  });
}
