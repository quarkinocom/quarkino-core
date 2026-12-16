import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeSelection } from "../../src/modules/locales-unit.js";
import { selectModules } from "../../src/modules/selection.js";
import {
  WALLET_CHARGE_GUARD,
  WALLET_CONVERSION_FEE,
  WALLET_DEPOSIT_PAYMENTS,
  WALLET_PROVISION_PLAN,
  WALLET_TOP_UP_PAYMENT,
  type DepositPayments,
  type TopUpPayment,
} from "../../src/modules/wallet/public/points.js";
import { extensionPointCatalogue } from "../../src/modules/extension-points.js";
import { conversionFeeFromSaleRules } from "../../src/services/commerce/wallet-conversion-fee.decorator.js";
import { bustSaleRules } from "../../src/services/commerce/sale-rules/resolve.js";
import { assertDecoratorCallsInner } from "../../src/services/decoration/contract.js";
import { decorated } from "../../src/services/decoration/registry.js";
import { depositPayments } from "../../src/services/payments/wallet-deposit-payments.decorator.js";
import { bustFeatureStatesCache } from "../../src/lib/cache/feature-flags-cache.js";

/**
 * What converting between a customer's wallets costs (M80 T80.2): the wallet
 * module declares the question and answers "nothing"; commerce answers with its
 * sale rule. While the wallet was a part of commerce the transfer read the rule
 * directly, which is the import a wallet without a shop cannot have. Held here
 * with commerce composed and without it.
 */

const compose = (...modules: [string, ...string[]]) =>
  composeSelection(selectModules(modules), undefined);

/** Who wraps the point in a composition, as `owner:key`. */
const wrappers = (composition: ReturnType<typeof compose>) =>
  composition
    .slot<{ key: string; target: string }>("decorators")
    .owned.filter(({ entry }) => entry.target === WALLET_CONVERSION_FEE.id)
    .map(({ owner, entry }) => `${owner}:${entry.key}`);

const free = (): Promise<number> => Promise.resolve(0);

async function setRule(percent: number | null) {
  const config =
    percent === null
      ? {}
      : { sale: { enabled: true, values: { wallet_conversion_fee_percent: percent } } };
  await prisma.contentType.upsert({
    where: { key: "product" },
    update: { config },
    create: { key: "product", name: "Product", kind: "COLLECTION", config },
  });
  await bustSaleRules("product");
}

describe("wallet.transfer.conversionFee (T80.2)", () => {
  beforeEach(async () => {
    await resetDatabase();
    // The rule's panel is gated on the `wallet` feature: with it off the rule
    // reads as its default whatever is stored, and a comparison would pass by
    // finding 0 on both sides.
    await prisma.featureFlag.upsert({
      where: { key: "wallet" },
      update: { enabled: true },
      create: { key: "wallet", enabled: true },
    });
    await bustFeatureStatesCache();
    await bustSaleRules("product");
  });

  it("is wrapped by commerce, and by nobody in an instance without it", () => {
    expect(wrappers(compose("wallet"))).toEqual([]);
    expect(wrappers(compose("content", "wallet"))).toEqual([]);
    expect(wrappers(compose("content", "commerce"))).toEqual([
      "commerce:commerce.wallet-conversion-fee",
    ]);
  });

  it("answers the wallet's own 0 where no module has a rule for it", async () => {
    await setRule(7);
    await runInComposition(compose("wallet"), async () => {
      // The rule is in the database and nothing here reads it: the call IS the wallet's.
      expect(decorated(WALLET_CONVERSION_FEE, free)).toBe(free);
      expect(await decorated(WALLET_CONVERSION_FEE, free)()).toBe(0);
    });
  });

  it("answers commerce's sale rule where commerce is composed, and the wallet's when none is set", async () => {
    await runInComposition(compose("content", "commerce"), async () => {
      await setRule(null);
      expect(await decorated(WALLET_CONVERSION_FEE, free)()).toBe(0);
      await setRule(2.5);
      expect(await decorated(WALLET_CONVERSION_FEE, free)()).toBe(2.5);
    });
  });

  it("commerce's decorator calls the wallet's part it wraps", async () => {
    await runInComposition(compose("content", "commerce"), () =>
      assertDecoratorCallsInner(conversionFeeFromSaleRules, { args: [], returns: 0 }),
    );
  });
});

