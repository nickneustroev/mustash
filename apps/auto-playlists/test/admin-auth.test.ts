import "reflect-metadata";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Controller } from "../src/control/controller.js";
import { panel } from "../src/control/server.js";
import { Settings } from "../src/control/settings.js";

const credentials = { login: "test-panel-owner", password: "local-test-password" };
const env: NodeJS.ProcessEnv = {
  MUSTASH_AUTH_ENABLED: "true",
  MUSTASH_AUTH_LOGIN: credentials.login,
  MUSTASH_AUTH_PASSWORD: credentials.password,
  APP_LOCALE: "EN",
};
let directory: string;
let envPath: string;
let origin: string;
let active: { server: Server; controller: Controller } | undefined;

beforeEach(async () => {
  await mkdir("temp", { recursive: true });
  directory = await mkdtemp(join("temp", "panel-auth-"));
  envPath = join(directory, ".env");
  await writeFile(envPath, Object.entries(env).map(([key, value]) => key + "='" + value + "'").join("\n")
    + "\nexport MUSTASH_AUTH_PASSWORD=\"temporary\nprivate-multiline-value\"\n");
});

async function close() {
  if (!active) return;
  const { server, controller } = active;
  active = undefined;
  server.close();
  server.closeAllConnections();
  await controller.shutdown();
}

afterEach(async () => {
  await close();
  await rm(directory, { recursive: true, force: true });
});

function createController(config: NodeJS.ProcessEnv) {
  return new Controller(new Settings(join(directory, "mustash.json"), config, 3030), async () => {
    throw new Error("Unexpected network request");
  });
}

async function start(config = env) {
  await close();
  const controller = createController(config);
  const server = panel(controller, directory, envPath, config);
  active = { server, controller };
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

function get(path: string, cookie = "") {
  return fetch(origin + "/api/" + path, { headers: { Cookie: cookie } });
}

function post(path: string, body: unknown, cookie = "") {
  return fetch(origin + "/api/" + path, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", "X-Mustash-View": path, Cookie: cookie },
    body: JSON.stringify(body),
  });
}

async function login(password = credentials.password) {
  const response = await post("auth/login", { ...credentials, password });
  expect(response.status).toBe(200);
  const session = await response.json();
  expect(session).toMatchObject({ enabled: true, authenticated: true });
  expect(session.expiresAt).toBeGreaterThan(Date.now());
  const cookie = response.headers.get("set-cookie")!;
  expect(cookie).toMatch(/;\s*HttpOnly/i);
  return cookie.split(";")[0]!;
}

it("refuses to construct an enabled panel without valid credentials", async () => {
  const controller = createController(env);
  try {
    for (const invalid of [
      { MUSTASH_AUTH_LOGIN: "" },
      { MUSTASH_AUTH_PASSWORD: "" },
      { MUSTASH_AUTH_PASSWORD: "x".repeat(11) },
      { MUSTASH_AUTH_PASSWORD: "x".repeat(1025) },
    ]) {
      expect(() => panel(controller, directory, envPath, { ...env, ...invalid })).toThrow();
    }
  } finally { await controller.shutdown(); }
});

it("protects the API including streams and keeps panel credentials out of the authenticated ENV view", async () => {
  await start();
  expect(await (await get("auth/session")).json()).toMatchObject({ enabled: true, authenticated: false });
  for (const path of ["settings", "status", "events", "spotify/stats", "backups", "backups/example/download"]) {
    expect((await get(path)).status).toBe(401);
  }
  for (const path of ["env", "connection", "save", "start", "stop", "sync", "playlists", "backups/start"]) {
    expect((await post(path, {})).status).toBe(401);
  }
  const cookie = await login();
  expect((await get("settings", cookie)).status).toBe(200);
  expect(await (await get("spotify/stats", cookie)).json()).toMatchObject({ day: 0, hour: 0, operations: [] });
  const response = await post("env", {}, cookie);
  expect(response.status).toBe(200);
  const view = await response.json();
  expect(view.file).toContain("APP_LOCALE='EN'");
  expect(view.variables.APP_LOCALE).toBe("EN");
  for (const value of [credentials.login, credentials.password, "private-multiline-value"]) {
    expect(JSON.stringify(view)).not.toContain(value);
  }
});

it("revokes all sessions and closes existing streams on logout, including after a restart", async () => {
  await start();
  const original = await login();
  await start();
  expect(await (await get("auth/session", original)).json()).toMatchObject({ authenticated: true });
  const second = await login();
  const stream = await get("events", original);
  expect(stream.status).toBe(200);
  const reader = stream.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: snapshot");
  expect((await post("auth/logout", {}, second)).status).toBe(200);
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: logout");
  expect((await reader.read()).done).toBe(true);
  for (const cookie of [original, second]) expect((await get("status", cookie)).status).toBe(401);
  await start();
  for (const cookie of [original, second]) expect((await get("status", cookie)).status).toBe(401);
});

