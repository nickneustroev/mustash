import { shallowRef } from "vue";

interface Session {
  enabled: boolean;
  authenticated: boolean;
  expiresAt?: number;
}

export const session = shallowRef<Session>();

export async function readSession(): Promise<Session> {
  const response = await fetch("/api/auth/session", { cache: "no-store" });
  if (!response.ok) throw new Error();
  const state: Session = await response.json();
  // Use the server's clock for the deadline, even if the device time is off.
  const serverTime = Date.parse(response.headers.get("Date") ?? "");
  if (state.expiresAt && Number.isFinite(serverTime)) state.expiresAt += Date.now() - serverTime;
  return state;
}

export function endSession() {
  if (!session.value?.authenticated) return;
  session.value = undefined;
  // Drop all page state, including revealed credentials, while preserving the hash route.
  window.location.reload();
}

export async function apiRequest(path: string, init?: RequestInit) {
  const response = await fetch(path, init);
  if (response.status === 401) endSession();
  return response;
}
