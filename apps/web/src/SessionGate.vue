<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import type { AuthFormField } from "@nuxt/ui";
import { ru } from "@nuxt/ui/locale";
import App from "./App.vue";
import { readSession, session } from "./session";

const fields: AuthFormField[] = [
  { name: "login", label: "Логин", type: "text", autocomplete: "username", required: true, autofocus: true },
  { name: "password", label: "Пароль", type: "password", autocomplete: "current-password", required: true },
];
const error = ref("");
const pending = ref(false);
const retryIn = ref(0);
let timer: number | undefined;

async function checkSession() {
  error.value = "";
  try {
    session.value = await readSession();
  } catch {
    error.value = "Не удалось проверить доступ к Mustash.";
  }
}

function waitForRetry(seconds: number) {
  const until = Date.now() + seconds * 1000;
  retryIn.value = seconds;
  timer = window.setInterval(() => {
    retryIn.value = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    if (!retryIn.value) {
      window.clearInterval(timer);
      error.value = "";
    }
  }, 1000);
}

async function login(credentials: { login?: string; password?: string }) {
  if (pending.value || retryIn.value) return;
  if (!credentials.login || !credentials.password) {
    error.value = "Введите логин и пароль.";
    return;
  }
  error.value = "";
  pending.value = true;
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(credentials),
    });
    if (!response.ok) {
      error.value = (await response.json()).error || "Не удалось войти в Mustash.";
      const seconds = Number(response.headers.get("Retry-After"));
      if (response.status === 429 && seconds > 0) waitForRetry(seconds);
      return;
    }
    session.value = await readSession();
    if (!session.value.authenticated) error.value = "Для входа разрешите cookie в браузере.";
  } catch {
    error.value = "Не удалось связаться с Mustash. Проверьте подключение.";
  } finally {
    pending.value = false;
  }
}

function onPageShow(event: PageTransitionEvent) {
  if (event.persisted) window.location.reload();
}
onMounted(() => {
  window.addEventListener("pageshow", onPageShow);
  void checkSession();
});
onUnmounted(() => {
  window.clearInterval(timer);
  window.removeEventListener("pageshow", onPageShow);
});
</script>

<template>
  <App v-if="session?.authenticated" />
  <UApp v-else :locale="ru">
    <main class="grid min-h-dvh place-items-center p-4">
      <section class="panel w-full max-w-sm">
        <UAuthForm v-if="session" title="Вход в Mustash" :as="{ title: 'h1' }" :fields="fields"
          :submit="{ label: 'Войти', variant: 'solid', color: 'primary', disabled: !!retryIn }"
          :loading="pending" @submit="login($event.data)">
          <template #leading>
            <div class="mx-auto grid size-10 place-items-center rounded-xl bg-primary text-inverted">
              <UIcon name="i-lucide-audio-lines" class="size-7" />
            </div>
          </template>
          <template #validation>
            <UAlert v-if="error" color="error" variant="subtle" :title="error"
              :description="retryIn ? 'Повторите через ' + retryIn + ' сек.' : undefined" />
          </template>
        </UAuthForm>
        <UAlert v-else-if="error" color="error" variant="subtle" :title="error">
          <template #actions><UButton label="Повторить" @click="checkSession" /></template>
        </UAlert>
        <p v-else class="sub text-center" role="status">Проверяем доступ…</p>
      </section>
    </main>
  </UApp>
</template>
