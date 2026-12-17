import { findReadableEntry } from "./readable-entry.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import {
  clearEntryReaction,
  setEntryReaction,
  type EntryReactionTotals,
} from "../../repositories/ugc/ugc-reaction.repository.js";
import {
  defaultEngagementConfig,
  readContentTypeConfig,
  type EngagementTypeConfig,
} from "../../models/content/content-relations.config.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";

/**
 * Reacting to a content entry (M44 T44.2a / T44.2b).
 *
 * ## Everything here assumes an account, and that is a decision
 *
 * D44.4: every engagement action except the view count requires a signed-in
 * caller. That is what makes the abuse story tractable — the controls are
 * per-ACTOR and reuse what already exists, rather than the address-and-
 * fingerprint guessing an anonymous surface would force. There is deliberately
 * no anonymous path here to defend.
 *
 * ## Why a disabled surface is 404 and not 403
 *
 * A 403 says "this exists and you may not". A 404 says nothing at all, which is
 * what an instance that has switched a surface off is entitled to (T44.0a AC7,
 * T44.2b AC1). Whether this shop takes ratings is not a fact a caller should be
 * able to enumerate.
 */

/** What a caller may send. `0` clears — the same vocabulary the UGC surface uses. */
export type ReactionValue = 1 | -1 | 0;

export interface EntryReactionResult extends EntryReactionTotals {
  /** The caller's reaction after the write: `1`, `-1` or `0`. */
  myReaction: number;
}

/** The engagement switches for a content type, defaulting to everything off. */
export function engagementConfigFor(config: unknown): EngagementTypeConfig {
  return readContentTypeConfig(config).engagement ?? defaultEngagementConfig();
}

/**
 * Resolve a published entry whose type accepts reactions.
 *
 * A type with reactions off, an unknown type, an unpublished entry and an entry
 * restricted from this caller are all the same 404 — the answers a caller is
 * entitled to distinguish are the ones that tell them nothing new.
 */
async function reactableEntry(
  typeKey: string,
  slug: string,
  locale: string,
  storefront: string | null,
  userId: string,
) {
  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });

  const engagement = engagementConfigFor(type.config);
  if (!engagement.reactions) throw new NotFoundError({ messageKey: "content.not_found" });

  // 🔒 The reader's own gate (F-054): a members-only entry, or another shop's,
  // is the same 404 as one that does not exist.
  const entry = await findReadableEntry(type.id, slug, locale, { userId, storefront });
  if (!entry) throw new NotFoundError({ messageKey: "content.not_found" });
  return { entry, engagement };
}

/**
 * Set or clear the caller's reaction on an entry.
 *
 * The refusal of a negative value is a 400 with its own key rather than a
 * silent clamp to zero: a client offering a thumbs-down against a type that
 * does not take one has a bug, and clamping would hide it behind a vote the
 * person did not cast.
 */
export async function reactToEntry(input: {
  userId: string;
  typeKey: string;
  slug: string;
  locale: string;
  value: ReactionValue;
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront: string | null;
}): Promise<EntryReactionResult> {
  const { entry, engagement } = await reactableEntry(
    input.typeKey,
    input.slug,
    input.locale,
    input.storefront,
    input.userId,
  );

  if (input.value < 0 && !engagement.negativeReactions) {
    throw new BadRequestError({ messageKey: "content.negative_reaction_not_offered" });
  }

  const totals =
    input.value === 0
      ? await clearEntryReaction(entry.id, input.userId)
      : await setEntryReaction(entry.id, input.userId, input.value);

  return { ...totals, myReaction: input.value };
}
