import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import type { AppConfig } from "../core/config.js";
import { t } from "../i18n/index.js";
import type { Logger } from "../shared/types.js";

const record = z.object({
  signature: z.string(),
  at: z.number().int().positive(),
  updated: z.number().int().nonnegative(),
  spotifyRequests: z.number().int().nonnegative(),
});
type Entry = z.infer<typeof record>;
type Result = Omit<Entry, "signature">;

export class SyncSchedule {
  private readonly entries = new Map<string, Entry>();
  private readonly signatures = new Map<string, string>();

  constructor(private readonly file: string, userId: string, cfg: AppConfig, private readonly log: Logger) {
    const groups = {
      frequent: [cfg.savedRecentWindows, cfg.savedRecentCoverColor, cfg.excludePlaylistTitle],
      rare: [cfg.savedInYearYears, cfg.savedInYearCoverColor],
      merged: [cfg.autoPlaylistsMergedPlaylists],
      "playlist-recent": [cfg.autoPlaylistsRecentFromPlaylists, cfg.recentFromPlaylistsCoverColor, cfg.excludePlaylistTitle],
    };
    for (const [mode, settings] of Object.entries(groups)) {
      const inputs = [userId, mode, cfg.autoPlaylistsPlaylistPrefix, cfg.autoPlaylistsPlaylistSuffix, settings];
      this.signatures.set(mode, createHash("sha256").update(JSON.stringify(inputs)).digest("hex"));
    }

    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      for (const [mode, signature] of this.signatures) {
        const parsed = record.safeParse(data[mode]);
        if (parsed.success && parsed.data.signature === signature && parsed.data.at <= Date.now()) {
          this.entries.set(mode, parsed.data);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") log.warn(t("scheduleReadFailed"));
    }
  }

  get(mode: string): Result | undefined {
    const entry = this.entries.get(mode);
    if (!entry) return;
    const { at, updated, spotifyRequests } = entry;
    return { at, updated, spotifyRequests };
  }

  save(mode: string, result: Result | null): void {
    const signature = this.signatures.get(mode);
    if (!signature) return;
    if (result) this.entries.set(mode, { ...result, signature });
    else this.entries.delete(mode);

    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = this.file + ".tmp";
      writeFileSync(temp, JSON.stringify(Object.fromEntries(this.entries), null, 2));
      renameSync(temp, this.file);
    } catch {
      this.log.warn(t("scheduleWriteFailed"));
    }
  }
}
