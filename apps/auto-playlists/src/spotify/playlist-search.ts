import { currentRun } from "../core/run.js";
import type { PlaylistRef } from "../shared/playlist-ref.js";

type Page = { items: PlaylistRef[]; offset?: number; total?: number; next: string | null };

// Keep only the pages actually read. A successful lookup can stop on the first page.
export class PlaylistSearch {
  private readonly time = new Date().toISOString();
  private readonly items: PlaylistRef[] = [];
  private readonly pages: { offset: number | null; total: number | null; received: number; hasNext: boolean }[] = [];

  add(page: Page) {
    this.pages.push({
      offset: page.offset ?? null, total: page.total ?? null,
      received: page.items.length, hasNext: Boolean(page.next),
    });
    for (const item of page.items) {
      if (item && typeof item.id === "string" && typeof item.name === "string") {
        this.items.push({ id: item.id, name: item.name });
      }
    }
  }

  private compare(before: PlaylistSearch | undefined) {
    if (!before) return null;
    const old = new Map(before.items.map(item => [item.id, item.name]));
    const fresh = new Map(this.items.map(item => [item.id, item.name]));
    return {
      previousTime: before.time,
      previousTotal: before.pages[0]?.total ?? null,
      previousReceived: before.items.length,
      previousHasMore: before.pages.at(-1)?.hasNext,
      notSeen: [...old].filter(([id]) => !fresh.has(id)).map(([id, name]) => ({ id, name })),
      newlySeen: [...fresh.keys()].filter(id => !old.has(id)),
      renamed: [...fresh].filter(([id, name]) => old.has(id) && old.get(id) !== name)
        .map(([id, name]) => ({ id, from: old.get(id), to: name })),
    };
  }

  report(searchId: string, name: string, previous: PlaylistSearch | undefined,
    first: PlaylistSearch | undefined, outcome: "found" | "missing" | "interrupted") {
    currentRun()?.diagnostic?.({
      time: this.time, service: "spotify", operation: "playlist-search", searchId, name,
      attempt: first ? 2 : 1, outcome, found: outcome === "found",
      total: this.pages[0]?.total ?? null, received: this.items.length,
      unique: new Set(this.items.map(item => item.id)).size,
      pageCount: this.pages.length, pages: this.pages, items: this.items,
      sinceSuccess: this.compare(previous), sinceFirstAttempt: this.compare(first),
    });
  }
}
