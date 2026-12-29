import type { NewsletterSubscriber } from "../../../../generated/prisma/client.js";
import type { NewsletterSource } from "../../../../generated/prisma/enums.js";
import { NEWSLETTER_CONFIRM_TTL_HOURS } from "../../../../config/constants.js";
import { notify } from "../../../../services/notifications/notify.js";
import {
  findNewsletterSubscriberByEmail,
  findNewsletterSubscriberById,
  findNewsletterSubscriberByToken,
  findNewsletterSubscriberByUnsubscribeToken,
  armResubscribeConfirmation,
  markNewsletterSubscriberConfirmed,
  markNewsletterSubscriberUnsubscribed,
  upsertPendingSubscriber,
  upsertSubscribedForUser,
} from "../repositories/newsletter-subscriber.repository.js";
import {
  findUserByEmail,
  setMarketingConsent,
} from "../../../../repositories/user/user.repository.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../../../utils/crypto.js";
import { buildUnsubscribeToken, readUnsubscribeToken } from "./unsubscribe-token.js";

/** Builds the public one-click unsubscribe link for an email footer. */
function unsubscribeUrl(baseUrl: string, rawToken: string): string {
  return `${baseUrl}/newsletter/unsubscribe/${rawToken}`;
}

/**
 * One key per link issued (F-223). The address alone made the delivery layer
 * treat every later confirmation as a repeat for 90 days, so a person who lost
 * the first mail was never sent another. A hash of the token stands for it, so
 * the raw token never lands in a delivery row.
 */
function confirmDedupeKey(email: string, rawToken: string): string {
  return `newsletter-confirm-${email}-${hashOpaqueToken(rawToken).slice(0, 16)}`;
}

export type SubscribeOutcome = "pending" | "subscribed";

export interface SubscribeParams {
  email: string;
  source?: NewsletterSource;
  /** Base URL of this API, used to build the confirmation link (config.PUBLIC_APP_URL). */
  confirmBaseUrl: string;
  /**
   * The signed-in account making this request, if any (#909).
   *
   * A REQUESTER, not a subject: the immediate branch fires only when this is
   * the account that owns the address being subscribed. Everybody else — a
   * guest, or a signed-in customer typing somebody else's address — goes
   * through the double opt-in, which is the only thing that can ask the
   * address's owner whether they agree.
   */
  requesterUserId?: string | null;
}

/**
 * Newsletter opt-in with two branches — and WHO IS ASKING decides which (#909).
 *
 *  - The signed-in owner of the address is already email-verified (they logged
 *    in, and they are the one asking), so they are marked subscribed
 *    immediately. No double opt-in: a proven address is not asked to prove
 *    itself again.
 *  - **Everybody else** gets the double opt-in — a PENDING row and a
 *    confirmation email — and is SUBSCRIBED only once the link is clicked.
 *
 * ## What this replaced, and why it was not a race
 *
 * The branch used to be chosen by whether the ADDRESS had an account, with
 * nothing asked of the caller. So `setMarketingConsent(user.id, true)` ran for
 * anyone who could type somebody else's email — one ordinary request, no
 * concurrency involved. A customer who withdrew marketing consent was put back
 * on the list by a stranger, and never told: the immediate branch sends no
 * email. It was filed under "races" on the strength of its title; it is a
 * consent defect, and the only race-shaped thing about it was the family it
 * landed in.
 *
 * ## And the answer no longer says which branch ran
 *
 * Every unauthenticated caller is answered `pending`, including for an address
 * that is already SUBSCRIBED. Otherwise this endpoint is an oracle — ask it
 * about any address and the status tells you whether that person has an account
 * here (#908), or is on the list. The cost is that an anonymous visitor
 * re-subscribing an address that is already subscribed is told "check your
 * email" and gets none; the alternative is answering a question nobody is
 * entitled to ask.
 */
