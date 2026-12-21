import { notifyMandateChanged } from "./member-notices.js";
import { prisma } from "../../database/prisma.js";
import type { PaymentMandateStatus } from "../../generated/prisma/enums.js";
import { logger } from "../../lib/logger.js";
import { BadRequestError, NotFoundError, ServiceUnavailableError } from "../../utils/app-error.js";
import {
  getPaymentProvider,
  type MandateChargeOutcome,
  type PaymentProvider,
} from "../../modules/payments/public/index.js";

/**
 * Stored permission to charge somebody who is not present (M48 T48.4a).
 *
 * The membership service asks this for a mandate and a charge; it never learns
 * what Stripe is. That is the same seam `payment-provider.service.ts` already
 * draws for customer-present payments, extended rather than duplicated — a
 * second registry for "the providers that can do recurring" would be a second
 * place to register a gateway and a second place to forget to.
 *
 * ## No card data, and the enforcement is a column test
 *
 * What is persisted is the provider's own token plus the display hint the
 * provider returned. Nothing here can compute a last four, because nothing here
 * has ever seen a number to compute it from. See `payment_mandates` in the
 * schema.
 *
 * ## A provider that cannot do this says so
 *
 * `supportsMandates` is DECLARED rather than inferred from whether the methods
 * happen to exist, so a gateway that means to offer mandates and forgot to
 * implement one fails loudly instead of looking like a gateway that never
 * offered them. The offline provider declares false: there is no gateway behind
 * it at all, and returning a mandate that cannot be charged would surface a
 * month later as a renewal that silently did not happen.
 */

/** Refused because this gateway cannot hold a mandate. Typed, and it names the provider. */
export class MandateUnsupportedError extends BadRequestError {
  constructor(public readonly providerKey: string) {
    super({
      message: `The ${providerKey} payment provider cannot store a payment mandate.`,
      messageKey: "membership.mandate_unsupported",
      params: { provider: providerKey },
    });
  }
}

/**
 * The provider, and the assertion that it can actually do this.
 *
 * Both halves matter: an unknown key and a known key that cannot hold a mandate
 * are different failures, and collapsing them would make "we have not
 * configured Stripe" indistinguishable from "bank transfer does not do
 * recurring".
 */
function mandateCapableProvider(providerKey: string): PaymentProvider {
  const provider = getPaymentProvider(providerKey);
  // The instance's configured provider, not a word in the request — the
  // `stored` side (#1098). It answered 404.
  if (!provider) throw new ServiceUnavailableError({ messageKey: "payment.provider_unknown" });
  if (
    !provider.supportsMandates ||
    typeof provider.authoriseMandate !== "function" ||
    typeof provider.chargeMandate !== "function"
  ) {
    throw new MandateUnsupportedError(providerKey);
  }
  return provider;
}

/** True when this gateway can hold a mandate — the account surface asks before offering. */
export function providerSupportsMandates(providerKey: string): boolean {
  const provider = getPaymentProvider(providerKey);
  if (!provider?.supportsMandates) return false;
  // Both halves must actually exist. A provider that DECLARES support and
  // implements only one of them is a boot-time mistake, and reporting it as
  // capable would turn that into a renewal that fails in production.
  return (
    typeof provider.authoriseMandate === "function" && typeof provider.chargeMandate === "function"
  );
}

export interface AuthoriseMandateInput {
  userId: string;
  providerKey: string;
  /** The customer-present payment this rides on (T48.4a AC1). */
  providerRef: string;
  /**
   * Whether `providerRef` names a purchase or a bare card-storing flow (#891).
   * Defaults to a purchase, which is the one T48.4a describes.
   */
  source?: "payment" | "setup";
  reference: string;
  currencyCode: string;
  metadata?: Record<string, string>;
}

export interface MandateView {
  id: string;
  providerKey: string;
  displayBrand: string | null;
  displayLast4: string | null;
  status: PaymentMandateStatus;
  lastUsedAt: Date | null;
  createdAt: Date;
}

