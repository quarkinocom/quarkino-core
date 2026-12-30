import type { REQUESTER_IDENTITIES } from "../../../models/helpdesk/admin-conversations.schemas.js";

/**
 * Who vouches for the name and email the desk shows beside a conversation's
 * requester: an account, the site that embeds a `jwt` widget, or nobody.
 *
 * A stranger who types "Sara, sara@…" into a pre-chat form must not read to an
 * operator like Sara's account. So a value is labelled by the writer that put
 * it there, never by what else the conversation names: a linked account does
 * not vouch for what was typed before the link.
 */
export type RequesterIdentity = (typeof REQUESTER_IDENTITIES)[number];

export interface RequesterFacts {
  channel: string;
  requesterUserId: string | null;
  /** What the conversation itself holds. */
  requesterName: string | null;
  requesterEmail: string | null;
  /** The name a site's signed token gave its visitor; null when it is not a site's visitor. */
  siteName: string | null;
  /** True when the requester is a visitor a site's signed token named (`externalId`). */
  siteVisitor: boolean;
  /** The account's own name and email, where the caller may read the account. */
  accountName: string | null;
  accountEmail: string | null;
}

export interface ShownRequester {
  name: string | null;
  email: string | null;
  identity: RequesterIdentity;
}

type Source = RequesterIdentity | null;

/**
 * The channel a requester's own portal ticket and an order's contact are
 * opened on (`requester/opener.ts`, `ticket/intake.service.ts`): repeated here
 * rather than imported, since the opener imports this folder's message
 * service. `requester-identity.test.ts` holds the three equal.
 */
export const PORTAL_CHANNEL = "portal";

/**
 * Where each held value came from, by the writers that write it (read them
 * before adding one; anything not recognised here is `typed`):
 *
 * - `requesterName` on the `portal` channel with an account is written from
 *   the account (`openMyTicket` and an order's contact, through `nameOf`). A
 *   guest's portal ticket has no account, and its name is typed.
 * - Every other held name is typed by somebody: a pre-chat form (signed in,
 *   linked later, or a site's visitor alike), a form submission (whose name
 *   is the field typed before the account's), a guest, an operator typing a
 *   requester on a ticket made on their behalf.
 * - Every held `requesterEmail` is typed: no writer copies an account's
 *   address into it (a signed-in requester's is left empty for the account to
 *   fill).
 */
function heldNameSource(facts: RequesterFacts): Source {
  if (facts.requesterName === null) return null;
  return facts.channel === PORTAL_CHANNEL && facts.requesterUserId !== null ? "account" : "typed";
}

/**
 * The requester's name and email as the desk shows them, and who vouches for
 * them: what the conversation holds first, then the site's word for its
 * visitor (the name only), then the account's, where the caller may read it.
 *
 * `identity` is the weakest source of the two values shown: `typed` when
 * either was typed, even beside a linked account (`userId` then says a sign-in
 * happened, not that these words are the account's). With neither shown, it
 * says who the requester is known by: an account, a site's visitor, or nobody.
 */
export function shownRequester(facts: RequesterFacts): ShownRequester {
  const nameHeld = heldNameSource(facts);
  const [name, nameSource]: [string | null, Source] =
    facts.requesterName !== null
      ? [facts.requesterName, nameHeld]
      : facts.siteName !== null
        ? [facts.siteName, "site"]
        : facts.accountName !== null
          ? [facts.accountName, "account"]
          : [null, null];
  const [email, emailSource]: [string | null, Source] =
    facts.requesterEmail !== null
      ? [facts.requesterEmail, "typed"]
      : facts.accountEmail !== null
        ? [facts.accountEmail, "account"]
        : [null, null];
  return { name, email, identity: weakest([nameSource, emailSource], facts) };
}

function weakest(sources: Source[], facts: RequesterFacts): RequesterIdentity {
  const shown = sources.filter((source): source is RequesterIdentity => source !== null);
  if (shown.length === 0) {
    if (facts.requesterUserId !== null) return "account";
    return facts.siteVisitor ? "site" : "typed";
  }
  if (shown.every((source) => source === "account")) return "account";
  if (shown.every((source) => source === "site")) return "site";
  return "typed";
}

/** What every read that names a requester selects of the visitor a site's token may have named. */
export const SITE_NAME = { select: { externalId: true, name: true } } as const;

interface NamedRow {
  requesterName: string | null;
  requesterVisitor: { externalId: string | null; name: string | null } | null;
}

/** The name a site's signed token gave its visitor; null for a visitor no site named. */
export const siteNameOf = (visitor: NamedRow["requesterVisitor"]): string | null =>
  visitor?.externalId != null ? visitor.name : null;

/**
 * What the requester is called where the reader is not known (an event, a push,
 * a canned reply): what the conversation holds, else the site's word for its
 * visitor. Never the account's, which only some readers may see (#182 T1).
 */
export const requesterNameForAll = (row: NamedRow): string | null =>
  row.requesterName ?? siteNameOf(row.requesterVisitor);

/** An account's name as the desk shows it; null when it has none. */
export const accountNameOf = (
  account: { firstName: string | null; lastName: string | null } | null,
): string | null =>
  (account && [account.firstName, account.lastName].filter(Boolean).join(" ")) || null;
