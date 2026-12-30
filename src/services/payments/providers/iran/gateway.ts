import type { PaymentTransaction } from "../../../../generated/prisma/client.js";
import { logger } from "../../../../lib/logger.js";
import { AppError, BadRequestError } from "../../../../utils/app-error.js";
import { apiBaseUrl } from "../../../notifications/api-base-url.js";
import type {
  PaymentProvider,
  PaymentProviderField,
  PaymentRedirectForm,
  PaymentReturnOutcome,
  PaymentStartInput,
  PaymentStartResult,
  RefundReference,
} from "../types.js";
import {
  chargeHeldElsewhere,
  findAttemptById,
  findGatewayAttempt,
  keepReturnFields,
} from "./attempt.js";
import {
  CALLBACK_URL_FIELD,
  SANDBOX_FIELD,
  resolveGatewayMethod,
  startedMethod,
  type GatewayMethod,
} from "./config.js";
import { fromGatewayUnit, isIranianCurrency, toGatewayUnit, type GatewayUnit } from "./money.js";

/**
 * What every Iranian redirect gateway does the same way (#157), so each
 * gateway's file holds only its protocol: how to ask for a token, where the
 * payer goes, which parameter names the attempt on the way back, how to
 * verify, and what its codes mean.
 *
 * ## What the kit does, once, for all of them
 *
 * - **Currency and unit.** Only `IRR` and `IRT`, converted to the gateway's
 *   unit in `money.ts`, and an amount that does not convert exactly or falls
 *   outside the gateway's range is refused BEFORE the gateway is called.
 * - **Configuration** from the payment method (`config.ts`): credentials from
 *   the secret box, the callback address defaulting to the instance's own
 *   `/payments/return/{key}`.
 * - **The return.** 🔒 Nothing in the query is believed. The parameter that
 *   names the attempt is used to find OUR attempt (of THIS provider), and the
 *   gateway is then asked about it with our amount. An attempt that is already
 *   confirmed is answered from our own row without asking again, so a replayed
 *   return settles nothing twice even on a gateway that has no "already
 *   verified" code.
 * - **The amount.** Where the gateway reports what it took, it is converted
 *   back and compared with the attempt. A difference after the money moved is
 *   reversed where the gateway can reverse, and never confirmed.
 * - **Refunds.** None of these gateways documents a refund a shop can call
 *   without a separate contract, so `refund` refuses with a typed error, as
 *   ZarinPal's does (`zarinpal.provider.ts` says why a refusal and not
 *   `{ kind: "none" }`).
 *
 * ## What a transport failure is
 *
 * A thrown error, from `transport.ts`. Never `failed` or `cancelled`: a verify
 * that timed out may be the one that moved the money, so the attempt stays
 * PENDING and the next return or the re-check asks again. A return answers
 * `pending` for it, so the payer's browser has a page to go to (#338).
 *
 * ## What the browser alone says
 *
 * 🔒 Never closes an attempt (#338). Whoever holds the reference can type a
 * return that says "not paid" (`unpaid`), so it is asked of the gateway where
 * the gateway can be asked by our reference (`lookup`), and otherwise changes
 * nothing: the payer's page says what their return said, they may pay again at
 * once, and the re-check closes the attempt when its window ends.
 */

/** What a gateway's `request` step is told. */
export interface StartContext {
  method: GatewayMethod;
  /** In the gateway's own unit. */
  amount: number;
  /** Our attempt's id: unique, and what a gateway that takes a string order id is given. */
  reference: string;
  description: string;
  metadata: Readonly<Record<string, string>>;
}

/** Where the payer goes: a link, or a form their browser must POST. */
export type StartAnswer =
  { providerRef: string; redirectUrl: string } | { providerRef: string; postForm: true };

export type RedirectForm = PaymentRedirectForm;

