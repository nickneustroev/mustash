<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { active, blocked, changes, online, saved, status } from "./model";
import { library } from "./library";
import { apiRequest } from "./session";

const loading = ref(false);
const error = ref("");
const running = computed(() => status.value?.phase === "running");
const connectionChanged = computed(() => Object.keys(changes.value).some(key =>
  key.startsWith("SPOTIFY_") || key === "DATABASE_URL" || key === "PORT"));
const missing = computed(() => Object.keys(saved.value?.errors ?? {}).length > 0);
let pending: AbortController | undefined;

async function load(refresh: boolean) {
  pending?.abort();
  const controller = new AbortController();
  pending = controller;
  loading.value = true;
  error.value = "";
  try {
    const response = await apiRequest("/api/playlists", {
      method: "POST", cache: "no-store", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh }),
    });
    const data = await response.json();
    if (controller.signal.aborted) return;
    if (response.ok) library.value = data.items;
    else error.value = data.error || "Не удалось получить плейлисты";
  } catch {
    if (!controller.signal.aborted) error.value = "Нет ответа от Mustash. Повторите загрузку.";
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}

const plural = new Intl.PluralRules("ru-RU");
function loadedLabel(count: number) {
  const form = plural.select(count);
  if (form === "one") return "Загружен " + count + " плейлист Spotify";
  return "Загружено " + count + (form === "few" ? " плейлиста Spotify" : " плейлистов Spotify");
}

watch([online, running, () => saved.value?.revision], (_, previous, onCleanup) => {
  onCleanup(() => pending?.abort());
  if (previous[2] !== saved.value?.revision) library.value = null;
  loading.value = false;
  if (online.value) void load(false);
}, { immediate: true });
</script>

<template>
  <section class="panel flex flex-wrap items-center gap-3 py-3 sm:py-3" aria-label="Плейлисты Spotify">
    <div class="mr-auto min-w-0">
      <p v-if="connectionChanged" class="sub">Сначала сохраните изменения подключения.</p>
      <p v-else-if="missing" class="sub">Перед загрузкой проверьте настройки в разделе «Подключение».</p>
      <p v-else-if="loading || status?.catalogOnly && active" class="sub" role="status">Загружаем плейлисты Spotify…</p>
      <p v-else-if="library" class="text-sm font-medium" role="status">{{ loadedLabel(library.length) }}</p>
      <p v-else-if="!blocked" class="sub">Загрузите список для выбора источников. Синхронизация не запустится.</p>
      <p v-else class="text-sm font-medium">Плейлисты Spotify</p>
    </div>
    <UButton v-if="missing && !connectionChanged" to="/connection" variant="solid" label="Подключение" />
    <UButton v-else variant="solid" :color="library ? 'secondary' : 'primary'" :icon="library ? 'i-lucide-refresh-cw' : 'i-lucide-download'"
      :label="library ? 'Обновить список' : 'Загрузить из Spotify'" :loading="loading"
      :disabled="!online || blocked || connectionChanged || (active && !running)" @click="load(true)" />
    <UAlert v-if="error" class="basis-full" color="error" variant="subtle" :title="error" />
  </section>
</template>
