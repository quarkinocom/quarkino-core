import { prisma } from "../../database/prisma.js";
import { mediaPath } from "../../lib/storage/keys.js";
import { SYSTEM_ACTOR_ID } from "../history/constants.js";

/**
 * Who did this (#545).
 *
 * Thirteen response schemas answered that question with a cuid and nothing
 * else. A panel rendering "published by" had an opaque id and no way to turn it
 * into a person without one request per row, so in practice the field went
 * unrendered — the column was there and authorship was not modelled.
 *
 * There are TWO representations, deliberately, and the difference is where the
 * name comes from (owner, 2026-08-25):
 *
 * **The ADMIN actor is derived from the account.** `firstName lastName`, or the
 * email's local part when the account has no name. It is authoritative and
 * never user-controlled, which is the whole point: `PublicProfile.displayName`
 * is set by the user and starts life `PENDING`, so sourcing an audit trail from
 * it would let somebody put an unvetted string in front of the operator
 * reading the log about them.
 *
 * **The PUBLIC actor is the profile**, and only when the user both chose to be
 * public and has been moderated — `isPublic AND profileStatus = APPROVED`, the
 * same pair `findPublicProfileByHandle` already gates on. Anything else is
 * ANONYMOUS, because `isPublic: false` is the user's own answer to being named
 * and a fallback that names them from the account anyway would override the
 * switch it is falling back from.
 *
 * Both resolve a whole page in ONE query. A per-row lookup is how a list
 * quietly becomes slow, and #531 established that the fix belongs in the query
 * rather than in the loop.
 */

/** The shape every response uses where it used to carry a bare id. */
export interface ActorRef {
  id: string;
  /** Never empty: falls back to the email local part, then to the tombstone. */
  displayName: string;
  avatarUrl: string | null;
  /**
   * The account has been erased. Clients localise their own wording from this
   * rather than parsing `displayName`, which is why the flag exists at all.
   */
  deleted: boolean;
}

/**
 * What an erased account is called.
 *
 * GDPR erasure scrubs the row in place — the names become null and the email
 * becomes `deleted+<id>@deleted.invalid` — and it detaches only three relations
 * (`formSubmission.userId`, `entry.authorId`, `asset.createdById`). Everything
 * else KEEPS its actor id: the audit log, entry versions, wallets, memberships,
 * role assignments, payment transactions. So hydration meets erased users, and
 * without this it would render an empty name or, worse, hand back the tombstone
 * address as if it were one.
 */
const DELETED_ACTOR = "Deleted account";

/**
 * What a person is called on a PUBLIC surface when they have not published a
 * profile.
 *
 * Not the account name, and emphatically not the email's local part. The
 * account fallback is right for the back office, where the reader is staff and
 * the name is administrative fact. On a storefront it would publish part of
 * somebody's email address — `jsmith` out of `jsmith@gmail.com` — for a user
 * whose `isPublic` is false, which is their own recorded answer to being named.
 * A fallback that overrides the switch it is falling back from is not a
 * fallback.
 */
const ANONYMOUS_ACTOR = "Member";

/**
 * What an account with neither a name nor an email is called in the back
 * office (M80 T80.16). Its phone is not offered in its place: a list of
 * authors or of members is not where a person's number is published.
 */
const UNNAMED_ACTOR = "Unnamed account";

/** The name an account answers to, never empty. */
function accountName(user: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}): string {
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  if (full) return full;
  // An account may have no email at all (M80 T80.16). It is not a deleted one,
  // and its other identifier is a phone number, which is never a name to show.
  if (user.email === null) return UNNAMED_ACTOR;
  // The local part, not the whole address: a list of authors is not a reason to
  // publish everybody's email domain, and it is a name-shaped fallback.
  const local = user.email.split("@")[0] ?? "";
  return local || DELETED_ACTOR;
}

function tombstone(id: string): ActorRef {
  return { id, displayName: DELETED_ACTOR, avatarUrl: null, deleted: true };
}