export async function subscribe(params: SubscribeParams): Promise<{ status: SubscribeOutcome }> {
  const email = params.email.trim().toLowerCase();
  const source: NewsletterSource = params.source ?? "FOOTER";

  const rawUnsubscribe = generateOpaqueToken();

  const existingUser = await findUserByEmail(email);
  // The requester must BE the account whose address this is. Compared by id
  // rather than by email so that a changed address cannot be re-claimed by an
  // old session, and written as one condition so there is no path where the
  // account is found but the caller is not checked.
  const isOwner = Boolean(
    existingUser && params.requesterUserId && params.requesterUserId === existingUser.id,
  );
  if (existingUser && isOwner) {
    await setMarketingConsent(existingUser.id, true);
    await upsertSubscribedForUser({
      email,
      userId: existingUser.id,
      source,
      unsubscribeTokenHash: hashOpaqueToken(rawUnsubscribe),
    });
    return { status: "subscribed" };
  }

  const existing = await findNewsletterSubscriberByEmail(email);
  if (existing?.consentStatus === "SUBSCRIBED") {
    // Already opted in — idempotent, and we must not email a fresh
    // confirmation link to someone who's already subscribed. Answered `pending`
    // rather than `subscribed` so that the answer carries no information about
    // this address (#908); the owner of a subscribed address who signs in gets
    // `subscribed` from the branch above.
    return { status: "pending" };
  }

  const rawToken = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + NEWSLETTER_CONFIRM_TTL_HOURS * 60 * 60 * 1000);
  if (existing?.consentStatus === "UNSUBSCRIBED") {
    // The address objected. A stranger can type it, so the objection and its
    // time stand (F-060); the owner gets a link, and only following it puts the
    // address back on the list. The stored unsubscribe token is kept, so the
    // mail's link is the signed one rather than a new raw token.
    await armResubscribeConfirmation(existing.id, {
      confirmationTokenHash: hashOpaqueToken(rawToken),
      expiresAt,
    });
    await notify(
      "newsletter.confirm",
      {
        confirmUrl: `${params.confirmBaseUrl}/newsletter/confirm/${rawToken}`,
        unsubscribeUrl: unsubscribeUrl(params.confirmBaseUrl, buildUnsubscribeToken(existing.id)),
      },
      { user: email, dedupeKey: confirmDedupeKey(email, rawToken) },
    );
    return { status: "pending" };
  }
  const saved = await upsertPendingSubscriber({
    email,
    source,
    confirmationTokenHash: hashOpaqueToken(rawToken),
    unsubscribeTokenHash: hashOpaqueToken(rawUnsubscribe),
    expiresAt,
  });

  // A row that already had an unsubscribe token keeps it (F-087), and the mail
  // sent before carries a link made from it. This mail then carries the signed
  // link, which names the row and does not need the stored token; the raw one
  // is only for a row that took it just now.
  const link =
    saved.unsubscribeToken === hashOpaqueToken(rawUnsubscribe)
      ? rawUnsubscribe
      : buildUnsubscribeToken(saved.id);
  const confirmUrl = `${params.confirmBaseUrl}/newsletter/confirm/${rawToken}`;
  await notify(
    "newsletter.confirm",
    { confirmUrl, unsubscribeUrl: unsubscribeUrl(params.confirmBaseUrl, link) },
    { user: email, dedupeKey: confirmDedupeKey(email, rawToken) },
  );

  return { status: "pending" };
}

/** Outcome of clicking a confirmation link — drives the branded redirect. */
export type ConfirmOutcome = "subscribed" | "invalid" | "expired";

/**
 * Confirms a double-opt-in link. Returns an outcome (rather than throwing)
 * because the caller is a browser following an email link and redirects to a
 * branded page per outcome. The token is single-use (cleared on confirmation),
 * so a replayed link resolves to "invalid".
 */
export async function confirm(rawToken: string): Promise<{ status: ConfirmOutcome }> {
  const subscriber = await findNewsletterSubscriberByToken(hashOpaqueToken(rawToken));
  if (!subscriber) {
    return { status: "invalid" };
  }
  if (
    subscriber.confirmationTokenExpiresAt &&
    subscriber.confirmationTokenExpiresAt.getTime() < Date.now()
  ) {
    return { status: "expired" };
  }

  // Following the link proves the address, so the account that holds it gets
  // the consent too (F-086); unsubscribing has always reached the account, and
  // a confirmation that did not left the two records saying opposite things.
  // Looked up by the address, not by a stored `userId`: an account that has
  // since moved to another address did not just prove this one.
  const userId = (await findUserByEmail(subscriber.email))?.id ?? null;
  await markNewsletterSubscriberConfirmed(subscriber.id, userId);
  if (userId) await setMarketingConsent(userId, true);

  return { status: "subscribed" };
}

/** Outcome of an unsubscribe click — drives the branded redirect. */
export type UnsubscribeOutcome = "unsubscribed" | "invalid";

/**
 * Processes a one-click unsubscribe link (GDPR). Sets the subscriber
 * UNSUBSCRIBED and, if the email is tied to an account, clears that account's
 * marketing consent too. Idempotent: the token is not consumed, so re-clicking
 * resolves to "unsubscribed" again rather than an error, and the first opt-out's
 * time stands. An unknown token is "invalid" (never throws — the caller is a
 * browser following a link).
 *
 * The link comes in two forms, and they mean the same thing: the token the
 * newsletter stored (hashed) when the address subscribed, and the signed one an
 * engine-sent marketing message carries, minted at send time because the
 * stored one cannot be recovered (#1321, `consent-record.ts`). One path
 * withdraws the consent for both.
 */
export async function unsubscribe(rawToken: string): Promise<{ status: UnsubscribeOutcome }> {
  const subscriber =
    (await findNewsletterSubscriberByUnsubscribeToken(hashOpaqueToken(rawToken))) ??
    (await subscriberOfSignedToken(rawToken));
  if (!subscriber) {
    return { status: "invalid" };
  }
  await withdrawConsent(subscriber);
  return { status: "unsubscribed" };
}

/**
 * The end state of leaving, however it was asked for (the person's link, an
 * operator on request): the row UNSUBSCRIBED and the account's consent off.
 * False where it had already left, whose first time stands.
 */
export async function withdrawConsent(
  subscriber: Pick<NewsletterSubscriber, "id" | "email" | "userId" | "consentStatus">,
): Promise<boolean> {
  if (subscriber.consentStatus === "UNSUBSCRIBED") return false;
  const left = await markNewsletterSubscriberUnsubscribed(subscriber.id);
  // The address may have become an account since it subscribed; the row's
  // `userId` is backfilled lazily, so an account it does not name yet is
  // looked up rather than left consenting.
  const userId = subscriber.userId ?? (await findUserByEmail(subscriber.email))?.id;
  if (userId) await setMarketingConsent(userId, false);
  return left;
}

/** The subscriber a signed token names, once its signature holds; null for any other token. */
async function subscriberOfSignedToken(rawToken: string) {
  const subscriberId = readUnsubscribeToken(rawToken);
  return subscriberId ? findNewsletterSubscriberById(subscriberId) : null;
}
