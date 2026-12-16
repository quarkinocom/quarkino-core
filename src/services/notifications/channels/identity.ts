import { findProvider } from "../providers/registry.js";

/**
 * Who the message says it is from, in the recipient's language
 * (M51 T51.6a, #350).
 *
 * A shop sending in two languages sends from one identity, so half its
 * recipients get a sender name in a language they do not read — and the sender
 * name is the first thing anybody reads.
 *
 * ## The shape, and why it needs no migration
 *
 * The overrides live inside the channel's existing JSON config, under
 * `identities`, keyed by locale:
 *
 * ```json
 * { "fromEmail": "hello@shop.test", "fromName": "The Shop",
 *   "identities": { "fa": { "fromName": "فروشگاه" } } }
 * ```
 *
 * A locale added next year needs a key, not a column (#350 AC6), and a locale
 * with no entry falls through to the channel's own values, so a missing
 * override is never a failed send (#350 AC2).
 *
 * ## What may be overridden
 *
 * Only fields the provider declares `identity: true`, and a provider may not
 * declare a secret field as one — the registry refuses at module load (#350
 * AC5). So this file cannot be argued into putting a credential in a header or
 * a from-name through the secret box.
 */

/** The per-locale overrides as they are stored. */
export type ChannelIdentities = Record<string, Record<string, string>>;

/** A locale key this config may carry. Loose on purpose — see #350 AC6. */
export const IDENTITY_LOCALE_PATTERN = /^[a-z]{2}(-[A-Za-z0-9]{2,8})?$/;

export function identityFieldsOf(type: string) {
  return (findProvider(type)?.configFields ?? []).filter((field) => field.identity);
}

/**
 * The config to send with, for a recipient in `locale`.
 *
 * Returns the config unchanged when there is nothing to apply, which is the
 * common case and the one that must stay free of surprises: the object handed
 * to the provider is the same object it has always been handed, plus at most a
 * few string fields.
 */
export function identityForLocale(type: string, config: unknown, locale: string): unknown {
  if (typeof config !== "object" || config === null) return config;
  const stored = config as Record<string, unknown>;
  const identities = stored.identities;
  if (typeof identities !== "object" || identities === null) return config;

  const overrides = (identities as Record<string, unknown>)[locale];
  if (typeof overrides !== "object" || overrides === null) return config;

  const allowed = new Set(identityFieldsOf(type).map((field) => field.name));
  const applied: Record<string, unknown> = { ...stored };
  for (const [name, value] of Object.entries(overrides as Record<string, unknown>)) {
    // Read-side filtering as well as write-side validation. The write path is
    // what refuses a bad identity; this is what makes a row that predates a
    // provider change — or one written by hand — harmless rather than a way to
    // set an arbitrary config field per locale.
    if (allowed.has(name) && typeof value === "string" && value !== "") applied[name] = value;
  }
  return applied;
}
