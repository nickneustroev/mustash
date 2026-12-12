<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { active, blocked, changes, online, saved, status } from "./model";
import { library } from "./library";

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
    const response = await fetch("/api/playlists", {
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

watch([online, running, () => saved.value?.revision], (_, previous, onCleanup) => {
  onCleanup(() => pending?.abort());
  if (previous[2] !== saved.value?.revision) library.value = null;
  loading.value = false;
  if (online.value) void load(false);
}, { immediate: true });
</script>

<template>
  <section class="panel flex flex-wrap items-center gap-3">
    <div class="mr-auto min-w-0">
      <h2>Плейлисты Spotify</h2>
      <p v-if="connectionChanged" class="sub">Сначала сохраните изменения подключения.</p>
      <p v-else-if="missing" class="sub">Перед загрузкой проверьте настройки в разделе «Подключение».</p>
      <p v-else-if="loading || status?.catalogOnly && active" class="sub" role="status">Загружаем плейлисты…</p>
      <p v-else-if="library" class="sub" role="status">{{ library.length ? 'Доступно для выбора: ' + library.length : 'В вашей библиотеке пока нет плейлистов.' }}</p>
      <p v-else-if="!blocked" class="sub">Загрузите список для выбора источников. Синхронизация не запустится.</p>
    </div>
    <UButton v-if="missing && !connectionChanged" to="/connection" variant="subtle" label="Подключение" />
    <UButton v-else variant="subtle" :icon="library ? 'i-lucide-refresh-cw' : 'i-lucide-download'"
      :label="library ? 'Обновить список' : 'Загрузить из Spotify'" :loading="loading"
      :disabled="!online || blocked || connectionChanged || (active && !running)" @click="load(true)" />
    <UAlert v-if="error" class="basis-full" color="error" variant="subtle" :title="error" />
  </section>
</template>