/** What a gateway's `verify` step is told. */
export interface VerifyContext {
  method: GatewayMethod;
  /** What the browser carried back. Untrusted: an identifier to ask about, never an answer. */
  query: Readonly<Record<string, string>>;
  attempt: PaymentTransaction;
  /** The attempt's reference, as `referenceOf` read it and the ledger holds it. */
  providerRef: string;
  /** The attempt's amount in the gateway's own unit. */
  amount: number;
}

/**
 * What a gateway's `lookup` step is told (#174): the attempt, and nothing a
 * browser sent. For a payer who never came back, or a gateway that can find a
 * payment by our reference alone.
 */
export type LookupContext = Omit<VerifyContext, "query">;

/** What the gateway said, in its own unit. The kit turns it into the port's outcome. */
export type VerifyAnswer =
  | {
      kind: "paid";
      /** What the gateway reports it took, in its unit; `null` where verify was given the amount and compared it. */
      amount: number | null;
      status: string;
      bankRef?: string;
      chargeId?: string;
    }
  | { kind: "cancelled"; status?: string }
  /**
   * It ends the attempt, so it is only for an answer that says the payment was
   * not made or was given back, or that it was made for another amount.
   */
  | { kind: "failed"; reason: "declined" | "amount_mismatch"; status?: string }
  /** Any other answer: see {@link undecided}. */
  | { kind: "undecided"; configuration: boolean; status?: string }
  /** The gateway does not know this payment: a forged or truncated return. */
  | { kind: "unknown" };

/**
 * An answer to verify that says nothing of the money: a rate limit, a fault of
 * the gateway's, a code nobody documents, or our own setup refused (a wrong
 * merchant, an address not registered). The payer may have paid, so the attempt
 * stays open, for a second return and for the re-check, and they are told it is
 * being checked. Unlike no answer at all, it speaks of this attempt alone: the
 * re-check goes on to the gateway's others.
 */
export function undecided(code: string | number | null, configuration = false): VerifyAnswer {
  return {
    kind: "undecided",
    configuration,
    ...(code === null || code === "" ? {} : { status: String(code) }),
  };
}

export interface IranGatewaySpec {
  key: string;
  label: string;
  /** The unit the gateway counts in. */
  unit: GatewayUnit;
  /** The smallest and largest amount the gateway takes, in its own unit. */
  minAmount?: number;
  maxAmount?: number;
  /** The gateway's own credentials; the kit adds the callback and, where there is one, the sandbox. */
  credentialFields: readonly PaymentProviderField[];
  /** What the shop registers with the gateway first; see the port. */
  registrations?: PaymentProvider["registrations"];
  /** Whether the gateway has a test host the `sandbox` setting selects. */
  hasSandbox: boolean;
  /** Settings of the gateway's own, after the callback and the sandbox (Pasargad's service address). */
  settingFields?: readonly PaymentProviderField[];
  request(context: StartContext): Promise<StartAnswer>;
  /** The form a `postForm` start sends the payer's browser to, rebuilt from the reference. */
  redirectForm?(providerRef: string, method: GatewayMethod): RedirectForm;
  /** The attempt's reference, as the return names it, or `null` where it names none. */
  referenceOf(query: Readonly<Record<string, string>>): string | null;
  /**
   * Our attempt's id, where the return names no reference of the gateway's
   * and the start put the id in the return address instead (Asan Pardakht,
   * whose return is undocumented). Only consulted when `referenceOf` names
   * nothing, and only an attempt of this provider is taken.
   */
  attemptOf?(query: Readonly<Record<string, string>>): string | null;
  /**
   * What a return that carries no payment says of itself, or `null` where it
   * carries one to verify. The browser's word: see the note above.
   */
  unpaid?(query: Readonly<Record<string, string>>): "cancelled" | "failed" | null;
  /** Asked only of a return `unpaid` answers `null` for. */
  verify(context: VerifyContext): Promise<VerifyAnswer>;
  /**
   * The fields of a return that `verify` reads (#174), kept on the attempt
   * while it waits so the re-check can ask the bank exactly as a second return
   * would: Mellat's `SaleReferenceId`, Saman's `RefNum`. Only what `verify`
   * needs, never a card number. Absent: nothing is kept.
   */
  keepFromReturn?(query: Readonly<Record<string, string>>): Record<string, string>;
  /**
   * Ask the gateway about the attempt with nothing from a return (#174), where
   * it can find a payment by our reference alone. Used by the re-check when no
   * return was kept. Absent: such an attempt is not asked about.
   */
  lookup?(context: LookupContext): Promise<VerifyAnswer>;
  /** A re-check window of the gateway's own, longer than the instance's (`PaymentProvider.recheckWindowMs`). */
  recheckWindowMs?: number;
  /** How often it is asked past the instance's window, within its own. */
  recheckEveryMs?: number;
  /**
   * Give the money back for a verified payment the kit will not confirm (an
   * amount that is not the attempt's). Bank gateways have one; most
   * intermediaries do not.
   */
  reverse?(context: VerifyContext): Promise<void>;
}

