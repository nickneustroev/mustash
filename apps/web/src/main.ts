import "./style.css";
import { createApp } from "vue";
import { createRouter, createWebHashHistory } from "vue-router";
import ui from "@nuxt/ui/vue-plugin";
import SessionGate from "./SessionGate.vue";

const router = createRouter({
  history: createWebHashHistory(),
  routes: [{ path: "/:pathMatch(.*)*", component: SessionGate }],
});
createApp(SessionGate).use(router).use(ui).mount("#app");
