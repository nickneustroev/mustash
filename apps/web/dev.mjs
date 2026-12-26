import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// A second watcher must never take over a running synchronization.
const status = await fetch("http://127.0.0.1:3030/api/status", {
  signal: AbortSignal.timeout(3000),
  redirect: "error",
}).catch(error => {
  if (error.cause?.code !== "ECONNREFUSED") throw error;
});

if (status) {
  console.error("Порт 3030 занят. Если Mustash уже работает, используйте npm run dev:web.");
  process.exitCode = 1;
} else {
  const web = await createServer({ root: "apps/web" });
  await web.listen();
  web.printUrls();

  const backend = spawn(process.execPath, [
    fileURLToPath(import.meta.resolve("tsx/cli")), "watch",
    "--tsconfig", "apps/auto-playlists/tsconfig.json", "apps/auto-playlists/src/core/main.ts",
  ], { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => backend.kill(signal));
  }
  backend.once("exit", async code => {
    await web.close();
    process.exitCode = code ?? 0;
  });
}
