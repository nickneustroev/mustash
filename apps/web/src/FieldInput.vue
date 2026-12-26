<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { change, changes, errors, saved, type Field } from "./model";

const props = defineProps<{
  field: Field; label: string; help?: string; placeholder?: string;
  type?: "switch" | "secret" | "tags" | "locale" | "number" | "color";
  original?: string;
  hideLabel?: boolean;
  size?: "xl";
}>();
const input = computed(() => changes.value[props.field] ?? props.original ?? saved.value?.values[props.field] ?? "");
const reset = computed(() => changes.value[props.field] === null);
const revealed = ref(false);
const eyeLabel = computed(() => (revealed.value ? "Скрыть " : "Показать ") + props.label);
watch(reset, () => { revealed.value = false; });
function set(v: unknown) { change(props.field, String(v ?? ""), props.original); }
function clearSecret() {
  revealed.value = false;
  set("");
}
</script>

<template>
  <UFormField :label="label" :ui="hideLabel ? { label: 'sr-only' } : undefined" :name="field" :help="help" :error="errors[field]" class="min-w-0">
    <template v-if="field in changes || saved?.sources[field] === 'Панель'" #hint>
      <span class="flex items-center gap-2 text-xs">
        <span v-if="field in changes" :title="field">{{ reset ? 'Вернётся к ENV' : 'Изменено' }}</span>
        <UButton v-if="reset" color="secondary" label="Отменить" size="xs" variant="solid" @click="delete changes[field]" />
        <UButton v-else-if="saved?.sources[field] === 'Панель'" label="К ENV" size="xs" variant="solid" @click="change(field, null)" />
      </span>
    </template>
    <div v-if="reset" class="sub">После сохранения будет использовано значение окружения или стандартное значение.</div>
    <slot v-else>
      <USwitch v-if="type === 'switch'" :model-value="input === 'true'" :label="input === 'true' ? 'Включено' : 'Выключено'" @update:model-value="set" />
      <USelect v-else-if="type === 'locale'" :model-value="input" :items="[{label:'Русский', value:'RU'}, {label:'English', value:'EN'}]" class="w-40" @update:model-value="set" />
      <UInputTags v-else-if="type === 'tags'" :size="size" delete-icon="i-lucide-trash-2" :ui="{ itemDelete: 'ml-[3px]' }" :model-value="input.split(',').map(s => s.trim()).filter(Boolean)" add-on-blur add-on-paste :placeholder="placeholder" class="w-full" @update:model-value="set" />
      <div v-else class="flex items-center gap-2">
        <UTextarea v-if="type === 'secret' && revealed" :rows="1" autoresize class="min-w-0 flex-1"
          :ui="{ base: 'resize-none wrap-anywhere' }" autocomplete="off" :spellcheck="false"
          :model-value="input" :placeholder="placeholder" @update:model-value="set(String($event ?? '').replace(/[\r\n]/g, ''))" />
        <UInput v-else :type="type === 'secret' ? 'password' : type === 'number' ? 'number' : 'text'"
          :class="type === 'number' ? 'w-36' : type === 'color' ? 'w-28' : 'min-w-0 flex-1'"
          :model-value="input" :autocomplete="type === 'secret' ? 'new-password' : 'off'" :spellcheck="false" :placeholder="placeholder"
          @update:model-value="set" />
        <input v-if="type === 'color'" type="color" :aria-label="label" :value="'#' + input.replace('#','').replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3')" class="size-8 cursor-pointer" @input="set(($event.target as HTMLInputElement).value)" />
        <template v-if="type === 'secret'">
          <UButton class="size-8 shrink-0 justify-center" color="primary" variant="solid"
            :icon="revealed ? 'i-lucide-eye-off' : 'i-lucide-eye'" :aria-label="eyeLabel" :title="eyeLabel"
            @click="revealed = !revealed" />
          <UButton class="size-8 shrink-0 justify-center" color="error" variant="solid"
            icon="i-lucide-trash-2" :aria-label="'Очистить ' + label" :title="'Очистить ' + label"
            :disabled="!input" @click="clearSecret" />
        </template>
      </div>
    </slot>
  </UFormField>
</template>
