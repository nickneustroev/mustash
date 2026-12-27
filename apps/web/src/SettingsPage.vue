<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import type { Settings } from "../../auto-playlists/src/control/settings";
import FieldInput from "./FieldInput.vue";
import IntervalInput from "./IntervalInput.vue";
import Rules from "./Rules.vue";
import PlaylistLibrary from "./PlaylistLibrary.vue";
import PlaylistPicker from "./PlaylistPicker.vue";
import { busy, change, online, saved, value } from "./model";
import { apiRequest } from "./session";
const props = defineProps<{ page: string }>();
const connection = shallowRef<ReturnType<Settings["connection"]>["values"]>();
const failed = ref(false);
const retry = ref(0);
const autoPort = computed(() => {
  try { return new URL(value("SPOTIFY_REDIRECT_URI")).port || "3000"; }
  catch { return "3000"; }
});

watch([() => props.page, () => saved.value?.revision, online, retry], async ([page, revision], _, onCleanup) => {
  connection.value = undefined;
  failed.value = false;
  if (page !== "connection" || !online.value) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  try {
    const response = await apiRequest("/api/connection", {
      method: "POST", cache: "no-store", signal: controller.signal,
      headers: { "Content-Type": "application/json", "X-Mustash-View": "connection" },
      body: "{}",
    });
    if (!response.ok) throw new Error();
    const data: ReturnType<Settings["connection"]> = await response.json();
    if (data.revision !== revision) throw new Error();
    if (!controller.signal.aborted) connection.value = data.values;
  } catch {
    if (!controller.signal.aborted) failed.value = true;
  }
}, { immediate: true });

const playlistTabs = [
  { label: "Избранное", slot: "favorites" },
  { label: "Сборные плейлисты", slot: "merged" },
  { label: "Первые N треков", slot: "recent" },
  { label: "Плейлист исключений", slot: "excluded" },
];

const timing = [
  ["AUTO_PLAYLISTS_FREQUENT_SYNC_INTERVAL_MS", "Недавно сохранённые", 5000, "10 минут"],
  ["AUTO_PLAYLISTS_RARE_SYNC_INTERVAL_MS", "Остальные плейлисты", 5000, "3 часа"],
  ["AUTO_PLAYLISTS_SYNC_QUEUE_GAP_MS", "Пауза между циклами", 0, "1 минута"],
  ["POLL_INTERVAL_MS", "Опрос текущего трека", 500, "5 секунд"],
  ["SPOTIFY_MIN_REQUEST_GAP_MS", "Пауза между запросами", 0, "0,5 с"],
  ["REQUEST_TIMEOUT_MS", "Ожидание ответа", 1000, "10 секунд"],
] as const;
</script>

