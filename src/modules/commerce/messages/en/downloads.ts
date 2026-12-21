/**
 * English catalog — the buyer's download library (M62b T62.8, #1).
 *
 * 🔒 `downloads.not_found` is the answer to BOTH an invented entitlement id and
 * another buyer's, and its wording has to work for both: it must not say "that
 * is not yours", which would confirm the file exists.
 */
export const enDownloads: Readonly<Record<string, string>> = {
  "downloads.not_found": "We couldn't find that download in your library.",
  "downloads.window_closed":
    "The time to download this purchase is over. Please contact us if you still need the file.",
  "downloads.allowance_spent":
    "You've used all {maxUses} downloads for this file. Get in touch and we'll sort it out.",
};
