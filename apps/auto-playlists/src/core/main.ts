import "reflect-metadata";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { loadAppEnv } from "./config.js";
import { logger } from "./logger.js";
import { Controller } from "../control/controller.js";
import { Settings } from "../control/settings.js";
import { panel } from "../control/server.js";

async function main() {
  // A local .env must not expose the panel outside the loopback interface.
  const container = process.env.MUSTASH_CONTAINER === "true";
  loadAppEnv();
  const cli = process.argv.includes("--cli") || (!process.argv.includes("--setup") && process.env.MUSTASH_CLI === "true");
  const setup = !cli && (process.argv.includes("--setup") || process.env.MUSTASH_SETUP === "true");
  const settings = new Settings(resolve("temp/mustash.json"), process.env, cli ? 0 : 3030);
  if (process.argv.includes("--migrate") && settings.databaseUrl) {
    const prisma = createRequire(import.meta.url).resolve("prisma/build/index.js");
    execFileSync(process.execPath, [prisma, "migrate", "deploy"], {
      env: { ...process.env, DATABASE_URL: settings.databaseUrl }, stdio: "inherit",
    });
  }
  const controller = new Controller(settings);
  const server = cli ? null : panel(controller);

  if (server) {
    server.listen(3030, container ? "0.0.0.0" : "127.0.0.1");
    await once(server, "listening");
    logger.info("Mustash · http://127.0.0.1:3030");
  }
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    server?.close();
    server?.closeAllConnections();
    await controller.shutdown();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await controller.boot(setup, cli);
}

void main().catch(error => {
  logger.error((error as Error).message);
  process.exitCode = 1;
});
