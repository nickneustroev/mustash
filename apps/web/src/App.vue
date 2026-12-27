<script setup lang="ts">
import { computed, defineAsyncComponent, onUnmounted, ref } from "vue";
import { useRoute } from "vue-router";
import { ru } from "@nuxt/ui/locale";
import { active, blocked, busy, changes, command, dirty, discard, errors, invalidInterval, notice, online, reload, saved, stale, status, useStream } from "./model";
import ConnectionBadges from "./ConnectionBadges.vue";
import Overview from "./Overview.vue";
import Journal from "./Journal.vue";
import { apiRequest, endSession, session } from "./session";

const SettingsPage = defineAsyncComponent(() => import("./SettingsPage.vue"));
const EnvPage = defineAsyncComponent(() => import("./EnvPage.vue"));
const BackupsPage = defineAsyncComponent(() => import("./BackupsPage.vue"));
const RequestsPage = defineAsyncComponent(() => import("./RequestsPage.vue"));
const menu = [
  { to:"/", label:"Обзор", icon:"i-lucide-layout-dashboard" },
  { to:"/connection", label:"Подключение", icon:"i-lucide-plug" },
  { to:"/playlists", label:"Автоплейлисты", icon:"i-lucide-list-music" },
  { to:"/backups", label:"Бэкапы", icon:"i-lucide-archive" },
  { to:"/settings", label:"Настройки", icon:"i-lucide-settings-2" },
  { to:"/journal", label:"Журнал", icon:"i-lucide-scroll-text" },
  { to:"/requests", label:"Запросы", icon:"i-lucide-chart-no-axes-column" },
  { to:"/env", label:"ENV", icon:"i-lucide-file-key" },
].map(item => ({ ...item, exact: true }));
const route = useRoute();
const headerQuery = window.matchMedia("(min-width: 48rem)");
const badgesInHeader = ref(headerQuery.matches);
function updateHeader() { badgesInHeader.value = headerQuery.matches; }
headerQuery.addEventListener("change", updateHeader);
onUnmounted(() => headerQuery.removeEventListener("change", updateHeader));
const dark = ref(document.documentElement.classList.contains("dark"));
const themeAction = computed(() => dark.value ? "Включить дневную тему" : "Включить ночную тему");
function toggleTheme() {
  dark.value = document.documentElement.classList.toggle("dark");
  try {
    localStorage.setItem("mustash.theme", dark.value ? "dark" : "light");
  } catch {
    // The theme still works for this page when storage is disabled.
  }
}
const page = computed(() => menu.find(item=>item.to === route.path) ?? menu[0]);
const syncStates = {
  starting: { label: "Запуск синхронизации", color: "primary" },
  stopped: { label: "Синхронизация остановлена", color: "neutral" },
  running: { label: "Синхронизация работает", color: "success" },
  authorizing: { label: "Ожидаем входа в Spotify", color: "warning" },
  error: { label: "Ошибка синхронизации", color: "error" },
  stopping: { label: "Остановка синхронизации", color: "warning" },
} as const;
const syncState = computed(() => {
  const s = status.value;
  if (!online.value || !s) return { label: "Нет связи с Mustash", color: "neutral" } as const;
  if (s.catalogOnly) return syncStates.stopped;
  if (s.phase === "running" && (blocked.value || s.connections.spotify === "no-response" || s.connections.spotify === "unavailable" || (s.connections.proxyRequired && s.connections.proxy === "unavailable"))) {
    return { label: "Синхронизация приостановлена", color: "warning" } as const;
  }
  return syncStates[s.phase];
});
const auth = computed(() => {
  const redirect = new URL(saved.value?.values.SPOTIFY_REDIRECT_URI || location.origin);
  if (redirect.protocol === "https:" && redirect.origin === location.origin && redirect.pathname === "/callback") {
    return "/api/spotify/login";
  }
  return new URL("/", redirect).href;
});
const success = ref(false);
const issues = computed(() => Object.keys(errors.value));
const missing = computed(() => Object.keys(saved.value?.errors ?? {}).length > 0);
async function save() {
  success.value = await command("save");
  setTimeout(() => success.value = false, 3500);
}
const signingOut = ref(false);
async function logout() {
  signingOut.value = true;
  try {
    const response = await apiRequest("/api/auth/logout", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    if (!response.ok) throw new Error();
    endSession();
  } catch {
    notice.value = "Не удалось выйти из Mustash. Проверьте подключение и повторите попытку.";
  } finally {
    signingOut.value = false;
  }
}
useStream();
</script>

<template>
  <UApp :locale="ru">
    <div :class="page.to === '/journal' ? 'flex h-dvh flex-col' : 'min-h-screen'"
      class="relative mx-auto max-w-screen-xl bg-muted dark:bg-elevated/75 lg:grid lg:grid-cols-[180px_1fr] lg:grid-rows-[auto_minmax(0,1fr)]
      after:pointer-events-none after:absolute after:inset-0 after:z-30 after:border-x after:border-accented">
      <header class="sticky top-0 z-20 shrink-0 border-b border-default bg-muted dark:bg-default lg:col-span-2">
        <div class="flex flex-col gap-2 bg-accented/50 px-4 py-2 dark:bg-transparent lg:h-14 lg:justify-center lg:px-5">
          <div class="flex items-center gap-3 px-2 md:gap-2 md:px-0">
            <div class="grid size-10 place-items-center rounded-xl bg-primary text-inverted"><UIcon name="i-lucide-audio-lines" class="size-7" /></div>
            <span class="text-xl font-bold tracking-tight text-highlighted">Mustash</span>
            <div id="header-controls" class="hidden min-w-0 flex-1 items-center gap-2 md:flex"></div>
            <UButton class="ml-auto" color="secondary" variant="solid" size="lg"
              :icon="dark ? 'i-lucide-sun' : 'i-lucide-moon'" :title="themeAction" :aria-label="themeAction" @click="toggleTheme" />
            <UButton v-if="session?.enabled" color="secondary" variant="solid" size="lg" label="Выйти"
              :loading="signingOut" title="Выйти на всех устройствах" @click="logout" />
          </div>
          <div class="-mx-4 flex flex-wrap gap-x-2 gap-y-1 border-t border-default px-4 pt-2 lg:hidden">
            <UButton v-for="item in menu" :key="item.to" v-bind="item" variant="ghost" color="neutral" active-color="primary" active-variant="link" />
          </div>
        </div>
      </header>
      <aside class="hidden border-r border-default bg-accented/50 dark:bg-default lg:block">
        <div class="sticky top-14 flex h-[calc(100dvh-3.5rem-1px)] flex-col gap-2 overflow-y-auto px-3 pt-5 pb-8">
          <nav class="flex flex-col gap-1">
            <UButton v-for="item in menu" :key="item.to" v-bind="item" variant="ghost" color="neutral" active-color="primary" active-variant="link" />
          </nav>
          <div class="mt-auto hidden items-center gap-2 px-2 text-sm text-muted lg:flex">
            <span class="size-2 rounded-full" :class="online ? 'bg-success' : 'bg-warning'" />
            {{ online ? 'Локальный сервер' : 'Нет связи' }}
          </div>
        </div>
      </aside>
      <main class="mx-auto w-full max-w-5xl min-w-0 space-y-5 px-4 py-6 sm:px-8 md:pt-5 lg:pb-10"
        :class="page.to === '/journal' && 'flex min-h-0 flex-1 flex-col'">
        <header class="mb-7 flex flex-wrap items-center gap-3">
          <h1 class="mr-auto text-3xl font-semibold tracking-tight text-highlighted">{{ page.label }}</h1>
          <Teleport defer to="#header-controls" :disabled="!badgesInHeader">
            <ConnectionBadges />
          </Teleport>
          <div class="ml-auto flex items-stretch gap-2">
            <UBadge v-bind="syncState" role="status" variant="subtle" size="lg" class="px-3 whitespace-normal" />
            <UButton :icon="active ? 'i-lucide-square' : 'i-lucide-play'" color="primary"
              :title="status?.catalogOnly ? 'Загрузка плейлистов' : syncState.label"
              variant="solid" size="lg" :label="active ? 'Остановить' : 'Запустить'"
              :disabled="!online || busy || status?.phase === 'stopping' || (!active && (dirty || missing || stale || !saved))"
              @click="command(active ? 'stop' : 'start')" />
          </div>
        </header>
        <UAlert v-if="!online" title="Ожидаем подключения к Mustash" description="Показаны последние полученные данные." color="warning" variant="subtle" />
        <UAlert v-if="status?.phase === 'authorizing'" title="Разрешите Mustash доступ к Spotify" description="В течение двух минут откройте ссылку и подтвердите вход. Затем вернитесь в эту вкладку." variant="soft">
          <template #actions><UButton :href="auth" external target="_blank" rel="noopener noreferrer" label="Войти в Spotify" trailing-icon="i-lucide-external-link" /></template>
        </UAlert>
        <UAlert v-if="status?.error && !status.catalogOnly && !blocked" title="Не удалось запустить обработку" :description="status.error" color="error" variant="subtle" />
        <UAlert v-if="notice" :title="notice" :description="issues.join(', ')" color="error" variant="subtle" />
        <UAlert v-if="stale" title="Настройки изменились в другой вкладке" color="warning" variant="subtle">
          <template #actions><UButton label="Загрузить новые настройки" @click="reload" /></template>
        </UAlert>
        <template v-if="saved">
          <UAlert v-if="missing && page.to === '/'" icon="i-lucide-unplug" variant="soft" title="Подготовьте Mustash к запуску" description="Сохраните настройки подключения. Затем загрузите список Spotify в разделе «Автоплейлисты» и выберите источники.">
            <template #actions><UButton to="/connection" label="Настроить подключение" trailing-icon="i-lucide-arrow-right" /></template>
          </UAlert>
          <Overview v-if="page.to === '/'" />
          <Journal v-else-if="page.to === '/journal'" />
          <RequestsPage v-else-if="page.to === '/requests'" />
          <EnvPage v-else-if="page.to === '/env'" />
          <BackupsPage v-else-if="page.to === '/backups'" />
          <SettingsPage v-else :page="page.to.slice(1)" />
          <div v-if="page.to !== '/env' && (dirty || success)" class="sticky bottom-4 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-default bg-elevated p-4 shadow-lg">
            <span v-if="invalidInterval" class="mr-auto text-sm text-error">Проверьте интервалы в «Настройках»</span>
            <span v-else class="mr-auto text-sm">{{ dirty ? 'Изменено полей: ' + Object.keys(changes).length : 'Настройки сохранены' }}</span>
            <template v-if="dirty">
              <UButton color="secondary" variant="solid" label="Отменить" :disabled="busy" @click="discard" />
              <UButton icon="i-lucide-check" :label="active && !status?.catalogOnly && Object.keys(changes).some(key => key !== 'NETWORK_DIAGNOSTICS') ? 'Сохранить и перезапустить' : 'Сохранить'" :loading="busy" :disabled="invalidInterval || stale || !online || (active && status?.catalogOnly)" @click="save" />
            </template>
          </div>
        </template>
      </main>
    </div>
  </UApp>
</template>
