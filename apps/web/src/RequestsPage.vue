<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import type { SpotifyStatsSnapshot } from "../../auto-playlists/src/shared/spotify-stats";
import { apiRequest } from "./session";

const operationNames: Record<string, string> = {
  "GET availability": "Проверка доступности Spotify",
  "POST /api/token": "Получение и обновление токена",
  "GET /v1/me": "Профиль пользователя",
  "GET /v1/me/player/currently-playing": "Текущий трек",
  "GET /v1/me/player/recently-played": "Недавно прослушанные треки",
  "GET /v1/me/tracks": "Избранные треки",
  "GET /v1/me/playlists": "Список плейлистов",
  "POST /v1/me/playlists": "Создание плейлиста",
  "GET /v1/playlists/:id": "Сведения о плейлисте",
  "GET /v1/playlists/:id/items": "Чтение треков плейлиста",
  "PUT /v1/playlists/:id/items": "Замена треков плейлиста",
  "POST /v1/playlists/:id/items": "Добавление треков в плейлист",
  "PUT /v1/playlists/:id/images": "Загрузка обложки",
};
const reasons = {
  quota: "Квота Spotify исчерпана",
  rate: "Превышена частота запросов",
  unknown: "Spotify не уточнил причину ограничения",
};
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" });
const count = new Intl.NumberFormat("ru-RU");
const stats = shallowRef<SpotifyStatsSnapshot>();
const limit = computed(() => stats.value?.lastLimit);
const failed = ref(false);
const controller = new AbortController();
let timer: number | undefined;

async function refresh() {
  try {
    const response = await apiRequest("/api/spotify/stats", { cache: "no-store", signal: controller.signal });
    if (!response.ok) throw new Error();
    stats.value = await response.json();
    failed.value = false;
  } catch {
    if (!controller.signal.aborted) failed.value = true;
  }
  if (!controller.signal.aborted) timer = window.setTimeout(refresh, 10_000);
}

onMounted(refresh);
onUnmounted(() => {
  window.clearTimeout(timer);
  controller.abort();
});
</script>

<template>
  <UAlert v-if="failed" color="error" variant="subtle" title="Не удалось обновить статистику"
    :description="stats ? 'Показаны последние полученные данные.' : 'Повторим через 10 секунд.'" />
  <p v-else-if="!stats" class="sub" role="status">Загружаем статистику…</p>
  <template v-if="stats">
    <UAlert v-if="stats.storageError" color="warning" variant="subtle" title="Ошибка хранения статистики"
      description="Часть запросов могла не попасть в отчёт." />
    <section class="panel space-y-3">
      <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2>Запросы к Spotify</h2>
        <span class="text-xs text-muted">Учёт с {{ date.format(stats.since) }}</span>
      </div>
      <p class="sub">Учитываются только запросы этого экземпляра Mustash, включая фоновые проверки, повторы и ошибки. По числу запросов нельзя определить расход квоты Spotify.</p>
      <div v-if="limit" class="border-y border-default py-3 text-sm">
        <h3 class="font-medium">Последнее ограничение (HTTP 429) · {{ date.format(limit.at) }}</h3>
        <p>{{ reasons[limit.kind] }}. Пауза до {{ date.format(limit.until) }} ({{ count.format(limit.retryAfterSeconds) }} с).</p>
        <p class="text-muted wrap-anywhere">{{ operationNames[limit.operation] ?? 'Другая операция' }} · <code class="text-xs">{{ limit.operation }}</code></p>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm tabular-nums" aria-label="Запросы к Spotify по операциям">
          <thead class="bg-muted text-xs text-muted">
            <tr>
              <th scope="col" class="p-2 font-medium">Операция</th>
              <th scope="col" class="p-2 text-right font-medium whitespace-nowrap">За 1 ч.</th>
              <th scope="col" class="p-2 text-right font-medium whitespace-nowrap">За 24 ч.</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr class="font-semibold text-highlighted">
              <th scope="row" class="p-2">Всего</th>
              <td class="p-2 text-right">{{ count.format(stats.hour) }}</td>
              <td class="p-2 text-right">{{ count.format(stats.day) }}</td>
            </tr>
            <tr v-for="row in stats.operations" :key="row.operation">
              <th scope="row" class="p-2 font-medium wrap-anywhere">
                {{ operationNames[row.operation] ?? 'Другая операция' }}
                <code class="block text-xs font-normal text-muted">{{ row.operation }}</code>
              </th>
              <td class="p-2 text-right">{{ count.format(row.hour) }}</td>
              <td class="p-2 text-right">{{ count.format(row.day) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!stats.operations.length" class="sub">За последние 24 часа запросов не было.</p>
    </section>
  </template>
</template>
