<script setup lang="ts">
import { computed } from "vue";
import FieldInput from "./FieldInput.vue";
import { readInterval, type Interval } from "./interval";
import { changeInterval, intervalDrafts, value, type Field } from "./model";

const props = defineProps<{ field: Field; label: string; minimum: number; usual: string }>();
const units = [
  { label: "Секунды", value: "seconds" },
  { label: "Минуты", value: "minutes" },
  { label: "Часы", value: "hours" },
] satisfies { label: string; value: Interval["unit"] }[];
const help = computed(() => "От " + (props.minimum / 1000).toLocaleString("ru-RU") + " с · обычно " + props.usual);
const draft = computed(() => intervalDrafts.value[props.field] ?? readInterval(value(props.field)));
const preview = computed(() => {
  const ms = Number(value(props.field));
  return draft.value.amount && Number.isSafeInteger(ms) && value(props.field) ? ms.toLocaleString("ru-RU") + " мс" : "—";
});

function update(input: Partial<Interval>) {
  changeInterval(props.field, { ...draft.value, ...input }, props.minimum);
}
</script>

<template>
  <FieldInput :field="field" :label="label" :help="help">
    <div class="flex flex-wrap items-center gap-2">
      <UInput class="w-28" inputmode="decimal" autocomplete="off" :model-value="draft.amount"
        @update:model-value="update({ amount: String($event) })" />
      <UFormField>
        <USelect class="w-28" :aria-label="'Единица времени — ' + label" :items="units"
          :model-value="draft.unit" @update:model-value="update({ unit: $event })" />
      </UFormField>
      <output class="whitespace-nowrap text-sm text-muted tabular-nums">{{ preview }}</output>
    </div>
  </FieldInput>
</template>
