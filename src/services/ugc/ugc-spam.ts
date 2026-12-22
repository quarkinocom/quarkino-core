import type { UgcAntiAbuseConfig } from "../settings/ugc-settings.js";

/**
 * Pure spam heuristics for UGC (M24 T24.4). Given a post's text and the
 * Settings-driven config, decide whether it looks like spam. Kept pure (no I/O)
 * so it's exhaustively unit-testable; the duplicate-post check (which needs the
 * DB) lives in the service. A hit is stored as SPAM — never surfaced to the
 * author (no oracle), so `reason` is for the moderator/audit only.
 */

export interface SpamVerdict {
  spam: boolean;
  reason?: "banned_word" | "too_many_links";
}

/** Count http(s) links in a blob of text. */
export function countLinks(text: string): number {
  const matches = text.match(/https?:\/\/[^\s<>"']+/gi);
  return matches ? matches.length : 0;
}

/**
 * Screen a body against the banned-word list and the link cap. Matching is
 * word-ish and case-insensitive so "VIAGRA", "viagra!" both hit a "viagra" rule
 * without flagging an innocent substring in the middle of a longer word.
 */
export function screenBody(text: string, config: UgcAntiAbuseConfig): SpamVerdict {
  const haystack = text.toLowerCase();
  for (const word of config.bannedWords) {
    if (!word) continue;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(word)}([^\\p{L}\\p{N}]|$)`, "iu");
    if (re.test(haystack)) return { spam: true, reason: "banned_word" };
  }
  if (countLinks(text) > config.maxLinks) return { spam: true, reason: "too_many_links" };
  return { spam: false };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
