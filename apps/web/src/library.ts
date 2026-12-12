import { computed, shallowRef } from "vue";
import type { PlaylistOption } from "../../auto-playlists/src/shared/playlist-ref";

export const library = shallowRef<PlaylistOption[] | null>(null);
export const byId = computed(() => new Map(library.value?.map(item => [item.id, item])));
export const byName = computed(() => {
  const groups = new Map<string, PlaylistOption[]>();
  for (const item of library.value ?? []) {
    const group = groups.get(item.name) ?? [];
    group.push(item);
    groups.set(item.name, group);
  }
  return groups;
});
