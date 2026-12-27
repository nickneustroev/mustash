import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { verify } from "argon2";
import { getIronSession } from "iron-session";
import { RateLimiterMemory, RateLimiterRes } from "rate-limiter-flexible";
import { z } from "zod";

const ttl = 30 * 24 * 60 * 60;
const credentials = z.object({ login: z.string().min(1).max(128), password: z.string().min(1).max(1024) });
interface Session { version?: string; expiresAt?: number }

export function adminAuth(env: NodeJS.ProcessEnv, stateFile: string) {
  const enabled = env.MUSTASH_AUTH_ENABLED;
  const login = env.MUSTASH_AUTH_LOGIN?.trim();
  const hash = env.MUSTASH_AUTH_PASSWORD_HASH;
  const secret = env.MUSTASH_SESSION_SECRET;
  if (enabled === "false" || (!enabled && !login && !hash && !secret)) return null;
  if (enabled !== "true" || !login || login.length > 128 || !secret || secret.trim().length < 32 ||
      !hash || !/^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/.test(hash)) {
    throw new Error("Проверьте MUSTASH_AUTH_ENABLED, MUSTASH_AUTH_LOGIN, MUSTASH_AUTH_PASSWORD_HASH и MUSTASH_SESSION_SECRET.");
  }
  const options = {
    cookieName: "mustash_admin", password: secret, ttl,
    cookieOptions: { httpOnly: true, sameSite: "strict" as const, path: "/api", secure: !!env.MUSTASH_PUBLIC_ORIGIN },
  };
  const limiter = new RateLimiterMemory({ points: 5, duration: 900, blockDuration: 900 });
  const versionFile = join(dirname(stateFile), "admin-session-version");
  const streams = new Set<ServerResponse>();
  const fingerprint = (nonce: string) => createHash("sha256").update(JSON.stringify([login, hash, nonce])).digest("hex");
  function rotate() {
    const nonce = randomUUID();
    mkdirSync(dirname(versionFile), { recursive: true });
    writeFileSync(versionFile + ".tmp", nonce, { mode: 0o600 });
    renameSync(versionFile + ".tmp", versionFile);
    return fingerprint(nonce);
  }
  let version: string;
  try {
    version = fingerprint(readFileSync(versionFile, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    version = rotate();
  }
  function disconnect(res: ServerResponse) {
    streams.delete(res);
    res.end("event: logout\ndata: {}\n\n");
  }
  return {
    async session(req: IncomingMessage, res: ServerResponse) {
      const session = await getIronSession<Session>(req, res, options);
      if (session.version === version && session.expiresAt && session.expiresAt > Date.now()) return session;
    },
    async login(req: IncomingMessage, res: ServerResponse, payload: unknown) {
      const ip = req.socket.remoteAddress ?? "local";
      try {
        await limiter.consume(ip);
      } catch (error) {
        if (!(error instanceof RateLimiterRes)) throw error;
        res.setHeader("Retry-After", Math.max(1, Math.ceil(error.msBeforeNext / 1000)));
        return { status: 429, body: { error: "Слишком много попыток входа. Попробуйте позже." } };
      }
      const input = credentials.safeParse(payload);
      if (!input.success || !await verify(hash, input.data.password) || input.data.login !== login) {
        return { status: 401, body: { error: "Неверный логин или пароль." } };
      }
      await limiter.delete(ip);
      const session = await getIronSession<Session>(req, res, options);
      session.version = version;
      session.expiresAt = Date.now() + ttl * 1000;
      await session.save();
      return { status: 200, body: { enabled: true, authenticated: true, expiresAt: session.expiresAt } };
    },
    logout() {
      version = rotate();
      for (const stream of streams) disconnect(stream);
    },
    watch(res: ServerResponse, session: Session) {
      streams.add(res);
      const check = () => {
        if (session.version !== version || !session.expiresAt || session.expiresAt <= Date.now()) disconnect(res);
      };
      const timer = setInterval(check, 1000);
      res.once("close", () => { clearInterval(timer); streams.delete(res); });
      check();
    },
  };
}