it("invalidates old sessions after a password change", async () => {
  await start();
  const cookie = await login();
  const replacement = "replacement-panel-password";
  await start({ ...env, MUSTASH_AUTH_PASSWORD: replacement });
  expect((await get("status", cookie)).status).toBe(401);
  expect((await post("auth/login", credentials)).status).toBe(401);
  expect((await get("status", await login(replacement))).status).toBe(200);
});

it("limits repeated failures from one IP across login names", async () => {
  await start();
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await post("auth/login", { login: attempt % 2 ? "another-login" : credentials.login, password: "incorrect" });
    expect(attempt === 4 ? [401, 429] : [401]).toContain(response.status);
  }
  const response = await post("auth/login", credentials);
  expect(response.status).toBe(429);
  expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
});

it("keeps local opt-out explicit and rejects unprotected or insecure public origins", async () => {
  const controller = createController(env);
  try {
    const invalid: NodeJS.ProcessEnv[] = [
      { MUSTASH_PUBLIC_ORIGIN: "https://panel.example" },
      { ...env, MUSTASH_PUBLIC_ORIGIN: "http://panel.example" },
      { ...env, MUSTASH_AUTH_ENABLED: "tru" },
    ];
    for (const config of invalid) expect(() => panel(controller, directory, envPath, config)).toThrow();
  } finally { await controller.shutdown(); }
  await start({ ...env, MUSTASH_AUTH_ENABLED: "false" });
  expect(await (await get("auth/session")).json()).toEqual({ enabled: false, authenticated: true });
  expect((await get("status")).status).toBe(200);
});

it("rejects foreign login requests and forged cookies", async () => {
  await start();
  const response = await fetch(origin + "/api/auth/login", {
    method: "POST", headers: { Origin: "https://example.com", "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  });
  expect(response.status).toBe(403);
  expect((await get("status", "mustash_admin=invalid")).status).toBe(401);
});

it("routes a single-use Spotify callback on the public panel domain without exposing the login URL", async () => {
  const publicOrigin = "https://panel.example";
  const config = {
    ...env, MUSTASH_PUBLIC_ORIGIN: publicOrigin, SPOTIFY_REDIRECT_URI: publicOrigin + "/callback",
    SPOTIFY_CLIENT_ID: "test-id", SPOTIFY_CLIENT_SECRET: "test-secret", SPOTIFY_MIN_REQUEST_GAP_MS: "0",
  };
  const network = vi.fn<typeof fetch>(async url => {
    switch (new URL(String(url)).pathname) {
      case "/api/token": return Response.json({ access_token: "mock", refresh_token: "refresh", expires_in: 3600 });
      case "/v1/me": return Response.json({ id: "mock-user" });
      case "/v1/me/playlists": return Response.json({ items: [], next: null });
      default: throw new Error("Unexpected network request");
    }
  });
  const controller = new Controller(new Settings(join(directory, "mustash.json"), config, 3030), network);
  const server = panel(controller, directory, envPath, config);
  active = { server, controller };
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const send = (path: string, headers: Record<string, string> = {}, body?: string) =>
    new Promise<{ status: number; location?: string; cookie?: string }>((resolve, reject) => {
      const req = request({
        host: "127.0.0.1", port, path, method: body ? "POST" : "GET",
        headers: { Host: "panel.example", ...headers },
      }, res => {
        res.resume();
        resolve({ status: res.statusCode!, location: res.headers.location!, cookie: res.headers["set-cookie"]?.[0]?.split(";")[0]! });
      });
      req.on("error", reject);
      req.end(body);
    });
  const loginResponse = await send("/api/auth/login", { Origin: publicOrigin, "Content-Type": "application/json" }, JSON.stringify(credentials));
  expect(loginResponse.status).toBe(200);
  const local = { Cookie: loginResponse.cookie! };
  const cross = { "Sec-Fetch-Site": "cross-site" };
  const route = "/api/spotify/login";
  expect((await send(route, local)).status).toBe(404);
  const catalog = controller.playlists(true);
  await vi.waitFor(() => expect(controller.status.phase).toBe("authorizing"));
  expect((await send(route)).status).toBe(401);
  expect((await send(route, { ...local, ...cross })).status).toBe(403);
  const redirect = await send(route, local);
  expect(redirect.status).toBe(302);
  const target = new URL(redirect.location!);
  expect(target.searchParams.get("redirect_uri")).toBe(config.SPOTIFY_REDIRECT_URI);
  const callback = "/callback?code=test&state=" + target.searchParams.get("state");
  expect((await send(callback, { ...cross, Host: "invalid.example" })).status).toBe(403);
  expect((await send(callback + "invalid", cross)).status).toBe(400);
  expect(network).not.toHaveBeenCalled();
  expect((await send(callback, cross)).status).toBe(200);
  expect((await send(callback, cross)).status).toBe(403);
  expect(await catalog).toEqual([]);
  expect((await send(route, local)).status).toBe(404);
});
