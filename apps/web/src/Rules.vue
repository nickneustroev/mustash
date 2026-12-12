<script setup lang="ts">
import { computed } from "vue";
import { change, value } from "./model";
import FieldInput from "./FieldInput.vue";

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
</script>

<template>
  <FieldInput :field="key" :label="merged ? 'Сборные плейлисты' : 'Первые N треков плейлиста'">
    <div class="space-y-4">
      <p class="sub">{{ merged ? 'Соберите несколько источников без повторов. Введите точные названия и нажмите Enter.' : 'Сохраняется порядок треков источника. Для каждого размера от 1 до 1000 создаётся плейлист.' }}</p>
      <div v-for="(row,i) in rows" :key="i" class="space-y-3 rounded-xl bg-elevated/60 p-4">
        <div class="flex items-start gap-3">
          <div class="fields flex-1 min-w-0">
            <UFormField :label="merged ? 'Название подборки' : 'Источник'" :error="!row.name.trim() || rows.findIndex(r=>r.name.trim()===row.name.trim()) !== i ? 'Укажите уникальное название' : undefined">
              <UInput class="w-full" :model-value="row.name" :placeholder="merged ? 'Тренировка' : 'Hard Rock'" @update:model-value="title(i, String($event))" />
            </UFormField>
            <UFormField :label="merged ? 'Источники' : 'Размеры'" :error="!row.tags.length ? 'Добавьте значение' : !merged && row.tags.some(t => !Number.isInteger(+t) || +t < 1 || +t > 1000) ? 'Введите числа от 1 до 1000' : undefined">
              <UInputTags :model-value="row.tags" add-on-blur :delimiter="separator" class="w-full" :placeholder="merged ? 'Название и Enter' : '50 и Enter'" @update:model-value="update(i, {tags: $event.map(String).filter(t=>!t.includes(';'))})" />
            </UFormField>
          </div>
          <UButton class="mt-6" color="neutral" variant="outline" icon="i-lucide-trash-2" aria-label="Удалить правило" @click="write(rows.filter((_, n) => n !== i))" />
        </div>
        <USwitch v-if="merged" label="Сортировать как в избранном" description="По умолчанию новые добавления в источники идут первыми" :model-value="row.saved" @update:model-value="update(i, {saved:$event})" />
      </div>
      <UButton variant="subtle" icon="i-lucide-plus" :label="merged ? 'Добавить подборку' : 'Добавить источник'" @click="write([...rows,{name:'',tags:[],saved:false}])" />
    </div>
  </FieldInput>
</template>
