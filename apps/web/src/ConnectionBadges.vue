<script setup lang="ts">
import { computed } from "vue";
import { blocked, now, online, status } from "./model";

const connections = computed(() => status.value?.connections);
const limitLabels = {
  quota: "квота исчерпана",
  rate: "лимит частоты",
  unknown: "лимит запросов",
};
const deadline = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" });
const retryLabel = computed(() => {
  const retryAt = status.value?.spotifyRetryAt;
  if (retryAt === undefined) return null;
  const seconds = Math.ceil((retryAt - now.value) / 1000);
  return seconds > 0 ? `Spotify недоступен · повтор через ${seconds} сек.` : "Проверяем Spotify…";
});
const database = {
  absent: { label: "БД не указана", color: "neutral" },
  checking: { label: "Проверка БД…", color: "neutral" },
  available: { label: "БД доступна", color: "success" },
  unavailable: { label: "БД недоступна", color: "error" },
} as const;
const proxy = {
  absent: { label: "Прокси отсутствует", color: "neutral" },
  checking: { label: "Проверка прокси…", color: "neutral" },
  available: { label: "Прокси доступен", color: "success" },
  unavailable: { label: "Прокси недоступен", color: "error" },
} as const;
const spotify = {
  unknown: { label: "Spotify API не проверен", color: "neutral" },
  checking: { label: "Проверка Spotify API…", color: "neutral" },
  "no-response": { label: "Нет ответа от Spotify API", color: "warning" },
  reachable: { label: "Spotify API отвечает", color: "success" },
  available: { label: "Spotify API доступен", color: "success" },
  unavailable: { label: "Spotify API недоступен", color: "error" },
} as const;
</script>

<template>
  <div class="order-last flex w-full min-w-0 flex-wrap items-center gap-2 md:order-none md:flex-1 md:justify-end md:max-lg:gap-1" aria-live="polite">
    <template v-if="connections && online">
      <UBadge variant="subtle" v-bind="database[connections.database]" title="Подключение к PostgreSQL" />
      <UBadge v-if="connections.proxy === 'unavailable' && !connections.proxyRequired" variant="subtle" color="warning">
        Прокси недоступен · {{ status?.transport === 'direct' ? 'работаем напрямую' : 'прямое подключение' }}
      </UBadge>
      <UBadge v-else variant="subtle" v-bind="proxy[connections.proxy]" />
    </template>
    <UBadge v-if="status && blocked" color="error" variant="subtle" role="status" class="max-w-full whitespace-normal sm:max-md:whitespace-nowrap lg:whitespace-nowrap">
      Spotify API · {{ limitLabels[status.limitKind ?? 'unknown'] }} до {{ deadline.format(status.blockedUntil) }}
    </UBadge>
    <UBadge v-else-if="online && retryLabel" color="error" variant="subtle" class="max-w-full whitespace-normal tabular-nums" :label="retryLabel" aria-live="off" />
    <UBadge v-else-if="connections?.proxyRequired && connections.proxy === 'unavailable' && online" variant="subtle" color="neutral">
      Spotify API не проверен
    </UBadge>
    <UBadge v-else-if="connections && online" variant="subtle" v-bind="spotify[connections.spotify]"
      :title="connections.spotify === 'reachable' ? 'Сервер отвечает. Доступ к аккаунту проверяется после входа.' : undefined" />
    <UBadge v-else-if="!online" variant="subtle" color="warning" label="Нет связи" />
  </div>
</template>
