<script setup lang="ts">
import { computed, ref } from "vue";
import { blocked, busy, command, now, online, saved, status } from "./model";
import { configuredPlaylists } from "./syncOverview";

const columns = ["Группа", "Плейлисты", "Периодичность", "Последняя проверка", "До следующего запуска"];
const expanded = ref<Record<string, boolean>>({});
const groups = [
  ["frequent", "Недавно сохранённые", "SAVED_RECENT_COVER_COLOR"],
  ["rare", "По годам", "SAVED_IN_YEAR_COVER_COLOR"],
  ["merged", "Сборные", null],
  ["playlist-recent", "Первые N треков", "RECENT_FROM_PLAYLISTS_COVER_COLOR"],
] as const;
const phases = { queued: null, running: null, done: null, error: "Ошибка" };
const configured = computed(() => configuredPlaylists(saved.value?.values));
const exact = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" });
const plural = new Intl.PluralRules("ru-RU");
function unit(n: number, one: string, few: string, many: string) {
  const form = plural.select(n);
  return n + " " + (form === "one" ? one : form === "few" ? few : many);
}
function duration(delta: number, interval = false) {
  const total = Math.floor(delta / 60000);
  const days = Math.floor(total / 1440);
  const hours = Math.floor(total / 60) % 24;
  const minutes = total % 60;
  const parts = [
    days && unit(days, "день", "дня", "дней"),
    hours && hours + " ч.",
    minutes && minutes + " мин.",
    interval && delta % 60000 && (delta % 60000) / 1000 + " с",
  ].filter(Boolean);
  return (interval ? parts : parts.slice(0, 2)).join(" ");
}
function relative(at: number, future = false) {
  const delta = Math.max(0, future ? at - now.value : now.value - at);
  if (delta < 60000) return future ? "< 1 мин." : "< 1 мин. назад";
  return future ? duration(delta) : duration(delta) + " назад";
}
const rows = computed(() => groups.map(([mode, label, colorKey]) => {
  const s = status.value;
  const cycle = s?.cycles[mode];
  const names = cycle?.playlistNames ?? configured.value[mode];
  const active = online.value && s?.phase === "running" && !s.catalogOnly;
  const values = saved.value?.values;
  const hex = colorKey && values?.[colorKey]?.trim().replace(/^#/, "");
  const interval = Number(mode === "frequent" ? values?.AUTO_PLAYLISTS_FREQUENT_SYNC_INTERVAL_MS : values?.AUTO_PLAYLISTS_RARE_SYNC_INTERVAL_MS);
  const last = cycle?.lastSuccessAt ?? (cycle?.phase !== "error" && cycle?.updated != null ? cycle.at : undefined);
  const plan = cycle?.nextAt ?? (cycle?.at && interval > 0 ? cycle.at + interval : undefined);
  const paused = active && !blocked.value && s.spotifyRetryAt !== undefined;
  const activity = !active || paused || blocked.value ? null
    : cycle?.phase === "running" ? "Идёт синхронизация"
    : cycle?.phase === "queued" ? "В очереди" : null;
  // nextAt is the next periodic tick, even when the current job is still queued.
  const next = active && !paused && !activity && cycle?.phase !== "queued" && plan ? Math.max(plan, s.blockedUntil) : undefined;
  const state = !online.value ? "Нет связи" : !names.length ? "Выключено"
    : paused ? null : active && cycle ? phases[cycle.phase] : "Ожидает запуска";
  return {
    mode, label, names, last, cycle,
    canSync: active && !paused && !blocked.value && (cycle?.phase === "done" || cycle?.phase === "error"),
    cover: hex ? "#" + hex : undefined,
    activity: state ?? activity,
    frequency: names.length && interval > 0 ? duration(interval, true) : "—",
    color: state === "Ошибка" ? "error" as const : state ? "neutral" as const
      : cycle?.phase === "queued" ? "warning" as const : "primary" as const,
    next: next && next > now.value ? next : undefined,
    estimate: !state && !!next && !cycle?.nextAt && next > now.value,
    waiting: (paused || blocked.value) && names.length ? "Пауза" : next ? "Ожидание" : "—",
  };
}));
</script>

<template>
  <div class="overflow-x-auto">
    <table aria-label="Синхронизация плейлистов" class="w-full text-left text-sm tabular-nums">
      <thead class="bg-muted text-muted">
        <tr>
          <th scope="col" class="w-8"><span class="sr-only">Цвет обложки</span></th>
          <th v-for="title in columns" :key="title" scope="col" class="px-2 py-2 text-xs font-medium">
            {{ title }}
          </th>
          <th scope="col"><span class="sr-only">Подробности</span></th>
        </tr>
      </thead>
      <tbody v-for="row in rows" :key="row.mode" class="border-b border-default last:border-0">
        <tr>
          <td class="px-2 py-3">
            <span v-if="row.cover" class="block size-4 rounded-sm border border-default" :style="{ backgroundColor: row.cover }">
              <span class="sr-only">{{ row.cover }}</span>
            </span>
            <span v-else class="block w-4 text-center text-muted" title="Обложка по умолчанию">—<span class="sr-only"> Обложка по умолчанию</span></span>
          </td>
          <th scope="row" class="px-2 py-3 font-medium">
            {{ row.label }}
          </th>
          <td class="min-w-40 px-2 py-3">
            <ul v-if="row.names.length" class="space-y-1">
              <li v-for="(name, index) in row.names" :key="index" class="wrap-anywhere">{{ name }}</li>
            </ul>
            <span v-else>—</span>
          </td>
          <td class="px-2 py-3">{{ row.frequency }}</td>
          <td v-if="row.activity" colspan="2" class="px-2 py-3 text-center">
            <UBadge variant="subtle" :color="row.color">{{ row.activity }}</UBadge>
          </td>
          <td v-else class="px-2 py-3">
            <UTooltip v-if="row.last" :text="exact.format(row.last)" :ui="{ content: 'whitespace-nowrap' }">
              <span tabindex="0" class="cursor-help">{{ relative(row.last) }}</span>
            </UTooltip>
            <span v-else>—</span>
          </td>
          <td v-if="!row.activity" class="px-2 py-3">
            <UTooltip v-if="row.next" :text="exact.format(row.next)" :ui="{ content: 'whitespace-nowrap' }">
              <span tabindex="0" class="cursor-help">{{ row.estimate ? "≈ " : "" }}{{ relative(row.next, true) }}</span>
            </UTooltip>
            <span v-else>{{ row.waiting }}</span>
          </td>
          <td class="px-2 py-3 text-right">
            <UButton size="xs" color="secondary" variant="solid"
              :label="expanded[row.mode] ? 'Свернуть' : 'Подробнее'"
              :trailing-icon="expanded[row.mode] ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
              :aria-expanded="!!expanded[row.mode]" :aria-controls="'details-' + row.mode"
              :aria-label="(expanded[row.mode] ? 'Свернуть' : 'Подробнее') + ' — ' + row.label"
              @click="expanded[row.mode] = !expanded[row.mode]" />
          </td>
        </tr>
        <tr v-show="expanded[row.mode]" :id="'details-' + row.mode" class="bg-muted">
          <td :colspan="columns.length + 2" class="px-4 py-3">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <dl v-if="row.last && row.cycle" class="flex flex-wrap gap-x-8 gap-y-2">
                <div>
                  <dt class="text-xs text-muted">Последняя успешная проверка</dt>
                  <dd class="font-medium">{{ exact.format(row.last) }}</dd>
                </div>
                <div>
                  <dt class="text-xs text-muted">Обновлено плейлистов</dt>
                  <dd class="font-medium">{{ row.cycle.updated ?? "—" }} из {{ row.cycle.total }}</dd>
                </div>
                <div>
                  <dt class="text-xs text-muted">Запросы к Spotify API</dt>
                  <dd class="font-medium">{{ row.cycle.spotifyRequests ?? "—" }}</dd>
                </div>
              </dl>
              <p v-else class="text-muted">Пока нет данных об успешной проверке.</p>
              <UButton label="Синхронизировать сейчас" size="sm" color="primary" variant="solid"
                :disabled="busy || !row.canSync" @click="command('sync', row.mode)" />
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <p v-if="rows.some(row => row.estimate)" class="sub mt-2">≈ Время рассчитано по интервалу с момента завершения проверки. Фактический запуск может отличаться.</p>
</template>
