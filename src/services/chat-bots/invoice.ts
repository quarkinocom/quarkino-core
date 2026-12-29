import { resolveMessage } from "../../i18n/message-catalog.js";
import {
  findPaymentTransactionByProviderRef,
  paymentsApi,
  type PaymentProvider,
} from "../../modules/payments/public/index.js";
import { BadRequestError } from "../../utils/app-error.js";
import { ChatBotApiError, callBot, dialectOf, walletTokenOf } from "./client.js";
import type { InvoiceRequest } from "./define.js";

/**
 * A messenger's in-chat invoice, as a payment provider (M81 T81.16, on M81
 * T81.8's contract).
 *
 * The money is collected by the messenger, in the chat. So the provider starts
 * an attempt as a `relay`: it names the reference the messenger will hand
 * back, and moves nothing. The three steps that follow are this module's:
 *
 * 1. `sendInvoice` shows the invoice, for the attempt's own amount and never
 *    one a caller passes.
 * 2. The messenger asks, before it takes the money, whether to go on
 *    (`pre_checkout_query`). The answer is yes only for an attempt that is
 *    still open and whose amount and currency are the question's.
 * 3. The messenger says the money was taken (`successful_payment`). That is
 *    relayed to the payments module's one settlement, which compares the
 *    amount again and settles once.
 *
 * 🔒 Nothing here credits anything. A notice is what a messenger said through
 * a webhook that proved itself; what it buys is decided where every other
 * confirmation is.
 */
export const CHAT_BOT_INVOICE_PROVIDER = "chat_bot_invoice";

/** The reference the messenger carries as the invoice's payload: 1 to 128 bytes at both. */
const referenceFor = (transactionId: string): string => `cbi_${transactionId}`;

export const chatBotInvoiceProvider: PaymentProvider = {
  key: CHAT_BOT_INVOICE_PROVIDER,
  label: "In-chat invoice (messenger bot)",
  labelKey: "chat_bots.invoice_provider",

  startPayment(input) {
    return Promise.resolve({
      kind: "relay",
      providerRef: referenceFor(input.reference),
      status: "awaiting_invoice",
    });
  },

  // A messenger's wallet holds no authorisation to charge again.
  supportsMandates: false,

  /**
   * Said before it is asked (#736). Bale names a refund among its wallet's
   * services and documents none in the bot API, and what Telegram has depends
   * on the payment provider behind the bot's token. Money taken in a chat is
   * returned by the operator, where it was received.
   */
  supportsRefund: false,

  refund() {
    return Promise.reject(
      new BadRequestError({ messageKey: "chat_bots.invoice.refund_unsupported" }),
    );
  },
};

/** An invoice that cannot be shown, with the reason a handler reads. */
export class ChatBotInvoiceError extends Error {
  constructor(
    readonly reason:
      "unknown_reference" | "attempt_closed" | "currency_unsupported" | "no_wallet_token",
  ) {
    super(`the invoice cannot be sent: ${reason}`);
    this.name = "ChatBotInvoiceError";
  }
}

/** Show the invoice of an open attempt, for the attempt's amount. */
export async function sendInvoice(stored: unknown, invoice: InvoiceRequest): Promise<unknown> {
  const dialect = dialectOf(stored);
  const attempt = await findPaymentTransactionByProviderRef(invoice.reference);
  if (!attempt || attempt.providerKey !== CHAT_BOT_INVOICE_PROVIDER) {
    throw new ChatBotInvoiceError("unknown_reference");
  }
  if (attempt.status !== "PENDING") throw new ChatBotInvoiceError("attempt_closed");
  if (!dialect.invoice.supports(attempt.currencyCode)) {
    throw new ChatBotInvoiceError("currency_unsupported");
  }
  const walletToken = walletTokenOf(stored);
  if (!walletToken) throw new ChatBotInvoiceError("no_wallet_token");
  return callBot(
    stored,
    "sendInvoice",
    dialect.invoice.params({
      chatId: invoice.chatId,
      title: invoice.title,
      description: invoice.description,
      payload: invoice.reference,
      walletToken,
      amountMinor: attempt.amountMinor,
      currencyCode: attempt.currencyCode,
      ...(invoice.photoUrl ? { photoUrl: invoice.photoUrl } : {}),
    }),
  );
}

/** The messenger's question before it takes the money. */
export interface PreCheckoutQuestion {
  readonly id: string;
  readonly payload: string | null;
  readonly totalAmount: number | null;
  readonly currency: string | null;
  readonly locale: string | null;
}

const sameCurrency = (a: string, b: string | null): boolean =>
  b !== null && a.trim().toUpperCase() === b.trim().toUpperCase();

/**
 * Whether the question is about an attempt that may still be paid: known,
 * this provider's, still open, and for the question's amount and currency.
 */
export async function stillPayable(stored: unknown, question: PreCheckoutQuestion) {
  if (!question.payload || question.totalAmount === null) return false;
  const attempt = await findPaymentTransactionByProviderRef(question.payload);
  if (!attempt || attempt.providerKey !== CHAT_BOT_INVOICE_PROVIDER) return false;
  if (attempt.status !== "PENDING") return false;
  const currency = question.currency ?? dialectOf(stored).invoice.impliedCurrency;
  return (
    attempt.amountMinor === question.totalAmount && sameCurrency(attempt.currencyCode, currency)
  );
}