function describe(row: {
  id: string;
  providerKey: string;
  displayBrand: string | null;
  displayLast4: string | null;
  status: PaymentMandateStatus;
  lastUsedAt: Date | null;
  createdAt: Date;
}): MandateView {
  // Note what is absent: `providerToken` never leaves this service. It is the
  // whole authorisation to charge somebody, and a response carrying it would be
  // a credential in a payload.
  return {
    id: row.id,
    providerKey: row.providerKey,
    displayBrand: row.displayBrand,
    displayLast4: row.displayLast4,
    status: row.status,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
  };
}

/**
 * Take a mandate during a flow the customer IS present for (AC1).
 *
 * Upserted on (provider, token) rather than created: authorising the same card
 * again returns the same token from the gateway, and a second row for it would
 * mean a revoke that took back only one of them.
 *
 * 🔴 Returns `null` when the flow offered NO mandate — a purchase the customer
 * did not agree to have stored (#891). Nothing is written in that case, and the
 * distinction is load-bearing: the settlement path asks every membership
 * payment, and most of them are ordinary one-off purchases. A caller who ASKED
 * for a card — the replace flow — turns the null into its own refusal, because
 * there it means the gateway did not do what the customer just did.
 */
export async function authoriseMandate(
  input: AuthoriseMandateInput,
): Promise<{ mandate: MandateView } | null> {
  const provider = mandateCapableProvider(input.providerKey);
  const authorised = await provider.authoriseMandate!({
    providerRef: input.providerRef,
    ...(input.source ? { source: input.source } : {}),
    reference: input.reference,
    currencyCode: input.currencyCode,
    ...(input.metadata ? { metadata: input.metadata } : {}),
  });
  if (!authorised) return null;

  // A token that already belongs to SOMEBODY ELSE is refused rather than
  // updated. A gateway token identifies one customer's instrument, so this
  // should be impossible — which is exactly why it must not be handled by
  // silently writing to the existing row. If it ever happened, the upsert
  // below would move another person's stored card onto this account, and the
  // next renewal would charge the wrong human being.
  const existing = await prisma.paymentMandate.findUnique({
    where: {
      providerKey_providerToken: {
        providerKey: input.providerKey,
        providerToken: authorised.providerToken,
      },
    },
    select: { userId: true },
  });
  if (existing && existing.userId !== input.userId) {
    logger.error(
      { provider: input.providerKey, userId: input.userId },
      "payment provider returned a mandate token already held by another account: refused",
    );
    throw new BadRequestError({ messageKey: "membership.mandate_not_chargeable" });
  }

  const row = await prisma.paymentMandate.upsert({
    where: {
      providerKey_providerToken: {
        providerKey: input.providerKey,
        providerToken: authorised.providerToken,
      },
    },
    // Re-authorising a mandate that was revoked brings it back, with whatever
    // the gateway now says about the instrument.
    update: {
      status: "ACTIVE",
      revokedAt: null,
      unusableReason: null,
      displayBrand: authorised.displayBrand ?? null,
      displayLast4: authorised.displayLast4 ?? null,
    },
    create: {
      userId: input.userId,
      providerKey: input.providerKey,
      providerToken: authorised.providerToken,
      displayBrand: authorised.displayBrand ?? null,
      displayLast4: authorised.displayLast4 ?? null,
    },
  });
  return { mandate: describe(row) };
}

/**
 * Open a customer-present flow whose only purpose is to store a card (#891).
 *
 * The missing half of T48.4c: without it a customer whose card expires has no
 * way to give us another one, and `authoriseMandate` — which rides on a
 * purchase — cannot be reached outside a purchase. A SetupIntent rather than a
 * nominal charge: replacing a card must not take money, and a charge-and-refund
 * is a real fee and a line on a statement somebody has to ring about.
 *
 * `reference` is the caller's own idea of the attempt. The user id travels as
 * gateway metadata so a support question about a stray setup has an answer.
 */
export async function startMandateSetup(
  userId: string,
  providerKey: string,
): Promise<{ providerKey: string; providerRef: string; clientSecret: string }> {
  const provider = mandateCapableProvider(providerKey);
  if (typeof provider.startMandateSetup !== "function") {
    throw new MandateUnsupportedError(providerKey);
  }
  const setup = await provider.startMandateSetup({
    reference: userId,
    metadata: { userId },
  });
  return {
    providerKey,
    providerRef: setup.providerRef,
    clientSecret: setup.clientSecret ?? "",
  };
}

