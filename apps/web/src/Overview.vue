<script setup lang="ts">
import { computed } from "vue";
import { saved, status, online, blocked } from "./model";
import { readInterval } from "./interval";
import Journal from "./Journal.vue";
import SyncTable from "./SyncTable.vue";

const pollInterval = computed(() => {
  const { amount, unit } = readInterval(saved.value?.values.POLL_INTERVAL_MS ?? "");
  const labels = { seconds: "с", minutes: "мин.", hours: "ч." };
  return amount ? amount + " " + labels[unit] : "";
});
const playback = computed(() => {
  const s = status.value;
  if (!online.value || !s) return { title: "Нет связи с Mustash" };
  if (saved.value?.values.TRACK_MONITORING_ENABLED === "false") return { title: "Отслеживание выключено в настройках" };
  if (s.phase === "stopped" || s.phase === "stopping") {
    return { title: "Отслеживание остановлено", detail: "Запустите Mustash, чтобы узнать, что играет." };
  }
  if (blocked.value || s.spotifyRetryAt !== undefined) return { title: "Отслеживание приостановлено" };
  if (s.phase === "authorizing") return { title: "Ожидаем входа в Spotify" };
  if (s.phase === "starting") return { title: "Подключаемся к Spotify…" };
  if (s.phase === "error" || s.pollFailed) return { title: "Не удалось проверить, что играет" };
  if (!s.polledAt) return { title: "Проверяем, что играет…" };
  if (!s.track?.isPlaying) return { title: "Сейчас ничего не играет" };
  return { title: s.track.trackName || "Без названия", artists: s.track.artists.join(", "), playing: true };
});
</script>
<template>
  <section aria-label="Воспроизведение в Spotify" class="panel flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-3 text-sm sm:px-5 sm:py-3">
    <div class="flex min-w-0 flex-1 basis-64 items-center gap-2">
      <UIcon name="i-lucide-audio-lines" class="size-5 shrink-0 text-primary" />
      <p class="min-w-0 wrap-anywhere">
        <span v-if="playback.playing" class="text-muted">Сейчас играет </span>
        <strong class="font-medium text-highlighted">{{ playback.title }}</strong>
        <span v-if="playback.artists"> — {{ playback.artists }}</span>
        <span v-if="playback.detail" class="text-muted"> {{ playback.detail }}</span>
      </p>
    </div>
    <span v-if="pollInterval && saved?.values.TRACK_MONITORING_ENABLED !== 'false'" class="text-xs text-muted">Интервал опроса {{ pollInterval }}</span>
  </section>
  <div class="grid grid-cols-1 gap-5">
    <section class="panel">
      <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2>Синхронизация</h2>
        <UButton to="/playlists" color="secondary" variant="solid" icon="i-lucide-sliders-horizontal" label="Настроить" />
      </div>
      <SyncTable />
    </section>
    <Journal compact />
  </div>
</template>