/**
 * The two questions a project answers for the wallet (M80 T80.3). What a
 * module does with them is held where one does it
 * (`test/integration/wallet-api.test.ts`); here, that they are the wallet's,
 * that they are open, and that nobody first-party has an answer of its own.
 */
describe("wallet.charge.guard and wallet.provision.plan (T80.3)", () => {
  const POINTS = [WALLET_CHARGE_GUARD, WALLET_PROVISION_PLAN];

  it("are declared by the wallet, experimental, since 2.0.0", () => {
    const catalogue = extensionPointCatalogue(compose("wallet"));
    for (const point of POINTS) {
      expect(catalogue.find((row) => row.id === point.id)).toMatchObject({
        kind: "decoratable",
        owner: "wallet",
        stability: "experimental",
        since: "2.0.0",
        contractTest: "test/contract/wallet-points.test.ts",
      });
    }
  });

  it("are wrapped by no first-party module: the wallet's answer is the answer", () => {
    const composition = compose("content", "wallet", "commerce", "engagement");
    const wrapping = composition
      .slot<{ target: string }>("decorators")
      .entries.filter((entry) => POINTS.some((point) => point.id === entry.target));
    expect(wrapping).toEqual([]);
    runInComposition(composition, () => {
      const allow = (): Promise<void> => Promise.resolve();
      const none = () => Promise.resolve([]);
      expect(decorated(WALLET_CHARGE_GUARD, allow)).toBe(allow);
      expect(decorated(WALLET_PROVISION_PLAN, none)).toBe(none);
    });
  });
});

/**
 * How a top-up of a free amount is paid for (M80 T80.5). The wallet serves the
 * route and has no payment path; the payments module has one, and answers here
 * (commerce did, while payments were a part of it). What the
 * route does with either answer is held where it is called
 * (`test/endpoint/wallet/deposits.test.ts`, `test/integration/wallet-module.test.ts`).
 */
describe("wallet.topUp.payment (T80.5)", () => {
  const nobody: TopUpPayment = () => Promise.resolve(null);
  const wrapping = (composition: ReturnType<typeof compose>) =>
    composition
      .slot<{ key: string; target: string }>("decorators")
      .owned.filter(({ entry }) => entry.target === WALLET_TOP_UP_PAYMENT.id)
      .map(({ owner, entry }) => `${owner}:${entry.key}`);

  it("is declared by the wallet, experimental, since 2.0.0", () => {
    expect(
      extensionPointCatalogue(compose("wallet")).find((row) => row.id === WALLET_TOP_UP_PAYMENT.id),
    ).toMatchObject({
      kind: "decoratable",
      owner: "wallet",
      stability: "experimental",
      since: "2.0.0",
      contractTest: "test/contract/wallet-points.test.ts",
    });
  });

  it("is answered by payments, and by nobody in an instance without them", async () => {
    expect(wrapping(compose("wallet"))).toEqual([]);
    expect(wrapping(compose("content", "wallet"))).toEqual([]);
    // M81 T81.7: the payments module answers, with a shop or without one. The
    // key is the one the decorator had while it was commerce's.
    expect(wrapping(compose("wallet", "payments"))).toEqual([
      "payments:payments.wallet-top-up-payment",
    ]);
    expect(wrapping(compose("content", "commerce"))).toEqual([
      "payments:payments.wallet-top-up-payment",
    ]);
    await runInComposition(compose("wallet"), async () => {
      expect(decorated(WALLET_TOP_UP_PAYMENT, nobody)).toBe(nobody);
      expect(
        await decorated(
          WALLET_TOP_UP_PAYMENT,
          nobody,
        )({
          userId: "u",
          walletId: "w",
          amountMinor: 1,
          // M81 T81.9: the wallet opens the deposit, and says what is paid for it.
          depositId: "d",
          methodKey: null,
          priceMinor: 1,
          priceCurrencyCode: "EUR",
        }),
      ).toBeNull();
    });
    // With payments composed the answer is not the wallet's any more.
    runInComposition(compose("wallet", "payments"), () => {
      expect(decorated(WALLET_TOP_UP_PAYMENT, nobody)).not.toBe(nobody);
    });
  });
});

