<script setup lang="ts">
import { computed, ref } from "vue";
import type { BackupFile } from "../../auto-playlists/src/shared/backup";

const props = defineProps<{ file: BackupFile }>();
defineEmits<{ close: [] }>();
const options = computed(() => props.file.playlists.map((item, index) => ({
  label: item.name + " · " + item.tracks.length + (item.error ? " · Ошибка" : ""),
  value: index,
})));
const index = ref(0);
const playlist = computed(() => props.file.playlists[index.value]);
const page = ref(1);
const pageSize = 50;
const tracks = computed(() => playlist.value?.tracks.slice((page.value - 1) * pageSize, page.value * pageSize));
</script>

<template>
  <UModal open :title="'Бэкап от ' + new Date(file.createdAt).toLocaleString('ru-RU')"
    :description="`Плейлистов ${file.playlistCount} · Треков ${file.trackCount} · Запросов к Spotify ${file.spotifyRequests}`"
    @update:open="!$event && $emit('close')">
    <template #body>
      <div v-if="playlist" class="space-y-3">
        <USelect v-model="index" class="w-full" :items="options" aria-label="Плейлист" @update:model-value="page = 1" />
        <p v-if="playlist.description" class="sub wrap-anywhere">{{ playlist.description }}</p>
        <UAlert v-if="playlist.error" color="error" variant="subtle" :title="playlist.error" />
        <p v-if="!playlist.tracks.length" class="sub">Сохранённых треков нет.</p>
        <ol v-else :key="index + '-' + page" :start="(page - 1) * pageSize + 1" class="max-h-[45dvh] list-decimal space-y-2 overflow-auto pl-10 text-sm">
          <li v-for="(track, number) in tracks" :key="number" class="wrap-anywhere">
            <p class="font-medium">{{ track.name || 'Без названия' }}</p>
            <p class="text-muted">{{ [track.artists.join(', '), track.album].filter(Boolean).join(' · ') }}</p>
          </li>
        </ol>
        <UPagination v-if="playlist.tracks.length > pageSize" v-model:page="page" :items-per-page="pageSize"
          :total="playlist.tracks.length" :sibling-count="0" :show-edges="false" size="sm" />
      </div>
      <p v-else class="sub">Сохранённых плейлистов нет.</p>
    </template>
  </UModal>
</template>
