<script setup lang="ts">
import { computed } from "vue";
import { playlistLabel, playlistRef, playlistValue, type PlaylistOption } from "../../auto-playlists/src/shared/playlist-ref";
import { byId, byName, library } from "./library";

const props = defineProps<{ label: string; multiple?: boolean; modelValue: string[]; sources?: PlaylistOption[]; disabled?: boolean }>();
const search = defineModel<string>("search", { default: "" });
const sourceMap = computed(() => new Map(props.sources?.map(item => [item.id, item])));
const emit = defineEmits<{ "update:modelValue": [value: string[]] }>();
const selected = computed(() => props.modelValue.map(value => {
  if (props.sources) {
    const item = sourceMap.value.get(value);
    return { value, item, name: item?.name ?? value, ambiguous: false };
  }
  const ref = playlistRef(value);
  const matches = byName.value.get(value);
  const item = ref ? byId.value.get(ref.id) : matches?.[0];
  const ambiguous = !ref && (matches?.length ?? 0) > 1;
  return { value, item, name: item?.name ?? playlistLabel(value), ambiguous };
}));
const options = computed(() => {
  if (props.sources) return props.sources.map(item => ({ ...item, value: item.id, description: detail(item) || undefined }));
  const existing = new Map(selected.value.map(entry => [entry.item?.id, entry.value]));
  return (library.value ?? []).map(item => ({
    ...item, value: existing.get(item.id) ?? playlistValue(item), description: detail(item) || undefined,
  }));
});

function detail(item: PlaylistOption) {
  if (props.sources) return [item.owner, item.total == null ? "" : "Треков: " + item.total].filter(Boolean).join(" · ");
  if ((byName.value.get(item.name)?.length ?? 0) < 2) return "";
  return [item.owner, item.id.slice(-6)].filter(Boolean).join(" · ");
}
function update(value: string | string[] | null | undefined) {
  emit("update:modelValue", Array.isArray(value) ? value : value ? [value] : []);
}
</script>

<template>
  <div class="min-w-0 space-y-2" role="group" :aria-label="label">
    <UInputMenu v-if="sources || library?.length || selected.length"
      v-model:search-term="search" :disabled="disabled" :reset-search-term-on-blur="!sources"
      size="xl" delete-icon="i-lucide-trash-2"
      :ui="{ tagsItemDelete: 'ml-[3px]' }"
      :multiple="!!multiple" :model-value="multiple ? modelValue : modelValue[0]"
      :clear="multiple ? undefined : { 'aria-label': 'Очистить · ' + label }"
      :items="options" label-key="name" value-key="value"
      open-on-click icon="i-lucide-search" :placeholder="!multiple && selected[0]?.name || 'Поиск по названию'"
      autocomplete="off" class="w-full" :aria-label="'Поиск по названию · ' + label"
      @update:model-value="update">
      <template #tags-item-text="{ index }">
        {{ selected[index].name }}
        <span v-if="selected[index].item && detail(selected[index].item)" class="text-muted"> · {{ detail(selected[index].item) }}</span>
        <span v-if="library && !selected[index].item" class="text-warning"> · Нет в списке</span>
        <span v-else-if="selected[index].ambiguous" class="text-warning"> · Первое совпадение по названию</span>
      </template>
      <template #empty>Ничего не найдено</template>
    </UInputMenu>
    <p v-else class="sub">{{ library ? 'Нет доступных плейлистов' : 'Загрузите плейлисты Spotify в начале страницы.' }}</p>
    <template v-if="!multiple && selected[0]">
      <p v-if="library && !selected[0].item" class="text-xs text-warning">Нет в списке</p>
      <p v-else-if="selected[0].ambiguous" class="text-xs text-warning">Первое совпадение по названию</p>
      <p v-else-if="selected[0].item && detail(selected[0].item)" class="text-xs text-muted">{{ detail(selected[0].item) }}</p>
    </template>
  </div>
</template>
