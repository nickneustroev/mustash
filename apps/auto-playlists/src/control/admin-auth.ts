import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { getIronSession } from "iron-session";
import { RateLimiterMemory, RateLimiterRes } from "rate-limiter-flexible";
import { z } from "zod";

const ttl = 30 * 24 * 60 * 60;
const credentials = z.object({ login: z.string().min(1).max(128), password: z.string().min(1).max(1024) });
interface Session { version?: string; expiresAt?: number }

export function adminAuth(env: NodeJS.ProcessEnv, stateFile: string) {
  const enabled = env.MUSTASH_AUTH_ENABLED;
  const login = env.MUSTASH_AUTH_LOGIN?.trim();
  const password = env.MUSTASH_AUTH_PASSWORD;
  if (enabled === "false" || (!enabled && !login && !password)) return null;
  if (enabled !== "true" || !login || login.length > 128 || !password?.trim() || password.length < 12 || password.length > 1024) {
    throw new Error("Проверьте MUSTASH_AUTH_ENABLED, MUSTASH_AUTH_LOGIN и MUSTASH_AUTH_PASSWORD (12–1024 символа).");
  }
  const digest = (name: string, value: string) => createHash("sha256").update(JSON.stringify([name, value])).digest();
  const expected = digest(login, password);
  const limiter = new RateLimiterMemory({ points: 5, duration: 900, blockDuration: 900 });
  const versionFile = join(dirname(stateFile), "admin-session-version");
  const streams = new Set<ServerResponse>();
  function rotate() {
    const secret = randomBytes(32).toString("hex");
    mkdirSync(dirname(versionFile), { recursive: true });
    writeFileSync(versionFile + ".tmp", secret, { mode: 0o600 });
    renameSync(versionFile + ".tmp", versionFile);
    return secret;
  }
  let secret: string;
  try {
    secret = readFileSync(versionFile, "utf8");
    if (!/^[a-f0-9]{64}$/.test(secret)) secret = rotate();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    secret = rotate();
  }
  const options = {
    cookieName: "mustash_admin", password: secret, ttl,
    cookieOptions: { httpOnly: true, sameSite: "strict" as const, path: "/api", secure: !!env.MUSTASH_PUBLIC_ORIGIN },
  };
  const fingerprint = () => createHmac("sha256", options.password).update(expected).digest("hex");
  let version = fingerprint();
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
      if (!input.success || !timingSafeEqual(expected, digest(input.data.login, input.data.password))) {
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
      options.password = rotate();
      version = fingerprint();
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
