import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import ui from "@nuxt/ui/vite";

const api = "http://127.0.0.1:3030";
const port = 5173;
const neutral = "neutral";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port,
    strictPort: true,
    cors: false,
    fs: { allow: [".", "../../node_modules"] },
    headers: { "X-Frame-Options": "DENY" },
    proxy: {
      "/api/": {
        target: api,
        changeOrigin: true,
        bypass(req, res) {
          if (!res) return false;
          // Validate the browser's original headers before mapping them to the API.
          const { host, origin } = req.headers;
          if ((host !== "127.0.0.1:" + port && host !== "localhost:" + port)
            || (origin !== undefined && origin !== "http://" + host)) {
            res.writeHead(403).end();
            return req.url;
          }
          if (origin) req.headers.origin = api;
        },
      },
    },
  },
  plugins: [
    vue(),
    ui({
      colorMode: false,
      icon: { clientBundle: { scan: true, sizeLimitKb: 100 } },
      ui: { colors: { primary: "blue", secondary: neutral, neutral } },
    }),
  ],
});
