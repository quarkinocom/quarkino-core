import { contactAddressOf } from "../notifications/contact-address.js";
import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { resolveCapabilities } from "../authz/capability-resolver.js";
import {
  capabilitiesForContext,
  pickActingOrganization,
} from "../organization/acting-organization.js";
import { resolveMemberships } from "../organization/membership.service.js";
import { assertOwnNote, assertTargetReadable, organizationOfTarget } from "./remark.service.js";

/**
 * Who a remark mentions, and whether they may be told (M51 T51.7a, #228).
 *
 * 🔒 **Resolution here is AUTHORISATION-CHECKED, not merely a lookup.** #228 is
 * a disclosure feature wearing a convenience's clothes: a mention notifies
 * somebody about a record, and the notification necessarily carries what record
 * it is and a piece of what was said about it. An operator who may not read that
 * record must not be told it exists, so `readableIn` runs the mentioned person's
 * OWN capability and organisation context against the target — the same
 * question `assertTargetReadable` asks of the caller, asked again of the
 * recipient.
 *
 * Every function that turns an `@handle` into somebody to notify is in this
 * file, so there is one place where that check can be forgotten and one place
 * to look for it. A second resolver elsewhere would be the leak.
 *
 * The author is told which mentions did not deliver, and **never why** (#228
 * AC3): learning that a colleague lacks `orders:manage` is a smaller disclosure
 * than the record, but it is still one.
 */

/**
 * `@handle` in a remark body.
 *
 * Deliberately narrow: letters, digits, dot, dash and underscore, which is what
 * `User.username` allows. A handle must not be preceded by a word character, so
 * an email address in the body does not read as a mention of the domain.
 */
const MENTION_PATTERN = /(^|[^\w@])@([A-Za-z0-9._-]{2,64})/g;

/** Every distinct handle in a body, lowercased, in the order they appear. */
export function parseMentions(body: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(MENTION_PATTERN)) {
    const handle = match[2]!.toLowerCase().replace(/[.]+$/, "");
    // Mentioned twice in one remark is notified once (#228 AC4) — and the
    // deduplication is here rather than at the send, so the count the author is
    // shown matches the number of people who were told.
    if (handle.length >= 2 && !seen.has(handle)) {
      seen.add(handle);
      out.push(handle);
    }
  }
  return out;
}

export interface MentionTarget {
  targetType: string;
  targetId: string;
  /** Where a note on an account was written, which belongs to no organisation itself (#222). */
  organizationId?: string | null;
}

export interface ResolvedMention {
  handle: string;
  userId: string;
  /** Where the mention is sent: the operator's email, or the phone of one with none. */
  address: string | undefined;
  /** The organisation they would open the record in. */
  organizationId: string;
}

export interface MentionOutcome {
  /** Mentions that will be notified. */
  delivered: ResolvedMention[];
  /**
   * Handles that resolved to somebody who may not read the record.
   *
   * A handle matching NOBODY is in neither list: it is plain text, and the
   * author is not told about it, because there is nothing to tell (#228 AC3).
   */
  undelivered: string[];
}

/**
 * Turn handles into people who may be told about this record.
 *
 * `authorId` is excluded: mentioning yourself sends nothing (#228 AC5).
 */
export async function resolveMentions(
  handles: readonly string[],
  target: MentionTarget,
  authorId: string,
): Promise<MentionOutcome> {
  if (handles.length === 0) return { delivered: [], undelivered: [] };

  const users = await prisma.user.findMany({
    // Live operators only (F-034): a disabled, erased or demoted account is no
    // longer somebody a record is shown to, so it is treated as no operator at
    // all, left as plain text and not reported, whatever its permissions say.
    where: {
      username: { in: [...handles], mode: "insensitive" },
      role: "ADMIN",
      status: "ACTIVE",
      deletedAt: null,
    },
    select: { id: true, email: true, phone: true, username: true },
  });

  const delivered: ResolvedMention[] = [];
  const undelivered: string[] = [];

  for (const handle of handles) {
    const user = users.find((candidate) => candidate.username?.toLowerCase() === handle);
    // No such operator: left as plain text, nothing sent, nothing reported
    // (#228 AC3).
    if (!user) continue;
    if (user.id === authorId) continue;

    const organizationId = await readableIn(user.id, target);
    if (organizationId !== null) {
      delivered.push({ handle, userId: user.id, address: contactAddressOf(user), organizationId });
    } else {
      undelivered.push(handle);
    }
  }
  return { delivered, undelivered };
}

/**
 * The organisation THIS person would read THIS record in, or null: they may not.
 *
 * Built the way the request pipeline builds it — memberships, acting
 * organisation, capabilities narrowed to that organisation — so the answer is
 * the one they would get by opening the record themselves, rather than a second
 * approximation of it that drifts.
 *
 * Any refusal along the way is a no. `pickActingOrganization` throws for
 * somebody with several active memberships and no chosen context: we cannot
 * know which organisation they would be reading in, so we do not notify. A
 * missed notification is recoverable; a leaked one is not.
 */
async function readableIn(userId: string, target: MentionTarget): Promise<string | null> {
  try {
    const [globalCapabilities, memberships] = await Promise.all([
      resolveCapabilities(userId),
      resolveMemberships(userId),
    ]);
    // In the RECORD's organisation (F-034), not whichever one this person
    // would land in by default: a record of an organisation they are not an
    // active member of is not one they could open, and their rights are the
    // ones they hold there.
    const recordOrganizationId =
      (await organizationOfTarget(target)) ?? target.organizationId ?? null;
    let requestedKey: string | undefined;
    if (recordOrganizationId !== null) {
      const membership = memberships.find(
        (candidate) =>
          candidate.organizationId === recordOrganizationId && candidate.effective === "ACTIVE",
      );
      if (!membership) return null;
      requestedKey = membership.organizationKey;
    }
    const organization = pickActingOrganization(requestedKey, memberships);
    const capabilities = await capabilitiesForContext(new Set(globalCapabilities), organization);

    const reader = { id: userId, capabilities, organizationId: organization.id };
    await assertTargetReadable(target.targetType, target.targetId, reader);
    // The person may be theirs to see, and the note about them the instance's.
    assertOwnNote({ organizationId: null, ...target }, reader);
    return organization.id;
  } catch (err) {
    logger.debug({ userId, ...target, err }, "mention not delivered — record not readable");
    return null;
  }
}

/** The excerpt a notification carries instead of the remark (#228 AC9). */
export const MENTION_EXCERPT_LENGTH = 140;

/**
 * A short excerpt, never the whole note.
 *
 * A notification travels to an inbox and possibly out to an email, and an
 * internal remark is the back office's working memory — the least of it that
 * makes the mention actionable is what should leave the building. Cut on a word
 * boundary where there is one, so the excerpt does not end mid-word.
 */
export function mentionExcerpt(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  if (flat.length <= MENTION_EXCERPT_LENGTH) return flat;
  const cut = flat.slice(0, MENTION_EXCERPT_LENGTH);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > MENTION_EXCERPT_LENGTH / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
