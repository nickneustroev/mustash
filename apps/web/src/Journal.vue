<script setup lang="ts">
import { computed, ref } from "vue";
import { clock, logs } from "./model";
const props = defineProps<{ compact?: boolean }>();
const query = ref("");
const issues = ref(false);
const filtered = computed(() => logs.value.slice().reverse().filter(e =>
  (!issues.value || e.level !== "info") && e.message.toLowerCase().includes(query.value.toLowerCase())
).slice(0, props.compact ? 4 : 200));
</script>
<template>
  <section class="panel space-y-4">
    <div v-if="compact" class="flex flex-wrap items-center justify-between gap-2">
      <h2>Последние события</h2>
      <UButton to="/journal" label="Весь журнал" trailing-icon="i-lucide-arrow-up-right" variant="subtle" />
    </div>
    <div v-else class="flex flex-wrap gap-4 items-center justify-between">
      <UInput v-model="query" placeholder="Поиск по событиям" icon="i-lucide-search" class="w-72 max-w-full" />
      <USwitch v-model="issues" label="Только предупреждения и ошибки" />
    </div>
    <div v-if="filtered.length" class="divide-y divide-default">
      <div v-for="(entry, i) of filtered" :key="i" class="flex items-start gap-3 py-3 text-sm">
        <time class="tabular-nums text-muted">{{ clock(entry.time) }}</time>
        <UIcon :name="entry.level === 'info' ? 'i-lucide-info' : 'i-lucide-triangle-alert'" class="mt-0.5 size-4 shrink-0" :class="entry.level === 'info' ? 'text-muted' : entry.level === 'warn' ? 'text-warning' : 'text-error'" />
        <p class="min-w-0 wrap-anywhere">{{ entry.message }}</p>
      </div>
    </div>
    <p v-else class="sub">{{ logs.length ? 'Совпадений нет' : 'Здесь появятся сообщения о запуске и обновлениях.' }}</p>
  </section>
</template>