/**
 * Finish the customer-present flow: store the card, and revoke the one it
 * replaces (#891, T48.4a AC7).
 *
 * ## The order is new-first, and it is the only safe one
 *
 * Revoke-then-authorise would leave a customer whose new card is declined with
 * no card at all — and the one they had is gone at the gateway, so it cannot be
 * put back. Authorise-then-revoke's worst case is two live cards and a customer
 * who deletes one, which is a state the account surface already handles.
 *
 * ## The revoke is a failure that must not fail the call
 *
 * The new card is stored and attached by the time we get here. A gateway that
 * refuses to detach the old token leaves the customer with two cards, which is
 * untidy; answering 500 would leave them believing the whole thing failed while
 * the new card is on file. Logged, and the old card stays in the list where
 * they can try again.
 */
export async function replaceMandate(
  userId: string,
  input: { providerKey: string; providerRef: string; replaces?: string | null },
): Promise<{ mandate: MandateView }> {
  const authorised = await authoriseMandate({
    userId,
    providerKey: input.providerKey,
    providerRef: input.providerRef,
    source: "setup",
    reference: userId,
    currencyCode: "",
    metadata: { userId },
  });
  // The customer ASKED for a card here, so "the gateway offered none" is a
  // refusal rather than the quiet skip it is on the settlement path — the
  // browser said the setup completed and the gateway disagrees.
  if (!authorised) {
    throw new BadRequestError({ messageKey: "membership.mandate_setup_incomplete" });
  }

  if (input.replaces) {
    try {
      // Ownership first, and in its own read: `revokeMandate` takes an id and
      // would otherwise revoke anybody's card for anybody who knew one.
      await readOwnMandate(userId, input.replaces);
      await revokeMandate(input.replaces);
    } catch (error) {
      logger.warn(
        { userId, replaces: input.replaces, error },
        "the new card was stored but the card it replaces could not be revoked",
      );
    }
  }
  // The new card is the news (F-234): the member hears it from us before they
  // find it out themselves.
  await notifyMandateChanged(authorised.mandate.id, "replaced");
  return authorised;
}

/**
 * Charge a stored mandate, and record what the gateway said.
 *
 * The outcome is returned CLASSIFIED and the mandate's own status is moved for
 * the one class that is terminal — a hard decline means this instrument will
 * never work again, so it is marked unusable here rather than left for a
 * caller to remember (AC5). Everything else is the caller's policy: whether to
 * retry a soft decline, and how often, is T48.4b's dunning schedule.
 */
