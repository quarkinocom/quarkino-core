import type { PaymentTransaction } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import {
  findPaymentTransactionById,
  findPaymentTransactionByProviderRef,
} from "../../repositories/payments/payment-transaction.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { allowedReturnUrl, getStorefrontUrl } from "../settings/storefront-url.js";
import { organizationById } from "../settings/setting-resolution.js";
import { payableKind } from "./payable-registry.js";
import {
  isApplied,
  isRecordRefusal,
  reportTakenMismatch,
  settle,
} from "./payment-settlement.service.js";
import { getPaymentProvider } from "./providers/registry.js";
import type { PaymentReturnOutcome } from "./providers/types.js";

/**
 * The redirect-gateway RETURN (M62b T62.4, #2) — the pull-shaped twin of
 * `POST /webhooks/payment/:providerKey`, and one function behind both of its
 * routes since M81 T81.8: `GET /payments/return/{providerKey}`, which sends
 * the browser on, and `GET /checkout/return/{providerKey}`, which answers the
 * shop's client as it always did.
 *
 * The webhook is a push: a gateway posts a signed body and the signature is
 * what makes the payload believable. A redirect gateway does the opposite. The
 * customer's browser comes back carrying unsigned query parameters, from a URL
 * anybody can request, and the server then makes its own call to ask what
 * actually happened. No signature exists to verify, which is why this could
 * not be a second handler on the webhook route.
 *
 * ## 🔒 The one rule
 *
 * **Nothing in the query settles anything.** The parameters go to the
 * provider's `completeReturn`, which goes and ASKS the gateway, and only the
 * gateway's answer reaches the settlement, where it is compared with the
 * attempt's amount (D81.6). `Status=OK` is not a payment; it is a claim by
 * whoever typed the URL. Trusting it is the classic exploit of this
 * integration style and it is trivially reachable.
 *
 * ## Why it answers the same thing to almost everybody
 *
 * A forged authority, an unknown one and one belonging to somebody else's
 * payment are indistinguishable in the answer: all three are `unattributable`,
 * which answers as a cancelled payment does and names no transaction. The
 * routes are unauthenticated, so telling a caller that an authority EXISTS
 * would make this an oracle over other people's payments.
 *
 * ## Idempotent by construction (AC 3)
 *
 * A double-click or a browser Back re-runs the whole thing. The gateway answers
 * "already verified" on every call after the first, and the settlement writes
 * the status once, so the second request settles nothing and answers what the
 * first did.
 */

export interface GatewayReturn {
  /**
   * `pending`: the gateway did not answer, and the attempt waits for the
   * re-check. `cancelled` and `failed` are what the payer's own page says; an
   * attempt is closed only where the gateway said so (#338).
   */
  status: "confirmed" | "cancelled" | "failed" | "pending";
  /** The attempt the gateway's answer was about, where it named one of ours. */
  transaction: PaymentTransaction | null;
}

export async function completeGatewayReturn(
  providerKey: string,
  rawQuery: Readonly<Record<string, unknown>> | undefined,
): Promise<GatewayReturn> {
  const provider = getPaymentProvider(providerKey);
  // An unregistered provider and one that does not do returns are the same
  // answer: this instance has no such return surface. Distinguishing them would
  // enumerate which gateways an instance has configured.
  if (!provider?.supportsReturn || !provider.completeReturn) {
    throw new NotFoundError({ messageKey: "payment.provider_unknown" });
  }

  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawQuery ?? {})) {
    if (typeof value === "string") query[key] = value;
  }

  const outcome = await provider.completeReturn({ query });
  return settleGatewayOutcome(provider.key, outcome, `payment-return:${provider.key}`);
}

/**
 * What a gateway answered, settled against our attempt: the return's path,
 * and the scheduled re-check's (#174), so both settle by one rule. The
 * settlement compares the amount and writes a confirmation once, whoever
 * asked first.
 */
