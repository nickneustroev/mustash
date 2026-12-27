import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import type { Status } from "../../auto-playlists/src/core/run";
import type { Field, Settings } from "../../auto-playlists/src/control/settings";
import type { Controller } from "../../auto-playlists/src/control/controller";
import { parseInterval, type Interval } from "./interval";
import { apiRequest, endSession, readSession, session } from "./session";

export type { Field };
type Config = ReturnType<Settings["view"]>;
type Patch = Partial<Record<Field, string | null>>;
export const saved = shallowRef<Config>();
export const changes = ref<Patch>({});
export const intervalDrafts = ref<Partial<Record<Field, Interval & { error?: string }>>>({});
export const invalidInterval = computed(() => Object.values(intervalDrafts.value).some(draft => draft.error));
export const errors = ref<Config["errors"]>({});
export const status = shallowRef<Status>();
type LogEntry = Controller["journal"][number];
let nextLogId = 0;
const identify = (entry: LogEntry) => ({ ...entry, id: ++nextLogId });
export const logs = shallowRef<ReturnType<typeof identify>[]>([]);
export const online = ref(false);
export const busy = ref(false);
export const notice = ref("");
export const stale = ref(false);
export const now = ref(Date.now());
export const dirty = computed(() => Object.keys(changes.value).length > 0);
export const active = computed(() => ["starting", "running", "authorizing", "stopping"].includes(status.value?.phase ?? ""));
export const blocked = computed(() => (status.value?.blockedUntil ?? 0) > now.value);
export const clock = (at?: number) => at ? new Date(at).toLocaleTimeString("ru-RU") : "—";

export function value(key: Field) {
  return changes.value[key] ?? saved.value?.values[key] ?? "";
}

export function change(key: Field, input: string | null, original = saved.value?.values[key]) {
  delete intervalDrafts.value[key];
  if (input === original) delete changes.value[key];
  else changes.value[key] = input;
  delete errors.value[key];
  notice.value = "";
}

export function changeInterval(key: Field, draft: Interval, minimum: number) {
  const { ms, error } = parseInterval(draft, minimum);
  change(key, ms === undefined ? "" : String(ms));
  intervalDrafts.value[key] = { ...draft, error };
  if (error) errors.value[key] = error;
}

export function discard() {
  changes.value = {};
  intervalDrafts.value = {};
  errors.value = { ...saved.value?.errors };
  notice.value = "";
}

export async function reload() {
  try {
    const response = await apiRequest("/api/settings");
    if (!response.ok) throw new Error();
    saved.value = await response.json();
    stale.value = false;
    discard();
  } catch {
    notice.value = "Не удалось получить настройки. Проверьте соединение.";
  }
}

export async function command(action: "save" | "start" | "stop" | "sync", mode?: string) {
  if (busy.value || (action === "save" && invalidInterval.value)) return false;
  busy.value = true;
  notice.value = "";
  try {
    const response = await apiRequest("/api/" + action, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "save" ? { revision: saved.value?.revision, values: changes.value } : { mode }),
    });
    const data = await response.json();
    if (!response.ok) {
      if (action !== "sync") errors.value = data.fields ?? {};
      notice.value = data.error || "Команда не выполнена";
      return false;
    }
    if (action === "sync") return true; // Queue updates arrive through the status stream.
    status.value = data.status;
    if (action === "save") {
      saved.value = data.settings;
      stale.value = false;
      discard();
    }
    return true;
  } catch {
    notice.value = "Нет ответа от Mustash. Проверьте состояние подключения.";
    return false;
  } finally { busy.value = false; }
}

export function useStream() {
  let stream: EventSource;
  let timer: number;
  function revision(n: number) {
    if (saved.value?.revision === n) return;
    if (dirty.value) stale.value = true;
    else void reload();
  }
  onMounted(() => {
    timer = window.setInterval(() => {
      now.value = Date.now();
      if (session.value?.expiresAt && now.value >= session.value.expiresAt) endSession();
    }, 1000);
    stream = new EventSource("/api/events");
    stream.addEventListener("logout", endSession);
    stream.onerror = () => {
      online.value = false;
      if (stream.readyState === EventSource.CLOSED) {
        void readSession().then(state => {
          if (state.enabled && !state.authenticated) endSession();
        }).catch(() => { /* An unreachable server does not imply logout. */ });
      }
    };
    stream.addEventListener("snapshot", e => {
      const data = JSON.parse(e.data);
      status.value = data.status;
      logs.value = data.journal.map(identify);
      online.value = true;
      revision(data.revision);
    });
    stream.addEventListener("revision", e => revision(JSON.parse(e.data)));
    stream.addEventListener("status", e => status.value = JSON.parse(e.data));
    stream.addEventListener("log", e => logs.value = [...logs.value.slice(-199), identify(JSON.parse(e.data))]);
  });
  onUnmounted(() => {
    stream?.close();
    window.clearInterval(timer);
  });
}
