import { prisma } from "../../database/prisma.js";
import { avatarUrlOf } from "../../models/media/media-view.js";
import { PICTURE_SELECT } from "../../repositories/media/asset.repository.js";
import { createHash } from "node:crypto";
import { FALLBACK_LOCALE } from "../../i18n/locales.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { currentReader, type NameReader } from "../../lib/request-context.js";
import { whereForOrg } from "../authz/scope.js";
import { SYSTEM_ACTOR_ID } from "../history/constants.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";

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
 * email's local part when the account has no name (for whoever may see that
 * email: {@link NameReader}). It is authoritative and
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
  /** Never empty. Without a name: the email local part, or for a tenant a short reference. */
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

/**
 * Whoever speaks for the instance, for a caller outside an operator's request
 * whose words go to the instance's own staff: a notice to its inbox.
 */
export const INSTANCE_READER: NameReader = {
  organizationId: ROOT_ORGANIZATION_ID,
  opensAccounts: true,
};

/** The staff of one organisation, for words a worker or another's request sends them. */
export function staffOf(organizationId: string, locale?: string): NameReader {
  if (organizationId === ROOT_ORGANIZATION_ID) return INSTANCE_READER;
  return { organizationId, opensAccounts: false, ...(locale === undefined ? {} : { locale }) };
}

const REFERENCE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const REFERENCE_LENGTH = 5;

/**
 * What an operator of one organisation reads for an account without a name.
 *
 * Its email's local part is part of an address they may not see (D-013). The
 * reference tells two such people on a page apart, and stays the same for that
 * organisation. It is a few characters of a digest, so neither the account's id
 * nor its address can be read back from it, and another organisation's differs.
 */
function unnamedTo(reader: NameReader | undefined, id: string): string {
  const digest = createHash("sha256")
    .update(`person-reference:${reader?.organizationId ?? ""}:${id}`)
    .digest();
  const reference = [...digest.subarray(0, REFERENCE_LENGTH)]
    .map((byte) => REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length])
    .join("");
  return resolveMessage("user.unnamed", reader?.locale ?? FALLBACK_LOCALE, {
    params: { reference },
  });
}

const fullNameOf = (user: { firstName: string | null; lastName: string | null }): string =>
  [user.firstName, user.lastName].filter(Boolean).join(" ").trim();

/** The name an account answers to, for a reader who may see its email. Never empty. */
function accountName(user: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
}): string {
  const full = fullNameOf(user);
  if (full) return full;
  // An account may have no email at all (M80 T80.16). It is not a deleted one,
  // and its other identifier is a phone number, which is never a name to show.
  if (user.email === null) return UNNAMED_ACTOR;
  // The local part, not the whole address: a list of authors is not a reason to
  // publish everybody's email domain, and it is a name-shaped fallback.
  const local = user.email.split("@")[0] ?? "";
  return local || DELETED_ACTOR;
}

/** Which of these people the organisation gave a role: its staff, now or before. */
async function colleaguesAmong(ids: string[], organizationId: string): Promise<Set<string>> {
  const rows = await prisma.membership.findMany({
    where: {
      ...whereForOrg("own_org", organizationId),
      userId: { in: ids },
      roleId: { not: null },
    },
    select: { userId: true },
  });
  return new Set(rows.map((row) => row.userId));
}

function tombstone(id: string): ActorRef {
  return { id, displayName: DELETED_ACTOR, avatarUrl: null, deleted: true };
}

/** Unique, non-null ids — what actually needs looking up. */
function distinct(ids: readonly (string | null | undefined)[]): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/**
 * Resolve actors for a back-office surface, in one query, and a second only for
 * the ids that are no account.
 *
 * Returns a map so a caller can hydrate rows without another pass, and omits
 * nothing: an id with no user row still gets an entry, because a dangling
 * reference should render as a tombstone rather than vanish from the response.
 *
 * `reader` is who is told: the operator of the running request, unless the
 * caller says otherwise. With neither, a person without a name is named as for
 * an operator of one organisation, which shows nothing of their address.
 */
export async function resolveAdminActors(
  ids: readonly (string | null | undefined)[],
  reader: NameReader | undefined = currentReader(),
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
  // Its own staff an organisation knows by their address, which it invited.
  const nameless = users.filter((user) => !user.deletedAt && !fullNameOf(user));
  const colleagues =
    reader && !reader.opensAccounts && nameless.length > 0
      ? await colleaguesAmong(
          nameless.map((user) => user.id),
          reader.organizationId,
        )
      : new Set<string>();
  for (const user of users) {
    out.set(user.id, actorFromUser(user, reader, colleagues.has(user.id)));
  }
  // Not an account: a service client acts under its own id, and is called by its
  // name (#349). Read as an account it was an erased person's work.
  const unknown = wanted.filter((id) => !out.has(id));
  if (unknown.length > 0) {
    const clients = await prisma.serviceClient.findMany({
      where: { id: { in: unknown } },
      select: { id: true, name: true },
    });
    for (const client of clients) {
      out.set(client.id, {
        id: client.id,
        displayName: client.name,
        avatarUrl: null,
        deleted: false,
      });
    }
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
        select: { displayName: true, avatar: { select: PICTURE_SELECT } },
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
      avatarUrl: avatarUrlOf(profile?.avatar),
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
 * "what is this person called" has one answer. `colleague` says that the person
 * works in the reader's own organisation, which a caller with a membership row
 * in hand knows.
 */
export function actorFromUser(
  user: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    deletedAt?: Date | null;
  },
  reader: NameReader | undefined = currentReader(),
  colleague = false,
): ActorRef {
  if (user.deletedAt) return tombstone(user.id);
  const displayName =
    reader?.opensAccounts || colleague
      ? accountName(user)
      : fullNameOf(user) || unnamedTo(reader, user.id);
  return { id: user.id, displayName, avatarUrl: null, deleted: false };
}

/** The tombstone, for a caller that must render an id it could not resolve. */
export function unknownActor(id: string): ActorRef {
  return tombstone(id);
}
