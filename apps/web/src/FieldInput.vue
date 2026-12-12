<script setup lang="ts">
import { computed } from "vue";
import { change, changes, errors, saved, value, type Field } from "./model";

const props = defineProps<{
  field: Field; label: string; help?: string; placeholder?: string;
  type?: "switch" | "password" | "tags" | "locale" | "number" | "color";
}>();
const input = computed(() => value(props.field));
const hidden = computed(() => saved.value?.hidden.includes(props.field));
const reset = computed(() => changes.value[props.field] === null);
function set(v: unknown) { change(props.field, String(v ?? "")); }
</script>

<template>
  <UFormField :label="label" :name="field" :help="help" :error="errors[field]" class="min-w-0">
    <template #hint>
      <span class="flex items-center gap-2 text-xs">
        <span :title="field">{{ reset ? 'Вернётся к ENV' : field in changes ? 'Изменено' : saved?.sources[field] }}</span>
        <UButton v-if="reset" label="Отменить" size="xs" variant="link" @click="delete changes[field]" />
        <UButton v-else-if="saved?.sources[field] === 'Панель'" label="К ENV" size="xs" variant="link" @click="change(field, null)" />
      </span>
    </template>
    <div v-if="reset" class="sub">После сохранения будет использовано значение окружения или стандартное значение.</div>
    <slot v-else>
      <USwitch v-if="type === 'switch'" :model-value="input === 'true'" :label="input === 'true' ? 'Включено' : 'Выключено'" @update:model-value="set" />
      <USelect v-else-if="type === 'locale'" :model-value="input" :items="[{label:'Русский', value:'RU'}, {label:'English', value:'EN'}]" class="w-40" @update:model-value="set" />
      <UInputTags v-else-if="type === 'tags'" :model-value="input.split(',').map(s => s.trim()).filter(Boolean)" add-on-blur add-on-paste :placeholder="placeholder" class="w-full" @update:model-value="set" />
      <div v-else class="flex items-center gap-2">
        <UInput :type="type === 'password' ? 'password' : type === 'number' ? 'number' : 'text'"
          :class="type === 'number' ? 'w-36' : type === 'color' ? 'w-28' : 'w-full'"
          :model-value="input" :autocomplete="type === 'password' ? 'new-password' : 'off'"
          :placeholder="hidden ? changes[field] === '' ? 'Будет удалено' : 'Сохранено · введите для замены' : placeholder"
          @update:model-value="set" />
        <input v-if="type === 'color'" type="color" :aria-label="label" :value="'#' + input.replace('#','').replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3')" class="size-8 cursor-pointer" @input="set(($event.target as HTMLInputElement).value)" />
        <UButton v-if="hidden && field !== 'SPOTIFY_CLIENT_SECRET'" :aria-label="'Очистить ' + label" icon="i-lucide-trash-2" color="neutral" variant="ghost" @click="change(field, '', true)" />
      </div>
    </slot>
  </UFormField>
</template>
