import { assertMayActOnOrder } from "./order-access.js";
import { findOrderById } from "../../repositories/order/order.repository.js";
import { wasSettled } from "../order/money-by-hand.js";
import { takesPayment } from "../order/order-balance.js";
import { openAtAGateway, paymentAttemptsOf, withdrawAttempt } from "../order/open-attempts.js";
import { readOrderRulesSnapshot } from "../order/order-rules-snapshot.js";
import {
  DEFAULT_PAYMENT_PROVIDER,
  countPaymentAttemptsForOrder,
  findPaymentTransactionByProviderRef,
  paymentsApi,
  requirePaymentProvider,
  resolveDefaultPaymentProvider,
  settlePaymentByProviderRef,
} from "../../modules/payments/public/index.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { prisma } from "../../database/prisma.js";
import { providerSupportsMandates } from "../membership/mandate.service.js";
import { plansOnOrder } from "../membership/subscription.service.js";

export interface PaymentSession {
  clientSecret: string;
  publishableKey: string;
  /**
   * Where to send the browser, for a gateway that finishes on its own page
   * (M62b T62.4).
   *
   * The port has declared `kind: "redirect"` since M29 — _"most bank
   * gateways"_ — but this session was shaped for the only provider that
   * existed, so a redirect gateway could be started and its URL had nowhere to
   * go. Optional rather than a second response type: `clientSecret` and
   * `publishableKey` stay required and stay empty strings for a redirect
   * provider, so no existing client changes, and a client that understands
   * both simply looks at whichever is populated.
   */
  redirectUrl?: string;
}

/**
 * Starts (or resumes) payment for an order through the configured payment
 * PROVIDER (M29 T29.24) — Stripe today, any registered gateway tomorrow. It
 * records a `PaymentTransaction` for the attempt, asks the provider to begin the
 * payment, and returns only what the browser needs to finish it. The card (or
 * bank page) is on the provider's side, never ours. Idempotent: a still-PENDING
 * order resumes its existing attempt.
 *
 * Who may act on the order is `assertMayActOnOrder` and is written down in ONE
 * place (#862). It used to be a sentence here and a different sentence in
 * `offline-payment.service.ts`, both saying "a guest order is authorised by
 * knowledge of its (unguessable) id" — a decision, recorded twice, which is how
 * the receipt endpoint came to sit behind it without anybody re-examining the
 * trade-off.
 */