/** A gateway whose browser must POST rather than follow a link: the instance's own page sends it. */
export function redirectPageUrl(providerKey: string, providerRef: string): string {
  return `${apiBaseUrl()}/payments/redirect/${providerKey}?ref=${encodeURIComponent(providerRef)}`;
}

/**
 * The gateway refused, classified by us and never quoting it (M45): the code
 * is logged, the gateway's words are not, and the payer is told whether to try
 * again (a configuration fault is the instance's, not theirs).
 */
export function gatewayRefused(
  gateway: string,
  stage: string,
  code: string | number | null,
  configuration: boolean,
): BadRequestError {
  if (configuration) {
    logger.error({ gateway, stage, code }, "payment gateway: refused for a configuration reason");
    return new BadRequestError({ messageKey: "payment_gateway.gateway_unavailable" });
  }
  logger.warn({ gateway, stage, code }, "payment gateway: refused");
  return new BadRequestError({ messageKey: "payment_gateway.gateway_refused" });
}

/**
 * A gateway's numeric code or amount, whether it came as a number or as a
 * string of one (several gateways send `"1"` where their documents show `1`);
 * `null` for anything else. A paid payment read as "code is not 1" would be
 * failed, and on a gateway with no reverse the payer's money would be held.
 */
export function codeOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return Number(value);
  return null;
}

/**
 * A field the return carried, trimmed, under the first of its spellings
 * present. An exact spelling wins; failing that, any casing of one counts.
 * Banks post `Token`, `token` and `TOKEN` for one field across their
 * versions, and a field missed for its casing would record a paid return as
 * not paid, with no gateway asked.
 */
export function queryValue(query: Readonly<Record<string, string>>, ...names: string[]): string {
  const present = (value: unknown): value is string =>
    typeof value === "string" && value.trim() !== "";
  for (const name of names) {
    const value = query[name];
    if (present(value)) return value.trim();
  }
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  for (const [key, value] of Object.entries(query)) {
    if (wanted.has(key.toLowerCase()) && present(value)) return value.trim();
  }
  return "";
}

/**
 * The fields of `query` under any casing of `names`, under the names the
 * return used: what a gateway keeps for its re-check (#174).
 */
export function pickReturnFields(
  query: Readonly<Record<string, string>>,
  ...names: string[]
): Record<string, string> {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (wanted.has(key.toLowerCase()) && typeof value === "string" && value.trim() !== "") {
      kept[key] = value.trim().slice(0, 512);
    }
  }
  return kept;
}

/** The kept fields of an attempt's return, or `null` where none were kept. */
function keptReturn(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const kept: Record<string, string> = {};
  for (const [key, field] of Object.entries(value)) {
    if (typeof field === "string") kept[key] = field;
  }
  return Object.keys(kept).length > 0 ? kept : null;
}