export async function chargeMandate(
  mandateId: string,
  charge: { amountMinor: number; currencyCode: string; reference: string; idempotencyKey: string },
  metadata?: Record<string, string>,
): Promise<MandateChargeOutcome> {
  // A revoked or unusable mandate is not chargeable, and asking is a bug in the
  // caller rather than a decline to report. Refused before the gateway is
  // touched: charging a revoked authorisation is the thing that becomes a
  // chargeback.
  //
  // 🔴 Decided by a WRITE, not by a read (#1080). `revokeMandate` claims
  // `ACTIVE → REVOKED` the same way, so the two are ordered by the row itself
  // rather than by two reads that cannot see each other. `status` is set to the
  // value the claim requires — nothing about the row changes — because what is
  // wanted here is the refusal, not an edit.
  const claimed = await prisma.paymentMandate.updateMany({
    where: { id: mandateId, status: "ACTIVE" },
    data: { status: "ACTIVE" },
  });
  if (claimed.count === 0) {
    // Idiom D's recovery read: a claim that matched nothing cannot say whether
    // the row is missing or merely not chargeable, and those are different
    // answers to the caller.
    const current = await prisma.paymentMandate.findUnique({
      where: { id: mandateId },
      select: { id: true },
    });
    if (!current) throw new NotFoundError({ messageKey: "membership.mandate_not_found" });
    throw new BadRequestError({ messageKey: "membership.mandate_not_chargeable" });
  }
  const row = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: mandateId } });
  const provider = mandateCapableProvider(row.providerKey);

  const outcome = await provider.chargeMandate!({
    providerToken: row.providerToken,
    amountMinor: charge.amountMinor,
    currencyCode: charge.currencyCode,
    reference: charge.reference,
    idempotencyKey: charge.idempotencyKey,
    ...(metadata ? { metadata } : {}),
  });

  if (outcome.kind === "succeeded") {
    await prisma.paymentMandate.update({
      where: { id: row.id },
      data: { lastUsedAt: new Date() },
    });
  } else if (outcome.kind === "hard_decline") {
    // Terminal. Marked here so no schedule anywhere can decide to try again:
    // retrying a closed account annoys a customer and, on some gateways, costs
    // a fee per attempt.
    //
    // 🔴 `status: "ACTIVE"` in the WHERE, and this is the half the issue did not
    // name (#1080). A gateway call is the widest window in the system — seconds,
    // not microseconds — and a customer who deletes their card during it had
    // their choice silently overwritten: `REVOKED` became `UNUSABLE` and
    // `revokedAt`, which `revokeMandate` calls "the time the customer actually
    // chose", was replaced by the decline's timestamp. The account surface then
    // showed the gateway's reason for a card the person removed themselves.
    //
    // A mandate that is no longer ACTIVE already cannot be charged, so the
    // marking has nothing left to achieve: losing this write costs nothing and
    // winning it costs the customer their record.
    await prisma.paymentMandate.updateMany({
      where: { id: row.id, status: "ACTIVE" },
      data: { status: "UNUSABLE", revokedAt: new Date(), unusableReason: outcome.reason },
    });
    // The subscriptions this mandate renewed stop renewing, and every
    // subscription that NAMES it forgets it — the same rule as a customer's own
    // revoke, and through the same function so the two cannot drift (#890). It
    // carried the identical `autoRenew: true` filter and the identical
    // consequence: a closed account left a membership pointing at a card that
    // will never be charged again, ready to be switched back on.
    //
    // The membership itself is untouched — the customer has paid for the period
    // they are in, and T48.4b's dunning decides what happens at the end of it.
    await stopRenewalsOn(row.id);
    await notifyMandateChanged(row.id, "unusable");
  }
  return outcome;
}

/**
 * Take a mandate back, at the GATEWAY and not merely locally (AC7).
 *
 * A provider that cannot revoke is not a reason to keep the row: `revokeMandate`
 * is optional on the contract, and when it is absent the local record is
 * cleared with a warning rather than silently pretending the gateway was told.
 *
 * ## The claim comes first now, and the order is still deliberate (#892)
 *
 * This used to read the row, consult **nothing** about its status, call the
 * gateway, and then write REVOKED. Two consequences, both reported:
 *
 *  - **It was not idempotent.** Deleting the same card twice answered 200
 *    twice, called `revokeMandate` at the gateway twice, and re-stamped
 *    `revokedAt` to the second call's time.
 *  - **It downgraded `UNUSABLE` to `REVOKED`.** The schema is explicit that
 *    these are different: UNUSABLE is "the gateway said this will never work
 *    again — a closed account, a card reported stolen", and is distinct from
 *    REVOKED *because nobody chose it*. After the delete, `unusableReason` was
 *    the only surviving trace and it is not in the response — so to the
 *    customer and to support, a stolen card and one the customer tidied away
 *    were the same row.
 *
 * The status now travels with the write, so exactly one caller can move a
 * mandate out of ACTIVE and only an ACTIVE one is revocable. `chargeMandate`,
 * twenty lines above in this same file, has always refused a non-ACTIVE
 * mandate; this is the same rule, arriving late.
 *
 * **The claim is taken BEFORE the gateway call and given back if it fails.**
 * The old comment argued the opposite — gateway first, because "a row we marked
 * revoked while the gateway still honours the token is the worst of both" — and
 * that requirement is preserved exactly: a gateway that throws leaves the
 * mandate ACTIVE. What the old order could not give was a guarantee that the
 * gateway is called ONCE, and that is what the claim buys.
 */
