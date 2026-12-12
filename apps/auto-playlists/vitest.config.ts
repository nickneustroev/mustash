import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    maxWorkers: 4,
    include: ["apps/auto-playlists/test/**/*.test.ts"],
  },
});
