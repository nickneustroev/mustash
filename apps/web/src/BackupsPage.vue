<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import type { BackupFile, BackupNote, BackupProgress, BackupSummary } from "../../auto-playlists/src/shared/backup";
import type { PlaylistOption } from "../../auto-playlists/src/shared/playlist-ref";
import { blocked, online, saved } from "./model";
import BackupContents from "./BackupContents.vue";
import { apiRequest } from "./session";
import PlaylistPicker from "./PlaylistPicker.vue";

const playlists = shallowRef<PlaylistOption[]>();
const sources = computed(() => playlists.value ?? []);
const search = ref("");
const selected = ref(new Set<string>());
const query = computed(() => search.value.trim().toLowerCase());
const visible = computed(() => sources.value.filter(item => item.name.toLowerCase().includes(query.value)));
function selectVisible() {
  visible.value.forEach(item => selected.value.add(item.id));
  search.value = "";
}
watch(() => saved.value?.revision, () => {
  playlists.value = undefined;
  selected.value.clear();
  search.value = "";
});

const history = shallowRef<BackupSummary[]>();
const progress = shallowRef<BackupProgress | null>(null);
const running = computed(() => progress.value?.phase === "running" || progress.value?.phase === "cancelling");
const percent = computed(() => {
  const p = progress.value;
  if (!p) return 0;
  const fraction = p.total ? p.trackCount / p.total : p.completed / p.playlistCount;
  return Math.min(100, Math.floor(fraction * 100));
});
const viewing = shallowRef<BackupFile>();
const notes = shallowRef<{ id: string; items: BackupNote[] }>();
const removing = shallowRef<BackupSummary>();
const statuses = {
  complete: { label: "Готово", color: "success" },
  partial: { label: "Неполный", color: "warning" },
  cancelled: { label: "Отменено", color: "neutral" },
} as const;
const date = (value: string) => new Date(value).toLocaleString("ru-RU");
const action = ref("");
const error = ref("");
const loadError = ref("");
const unavailable = computed(() => !online.value || blocked.value || running.value || !!action.value || !history.value);
const controller = new AbortController();
let timer: number | undefined;
let revision = 0;

