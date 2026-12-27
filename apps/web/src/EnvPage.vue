<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import { saved } from "./model";
import { apiRequest } from "./session";

interface Environment {
  file: string | null;
  variables: Record<string, string>;
}

const data = shallowRef<Environment>();
const source = ref<"file" | "process">("file");
const loading = ref(false);
const error = ref("");
const signal = new AbortController();
const overrides = computed(() => Object.entries(saved.value?.sources ?? {})
  .filter(([, origin]) => origin === "Панель").map(([key]) => key));

async function refresh() {
  loading.value = true;
  error.value = "";
  try {
    const response = await apiRequest("/api/env", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Mustash-View": "env" },
      body: "{}",
      cache: "no-store",
      signal: signal.signal,
    });
    const result = await response.json();
    if (!response.ok) {
      error.value = result.error || "Доступ к ENV закрыт.";
      return;
    }
    if (result.file === null) source.value = "process";
    data.value = result;
  } catch {
    error.value = "Не удалось получить ENV. Проверьте соединение с Mustash.";
  } finally {
    loading.value = false;
  }
}

onMounted(refresh);
onUnmounted(() => {
  signal.abort();
  data.value = undefined;
});
</script>

<template>
  <section class="panel space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap gap-2">
        <UButton label="Файл .env" icon="i-lucide-file-text" :disabled="data?.file === null"
          :aria-pressed="source === 'file'" variant="solid"
          :color="source === 'file' ? 'primary' : 'secondary'" @click="source = 'file'" />
        <UButton label="При запуске" icon="i-lucide-terminal" :aria-pressed="source === 'process'"
          variant="solid" :color="source === 'process' ? 'primary' : 'secondary'"
          @click="source = 'process'" />
      </div>
      <UButton color="primary" variant="solid" icon="i-lucide-refresh-cw" label="Обновить" :loading="loading" @click="refresh" />
    </div>
    <p class="flex items-center gap-2 text-sm text-muted">
      <UIcon name="i-lucide-eye" class="size-4 shrink-0" />
      Только просмотр. Реквизиты входа в Mustash скрыты. Остальные ключи и пароли видны полностью.
    </p>
    <UAlert v-if="error" color="error" variant="soft" :title="error" />
    <template v-else-if="data">
      <template v-if="source === 'file'">
        <p class="sub">Содержимое .env на диске. Изменения в файле вступают в силу после перезапуска Mustash.</p>
        <pre v-if="data.file" class="max-h-[60vh] overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border border-default bg-default p-4 font-mono text-sm leading-6" v-text="data.file" />
        <p v-else class="sub">Файл .env пуст.</p>
      </template>
      <template v-else>
        <p v-if="data.file === null" class="sub">Файл .env не найден. В Docker он обычно остаётся на компьютере, а контейнер получает только переменные.</p>
        <p class="sub">Переменные Mustash при запуске процесса, без значений по умолчанию и изменений из панели.</p>
        <dl v-if="Object.keys(data.variables).length" class="divide-y divide-default font-mono text-sm">
          <div v-for="(value, key) in data.variables" :key="key" class="grid gap-1 py-3 wrap-anywhere md:grid-cols-[2fr_3fr] md:gap-5">
            <dt class="text-muted">{{ key }}</dt>
            <dd class="whitespace-pre-wrap select-all">{{ value || 'Пусто' }}</dd>
          </div>
        </dl>
        <p v-else class="sub">При запуске переменные Mustash не заданы.</p>
      </template>
    </template>
  </section>
  <section v-if="overrides.length" class="panel space-y-3">
    <h2>Переопределено в панели</h2>
    <p class="sub">Для этих параметров приоритет имеют сохранённые значения из форм. Чтобы вернуть значение из окружения, нажмите «К ENV» у нужного поля и сохраните настройки.</p>
    <div class="flex flex-wrap gap-2">
      <code v-for="key in overrides" :key="key" class="rounded bg-elevated px-2 py-1 text-xs wrap-anywhere">{{ key }}</code>
    </div>
  </section>
</template>
