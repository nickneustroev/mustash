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
type Rule = { name: string; tags: string[]; saved: boolean; additional?: string };
const rows = computed<Rule[]>(() => {
  const raw = value(key.value);
  if (!raw) return [];
  return raw.split(";").map(entry => {
    const [title, ...rest] = entry.split(delimiter);
    const saved = !!props.merged && title.trimStart().startsWith(prefix);
    const name = saved ? title.trimStart().slice(prefix.length) : title;
    const entries = props.merged ? rest.join(delimiter) : rest[0] ?? "";
    return { name, saved, tags: entries.split(separator).map(s => s.trim()).filter(Boolean),
      additional: props.merged ? "" : rest[1]?.trim() ?? "" };
  });
});
function write(list: Rule[]) {
  change(key.value, list.map(row => (row.saved ? prefix : "") + row.name + delimiter + row.tags.join(separator)
    + (row.additional ? ":" + row.additional : "")).join(";"));
}
function update(index: number, patch: Partial<Rule>) {
  write(rows.value.map((row, i) => i === index ? { ...row, ...patch } : row));
}
function title(index: number, name: string) {
  update(index, { name: name.replaceAll(";", "").replaceAll(delimiter, "") });
}
function sourceError(index: number, name: string) {
  const source = name.trim();
  if (!source) return "Выберите исходный плейлист";
  const id = playlistRef(source)?.id;
  for (const row of rows.value.slice(0, index)) {
    const previous = row.name.trim();
    if (id && playlistRef(previous)?.id === id) return "Исходный плейлист уже добавлен";
    if (playlistLabel(previous) === playlistLabel(source)) return "Исходный плейлист с таким названием уже добавлен";
  }
}
</script>

<template>
  <FieldInput :field="key" hide-label :label="merged ? 'Сборные плейлисты' : 'Первые N треков плейлиста'">
    <div class="space-y-4">
      <p class="sub">{{ merged ? 'Введите название плейлиста и выберите исходные плейлисты. Из них будет создан новый плейлист. Повторяющиеся треки попадут один раз.' : 'Выберите исходный плейлист и добавьте нужные размеры плейлистов, нажимая Enter после каждого числа. Для каждого размера будет создан отдельный плейлист. Из исходного плейлиста можно взять до 1000 треков. Если выбрать дополнительный плейлист, его треки добавятся в конец каждого плейлиста сверх указанного размера. Повторы и исключённые треки пропускаются.' }}</p>
      <div v-for="(row,i) in rows" :key="i" class="space-y-3 rounded-xl bg-elevated/60 p-4">
        <div class="flex items-start gap-3">
          <div class="flex-1 min-w-0">
            <div v-if="merged" class="grid gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
              <UFormField label="Название плейлиста" :error="!row.name.trim() || rows.findIndex(r=>r.name.trim()===row.name.trim()) !== i ? 'Укажите уникальное название' : undefined">
                <UInput size="xl" class="w-[200px] max-w-full" :model-value="row.name" placeholder="Тренировка" @update:model-value="title(i, String($event))" />
              </UFormField>
              <UFormField label="Исходные плейлисты" class="min-w-0" :error="!row.tags.length ? 'Выберите хотя бы один исходный плейлист' : undefined">
                <PlaylistPicker multiple label="Исходные плейлисты" :model-value="row.tags" @update:model-value="update(i, { tags: $event })" />
              </UFormField>
            </div>
            <div v-else class="grid gap-3 md:grid-cols-3">
              <UFormField label="Исходный плейлист" class="min-w-0" :error="sourceError(i, row.name)">
                <PlaylistPicker label="Исходный плейлист" :model-value="[row.name.trim()].filter(Boolean)" @update:model-value="update(i, { name: $event[0] ?? '' })" />
              </UFormField>
              <UFormField label="Размеры" :error="!row.tags.length ? 'Добавьте значение' : row.tags.some(t => !Number.isInteger(+t) || +t < 1 || +t > 1000) ? 'Введите числа от 1 до 1000' : undefined">
                <UInputTags size="xl" delete-icon="i-lucide-trash-2" :ui="{ itemDelete: 'ml-[3px]' }" :model-value="row.tags" add-on-blur :delimiter="separator" class="w-full" placeholder="50 и Enter" @update:model-value="update(i, {tags: $event.map(String).filter(t=>!t.includes(';') && !t.includes(':'))})" />
              </UFormField>
              <UFormField label="Дополнительный плейлист" class="min-w-0">
                <PlaylistPicker label="Дополнительный плейлист" :model-value="row.additional ? [row.additional] : []"
                  @update:model-value="update(i, { additional: $event[0] ?? '' })" />
              </UFormField>
            </div>
          </div>
          <UButton class="mt-6" size="xl" color="error" variant="solid" icon="i-lucide-trash-2" aria-label="Удалить правило" @click="write(rows.filter((_, n) => n !== i))" />
        </div>
        <USwitch v-if="merged" label="Сортировать как в избранном" description="По умолчанию новые добавления в исходные плейлисты идут первыми" :model-value="row.saved" @update:model-value="update(i, {saved:$event})" />
      </div>
      <UButton variant="solid" icon="i-lucide-plus" :label="merged ? 'Добавить плейлист' : 'Добавить исходный плейлист'" @click="write([...rows,{name:'',tags:[],saved:false}])" />
    </div>
  </FieldInput>
</template>