export async function settleGatewayOutcome(
  providerKey: string,
  outcome: PaymentReturnOutcome,
  source: string,
): Promise<GatewayReturn> {
  const provider = { key: providerKey };
  if (outcome.kind === "unattributable" || !outcome.providerRef) {
    // Nothing was attributable, so nothing is recorded and nothing is
    // disclosed. Same answer a cancelled payment gets.
    if (outcome.kind === "failed") warnNotConfirmed(provider.key, outcome);
    return { status: outcome.kind === "failed" ? "failed" : "cancelled", transaction: null };
  }
  const found = await findPaymentTransactionByProviderRef(outcome.providerRef);
  // 🔒 An attempt of another provider's is not this gateway's to settle (#157):
  // references are unique across the ledger, and a bank's short numeric one
  // must not land on an attempt another gateway started.
  const attempt = found?.providerKey === provider.key ? found : null;
  // A reference the gateway knows and this ledger does not settles nothing.
  // The answer is the gateway's, as it was before the ledger was asked.
  if (!attempt) {
    if (outcome.kind === "failed") warnNotConfirmed(provider.key, outcome);
    return {
      status: outcome.kind === "pending" ? (outcome.says ?? "pending") : outcome.kind,
      transaction: null,
    };
  }

  switch (outcome.kind) {
    case "pending":
      // Nothing is written: the gateway has not said (#338).
      return { status: outcome.says ?? "pending", transaction: attempt };
    case "confirmed": {
      const settled = await settle(attempt.id, "CONFIRMED", {
        by: { kind: "gateway" },
        amountMinor: outcome.amountMinor,
        currencyCode: outcome.currencyCode,
        bankRef: outcome.bankRef ?? null,
        ...(outcome.chargeId ? { chargeId: outcome.chargeId } : {}),
        source,
      }).catch(async (error: unknown) => {
        // The record refused the money by a rule of its own (review P4): the
        // settlement has marked the attempt and told the operators, and the
        // attempt is as it was. A person in a browser is sent to the
        // instance's own failure page, not handed the ledger's refusal as
        // JSON. Coming back again tries again. A fault is still a fault.
        if (!isRecordRefusal(error)) throw error;
        logger.warn(
          { provider: provider.key, transactionId: attempt.id, messageKey: error.messageKey },
          "payment return: the gateway confirmed and what it paid for refused the money",
        );
        return { transaction: (await findPaymentTransactionById(attempt.id)) ?? attempt };
      });
      // 🔒 The browser is told "confirmed" for an attempt that IS confirmed
      // and applied, read from the row the settlement left, and for nothing
      // else (review P2). A confirmation for another amount settled nothing;
      // money for a record another payment had already paid bought nothing.
      // An operator is told of both, and the payer is not shown "paid".
      return {
        status: isApplied(settled.transaction) ? "confirmed" : "failed",
        transaction: settled.transaction,
      };
    }
    case "cancelled": {
      const settled = await settle(attempt.id, "CANCELLED", { source });
      return { status: "cancelled", transaction: settled.transaction };
    }
    case "failed": {
      warnNotConfirmed(provider.key, outcome);
      const settled = await settle(attempt.id, "FAILED", { source });
      if (outcome.reason === "amount_mismatch" && settled.transaction.status !== "CONFIRMED") {
        // The money may have moved and settled nothing: an operator is told, as
        // for a notice that names another amount (#338).
        const transaction = await reportTakenMismatch(settled.transaction, {
          amountMinor: outcome.reportedMinor ?? null,
          reversalFailed: outcome.reversalFailed ?? false,
          source,
        });
        return { status: "failed", transaction };
      }
      return { status: "failed", transaction: settled.transaction };
    }
  }
}

function warnNotConfirmed(provider: string, outcome: { reason: string; status?: string }): void {
  logger.warn(
    { provider, reason: outcome.reason, status: outcome.status },
    "payment return: the gateway did not confirm",
  );
}

/** Where the instance sends a returning browser when the kind names no page of its own. */
export const DEFAULT_RETURN_PATH = "/payments/result";

const KIND_STATUS = {
  confirmed: "paid",
  failed: "failed",
  cancelled: "cancelled",
  pending: "pending",
} as const;

/**
 * Where the browser goes after a return, with `payment` and `status` set over
 * any the page carried. In order: the page the client named when it started
 * the attempt (#281), the page the payable kind names for its record, the
 * storefront's own result page. All on the storefront of the organisation the
 * record belongs to (#242).
 *
 * The gateway's return request carries no destination of its own and is never
 * read for one. A client-named page is on an origin the organisation allows
 * (its `storefront_url`, or a line of `storefront_return_origins`), checked
 * when the attempt starts and again here, so an origin delisted in between is
 * not gone to: never an open redirect.
 */
export async function returnDestination(result: GatewayReturn): Promise<string> {
  const { transaction } = result;
  const kind = transaction ? payableKind(transaction.relatedType) : undefined;
  // The storefront of the organisation the paid record belongs to (#242): the
  // instance's address sent a second shop's buyers to the first shop's domain.
  // Asked of the kind, not of `describe`, which answers null for a paid record.
  const organization = organizationById(
    transaction?.relatedId && kind ? await kind.organizationOf(transaction.relatedId) : null,
  );
  const storefront = await getStorefrontUrl(organization);
  // The page the client named when it started (#281), checked again now: an
  // origin taken off the list since is not gone to.
  const asked = transaction?.returnUrl
    ? await allowedReturnUrl(transaction.returnUrl, organization)
    : null;
  const named =
    asked ??
    (transaction?.relatedId && kind?.returnUrl
      ? await kind.returnUrl(transaction.relatedId, KIND_STATUS[result.status])
      : null);

  let destination: URL;
  try {
    // A path is the storefront's; a whole address is taken as the kind gave it.
    destination = new URL(named ?? DEFAULT_RETURN_PATH, storefront);
  } catch {
    destination = new URL(DEFAULT_RETURN_PATH, storefront);
  }
  if (destination.protocol !== "http:" && destination.protocol !== "https:") {
    destination = new URL(DEFAULT_RETURN_PATH, storefront);
  }
  if (transaction) destination.searchParams.set("payment", transaction.id);
  destination.searchParams.set("status", KIND_STATUS[result.status]);
  return destination.toString();
}