/** Unique, non-null ids — what actually needs looking up. */
function distinct(ids: readonly (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/**
 * Resolve actors for a back-office surface, in one query.
 *
 * Returns a map so a caller can hydrate rows without another pass, and omits
 * nothing: an id with no user row still gets an entry, because a dangling
 * reference should render as a tombstone rather than vanish from the response.
 */
export async function resolveAdminActors(
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, ActorRef>> {
  // 🔴 The system sentinel is NOT an account, and tombstoning it said it was an
  // erased one (#1049). `deleted: true` has a documented meaning — clients
  // localise the erasure wording from it — so every panel rendering an
  // automated step showed "Deleted account" for work no person ever did. Left
  // unresolved here, so a caller's `actors.get(id) ?? null` answers `null` and
  // `actorKind` is what says SYSTEM. `history.service.ts` has asserted exactly
  // this in a comment since M37 — "the system sentinel is not an account, so it
  // resolves to nothing" — and it was not true of the resolver it describes.
  const wanted = distinct(ids).filter((id) => id !== SYSTEM_ACTOR_ID);
  const out = new Map<string, ActorRef>();
  if (wanted.length === 0) return out;

  const users = await prisma.user.findMany({
    where: { id: { in: wanted } },
    select: { id: true, firstName: true, lastName: true, email: true, deletedAt: true },
  });
  for (const user of users) {
    out.set(
      user.id,
      user.deletedAt
        ? tombstone(user.id)
        : { id: user.id, displayName: accountName(user), avatarUrl: null, deleted: false },
    );
  }
  // An id that resolved to nothing is still an answer.
  for (const id of wanted) if (!out.has(id)) out.set(id, tombstone(id));
  return out;
}

/**
 * Resolve actors for a public surface, in one query.
 *
 * The profile is used only when the user chose to be public AND a moderator
 * approved it. Everything else — pending, rejected, private, absent — falls
 * back to the account-derived name with no avatar, so an unvetted display name
 * or avatar can never reach a storefront through this seam.
 */
export async function resolvePublicActors(
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, ActorRef>> {
  const wanted = distinct(ids);
  const out = new Map<string, ActorRef>();
  if (wanted.length === 0) return out;

  const users = await prisma.user.findMany({
    where: { id: { in: wanted } },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      deletedAt: true,
      publicProfile: {
        // The same gate `findPublicProfileByHandle` uses. Stated here rather
        // than filtered afterwards, so a profile that is not both cannot be
        // read into memory and then forgotten about.
        where: { isPublic: true, profileStatus: "APPROVED" },
        select: { displayName: true, avatarAssetId: true },
      },
    },
  });
  for (const user of users) {
    if (user.deletedAt) {
      out.set(user.id, tombstone(user.id));
      continue;
    }
    const profile = user.publicProfile;
    out.set(user.id, {
      id: user.id,
      displayName: profile?.displayName?.trim() || ANONYMOUS_ACTOR,
      avatarUrl: profile?.avatarAssetId ? mediaPath(profile.avatarAssetId) : null,
      deleted: false,
    });
  }
  for (const id of wanted) if (!out.has(id)) out.set(id, tombstone(id));
  return out;
}

/**
 * Build an actor from a user row the caller ALREADY loaded.
 *
 * Some surfaces join the user anyway — the membership list needs their email —
 * and issuing a second query for a name already in memory would be silly. The
 * derivation stays here rather than being repeated at the call site, so
 * "what is this person called" has one answer.
 */
export function actorFromUser(user: {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  deletedAt?: Date | null;
}): ActorRef {
  if (user.deletedAt) return tombstone(user.id);
  return { id: user.id, displayName: accountName(user), avatarUrl: null, deleted: false };
}

/** The tombstone, for a caller that must render an id it could not resolve. */
export function unknownActor(id: string): ActorRef {
  return tombstone(id);
}