export function defineIranGateway(spec: IranGatewaySpec): PaymentProvider {
  const declared = {
    key: spec.key,
    credentialFields: spec.credentialFields,
    settingFields: [
      CALLBACK_URL_FIELD,
      ...(spec.hasSandbox ? [SANDBOX_FIELD] : []),
      ...(spec.settingFields ?? []),
    ],
  };

  async function startPayment(input: PaymentStartInput): Promise<PaymentStartResult> {
    if (!isIranianCurrency(input.currencyCode)) {
      throw new BadRequestError({
        messageKey: "payment_gateway.currency_not_supported",
        params: { currency: input.currencyCode },
      });
    }
    const amount = toGatewayUnit(input.amountMinor, input.currencyCode, spec.unit);
    if (
      amount === null ||
      amount <= 0 ||
      (spec.minAmount !== undefined && amount < spec.minAmount) ||
      (spec.maxAmount !== undefined && amount > spec.maxAmount)
    ) {
      throw new BadRequestError({ messageKey: "payment_gateway.amount_out_of_range" });
    }
    const attempt = await findAttemptById(input.reference);
    const method = await resolveGatewayMethod(declared, attempt?.methodKey);
    const answer = await spec.request({
      method,
      amount,
      reference: input.reference,
      description: (input.description ?? input.reference).slice(0, 255),
      metadata: input.metadata ?? {},
    });
    return {
      kind: "redirect",
      redirectUrl:
        "redirectUrl" in answer
          ? answer.redirectUrl
          : redirectPageUrl(spec.key, answer.providerRef),
      providerRef: answer.providerRef,
      status: "pending",
      methodKey: method.key,
    };
  }

  /** The reference the return names and our attempt under it, if any. */
  async function attemptOfReturn(
    query: Readonly<Record<string, string>>,
  ): Promise<{ providerRef: string; attempt: PaymentTransaction | null } | null> {
    const named = spec.referenceOf(query);
    if (named) return { providerRef: named, attempt: await findGatewayAttempt(spec.key, named) };
    const id = spec.attemptOf?.(query);
    if (!id) return null;
    const row = await findAttemptById(id);
    // 🔒 Another provider's attempt, or one never given a reference, is nobody's here.
    if (!row || row.providerKey !== spec.key || !row.providerRef) return null;
    return { providerRef: row.providerRef, attempt: row };
  }

  async function completeReturn(input: {
    query: Readonly<Record<string, string>>;
  }): Promise<PaymentReturnOutcome> {
    const found = await attemptOfReturn(input.query);
    if (!found) return { kind: "unattributable", reason: "the return named no payment" };
    const { providerRef, attempt } = found;
    // Not "failed": whose payment this is, nobody knows, so nothing may be
    // recorded against anybody, and no gateway is called about it.
    if (!attempt) return { kind: "unattributable", reason: "no attempt matches that reference" };

    if (attempt.status === "CONFIRMED") {
      // A replay: the gateway already said yes, and the settlement already
      // wrote it. Asking again would meet a bank's "already settled" code at
      // best and a refusal at worst, and changes nothing either way.
      return {
        kind: "confirmed",
        providerRef,
        status: "already_confirmed",
        amountMinor: attempt.amountMinor,
        currencyCode: attempt.currencyCode,
        ...(attempt.bankRef ? { bankRef: attempt.bankRef } : {}),
        ...(attempt.providerChargeId ? { chargeId: attempt.providerChargeId } : {}),
      };
    }

    const amount = toGatewayUnit(attempt.amountMinor, attempt.currencyCode, spec.unit);
    if (amount === null) {
      // The start refused this; an attempt that holds it was not started here.
      return { kind: "failed", providerRef, reason: "amount_mismatch" };
    }
    const says = spec.unpaid?.(input.query) ?? null;
    if (says && !spec.lookup) return { kind: "pending", providerRef, says };
    let method: GatewayMethod;
    try {
      method = await startedMethod(declared, attempt.methodKey);
    } catch (error) {
      return unanswered(error, attempt, providerRef, says);
    }
    if (says) {
      try {
        const context = { method, attempt, providerRef, amount };
        const asked = await outcomeOf(await spec.lookup!(context), { ...context, query: {} });
        // Not paid, by the gateway's word now: closed as what the payer did.
        if (asked.kind === "failed" && asked.reason === "declined") {
          return {
            kind: says,
            providerRef,
            reason: "declined",
            status: asked.status ?? "not_paid",
          };
        }
        // Not said: their own page still tells them what their browser carried.
        return asked.kind === "pending" ? { ...asked, says } : asked;
      } catch (error) {
        return unanswered(error, attempt, providerRef, says);
      }
    }
    if (attempt.status === "PENDING" && spec.keepFromReturn) {
      // Before the bank is asked: a verify that times out is what the re-check
      // then asks about, and it needs what only this return named (#174).
      const kept = spec.keepFromReturn(input.query);
      if (Object.keys(kept).length > 0) await keepReturnFields(attempt.id, kept);
    }
    const context: VerifyContext = { method, query: input.query, attempt, providerRef, amount };
    try {
      return await outcomeOf(await spec.verify(context), context);
    } catch (error) {
      return unanswered(error, attempt, providerRef, null);
    }
  }

  /**
   * A return the gateway could not be asked about: `pending`, with the attempt
   * as it was (#338). Only what the application raised on purpose, a gateway
   * that did not answer or a method no longer there to ask with; a fault goes on.
   */
  function unanswered(
    error: unknown,
    attempt: PaymentTransaction,
    providerRef: string,
    says: "cancelled" | "failed" | null,
  ): PaymentReturnOutcome {
    if (!(error instanceof AppError)) throw error;
    logger.warn(
      { gateway: spec.key, transactionId: attempt.id, key: error.messageKey },
      "payment gateway: a return left for the re-check",
    );
    return { kind: "pending", providerRef, ...(says ? { says } : {}) };
  }

  /**
   * Ask again about an attempt nobody is waiting on (#174): as a second return
   * would, from the fields the first one kept, or by our reference alone where
   * the gateway can and no return was kept. `null`: nothing to ask with.
   */
  async function recheck(attempt: PaymentTransaction): Promise<PaymentReturnOutcome | null> {
    const providerRef = attempt.providerRef;
    if (attempt.providerKey !== spec.key || !providerRef || attempt.status !== "PENDING") {
      return null;
    }
    const fields = keptReturn(attempt.returnFields);
    // A return that carried no payment is nothing to ask with.
    const kept = fields && !spec.unpaid?.(fields) ? fields : null;
    if (!kept && !spec.lookup) return null;
    const amount = toGatewayUnit(attempt.amountMinor, attempt.currencyCode, spec.unit);
    if (amount === null) return null;
    const method = await startedMethod(declared, attempt.methodKey);
    const context: VerifyContext = { method, query: kept ?? {}, attempt, providerRef, amount };
    const answer = kept
      ? await spec.verify(context)
      : await spec.lookup!({ method, attempt, providerRef, amount });
    return outcomeOf(answer, context);
  }

  /** The gateway's answer as the port's outcome: the amount compared, a mismatch given back. */
  async function outcomeOf(
    answer: VerifyAnswer,
    context: VerifyContext,
  ): Promise<PaymentReturnOutcome> {
    const { attempt, providerRef, amount } = context;
    switch (answer.kind) {
      case "unknown":
        return { kind: "unattributable", reason: "the gateway does not know that payment" };
      case "cancelled":
        return {
          kind: "cancelled",
          providerRef,
          ...(answer.status ? { status: answer.status } : {}),
        };
      case "undecided":
        logger[answer.configuration ? "error" : "warn"](
          {
            gateway: spec.key,
            transactionId: attempt.id,
            code: answer.status,
            configuration: answer.configuration,
          },
          "payment gateway: verify did not say whether it was paid; left for the re-check",
        );
        return { kind: "pending", providerRef };
      case "failed":
        if (answer.reason !== "declined") {
          logger.error(
            { gateway: spec.key, reason: answer.reason, code: answer.status },
            "payment gateway: verify refused",
          );
        }
        return {
          kind: "failed",
          providerRef,
          reason: answer.reason,
          ...(answer.status ? { status: answer.status } : {}),
        };
      case "paid": {
        const paid =
          answer.amount === null
            ? attempt.amountMinor
            : fromGatewayUnit(answer.amount, spec.unit, attempt.currencyCode);
        if (paid !== attempt.amountMinor) {
          // 🔒 The gateway took something other than what we asked for. Never
          // confirmed; given back where the gateway can, and an operator told by
          // whoever settles this answer (`settleGatewayOutcome`).
          logger.error(
            {
              gateway: spec.key,
              transactionId: attempt.id,
              reported: answer.amount,
              expected: amount,
            },
            "payment gateway: verified an amount that is not the attempt's",
          );
          // 🔒 Never a charge another attempt was confirmed by: that is
          // somebody's paid order, named here by a return that is not theirs.
          const theirs =
            answer.chargeId !== undefined &&
            (await chargeHeldElsewhere(spec.key, answer.chargeId, attempt.id));
          let reversalFailed: true | undefined;
          if (spec.reverse && !theirs) {
            await spec.reverse(context).catch(() => {
              reversalFailed = true;
              logger.error(
                { gateway: spec.key, transactionId: attempt.id },
                "payment gateway: the reversal of a mismatched payment failed; reverse it by hand",
              );
            });
          }
          return {
            kind: "failed",
            providerRef,
            reason: "amount_mismatch",
            status: answer.status,
            ...(paid !== null ? { reportedMinor: paid } : {}),
            ...(reversalFailed ? { reversalFailed } : {}),
          };
        }
        return {
          kind: "confirmed",
          providerRef,
          status: answer.status,
          amountMinor: attempt.amountMinor,
          currencyCode: attempt.currencyCode,
          ...(answer.bankRef ? { bankRef: answer.bankRef } : {}),
          ...(answer.chargeId ? { chargeId: answer.chargeId } : {}),
        };
      }
    }
  }

  const provider: PaymentProvider = {
    key: spec.key,
    label: spec.label,
    labelKey: `payment.provider.${spec.key}`,
    credentialFields: declared.credentialFields,
    ...(spec.registrations ? { registrations: spec.registrations } : {}),
    settingFields: declared.settingFields,
    supportsMandates: false,
    supportsReturn: true,
    supportsRefund: false,
    supportsCurrency: isIranianCurrency,
    startPayment,
    completeReturn,
    ...(spec.keepFromReturn || spec.lookup ? { recheck } : {}),
    ...(spec.recheckWindowMs !== undefined ? { recheckWindowMs: spec.recheckWindowMs } : {}),
    ...(spec.recheckEveryMs !== undefined ? { recheckEveryMs: spec.recheckEveryMs } : {}),
    refund(): Promise<RefundReference> {
      return Promise.reject(
        new BadRequestError({
          messageKey: "payment_gateway.refund_not_supported",
          params: { provider: spec.label },
        }),
      );
    },
    ...(spec.redirectForm
      ? {
          /** The form for the instance's redirect page, or `null` for a reference it did not start. */
          async redirectForm(providerRef: string): Promise<RedirectForm | null> {
            const attempt = await findGatewayAttempt(spec.key, providerRef);
            if (!attempt || attempt.status !== "PENDING") return null;
            const method = await startedMethod(declared, attempt.methodKey);
            return spec.redirectForm!(providerRef, method);
          },
        }
      : {}),
  };
  return provider;
}
