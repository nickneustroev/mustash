<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from "vue";
import { clock, logs } from "./model";
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short" });
const props = defineProps<{ compact?: boolean }>();
const query = ref("");
const issues = ref(false);
const filtered = computed(() => logs.value.filter(e =>
  (!issues.value || e.level !== "info") && e.message.toLowerCase().includes(query.value.toLowerCase())
).slice(props.compact ? -4 : -200));
const list = useTemplateRef<HTMLDivElement>("list");
const follow = ref(localStorage.getItem("mustash.journal.follow") !== "false");
function scrollToLatest() {
  if (!props.compact && follow.value && list.value) list.value.scrollTop = list.value.scrollHeight;
}
watch(follow, enabled => localStorage.setItem("mustash.journal.follow", String(enabled)));
watch([filtered, follow], scrollToLatest, { flush: "post" });
let observer: ResizeObserver | undefined;
onMounted(() => {
  if (props.compact || !list.value) return;
  scrollToLatest();
  observer = new ResizeObserver(scrollToLatest);
  observer.observe(list.value);
});
onUnmounted(() => observer?.disconnect());
</script>
<template>
  <section class="panel space-y-4" :class="!compact && 'flex min-h-0 flex-1 flex-col'">
    <div v-if="compact" class="flex flex-wrap items-center justify-between gap-2">
      <h2>Последние события</h2>
      <UButton to="/journal" label="Весь журнал" trailing-icon="i-lucide-arrow-up-right" color="secondary" variant="solid" />
    </div>
    <div v-else class="flex shrink-0 flex-wrap items-center gap-4">
      <UInput v-model="query" placeholder="Поиск по событиям" icon="i-lucide-search" class="mr-auto w-72 max-w-full" />
      <USwitch v-model="issues" label="Только предупреждения и ошибки" />
      <USwitch v-model="follow" label="Автопрокрутка" />
    </div>
    <div ref="list" :class="!compact && 'min-h-0 flex-1 overflow-y-auto overscroll-contain pr-3'"
      :role="compact ? undefined : 'log'" :aria-label="compact ? undefined : 'Журнал событий'">
      <div v-for="entry in filtered" :key="entry.id" class="flex items-start gap-3 py-1 text-sm">
        <time class="shrink-0 whitespace-nowrap tabular-nums text-muted">{{ date.format(entry.time) }} {{ clock(entry.time) }}</time>
        <UIcon v-if="entry.level !== 'info'" name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0" :class="entry.level === 'warn' ? 'text-warning' : 'text-error'" />
        <p class="min-w-0 wrap-anywhere">{{ entry.message }}</p>
      </div>
      <p v-if="!filtered.length" class="sub">{{ logs.length ? 'Совпадений нет' : 'Здесь появятся сообщения о запуске и обновлениях.' }}</p>
    </div>
  </section>
</template>