/**
 * How a deposit was paid for, as a purchase history shows it (M81 T81.10). The
 * wallet reads its own deposits and knows nothing of a payment; the payments
 * module answers from its ledger. What the two reads do with either answer is
 * held where they are served (`test/endpoint/wallet/deposit-history.test.ts`).
 */
describe("wallet.deposit.payments (T81.10)", () => {
  const none: DepositPayments = () => Promise.resolve(new Map());
  const wrapping = (composition: ReturnType<typeof compose>) =>
    composition
      .slot<{ key: string; target: string }>("decorators")
      .owned.filter(({ entry }) => entry.target === WALLET_DEPOSIT_PAYMENTS.id)
      .map(({ owner, entry }) => `${owner}:${entry.key}`);

  beforeEach(async () => {
    await resetDatabase();
  });

  it("is declared by the wallet, experimental, since 2.0.0", () => {
    expect(
      extensionPointCatalogue(compose("wallet")).find(
        (row) => row.id === WALLET_DEPOSIT_PAYMENTS.id,
      ),
    ).toMatchObject({
      kind: "decoratable",
      owner: "wallet",
      stability: "experimental",
      since: "2.0.0",
      contractTest: "test/contract/wallet-points.test.ts",
    });
  });

  it("is answered by payments, and by nobody in an instance without them", async () => {
    expect(wrapping(compose("wallet"))).toEqual([]);
    expect(wrapping(compose("wallet", "payments"))).toEqual([
      "payments:payments.wallet-deposit-payments",
    ]);
    expect(wrapping(compose("content", "commerce"))).toEqual([
      "payments:payments.wallet-deposit-payments",
    ]);
    await runInComposition(compose("wallet"), async () => {
      expect(decorated(WALLET_DEPOSIT_PAYMENTS, none)).toBe(none);
      expect([...(await decorated(WALLET_DEPOSIT_PAYMENTS, none)(["d"]))]).toEqual([]);
    });
    runInComposition(compose("wallet", "payments"), () => {
      expect(decorated(WALLET_DEPOSIT_PAYMENTS, none)).not.toBe(none);
    });
  });

  it("payments answer the LATEST attempt of each deposit, and nothing for one without an attempt", async () => {
    await prisma.paymentMethod.create({
      data: { key: "pay_card", title: "Card", displayTitle: "Bank card", providerKey: "offline" },
    });
    const attempt = (relatedId: string, at: string, over: Record<string, unknown> = {}) =>
      prisma.paymentTransaction.create({
        data: {
          providerKey: "offline",
          amountMinor: 100,
          currencyCode: "EUR",
          relatedType: "wallet_deposit",
          relatedId,
          createdAt: new Date(at),
          ...over,
        },
      });
    // Two attempts for one deposit: the older refused, the newer open.
    await attempt("dep_1", "2026-01-01T10:00:00Z", {
      status: "FAILED",
      reason: "Unreadable.",
      trackingCode: "PAY-OLD",
      methodKey: "pay_card",
    });
    await attempt("dep_1", "2026-01-01T11:00:00Z", {
      status: "CLAIMED",
      trackingCode: "PAY-NEW",
      methodKey: "pay_card",
      // A note on an attempt nobody refused is not a refusal's reason.
      reason: "started from the app",
    });
    // One refused by a person, through the default provider (no method).
    await attempt("dep_2", "2026-01-01T10:00:00Z", {
      status: "FAILED",
      reason: "Wrong account.",
      trackingCode: "PAY-2",
    });
    // An attempt for another kind of record that happens to share an id.
    await attempt("dep_3", "2026-01-01T10:00:00Z", { relatedType: "order" });

    const answered = await depositPayments(["dep_1", "dep_2", "dep_3", "dep_4"]);

    expect(Object.fromEntries(answered)).toEqual({
      dep_1: {
        trackingCode: "PAY-NEW",
        status: "CLAIMED",
        method: { key: "pay_card", label: "Bank card" },
        // The refusal was of the older attempt, which is not the one shown,
        // and the newer one's own note is not a refusal.
        rejectReason: null,
      },
      dep_2: {
        trackingCode: "PAY-2",
        status: "FAILED",
        method: { key: "offline", label: expect.any(String) as string },
        rejectReason: "Wrong account.",
      },
    });
    expect([...(await depositPayments([]))]).toEqual([]);
  });
});
