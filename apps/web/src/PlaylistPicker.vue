<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { playlistLabel, playlistRef, playlistValue, type PlaylistOption } from "../../auto-playlists/src/shared/playlist-ref";
import { byId, byName, library } from "./library";

const props = defineProps<{ label: string; multiple?: boolean; modelValue: string[] }>();
const emit = defineEmits<{ "update:modelValue": [value: string[]] }>();
const search = ref("");
const group = useId();
const results = computed(() => {
  const term = search.value.trim().toLocaleLowerCase();
  return library.value?.filter(item => item.name.toLocaleLowerCase().includes(term)) ?? [];
});
const selected = computed(() => props.modelValue.map(value => {
  const ref = playlistRef(value);
  const matches = byName.value.get(value);
  const item = ref ? byId.value.get(ref.id) : matches?.[0];
  const ambiguous = !ref && (matches?.length ?? 0) > 1;
  return { value, item, name: item?.name ?? playlistLabel(value), ambiguous };
}));
const checked = computed(() => new Set(selected.value.map(entry => entry.item?.id)));
const list = ref<HTMLElement>();
watch(search, () => { if (list.value) list.value.scrollTop = 0; });

function detail(item: PlaylistOption) {
  if ((byName.value.get(item.name)?.length ?? 0) < 2) return "";
  return [item.owner, item.id.slice(-6)].filter(Boolean).join(" · ");
}
function remove(value: string) {
  emit("update:modelValue", props.modelValue.filter(entry => entry !== value));
}
function select(item: PlaylistOption) {
  const value = playlistValue(item);
  if (!props.multiple) return emit("update:modelValue", [value]);
  const existing = selected.value.find(entry => entry.item?.id === item.id);
  if (existing) return remove(existing.value);
  emit("update:modelValue", [...props.modelValue, value]);
}
</script>

<template>
  <div class="min-w-0 space-y-2" role="group" :aria-label="label">
    <div v-if="selected.length" class="flex flex-wrap gap-1.5">
      <div v-for="entry in selected" :key="entry.value" class="flex max-w-full items-center gap-1.5 rounded-md bg-elevated py-1 pr-1 pl-2 text-sm">
        <span class="min-w-0 wrap-anywhere">
          {{ entry.name }}
          <span v-if="entry.item && detail(entry.item)" class="text-muted"> · {{ detail(entry.item) }}</span>
          <span v-if="library && !entry.item" class="text-warning"> · Нет в списке</span>
          <span v-else-if="entry.ambiguous" class="text-warning"> · Первое совпадение по названию</span>
        </span>
        <UButton size="xs" color="neutral" variant="subtle" icon="i-lucide-x" class="shrink-0"
          :aria-label="'Убрать ' + entry.name" @click="remove(entry.value)" />
      </div>
    </div>
    <div v-if="library?.length" class="overflow-hidden rounded-lg border border-default bg-default">
      <div class="border-b border-default p-2">
        <UInput v-model="search" type="search" icon="i-lucide-search" placeholder="Поиск по названию"
          autocomplete="off" class="w-full" :aria-label="'Поиск по названию · ' + label" @keydown.enter.prevent />
      </div>
      <div ref="list" class="max-h-63 overflow-y-auto overscroll-contain">
        <label v-for="item in results" :key="item.id" class="flex h-9 cursor-pointer items-center gap-2.5 px-3 text-sm hover:bg-muted"
          :class="checked.has(item.id) ? 'bg-muted text-highlighted' : 'text-default'">
          <input :type="multiple ? 'checkbox' : 'radio'" :name="group" :value="item.id" :checked="checked.has(item.id)"
            class="size-4 shrink-0 cursor-pointer accent-primary" @change="select(item)" />
          <span class="min-w-0 truncate" :title="item.name">{{ item.name }}</span>
          <span v-if="detail(item)" class="ml-auto max-w-1/2 truncate text-xs text-muted" :title="item.id">{{ detail(item) }}</span>
        </label>
        <p v-if="!results.length" class="sub p-3" role="status">Ничего не найдено</p>
      </div>
    </div>
    <p v-else-if="!selected.length" class="sub">{{ library ? 'Нет доступных плейлистов' : 'Загрузите плейлисты Spotify в начале страницы.' }}</p>
  </div>
</template>