export async function startPaymentForOrder(
  orderId: string,
  requesterUserId: string | null,
  /**
   * Set when a PAYMENT LINK authorised this (M39 T39.5a).
   *
   * The link has already proved the bearer may pay THIS order — it is bound to
   * it, it has not expired, it has not been revoked and the amount still
   * matches — so the ownership check below does not apply. It is a separate
   * parameter rather than a null `requesterUserId` because "a link said so" and
   * "a guest whose order this is" are different authorisations, and collapsing
   * them would make the link path indistinguishable from the weaker one.
   */
  authorisedByLink = false,
  /** The raw `cart_token` cookie, which is a guest's credential for their own order (#862). */
  guestToken: string | null = null,
  /**
   * The customer asking us to keep the card for automatic renewal (#891).
   *
   * 🔴 Answered HERE, at the start of the payment, because the gateway records
   * the agreement on the authorisation itself and nothing added after the money
   * moves can stand in for it. It is also why this is a request flag and not an
   * inference from the basket: storing a card to charge later is a thing a
   * person agrees to, and a renewing product in the basket is not that
   * agreement. `autoRenew` still starts OFF — the card being on file and the
   * renewal being armed are two separate consents, and the account surface asks
   * for the second one.
   */
  storeCard = false,
  /**
   * The page the buyer returns to after a redirect gateway (#281), checked
   * against the order's organisation's allowed origins where the attempt is
   * started. A resumed attempt returns before that and does not read it: it
   * keeps the page it was started with. Only a client-secret gateway resumes,
   * and its card form returns no browser, so a redirect's page is always checked.
   */
  returnUrl: string | null = null,
): Promise<PaymentSession> {
  const order = await findOrderById(orderId);
  // A caller who may not act on this order is a 404, never a 403 — a 403 would
  // confirm the id names a real order, which is the one bit they were missing.
  if (!order) throw new NotFoundError({ messageKey: "order.not_found" });
  await assertMayActOnOrder(order, { requesterUserId, guestToken, authorisedByLink });
  if (!(await takesPayment(order))) {
    throw new ConflictError({ messageKey: "checkout.order_not_payable" });
  }

  // Resume an already-started attempt through the SAME provider that began it —
  // but only where resuming is a thing that provider can do (#734).
  //
  // A client-secret gateway resumes by handing out the same secret again, and
  // that is the whole of it. A REDIRECT gateway has nothing of the sort:
  // ZarinPal's only query is `verify`, which is the settling act itself, so a
  // status read would move money's state and it therefore implements no
  // `resume` at all. Before this the branch was taken anyway and returned
  // `{ clientSecret: "", publishableKey: "" }` — an empty session, 200 OK, with
  // nothing for the browser to do.
  //
  // Falling through is the answer rather than inventing a redirect here,
  // because a new redirect needs a new AUTHORITY from the gateway, which is
  // exactly what starting an attempt does. So both kinds of provider go through
  // one path (AC 2): the ones that can resume, resume; the ones that cannot,
  // start a fresh attempt, and the ledger records both of them.
  //
  // 🔴 And only for what is owed NOW (#9: F-106). A resumed intent charges the
  // amount it was created for; a deposit recorded at the desk since then
  // lowers what the order owes, and handing out the old secret charged the
  // whole order again on top of it. An attempt for another amount is closed
  // here and a new one is started for the balance.
  //
  // An order settled before (#79) names the charge that paid it, so its open
  // attempt is found on the ledger instead (`balanceAttempt`).
  const settled = wasSettled(order);
  const balance = settled ? await balanceAttempt(order) : null;
  if (balance?.resumed) return balance.resumed;
  if (order.paymentIntentId && !settled) {
    const provider = requirePaymentProvider(order.paymentProviderKey ?? DEFAULT_PAYMENT_PROVIDER);
    const open = provider.resume
      ? await findPaymentTransactionByProviderRef(order.paymentIntentId)
      : null;
    const owedNow = order.totalCents - order.walletAppliedCents - order.paidCents;
    if (open && open.status === "PENDING" && open.amountMinor !== owedNow) {
      // Withdrawn at the gateway FIRST: closing it only in the ledger left the
      // old secret live, and a gateway's word reopens a closed attempt, so the
      // payer still holding the old page could pay the whole order again. A
      // gateway that refuses (the payment is being taken) throws, and nothing
      // here is closed.
      await provider.cancel?.(order.paymentIntentId);
      await settlePaymentByProviderRef(
        order.paymentIntentId,
        "CANCELLED",
        {
          source: "order-pay:amount-changed",
          reason: "The amount due changed; a new attempt was started for the balance.",
        },
        provider.key,
      );
    } else if (provider.resume) {
      const resumed = await provider.resume(order.paymentIntentId);
      return {
        clientSecret: resumed.clientSecret ?? "",
        publishableKey: provider.publicConfig?.().publishableKey ?? "",
      };
    }
  }

  // The card is charged only for what store credit did not cover (M29 T29.17c).
  // A fully wallet-covered order was already settled at checkout and never
  // reaches here as PENDING; a zero remainder is therefore a defensive guard.
  // Less what has already ARRIVED (M39 T39.5d): a deposit taken at the desk
  // means the card is charged for the balance, not for the whole order again.
  const payableCents = order.totalCents - order.walletAppliedCents - order.paidCents;
  if (payableCents <= 0) {
    throw new ConflictError({ messageKey: "checkout.order_not_payable" });
  }

  // Everything the gateway is told comes from the order's FROZEN rules, not the
  // live ones — the customer is charged what they agreed to (M29 T29.14). The
  // amount, the currency and the tax facts that travel as metadata are read
  // from the order by its payable kind (`order/order-payable-kind.ts`), which
  // is what the payments module asks when the attempt is written.
  const snapshot = readOrderRulesSnapshot(order.rulesSnapshot);
  const provider = await resolveDefaultPaymentProvider();
  const currencyCode = snapshot?.currency.code ?? order.currency;
  // 🔒 Asked BEFORE the attempt row is written, let alone before the gateway is
  // called (T62.4 AC 8). `supportsCurrency` has been on the port since M29 and
  // nothing had ever consulted it — a declared capability with no enforcement,
  // which is indistinguishable from one that works until a provider answers
  // `false`. A provider that declares none is unrestricted, exactly as before.
  if (provider.supportsCurrency?.(currencyCode) === false) {
    throw new ConflictError({
      messageKey: "payment_gateway.currency_not_supported",
      params: { currency: currencyCode },
    });
  }
  // 🔴 The idempotency key names the ATTEMPT, not the order (#734).
  //
  // It was `order-pay:${order.id}`, and `createPaymentTransaction` returns the
  // existing row for a key it has seen. So the second attempt on an order got
  // the FIRST attempt's transaction handed back — the cancelled one — and then
  // asked the gateway to start a payment against a reference that was already
  // terminal. Releasing the order (above) would have made the retry reachable
  // and this would have made it useless.
  //
  // Counting the attempts already on the order is what makes the key both new
  // and deterministic: a genuine double-submit computes the same count and one
  // of the two writes, exactly as before, while a retry after a terminal
  // attempt computes a higher one. The provider's own key moves with it, or
  // ZarinPal answers the retry with the authority it minted for the attempt the
  // customer walked away from.
  const attemptNo = balance?.attemptNo ?? (await countPaymentAttemptsForOrder(order.id));

  // 🔒 Three conditions, and each one is a real refusal rather than defensive
  // padding (AC 8): a guest has no account to store a card against, a provider
  // that cannot hold a mandate must not be asked to — `providerSupportsMandates`
  // checks the methods exist and not merely that the flag is set — and an order
  // with no membership plan on it has nothing that would ever renew, so storing
  // a card for it would be taking an authorisation we have no use for. Nor at a
  // balance: the card is attached by the settling move, which has been made.
  const wantsMandate =
    storeCard &&
    !settled &&
    order.userId !== null &&
    providerSupportsMandates(provider.key) &&
    (await plansOnOrder(prisma, order.lines)).length > 0;

  // One attempt for what the order owes, started the way a payment for any
  // record is (M81 T81.8). Who may pay was decided above, a link's bearer
  // included, which no payable kind could recognise; the order mirrors the
  // provider and its reference through its kind, so the webhook and any refund
  // reach the same gateway that was charged.
  const session = await paymentsApi.start({
    payable: { kind: "order", id: order.id },
    methodKey: null,
    actor: { userId: requesterUserId, guestToken },
    authorised: true,
    returnUrl,
    idempotencyKey: `order-pay:${order.id}:${attemptNo}`,
    gateway: {
      idempotencyKey: `order-${order.id}-${attemptNo}`,
      ...(wantsMandate ? { storeMandate: true } : {}),
    },
  });

  return {
    clientSecret: session.next.kind === "client_secret" ? session.next.clientSecret : "",
    publishableKey: provider.publicConfig?.().publishableKey ?? "",
    ...(session.next.kind === "redirect" && session.next.redirectUrl
      ? { redirectUrl: session.next.redirectUrl }
      : {}),
  };
}

