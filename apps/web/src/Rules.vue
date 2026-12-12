<script setup lang="ts">
import { computed } from "vue";
import { change, value } from "./model";
import FieldInput from "./FieldInput.vue";
import PlaylistPicker from "./PlaylistPicker.vue";
import { playlistLabel, playlistRef } from "../../auto-playlists/src/shared/playlist-ref";

const props = defineProps<{ merged?: boolean }>();
const key = computed(() => props.merged ? "AUTO_PLAYLISTS_MERGED_PLAYLISTS" : "AUTO_PLAYLISTS_RECENT_FROM_PLAYLISTS");
const delimiter = props.merged ? "=" : ":";
const separator = props.merged ? "+" : ",";
const prefix = "sortBySaved:";
type Rule = { name: string; tags: string[]; saved: boolean };
const rows = computed<Rule[]>(() => {
  const raw = value(key.value);
  if (!raw) return [];
  return raw.split(";").map(entry => {
    const [title, ...rest] = entry.split(delimiter);
    const saved = !!props.merged && title.trimStart().startsWith(prefix);
    const name = saved ? title.trimStart().slice(prefix.length) : title;
    return { name, saved, tags: rest.join(delimiter).split(separator).map(s => s.trim()).filter(Boolean) };
  });
});
function write(list: Rule[]) {
  change(key.value, list.map(row => (row.saved ? prefix : "") + row.name + delimiter + row.tags.join(separator)).join(";"));
}
function update(index: number, patch: Partial<Rule>) {
  write(rows.value.map((row, i) => i === index ? { ...row, ...patch } : row));
}
function title(index: number, name: string) {
  update(index, { name: name.replaceAll(";", "").replaceAll(delimiter, "") });
}
function sourceError(index: number, name: string) {
  const source = name.trim();
  if (!source) return "Выберите источник";
  const id = playlistRef(source)?.id;
  for (const row of rows.value.slice(0, index)) {
    const previous = row.name.trim();
    if (id && playlistRef(previous)?.id === id) return "Источник уже добавлен";
    if (playlistLabel(previous) === playlistLabel(source)) return "Источник с таким названием уже добавлен";
  }
}
</script>

<template>
  <FieldInput :field="key" :label="merged ? 'Сборные плейлисты' : 'Первые N треков плейлиста'">
    <div class="space-y-4">
      <p class="sub">{{ merged ? 'Введите название подборки и отметьте источники. Повторяющиеся треки попадут в подборку один раз.' : 'Выберите источник и добавьте размеры через Enter. Для каждого размера от 1 до 1000 создаётся плейлист.' }}</p>
      <div v-for="(row,i) in rows" :key="i" class="space-y-3 rounded-xl bg-elevated/60 p-4">
        <div class="flex items-start gap-3">
          <div class="flex-1 min-w-0 space-y-3">
            <UFormField v-if="merged" label="Название подборки" :error="!row.name.trim() || rows.findIndex(r=>r.name.trim()===row.name.trim()) !== i ? 'Укажите уникальное название' : undefined">
              <UInput class="w-full" :model-value="row.name" placeholder="Тренировка" @update:model-value="title(i, String($event))" />
            </UFormField>
            <UFormField v-if="merged" label="Источники" :error="!row.tags.length ? 'Выберите хотя бы один источник' : undefined">
              <PlaylistPicker multiple label="Источники" :model-value="row.tags" @update:model-value="update(i, { tags: $event })" />
            </UFormField>
            <template v-else>
              <UFormField label="Источник" :error="sourceError(i, row.name)">
                <PlaylistPicker label="Источник" :model-value="[row.name.trim()].filter(Boolean)" @update:model-value="update(i, { name: $event[0] ?? '' })" />
              </UFormField>
              <UFormField label="Размеры" :error="!row.tags.length ? 'Добавьте значение' : row.tags.some(t => !Number.isInteger(+t) || +t < 1 || +t > 1000) ? 'Введите числа от 1 до 1000' : undefined">
                <UInputTags :model-value="row.tags" add-on-blur :delimiter="separator" class="w-full" placeholder="50 и Enter" @update:model-value="update(i, {tags: $event.map(String).filter(t=>!t.includes(';'))})" />
              </UFormField>
            </template>
          </div>
          <UButton class="mt-6" color="neutral" variant="outline" icon="i-lucide-trash-2" aria-label="Удалить правило" @click="write(rows.filter((_, n) => n !== i))" />
        </div>
        <USwitch v-if="merged" label="Сортировать как в избранном" description="По умолчанию новые добавления в источники идут первыми" :model-value="row.saved" @update:model-value="update(i, {saved:$event})" />
      </div>
      <UButton variant="subtle" icon="i-lucide-plus" :label="merged ? 'Добавить подборку' : 'Добавить источник'" @click="write([...rows,{name:'',tags:[],saved:false}])" />
    </div>
  </FieldInput>
</template>