/**
 * Answer the question, yes or no. The messenger cancels a payment whose
 * question is not answered within ten seconds, so this is called where the
 * update arrives and never behind a chat's other updates.
 */
export async function answerPreCheckout(
  stored: unknown,
  question: PreCheckoutQuestion,
): Promise<{ ok: boolean }> {
  const ok = await stillPayable(stored, question);
  await callBot(stored, "answerPreCheckoutQuery", {
    pre_checkout_query_id: question.id,
    ok,
    ...(ok
      ? {}
      : {
          error_message: resolveMessage("chat_bots.invoice.not_payable", question.locale ?? "en"),
        }),
  });
  return { ok };
}

/** The messenger's notice that the money was taken. */
export interface PaidNotice {
  readonly payload: string | null;
  readonly totalAmount: number | null;
  readonly currency: string | null;
  /** The messenger's id of the charge: what it can be asked about, where it can be asked. */
  readonly chargeId: string | null;
  /** The wallet's, or the payment provider's, own tracking number. */
  readonly providerChargeId: string | null;
}

export type PaidOutcome =
  | { readonly settled: true; readonly changed: boolean }
  /** Nothing was settled and nothing will be: kept for an operator, with why. */
  | { readonly settled: false; readonly reason: string };

/** What an operator is shown of a notice that settled nothing. No personal data beyond the references. */
export function noticeDetail(notice: PaidNotice): Record<string, string | number | null> {
  return {
    reference: notice.payload,
    amountMinor: notice.totalAmount,
    currencyCode: notice.currency,
    chargeId: notice.chargeId,
    providerChargeId: notice.providerChargeId,
  };
}

/**
 * Relay a paid notice to the one settlement.
 *
 * Where the messenger can be asked what became of the charge it is asked
 * first, and the notice goes on only if it says `paid` for the same amount: a
 * notice is then a prompt to look, and the messenger's own ledger is the
 * word. Where it cannot be asked, the notice through the authenticated
 * webhook is all there is.
 *
 * Throws where the messenger could not be asked NOW (it did not answer, it
 * asked to be left alone): the update is tried again. Every other outcome is
 * an answer.
 */
export async function settlePaidNotice(stored: unknown, notice: PaidNotice): Promise<PaidOutcome> {
  const dialect = dialectOf(stored);
  const currency = notice.currency ?? dialect.invoice.impliedCurrency;
  if (!notice.payload || notice.totalAmount === null || !currency) {
    return { settled: false, reason: "the payment notice names no reference, amount or currency" };
  }

  const inquiry = dialect.invoice.inquiry;
  if (inquiry) {
    if (!notice.chargeId) {
      return { settled: false, reason: "the payment notice names no charge to ask about" };
    }
    let answer;
    try {
      answer = inquiry.read(await callBot(stored, inquiry.method, inquiry.params(notice.chargeId)));
    } catch (err) {
      if (err instanceof ChatBotApiError && err.kind === "refused") {
        return {
          settled: false,
          reason: "the messenger does not know the charge the notice names",
        };
      }
      throw err;
    }
    if (!answer.paid || answer.amountMinor !== notice.totalAmount) {
      return {
        settled: false,
        reason: "the messenger does not say the charge is paid for the notice's amount",
      };
    }
  }

  const relayed = await paymentsApi.confirmByRelay({
    providerKey: CHAT_BOT_INVOICE_PROVIDER,
    providerRef: notice.payload,
    amountMinor: notice.totalAmount,
    currencyCode: currency,
    bankRef: notice.providerChargeId ?? notice.chargeId,
    // 🔒 What binds the charge to the invoice (review P3). The inquiry above
    // is about a charge, and says nothing of which invoice it paid: the same
    // paid charge would pass it for every open attempt of the same amount. So
    // the charge's id travels with the confirmation, the ledger holds it to
    // one attempt per provider, and a second attempt naming it is refused
    // there and marked for an operator. The id the messenger was asked about
    // is the one that is bound.
    chargeId: notice.chargeId ?? notice.providerChargeId,
  });
  if (!relayed.found) {
    return { settled: false, reason: "the payment notice names no payment attempt" };
  }
  if (relayed.mismatch) {
    return { settled: false, reason: "the amount or the currency is not the payment attempt's" };
  }
  // 🔒 Whether the money bought anything is the settlement's answer, and it
  // is never silence (review P2). A notice for an attempt that had been
  // closed is confirmed there like any other gateway's word; a second payment
  // of a record already paid is confirmed, marked and told to the operators
  // there. So what is left to say here is only what the handler tells the
  // payer and keeps beside the update.
  if (!relayed.applied) {
    return {
      settled: false,
      reason:
        relayed.unapplied ??
        "the money arrived and what it paid for did not take it: the payment is marked for an operator",
    };
  }
  return { settled: true, changed: relayed.changed };
}
