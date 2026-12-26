import { createHash, timingSafeEqual } from "node:crypto";
import { webhookSecretBeforeOf, webhookSecretOf } from "./client.js";
import { chatBotDialect } from "./dialects.js";

/**
 * 🔒 Whether a webhook delivery proves it comes from the channel's messenger
 * (M81 T81.16).
 *
 * The proof is the secret the module made when the webhook was registered
 * (`quarkino chat:webhook:set`), and how it arrives is the dialect's:
 *
 * - `header`: the messenger returns the secret in a header of every delivery.
 * - `path`: the messenger was given no secret to return (Bale's `setWebhook`
 *   takes a URL and nothing else), so the secret is the last segment of the
 *   URL itself.
 *
 * **A channel accepts its own dialect's proof and no other.** A channel whose
 * messenger sends a header is not served on the path route at all, with any
 * segment: a path is written to every proxy's access log, and the stronger
 * proof must not be reachable through the weaker one's door.
 *
 * **Two secrets may hold for a while.** Where a registration's answer was lost,
 * nobody knows whether the messenger took the new secret, so the one before it
 * holds too, until the next registration is answered (#341).
 *
 * The comparison is of two digests, in constant time, and it is made even
 * where there is nothing to compare with (no such channel, no secret set), so
 * how long a refusal takes says nothing about why.
 */
export interface PresentedProof {
  /** The value of the dialect's header, where the request carried it. */
  readonly header: (name: string) => string | undefined;
  /** The last path segment, on the route that has one. */
  readonly segment: string | undefined;
}

const digest = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();

/** A secret nobody holds, for a comparison that must be made and must fail. */
const NOBODY = digest(`nobody:${process.pid}:${Date.now()}:${Math.random()}`);

export function webhookProofHolds(stored: unknown, presented: PresentedProof): boolean {
  const dialect = chatBotDialect((stored as { dialect?: unknown } | null)?.dialect);
  const secrets = [webhookSecretOf, webhookSecretBeforeOf].map((read) => {
    try {
      return stored === null || stored === undefined ? null : read(stored);
    } catch {
      return null;
    }
  });

  let offered: string | undefined;
  if (dialect?.webhookProof === "header") {
    // Served on the route without a segment only.
    offered =
      presented.segment === undefined && dialect.webhookHeader
        ? presented.header(dialect.webhookHeader)
        : undefined;
  } else if (dialect?.webhookProof === "path") {
    offered = presented.segment;
  }

  // Both compared, whatever the first says: how long it takes names neither.
  const same = secrets
    .map((secret) =>
      timingSafeEqual(
        digest(offered ?? ""),
        secret !== null && secret !== "" ? digest(secret) : NOBODY,
      ),
    )
    .includes(true);
  return same && dialect !== undefined && offered !== undefined && offered !== "";
}