async function request(path: string, body?: object) {
  const response = await apiRequest("/api/" + path, {
    cache: "no-store", signal: controller.signal,
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Команда не выполнена");
  return data;
}

async function refresh() {
  window.clearTimeout(timer);
  const version = ++revision;
  try {
    const data = await request("backups");
    if (version !== revision) return;
    history.value = data.history;
    progress.value = data.progress;
    loadError.value = "";
  } catch {
    if (version !== revision) return;
    loadError.value = "Не удалось получить историю бэкапов.";
  }
  if (running.value && !controller.signal.aborted) timer = window.setTimeout(refresh, 1000);
}

async function perform(command: "load" | "start" | "cancel" | "delete" | "view" | "notes", id?: string) {
  if (action.value) return;
  action.value = command;
  error.value = "";
  try {
    if (command === "load") {
      const current = saved.value?.revision;
      const data = await request("playlists", { refresh: true, includeLiked: true });
      if (current !== saved.value?.revision) return;
      playlists.value = data.items;
      selected.value = new Set(sources.value.filter(item => selected.value.has(item.id)).map(item => item.id));
    } else if (command === "notes") {
      notes.value = !id || notes.value?.id === id ? undefined : { id, items: await request("backups/" + id + "/notes") };
    } else if (command === "view") {
      viewing.value = await request("backups/" + id);
    } else {
      const body = command === "start" ? { ids: [...selected.value] } : command === "delete" ? { id } : {};
      await request("backups/" + command, body);
      await refresh();
    }
  } catch (reason) {
    error.value = reason instanceof Error && !(reason instanceof TypeError) ? reason.message : "Нет ответа от Mustash.";
  } finally {
    removing.value = undefined;
    action.value = "";
  }
}
onMounted(refresh);
onUnmounted(() => {
  window.clearTimeout(timer);
  controller.abort();
});
</script>

<template>
  <UAlert v-if="loadError" color="error" variant="subtle" :title="loadError">
    <template #actions><UButton label="Повторить" @click="refresh" /></template>
  </UAlert>
  <UAlert v-if="error" color="error" variant="subtle" :title="error" />
  <section class="panel space-y-4">
    <div>
      <h2>Новый бэкап</h2>
      <p class="sub">Сохраняются списки треков без аудиофайлов. Запускать синхронизацию не нужно.</p>
    </div>
    <UButton :color="playlists ? 'secondary' : 'primary'"
      :label="playlists ? 'Обновить список' : 'Получить плейлисты из Spotify'" :loading="action === 'load'"
      :disabled="unavailable" @click="perform('load')" />
    <div class="flex flex-wrap items-start gap-2">
      <PlaylistPicker v-model:search="search" multiple label="Плейлисты для бэкапа" class="min-w-48 flex-1"
        :sources="sources" :model-value="[...selected]" :disabled="!playlists || running || !!action"
        @update:model-value="selected = new Set($event)" />
      <UButton color="secondary" size="xl" :label="query ? 'Выбрать найденные' : 'Выбрать все'"
        :disabled="!visible.length || running || !!action" @click="selectVisible" />
      <UButton color="secondary" size="xl" label="Снять выбор" :disabled="!selected.size || running || !!action" @click="selected.clear()" />
    </div>
    <div v-if="!running" class="flex flex-wrap items-center gap-2">
      <UButton icon="i-lucide-archive" label="Создать бэкап" :loading="action === 'start'"
        :disabled="unavailable || !selected.size" @click="perform('start')" />
      <span v-if="playlists" class="sub">Выбрано {{ selected.size }} из {{ sources.length }}</span>
    </div>
    <UAlert v-if="progress?.phase === 'error'" color="error" variant="subtle" title="Бэкап не создан"
      :description="progress.error + ' Запросов к Spotify: ' + progress.spotifyRequests" />
    <div v-else-if="progress" class="space-y-2" role="status">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <strong class="font-medium wrap-anywhere">{{ progress.phase === 'cancelling' ? 'Отменяем бэкап…' : progress.current || 'Создаём бэкап…' }} · {{ percent }}%</strong>
        <UButton color="warning" label="Отменить бэкап" :loading="action === 'cancel' || progress.phase === 'cancelling'"
          :disabled="!!action || !online" @click="perform('cancel')" />
      </div>
      <UProgress :model-value="progress.total ? progress.trackCount : progress.completed" :max="progress.total || progress.playlistCount" aria-label="Создание бэкапа" />
      <p class="sub">Плейлистов {{ progress.completed }} из {{ progress.playlistCount }} · Треков {{ progress.trackCount }}<template v-if="progress.total != null"> из {{ progress.total }}</template> · Запросов к Spotify {{ progress.spotifyRequests }}</p>
    </div>
  </section>
  <section class="panel space-y-3">
    <h2>История бэкапов</h2>
    <p class="sub">Счётчик учитывает запросы к Spotify API при создании каждого бэкапа, включая повторы. Загрузка списка и фоновая синхронизация в него не входят.</p>
    <p v-if="!history && !loadError" class="sub">Загружаем историю…</p>
    <p v-else-if="history?.length === 0" class="sub">Сохранённых бэкапов пока нет.</p>
    <div v-for="item in history" :key="item.id" class="flex flex-wrap items-center justify-between gap-3 border-t border-default pt-3">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <time class="text-sm font-medium" :datetime="item.createdAt">{{ date(item.createdAt) }}</time>
          <UBadge variant="subtle" v-bind="statuses[item.status]" />
        </div>
        <p class="sub">Плейлистов {{ item.playlistCount }} · Треков {{ item.trackCount }} · Запросов к Spotify {{ item.spotifyRequests }}</p>
      </div>
      <div class="flex flex-wrap gap-2">
        <UButton v-if="item.noteCount" color="secondary" variant="solid" :disabled="!!action"
          :label="notes?.id === item.id ? 'Свернуть' : 'Примечания · ' + item.noteCount"
          :trailing-icon="notes?.id === item.id ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
          :aria-expanded="notes?.id === item.id" @click="perform('notes', item.id)" />
        <UButton color="primary" label="Открыть" :disabled="!!action" @click="perform('view', item.id)" />
        <UButton color="primary" icon="i-lucide-download" label="Скачать" :href="'/api/backups/' + item.id + '/download'" external download />
        <UButton color="error" icon="i-lucide-trash-2" :aria-label="'Удалить бэкап от ' + date(item.createdAt)"
          :disabled="!!action" @click="removing = item" />
      </div>
      <div v-if="notes?.id === item.id" class="w-full space-y-2 text-sm">
        <p>Spotify вернул не все сведения об этих треках. Доступные данные сохранены.</p>
        <ul class="max-h-64 space-y-1 overflow-y-auto">
          <li v-for="(note, index) in notes.items" :key="index" class="wrap-anywhere">
            {{ note.playlist }} · № {{ note.position }}<template v-if="note.track"> · {{ note.track }}</template>
            <span class="text-muted"> — отсутствуют данные ({{ note.missing.join(', ') }})</span>
          </li>
        </ul>
      </div>
    </div>
  </section>
  <BackupContents v-if="viewing" :file="viewing" @close="viewing = undefined" />
  <UModal v-if="removing" open title="Удалить бэкап?" :description="'Бэкап от ' + date(removing.createdAt) + ' будет удалён без возможности восстановления. Плейлисты Spotify останутся без изменений.'"
    @update:open="!$event && (removing = undefined)">
    <template #footer>
      <UButton color="secondary" label="Отмена" @click="removing = undefined" />
      <UButton color="error" label="Удалить" :loading="action === 'delete'" @click="perform('delete', removing.id)" />
    </template>
  </UModal>
</template>
