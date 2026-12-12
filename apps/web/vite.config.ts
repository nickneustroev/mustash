import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import ui from "@nuxt/ui/vite";

export default defineConfig({
  plugins: [
    vue(),
    ui({
      colorMode: false,
      icon: { clientBundle: { scan: true, sizeLimitKb: 100 } },
      ui: { colors: { primary: "emerald", neutral: "zinc" } },
    }),
  ],
});
