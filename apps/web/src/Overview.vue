<script setup lang="ts">
import { computed } from "vue";
import { clock, saved, status, online, blocked } from "./model";
import Journal from "./Journal.vue";

const cycles = [
  ["frequent", "Недавно сохранённые", "SAVED_RECENT_WINDOWS", "i-lucide-heart"],
  ["rare", "По годам", "SAVED_IN_YEAR_YEARS", "i-lucide-calendar-days"],
  ["merged", "Сборные", "AUTO_PLAYLISTS_MERGED_PLAYLISTS", "i-lucide-layers"],
  ["playlist-recent", "Первые N треков", "AUTO_PLAYLISTS_RECENT_FROM_PLAYLISTS", "i-lucide-list-music"],
] as const;
const phases = { queued: "В очереди", running: "Обновление", done: "Завершено", error: "Ошибка" };
const track = computed(() => {
  const s = status.value;
  if (saved.value?.values.TRACK_MONITORING_ENABLED === "false") return "Мониторинг выключен";
  if (!s || s.phase !== "running") return "Нет данных о треке";
  if (!online.value || blocked.value || s.pollFailed) return "Данные недоступны";
  if (!s.polledAt) return "Ожидаем первый опрос";
  return s.track?.isPlaying ? s.track.trackName || "Без названия" : "Нет воспроизведения";
});
const rows = computed(() => cycles.map(([mode,label,key,icon]) => ({
  mode,label,icon, enabled: !!saved.value?.values[key], cycle: status.value?.cycles[mode],
})));
</script>
<template>
  <section class="grid gap-5 lg:grid-cols-5">
    <div class="panel flex flex-col justify-between gap-6 lg:col-span-3">
      <div class="flex items-center gap-2">
        <UIcon name="i-lucide-audio-lines" class="size-5 text-primary" />
        <span class="eyebrow">Сейчас играет</span>
      </div>
      <div class="flex items-center gap-5">
        <div class="grid size-20 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <UIcon name="i-lucide-disc-3" class="size-12" />
        </div>
        <div class="min-w-0">
          <h2 class="truncate text-xl">{{ track }}</h2>
          <p v-if="status?.track?.isPlaying && status.phase === 'running'" class="sub truncate">{{ status.track.artists.join(', ') }}</p>
          <p class="sub">{{ status?.polledAt ? 'Последний опрос в ' + clock(status.polledAt) : 'Spotify' }}</p>
        </div>
      </div>
    </div>
    <div class="panel space-y-4 lg:col-span-2">
      <div class="flex items-center justify-between"><span class="eyebrow">Подключение</span><UButton to="/connection" color="neutral" variant="ghost" icon="i-lucide-arrow-up-right" aria-label="Открыть подключение" /></div>
      <dl class="space-y-3 text-sm">
        <div class="flex justify-between"><dt class="text-muted">Spotify</dt><dd>{{ status?.authenticated ? 'Авторизован' : 'Нет соединения' }}</dd></div>
        <div class="flex justify-between"><dt class="text-muted">Канал</dt><dd>{{ status?.transport === 'proxy' ? 'Прокси' : status?.transport === 'direct' ? 'Прямой' : '—' }}</dd></div>
        <div class="flex justify-between"><dt class="text-muted">Хранение</dt><dd>{{ status?.database ? 'PostgreSQL' : saved?.hidden.includes('DATABASE_URL') ? 'БД не подключена' : 'Локальное' }}</dd></div>
      </dl>
    </div>
  </section>
  <section class="panel">
    <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h2>Синхронизация</h2>
      <UButton to="/playlists" color="neutral" variant="outline" icon="i-lucide-sliders-horizontal" label="Настроить" />
    </div>
    <div class="divide-y divide-default">
      <div v-for="row in rows" :key="row.mode" class="flex flex-wrap items-center gap-3 py-4 last:pb-0">
        <UIcon :name="row.icon" class="size-5" :class="row.enabled ? 'text-primary' : 'text-muted'" />
        <div class="flex-1 min-w-36">
          <p class="text-sm font-medium">{{ row.label }}</p>
          <p v-if="row.cycle?.at" class="sub">{{ clock(row.cycle.at) }}
            <template v-if="row.cycle.phase !== 'error'"> · Обновлено {{ row.cycle.updated }} из {{ row.cycle.total }} · Операций клиента {{ row.cycle.operations }}</template>
          </p>
        </div>
        <UBadge variant="subtle" :color="row.cycle?.phase === 'error' ? 'error' : row.cycle ? 'primary' : 'neutral'">
          {{ row.cycle ? phases[row.cycle.phase] : row.enabled ? 'Ожидает запуска' : 'Выключено' }}
        </UBadge>
      </div>
    </div>
  </section>
  <Journal compact />
</template>
