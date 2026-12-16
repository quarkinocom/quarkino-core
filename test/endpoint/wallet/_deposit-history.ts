import { expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../helpers/db.js";
import { asAdminWithCapability } from "../../helpers/actors.js";
import { setFeature } from "../../helpers/features.js";
import { defineModule } from "../../../src/modules/define.js";
import {
  defineReceiptProvider,
  reportTopUpRefund,
  type ReceiptVerdict,
} from "../../../src/modules/wallet/public/index.js";
import {
  FIXTURE_PAYMENT_PROVIDERS,
  OFFLINE_PROVIDER_KEY,
  REDIRECT_PROVIDER_KEY,
  fixtureGateway,
} from "../../fixtures/payments/providers.js";
import { makeCustomer, provisionWallet, type Customer } from "./_fixtures.js";

/**
 * A person's purchase history, built the way the product builds one
 * (M81 T81.10): four deposits, each driven to its state through the door that
 * leads there, in an instance of the kernel, the wallet and payments with no
 * shop.
 *
 * - PAID: a product bought through a redirect gateway, which the browser came
 *   back from.
 * - PENDING: a free amount started through a bank transfer nobody has paid.
 * - FAILED: a product bought through a bank transfer whose receipt an operator
 *   refused, with a reason.
 * - REVERSED: a product bought at a store, credited by its receipt, and taken
 *   back when the store reported the refund.
 *
 * 🔴 The four are then given the instants they were "opened" at, out of the
 * order they were made in. Ids ascend with the order of creation, so a list
 * that sorted by id, or read an index backwards, would agree with a correct
 * `createdAt` sort on an untouched fixture; here the two orders differ, and
 * two deposits share an instant so the tie is broken by the id or not at all.
 */

/** What the probe's store says of a receipt. */
export const storeBook = new Map<string, ReceiptVerdict>();

export const probeGateways = defineModule({
  id: "probe_gateways",
  label: "Probe gateways",
  description: "A module that connects the payment gateways a top-up is paid through.",
  dependsOn: ["payments"],
  contributes: { paymentProviders: [...FIXTURE_PAYMENT_PROVIDERS] },
});

export const probeStore = defineModule({
  id: "probe_store",
  label: "Probe store",
  description: "A module that connects a store whose receipts it can verify.",
  dependsOn: ["wallet"],
  contributes: {
    strategies: [
      defineReceiptProvider({
        key: "probe_store",
        label: "The probe's store",
        verifyReceipt: (request) =>
          Promise.resolve(storeBook.get(request.receipt) ?? { state: "unknown" }),
      }),
    ],
  },
});

export const METHOD = { redirect: "pay_gateway_irt", offline: "pay_transfer" } as const;
export const REJECT_REASON = "The receipt shows another account.";

/** The view a deposit is read as; the staff's also names the owner. */
export interface DepositBody {
  depositId: string;
  walletId: string;
  userId?: string | null;
  status: string;
  amountMinor: number;
  currencyCode: string;
  priceMinor: number;
  priceCurrencyCode: string;
  product: { key: string; title: string | null } | null;
  paidBy: { kind: string; providerKey?: string; key?: string; label?: string | null } | null;
  payment: { trackingCode: string | null; status: string } | null;
  rejectReason: string | null;
  entryId: string | null;
  createdAt: string;
  paidAt: string | null;
}

export interface PageBody {
  items: DepositBody[];
  nextCursor: string | null;
  limit: number;
}

/** Currencies, switches, payment methods and the two products. After `resetDatabase`. */
export async function seedHistoryInstance(): Promise<void> {
  storeBook.clear();
  fixtureGateway.reset();
  await prisma.currency.createMany({
    data: [
      { code: "TKN", name: "Token", symbol: "T", minorUnit: 0, isDefault: true },
      { code: "IRT", name: "Toman", symbol: "t", minorUnit: 0 },
    ],
  });
  await setFeature("wallet", true);
  await setFeature("payments", true);
  await prisma.setting.create({
    data: {
      key: "wallet_deposit_mode",
      group: "wallet",
      label: "wallet_deposit_mode",
      type: "TEXT",
      value: "both",
    },
  });
  await prisma.paymentMethod.createMany({
    data: [
      {
        key: METHOD.redirect,
        title: "Card (gateway)",
        providerKey: REDIRECT_PROVIDER_KEY,
        currencyCodes: ["IRT"],
      },
      {
        key: METHOD.offline,
        title: "Bank transfer",
        displayTitle: "Card to card",
        providerKey: OFFLINE_PROVIDER_KEY,
        isOffline: true,
      },
    ],
  });
  await prisma.walletTopUpProduct.createMany({
    data: [
      {
        key: "tokens_10k",
        title: "10,000 tokens",
        creditMinor: 10_000,
        currencyCode: "TKN",
        priceMinor: 50_000,
        priceCurrencyCode: "IRT",
        soldByPayment: true,
        enabled: true,
      },
      {
        key: "coins_100",
        title: "100 coins",
        creditMinor: 100,
        currencyCode: "TKN",
        priceMinor: 990,
        priceCurrencyCode: "IRT",
        providerKey: "probe_store",
        providerProductId: "sku.coins.100",
        enabled: true,
      },
    ],
  });
}

interface Started {
  deposit: { depositId: string; payload?: string };
  payment?: { transactionId: string; trackingCode: string };
}

async function start(
  app: FastifyInstance,
  customer: Customer,
  walletId: string,
  payload: Record<string, unknown>,
): Promise<Started> {
  const res = await app.inject({
    method: "POST",
    url: `/me/wallets/${walletId}/deposits`,
    headers: { cookie: customer.cookie },
    payload,
  });
  expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
  return res.json() as Started;
}

export interface History {
  customer: Customer;
  walletId: string;
  /** Deposit ids by the state each was driven to. */
  paid: string;
  pending: string;
  rejected: string;
  reversed: string;
  /** The ids newest first, by the instants the fixture gave them. */
  newestFirst: string[];
  tracking: { paid: string; pending: string; rejected: string };
}

/** The first instant of the fixture's clock; each deposit is a number of minutes after it. */
export const HISTORY_EPOCH = Date.parse("2026-03-01T10:00:00.000Z");
export const openedAt = (minutes: number) => new Date(HISTORY_EPOCH + minutes * 60_000);

/**
 * One person with the four deposits. `tag` keeps two people's receipts and
 * purchase ids apart, which the store's unique purchase id requires.
 */
export async function makeHistory(
  app: FastifyInstance,
  email: string,
  tag = "a",
): Promise<History> {
  const customer = await makeCustomer(app, email);
  const walletId = (await provisionWallet(app, customer)).id;

  // PAID: by the gateway, and the browser came back.
  const paid = await start(app, customer, walletId, {
    productKey: "tokens_10k",
    methodKey: METHOD.redirect,
  });
  const paidRef = (
    await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: paid.payment!.transactionId },
    })
  ).providerRef as string;
  fixtureGateway.pay(paidRef);
  const back = await app.inject({
    method: "GET",
    url: `/payments/return/${REDIRECT_PROVIDER_KEY}?ref=${paidRef}`,
  });
  expect(back.statusCode, back.body.slice(0, 200)).toBe(303);
  expect(new URL(String(back.headers.location)).searchParams.get("status")).toBe("paid");

  // PENDING: a free amount by a transfer nobody has made.
  const pending = await start(app, customer, walletId, {
    amountMinor: 7_000,
    methodKey: METHOD.offline,
  });

  // FAILED: a transfer an operator refused, saying why.
  const rejected = await start(app, customer, walletId, {
    productKey: "tokens_10k",
    methodKey: METHOD.offline,
  });
  const reviewer = await asAdminWithCapability(app, ["payments:review"]);
  const refusal = await app.inject({
    method: "POST",
    url: `/admin/payments/transactions/${rejected.payment!.transactionId}/reject`,
    headers: { cookie: reviewer.cookie },
    payload: { reason: REJECT_REASON },
  });
  expect(refusal.statusCode, refusal.body.slice(0, 300)).toBe(200);

  // REVERSED: bought at the store, credited, and refunded there afterwards.
  const reversed = await start(app, customer, walletId, { productKey: "coins_100" });
  const receipt = `receipt-${tag}`;
  storeBook.set(receipt, {
    state: "purchased",
    purchaseId: `order-${tag}`,
    productId: "sku.coins.100",
    payload: reversed.deposit.payload ?? null,
  });
  const confirmed = await app.inject({
    method: "POST",
    url: `/me/wallets/${walletId}/deposits/${reversed.deposit.depositId}/confirm`,
    headers: { cookie: customer.cookie },
    payload: { receipt },
  });
  expect(confirmed.statusCode, confirmed.body.slice(0, 300)).toBe(200);
  expect(await reportTopUpRefund({ providerKey: "probe_store", purchaseId: `order-${tag}` })).toBe(
    "reversed",
  );

  const ids = {
    paid: paid.deposit.depositId,
    pending: pending.deposit.depositId,
    rejected: rejected.deposit.depositId,
    reversed: reversed.deposit.depositId,
  };
  // The states, read from the rows, before anything is asserted about a read.
  const states = await prisma.walletDeposit.findMany({ where: { walletId } });
  expect(Object.fromEntries(states.map((row) => [row.id, row.status]))).toEqual({
    [ids.paid]: "PAID",
    [ids.pending]: "PENDING",
    [ids.rejected]: "FAILED",
    [ids.reversed]: "REVERSED",
  });

  // 🔴 Opened out of the order they were made in, and two at one instant.
  const instants: Record<keyof typeof ids, number> = {
    paid: 30,
    pending: 10,
    rejected: 30,
    reversed: 20,
  };
  for (const [name, minutes] of Object.entries(instants)) {
    await prisma.walletDeposit.update({
      where: { id: ids[name as keyof typeof ids] },
      data: { createdAt: openedAt(minutes) },
    });
  }
  // `paid` and `rejected` share an instant: the larger id is the newer.
  const tied = [ids.paid, ids.rejected].sort().reverse();
  return {
    customer,
    walletId,
    ...ids,
    newestFirst: [...tied, ids.reversed, ids.pending],
    tracking: {
      paid: paid.payment!.trackingCode,
      pending: pending.payment!.trackingCode,
      rejected: rejected.payment!.trackingCode,
    },
  };
}