<template>
  <fieldset :disabled="busy" class="min-w-0 space-y-5">
    <UAlert v-if="page === 'connection' && failed" title="Не удалось загрузить реквизиты подключения" color="error" variant="subtle">
      <template #actions><UButton label="Повторить" @click="retry++" /></template>
    </UAlert>
    <p v-else-if="page === 'connection' && !connection" class="sub">Загружаем реквизиты подключения…</p>
    <template v-else-if="page === 'connection' && connection">
      <section class="panel space-y-5">
        <div><h2>Приложение Spotify</h2><p class="sub">Создайте приложение в <a class="text-primary underline" href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">Spotify Dashboard</a>. Скопируйте ключи и зарегистрируйте адрес возврата.</p></div>
        <div class="fields">
          <FieldInput field="SPOTIFY_CLIENT_ID" label="Client ID" placeholder="Идентификатор приложения" />
          <FieldInput field="SPOTIFY_CLIENT_SECRET" label="Client Secret" type="secret" :original="connection.SPOTIFY_CLIENT_SECRET" placeholder="Секрет приложения" />
          <FieldInput field="SPOTIFY_REDIRECT_URI" label="Адрес возврата" help="Укажите этот адрес в Redirect URIs Spotify" />
          <FieldInput field="PORT" label="Порт OAuth" type="number" :placeholder="'Авто · ' + autoPort" help="По умолчанию из адреса возврата или 3000. В Docker проверьте публикацию порта." />
        </div>
      </section>
      <section class="panel space-y-5">
        <h2>Доступ к Spotify</h2>
        <div class="fields">
          <FieldInput field="SPOTIFY_PROXY_URL" label="Прокси" placeholder="http://user:password@host:port" type="secret" :original="connection.SPOTIFY_PROXY_URL" />
          <FieldInput field="SPOTIFY_PROXY_REQUIRED" label="Обязательный прокси" type="switch" help="Запрещает прямые запросы при отказе прокси" />
        </div>
      </section>
      <section class="panel space-y-4">
        <h2>Хранение данных</h2>
        <FieldInput field="DATABASE_URL" label="Подключение PostgreSQL" type="secret" :original="connection.DATABASE_URL" placeholder="postgresql://user:password@host:5432/db" help="Без БД токены и состояние хранятся локально. Для истории и архива нужна база с применёнными миграциями." />
      </section>
    </template>
    <template v-else-if="page === 'playlists'">
      <PlaylistLibrary />
      <UTabs :items="playlistTabs" :unmount-on-hide="false" class="gap-4"
        :ui="{ list: 'overflow-x-auto', trigger: 'shrink-0' }">
        <template #favorites>
          <section class="panel space-y-5">
            <div class="space-y-3">
              <p class="sub">В поле «Недавно сохранённые» укажите нужные размеры плейлистов. Нажимайте Enter после каждого числа. Для каждого размера будет создан отдельный плейлист. Максимальный размер — 1000 треков.</p>
              <FieldInput class="w-1/2" field="SAVED_RECENT_WINDOWS" label="Недавно сохранённые" type="tags" size="xl" placeholder="Например, 50" />
            </div>
            <div class="space-y-3">
              <p class="sub">В поле «По годам сохранения» укажите нужные годы. Нажимайте Enter после каждого года. Для каждого года будет создан отдельный плейлист с треками, которые вы добавили в избранное в этом году.</p>
              <FieldInput class="w-1/2" field="SAVED_IN_YEAR_YEARS" label="По годам сохранения" type="tags" size="xl" placeholder="Например, 2025" :help="'С 2006 по ' + (new Date().getUTCFullYear()+1) + ' год'" />
            </div>
          </section>
        </template>
        <template #merged>
          <section class="panel"><Rules merged /></section>
        </template>
        <template #recent>
          <section class="panel"><Rules /></section>
        </template>
        <template #excluded>
          <section class="panel space-y-3">
            <p class="sub">Треки из указанного плейлиста будут пропускаться в плейлистах «Недавно сохранённые» и «Первые N треков».</p>
            <FieldInput field="EXCLUDE_PLAYLIST_TITLE" hide-label label="Плейлист исключений">
              <PlaylistPicker class="w-[300px] max-w-full" label="Плейлист исключений" :model-value="[value('EXCLUDE_PLAYLIST_TITLE').trim()].filter(Boolean)"
                @update:model-value="change('EXCLUDE_PLAYLIST_TITLE', $event[0] ?? '')" />
            </FieldInput>
          </section>
        </template>
      </UTabs>
    </template>
    <template v-else>
      <section class="panel fields">
        <FieldInput field="TRACK_MONITORING_ENABLED" label="Отслеживание трека" type="switch" />
        <FieldInput field="APP_LOCALE" label="Язык сообщений журнала" type="locale" />
        <FieldInput v-if="saved?.sources.NETWORK_DIAGNOSTICS" field="NETWORK_DIAGNOSTICS" label="Подробная диагностика сети" type="switch" help="Записывать также успешные запросы и проверки подключений в temp/network.jsonl. Ошибки и повторы записываются всегда." />
      </section>
      <section class="panel space-y-5">
        <div><h2>Оформление плейлистов</h2><p class="sub">Название и обложка применяются при создании плейлиста.</p></div>
        <div class="fields">
          <FieldInput field="AUTO_PLAYLISTS_PLAYLIST_PREFIX" label="Префикс" placeholder="Без префикса" />
          <FieldInput field="AUTO_PLAYLISTS_PLAYLIST_SUFFIX" label="Суффикс" placeholder="[AUTO]" />
          <FieldInput field="SAVED_RECENT_COVER_COLOR" label="Недавно сохранённые" type="color" />
          <FieldInput field="SAVED_IN_YEAR_COVER_COLOR" label="По годам" type="color" />
          <FieldInput field="RECENT_FROM_PLAYLISTS_COVER_COLOR" label="Первые N треков" type="color" />
        </div>
      </section>
      <section class="panel space-y-5">
        <h2>Интервалы</h2>
        <div class="fields">
          <IntervalInput v-for="[key,label,minimum,usual] in timing" :key="key" :field="key" :label="label" :minimum="minimum" :usual="usual" />
        </div>
      </section>
    </template>
  </fieldset>
</template>