export async function revokeMandate(mandateId: string): Promise<{ mandate: MandateView }> {
  const row = await prisma.paymentMandate.findUnique({ where: { id: mandateId } });
  if (!row) throw new NotFoundError({ messageKey: "membership.mandate_not_found" });

  const revokedAt = new Date();
  const claimed = await prisma.paymentMandate.updateMany({
    where: { id: row.id, status: "ACTIVE" },
    data: { status: "REVOKED", revokedAt },
  });

  if (claimed.count === 0) {
    // Nothing to revoke: already REVOKED (a no-op, and `revokedAt` keeps the
    // time the customer actually chose), or UNUSABLE/anything else, which is
    // not the customer's choice to overwrite. Answered 200 with the row as it
    // stands — a second DELETE of a card that is gone is a success, not a 404.
    //
    // The subscription cleanup still runs, unconditionally and idempotently:
    // nothing may renew on a mandate that is not ACTIVE, and a first revoke
    // that failed halfway must converge rather than stay half-done.
    await stopRenewalsOn(row.id);
    const current = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: row.id } });
    return { mandate: describe(current) };
  }

  const provider = getPaymentProvider(row.providerKey);
  if (provider?.revokeMandate) {
    try {
      await provider.revokeMandate(row.providerToken);
    } catch (error) {
      // Give the claim back. The old code's requirement, kept: we must not
      // believe we cannot charge a card the gateway still honours.
      await prisma.paymentMandate.updateMany({
        where: { id: row.id, status: "REVOKED", revokedAt },
        data: { status: "ACTIVE", revokedAt: null },
      });
      throw error;
    }
  } else {
    logger.warn(
      { mandateId: row.id, provider: row.providerKey },
      "payment provider cannot revoke a mandate at the gateway: the local record is cleared, but the authorisation may still be live",
    );
  }

  const updated = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: row.id } });
  await stopRenewalsOn(row.id);
  return { mandate: describe(updated) };
}

/**
 * Nothing renews on a mandate that is not ACTIVE, and nothing still NAMES it.
 *
 * The membership runs to its paid end date — revoking a card is not a
 * cancellation (T48.4c AC2). Idempotent, and called on BOTH branches of
 * `revokeMandate`: a second delete does no gateway work and changes no status,
 * but it must still converge, or a first revoke that failed between the two
 * writes leaves a subscription pointing at a card nobody can charge.
 *
 * ## 🔴 The `autoRenew: true` filter is gone (#890)
 *
 * It was doing two jobs — deciding which memberships stop renewing, and
 * deciding which forget the card — and it was only ever correct for the first.
 * A membership with renewal already OFF kept `mandateId` pointing at a card the
 * gateway had released, and `setAutoRenew` guarded only on the pointer being
 * non-null, so the customer could switch renewal back on against it. Three
 * surfaces then disagreed about one row: the toggle said it would renew,
 * `next-charge` answered all-null — which its own description defines as
 * "nothing will be charged" — and `dueForRenewal` picked it up and failed on
 * `membership.mandate_not_chargeable` every sweep.
 *
 * Detaching from a renewal that is already off does not cost the customer the
 * thing `setAutoRenew` protects. That comment keeps the mandate through an
 * off/on cycle so a working card need not be re-entered; this card does not
 * work. Turning renewal back on must ask for a new one.
 */
async function stopRenewalsOn(mandateId: string): Promise<void> {
  await prisma.subscription.updateMany({
    where: { mandateId },
    data: { autoRenew: false, mandateId: null },
  });
}

/** The mandates one customer holds — their own, and never the token. */
export async function listOwnMandates(userId: string): Promise<{ mandates: MandateView[] }> {
  const rows = await prisma.paymentMandate.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }],
  });
  return { mandates: rows.map(describe) };
}

/** One of the caller's own mandates. Another customer's id is a 404. */
export async function readOwnMandate(userId: string, id: string): Promise<{ id: string }> {
  const row = await prisma.paymentMandate.findFirst({
    where: { id, userId },
    select: { id: true },
  });
  if (!row) throw new NotFoundError({ messageKey: "membership.mandate_not_found" });
  return row;
}
