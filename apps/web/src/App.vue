<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from "vue";
import { useRoute } from "vue-router";
import { ru } from "@nuxt/ui/locale";
import { active, blocked, busy, changes, command, dirty, discard, errors, notice, online, reload, saved, stale, status, useStream } from "./model";
import Overview from "./Overview.vue";
import Journal from "./Journal.vue";

const SettingsPage = defineAsyncComponent(() => import("./SettingsPage.vue"));
const EnvPage = defineAsyncComponent(() => import("./EnvPage.vue"));
const menu = [
  { to:"/", label:"Обзор", icon:"i-lucide-layout-dashboard" },
  { to:"/connection", label:"Подключение", icon:"i-lucide-plug" },
  { to:"/playlists", label:"Автоплейлисты", icon:"i-lucide-list-music" },
  { to:"/settings", label:"Настройки", icon:"i-lucide-settings-2" },
  { to:"/journal", label:"Журнал", icon:"i-lucide-scroll-text" },
  { to:"/env", label:"ENV", icon:"i-lucide-file-key" },
].map(item => ({ ...item, exact: true }));
const route = useRoute();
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
const labels = { starting:"Подключение", stopped:"Остановлено", running:"Работает", authorizing:"Нужен вход", error:"Ошибка", stopping:"Остановка" };
const auth = computed(() => new URL("/", saved.value?.values.SPOTIFY_REDIRECT_URI || location.origin).href);
const success = ref(false);
const issues = computed(() => Object.keys(errors.value));
const missing = computed(() => Object.keys(saved.value?.errors ?? {}).length > 0);
async function save() {
  success.value = await command("save");
  setTimeout(() => success.value = false, 3500);
}
useStream();
</script>

<template>
  <UApp :locale="ru">
    <div :class="page.to === '/journal' ? 'flex h-dvh flex-col lg:grid-rows-[minmax(0,1fr)]' : 'min-h-screen'"
      class="relative mx-auto max-w-screen-xl bg-muted dark:bg-elevated/75 lg:grid lg:grid-cols-[15rem_1fr]
      after:pointer-events-none after:absolute after:inset-0 after:z-10 after:border after:border-accented">
      <aside class="border-default bg-accented/50 dark:bg-default lg:border-r">
        <div class="flex flex-col gap-5 px-4 py-4 lg:sticky lg:top-0 lg:h-screen lg:gap-10 lg:py-8">
          <div class="flex items-center gap-3 px-2">
            <div class="grid size-10 place-items-center rounded-xl bg-primary text-inverted"><UIcon name="i-lucide-audio-lines" class="size-7" /></div>
            <span class="text-xl font-bold tracking-tight text-highlighted">Mustash</span>
            <UButton class="ml-auto" color="neutral" variant="outline" size="lg"
              :icon="dark ? 'i-lucide-sun' : 'i-lucide-moon'" :title="themeAction" :aria-label="themeAction" @click="toggleTheme" />
          </div>
          <UNavigationMenu orientation="vertical" :items="menu" class="hidden lg:block"
            :ui="{ link: 'not-data-active:text-default not-data-active:hover:text-highlighted before:bg-transparent' }" />
          <div class="flex gap-2 overflow-auto lg:hidden">
            <UButton v-for="item in menu" :key="item.to" v-bind="item" variant="ghost" color="neutral" active-color="primary" active-variant="link" />
          </div>
          <div class="mt-auto hidden items-center gap-2 px-2 text-sm text-muted lg:flex">
            <span class="size-2 rounded-full" :class="online ? 'bg-success' : 'bg-warning'" />
            {{ online ? 'Локальный сервер' : 'Нет связи' }}
          </div>
        </div>
      </aside>
      <main class="mx-auto w-full max-w-5xl min-w-0 space-y-5 px-4 py-6 sm:px-8 lg:py-10"
        :class="page.to === '/journal' && 'flex min-h-0 flex-1 flex-col'">
        <header class="mb-7 flex flex-wrap items-center gap-3">
          <h1 class="mr-auto text-3xl font-semibold tracking-tight text-highlighted">{{ page.label }}</h1>
          <UBadge v-if="status && blocked" color="error" variant="subtle" role="status" class="max-w-full whitespace-normal sm:whitespace-nowrap">
            Spotify API недоступен из-за лимитов до {{ new Date(status.blockedUntil).toLocaleString('ru-RU') }}
          </UBadge>
          <UBadge v-else-if="status" variant="subtle" :color="!online ? 'warning' : status.phase === 'running' ? 'success' : 'neutral'">
            {{ !online ? 'Нет связи' : status.catalogOnly && status.phase === 'starting' ? 'Загрузка плейлистов' : labels[status.phase] }}
          </UBadge>
          <UButton :icon="active ? 'i-lucide-square' : 'i-lucide-play'" :color="active ? 'neutral' : 'primary'"
            :variant="active ? 'outline' : 'solid'" size="lg" :label="active ? 'Остановить' : 'Запустить'"
            :disabled="!online || busy || status?.phase === 'stopping' || (!active && (dirty || missing || stale || !saved))"
            @click="command(active ? 'stop' : 'start')" />
        </header>
        <UAlert v-if="!online" title="Ожидаем подключения к Mustash" description="Показаны последние полученные данные." color="warning" variant="subtle" />
        <UAlert v-if="status?.phase === 'authorizing'" title="Разрешите Mustash доступ к Spotify" description="В течение двух минут откройте ссылку и подтвердите вход. Затем вернитесь в эту вкладку." variant="soft">
          <template #actions><UButton :href="auth" target="_blank" rel="noopener noreferrer" label="Войти в Spotify" trailing-icon="i-lucide-external-link" /></template>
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
          <EnvPage v-else-if="page.to === '/env'" />
          <SettingsPage v-else :page="page.to.slice(1)" />
          <div v-if="page.to !== '/env' && (dirty || success)" class="sticky bottom-4 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-default bg-elevated p-4 shadow-lg">
            <span class="mr-auto text-sm">{{ dirty ? 'Изменено полей: ' + Object.keys(changes).length : 'Настройки сохранены' }}</span>
            <template v-if="dirty">
              <UButton color="neutral" variant="outline" label="Отменить" :disabled="busy" @click="discard" />
              <UButton icon="i-lucide-check" :label="active && !status?.catalogOnly ? 'Сохранить и перезапустить' : 'Сохранить'" :loading="busy" :disabled="stale || !online || (active && status?.catalogOnly)" @click="save" />
            </template>
          </div>
        </template>
      </main>
    </div>
  </UApp>
</template>
