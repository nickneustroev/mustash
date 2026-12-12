<script setup lang="ts">
import FieldInput from "./FieldInput.vue";
import Rules from "./Rules.vue";
import { busy } from "./model";
defineProps<{ page: string }>();
const timing = [
  ["AUTO_PLAYLISTS_FREQUENT_SYNC_INTERVAL_MS", "Недавно сохранённые", "От 5 000 мс · обычно 10 минут"],
  ["AUTO_PLAYLISTS_RARE_SYNC_INTERVAL_MS", "Остальные плейлисты", "От 5 000 мс · обычно 3 часа"],
  ["AUTO_PLAYLISTS_SYNC_QUEUE_GAP_MS", "Пауза между циклами", "От 0 мс · обычно 1 минута"],
  ["POLL_INTERVAL_MS", "Опрос текущего трека", "От 500 мс · обычно 5 секунд"],
  ["SPOTIFY_MIN_REQUEST_GAP_MS", "Пауза между запросами", "От 0 мс · обычно 500 мс"],
  ["REQUEST_TIMEOUT_MS", "Ожидание ответа", "От 1 000 мс · обычно 10 секунд"],
] as const;
</script>

<template>
  <fieldset :disabled="busy" class="min-w-0 space-y-5">
    <template v-if="page === 'connection'">
      <section class="panel space-y-5">
        <div><h2>Приложение Spotify</h2><p class="sub">Создайте приложение в <a class="text-primary underline" href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">Spotify Dashboard</a>. Скопируйте ключи и зарегистрируйте адрес возврата.</p></div>
        <div class="fields">
          <FieldInput field="SPOTIFY_CLIENT_ID" label="Client ID" placeholder="Идентификатор приложения" />
          <FieldInput field="SPOTIFY_CLIENT_SECRET" label="Client Secret" type="password" placeholder="Секрет приложения" />
          <FieldInput field="SPOTIFY_REDIRECT_URI" label="Адрес возврата" help="Укажите этот адрес в Redirect URIs Spotify" />
          <FieldInput field="PORT" label="Порт OAuth" type="number" placeholder="Авто" help="По умолчанию из адреса возврата или 3000. В Docker проверьте публикацию порта." />
        </div>
      </section>
      <section class="panel space-y-5">
        <h2>Доступ к Spotify</h2>
        <div class="fields">
          <FieldInput field="SPOTIFY_PROXY_URL" label="Прокси" placeholder="http://user:password@host:port" type="password" />
          <FieldInput field="SPOTIFY_PROXY_REQUIRED" label="Обязательный прокси" type="switch" help="Запрещает прямые запросы при отказе прокси" />
        </div>
      </section>
      <section class="panel space-y-4">
        <h2>Хранение данных</h2>
        <FieldInput field="DATABASE_URL" label="Подключение PostgreSQL" type="password" placeholder="postgresql://user:password@host:5432/db" help="Без БД токены и состояние хранятся локально. Для истории и архива нужна база с применёнными миграциями." />
      </section>
    </template>
    <template v-else-if="page === 'playlists'">
      <section class="panel space-y-5">
        <div><h2>Избранное</h2><p class="sub">Каждое число создаёт отдельную подборку. Нажмите Enter после ввода. Очистите список, чтобы выключить обновление.</p></div>
        <div class="fields">
          <FieldInput field="SAVED_RECENT_WINDOWS" label="Недавно сохранённые" type="tags" placeholder="Например, 50" help="От 1 до 1000 треков" />
          <FieldInput field="SAVED_IN_YEAR_YEARS" label="По годам сохранения" type="tags" placeholder="Например, 2025" :help="'С 2006 по ' + (new Date().getUTCFullYear()+1) + ' год'" />
        </div>
      </section>
      <section class="panel"><Rules merged /></section>
      <section class="panel"><Rules /></section>
      <section class="panel"><FieldInput field="EXCLUDE_PLAYLIST_TITLE" label="Плейлист исключений" placeholder="Точное название в Spotify" help="Треки пропускаются в недавно сохранённых и первых N треках" /></section>
    </template>
    <template v-else>
      <section class="panel fields">
        <FieldInput field="TRACK_MONITORING_ENABLED" label="Отслеживание трека" type="switch" />
        <FieldInput field="APP_LOCALE" label="Язык сообщений журнала" type="locale" />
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
        <h2>Интервалы в миллисекундах</h2>
        <div class="fields">
          <FieldInput v-for="[key,label,help] in timing" :key="key" :field="key" :label="label" :help="help" type="number" />
        </div>
      </section>
    </template>
  </fieldset>
</template>