/**
 * Where a payment of a settled order's balance goes on from (#79): the session
 * of the attempt that is open for what is owed now, or the number of the next.
 *
 * Read from the ledger in one read, so two starts at one moment cannot open two
 * payments: both find nothing and take one number, or the later one finds the
 * earlier's attempt. An attempt its gateway has not named yet is being started
 * by somebody else, and is joined under its own number. One for another amount
 * is withdrawn, as for an order not paid yet (F-106).
 */
async function balanceAttempt(order: {
  id: string;
  totalCents: number;
  walletAppliedCents: number;
  paidCents: number;
}): Promise<{ resumed: PaymentSession | null; attemptNo: number }> {
  const owedNow = order.totalCents - order.walletAppliedCents - order.paidCents;
  const attempts = await paymentAttemptsOf(order.id);
  const next = { resumed: null, attemptNo: attempts.length };
  let answer: { resumed: PaymentSession | null; attemptNo: number } = next;
  for (const attempt of openAtAGateway(attempts)) {
    if (!attempt.providerRef) {
      const number = /^order-pay:.+:(\d+)$/.exec(attempt.idempotencyKey ?? "")?.[1];
      if (answer === next && number && attempt.amountMinor === owedNow) {
        answer = { resumed: null, attemptNo: Number(number) };
      }
    } else if (attempt.amountMinor !== owedNow) {
      await withdrawAttempt(attempt, {
        source: "order-pay:amount-changed",
        reason: "The amount due changed; a new attempt was started for the balance.",
      });
    } else if (answer === next) {
      const provider = requirePaymentProvider(attempt.providerKey);
      // A gateway that cannot resume needs a new reference: a new attempt.
      if (!provider.resume) continue;
      const resumed = await provider.resume(attempt.providerRef);
      answer = {
        ...next,
        resumed: {
          clientSecret: resumed.clientSecret ?? "",
          publishableKey: provider.publicConfig?.().publishableKey ?? "",
        },
      };
    }
  }
  return answer;
}
