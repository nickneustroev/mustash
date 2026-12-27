import { Client as Postgres } from "pg";
import { Client, ProxyAgent } from "undici";
import { recordRateLimit } from "../spotify/errors.js";

const timeout = 5000;
const endpoint = new URL("https://api.spotify.com/v1/me");

async function database(connectionString: string) {
  const client = new Postgres({ connectionString, connectionTimeoutMillis: timeout, query_timeout: timeout });
  try {
    await client.connect();
    await client.query("SELECT 1");
  } finally {
    await client.end();
  }
}

async function proxy(address: string, signal: AbortSignal) {
  // Check only CONNECT. Close the tunnel before sending any Spotify API request.
  const { origin, username, password } = new URL(address);
  const target = endpoint.hostname + ":443";
  const headers: Record<string, string> = { host: target };
  if (username) {
    const credentials = decodeURIComponent(username) + ":" + decodeURIComponent(password);
    headers["proxy-authorization"] = "Basic " + Buffer.from(credentials).toString("base64");
  }
  const client = new Client(origin, { connectTimeout: timeout });
  try {
    const { socket, statusCode } = await client.connect({
      path: target, headers, signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
    socket.destroy();
    if (statusCode !== 200) throw Object.assign(new Error("Proxy CONNECT failed"), { statusCode });
  } finally {
    await client.destroy();
  }
}

async function spotify(address: string, network: typeof fetch, signal: AbortSignal) {
  const dispatcher = address ? new ProxyAgent(address) : undefined;
  try {
    const options: RequestInit = { method: "GET", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) };
    if (dispatcher) Object.assign(options, { dispatcher });
    const response = await network(endpoint.href, options);
    if (response.status === 429) {
      const { until, limit } = await recordRateLimit(response);
      return { limitedUntil: until, limit };
    }
    void response.body?.cancel().catch(() => undefined);
    // A pre-login 401 confirms API reachability only. OAuth runs on explicit start.
    return { limitedUntil: 0, reachable: response.ok || response.status === 401 };
  } finally {
    await dispatcher?.destroy();
  }
}

export const checks = { database, proxy, spotify };
