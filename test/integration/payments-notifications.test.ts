import { beforeEach, describe, expect, it, vi } from "vitest";

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { paymentsEvents } =
  await import("../../src/services/notifications/events/payments.events.js");
const { AMBIENT_TEMPLATE_VARIABLES } =
  await import("../../src/services/notifications/events/define.js");
const { collectPlaceholders } =
  await import("../../src/services/notifications/render/interpolate.js");
const notices = await import("../../src/services/payments/payment-notify.js");
const { createPaymentTransaction } =
  await import("../../src/repositories/payments/payment-transaction.repository.js");

/**
 * What the payments module tells people (M81 T81.8): the three events of a
 * receipt and a confirmation, the ops alert for a mismatched amount, and the
 * one for money that arrived and was not applied (review P2).
 *
 * Two things are held. The definitions: who each is for, and that the default
 * copy uses no variable its event does not declare. And the producers: each
 * sends exactly the variables its event declares, to the right audience, once
 * per transaction. A producer and a definition that drift apart render a
 * message with a hole in it, and nothing else in the suite would see it.
 */

const byKey = new Map(paymentsEvents.map((event) => [event.key, event]));
const event = (key: string) => {
  const found = byKey.get(key);
  if (!found) throw new Error(`no such payments event: ${key}`);
  return found;
};

async function transaction(userId: string | null) {
  return createPaymentTransaction({
    organizationId: null,
    providerKey: "offline",
    amountMinor: 123_450,
    currencyCode: "EUR",
    relatedType: "wallet_deposit",
    relatedId: "dep_1",
    userId,
  });
}

/**
 * What a producer must send for an event: every variable it declares, except the
 * ambient ones, which the definition adds to each and the renderer fills.
 */
const declared = (key: string) =>
  event(key)
    .variables.filter((name) => !(AMBIENT_TEMPLATE_VARIABLES as readonly string[]).includes(name))
    .sort();

/** The one call `notify` received, as `[event, payload, options]`. */
function sent(): [string, Record<string, string>, Record<string, unknown>] {
  expect(notifyMock.notify).toHaveBeenCalledTimes(1);
  return notifyMock.notify.mock.calls[0] as never;
}

describe("the payments notification events (T81.8)", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
  });

  it("are five: two for the payer, three for the desk, all transactional", () => {
    expect([...byKey.keys()].sort()).toEqual([
      "payments.amount_mismatch",
      "payments.confirmed",
      "payments.needs_review",
      "payments.receipt_submitted",
      "payments.rejected",
    ]);
    for (const key of ["payments.confirmed", "payments.rejected"]) {
      expect(event(key).audience, key).toEqual({ user: true });
      expect(event(key).group, key).toBe("money");
    }
    for (const key of [
      "payments.receipt_submitted",
      "payments.amount_mismatch",
      "payments.needs_review",
    ]) {
      expect(event(key).audience, key).toEqual({ admin: true });
      expect(event(key).group, key).toBe("ops_platform");
    }
    for (const definition of paymentsEvents) {
      expect(definition.transactional, definition.key).toBe(true);
    }
  });

  it("are contributed by payments, and are absent from an instance without it", () => {
    const keys = (...modules: string[]) =>
      composeUnits(selectModules(modules).units)
        .slot<{ key: string }>("notificationEvents")
        .entries.map((entry) => entry.key)
        .filter((key) => key.startsWith("payments."));
    expect(keys("wallet", "payments").sort()).toEqual([...byKey.keys()].sort());
    expect(keys("wallet")).toEqual([]);
  });

  it("default copy uses only the variables its event declares, and the rejection carries its reason", () => {
    for (const definition of paymentsEvents) {
      const used = new Set([
        ...collectPlaceholders(definition.defaults.subject),
        ...collectPlaceholders(definition.defaults.body),
      ]);
      for (const name of used) {
        expect(definition.variables, `${definition.key} uses {{${name}}}`).toContain(name);
      }
    }
    expect(collectPlaceholders(event("payments.rejected").defaults.body)).toContain("reason");
  });

  it("the payer is told a confirmation with the amount in the currency's own decimals, once per transaction", async () => {
    const user = await prisma.user.create({ data: { email: "payer@example.test" } });
    const row = await transaction(user.id);

    await notices.notifyPayerOfConfirmation(row, "Wallet top-up");

    const [key, payload, options] = sent();
    expect(key).toBe("payments.confirmed");
    expect(Object.keys(payload).sort()).toEqual(declared(key));
    expect(payload).toMatchObject({
      formattedAmount: "EUR 1234.50",
      amount: "1234.50",
      currency: "EUR",
      kind: "wallet_deposit",
    });
    expect(options).toMatchObject({
      user: "payer@example.test",
      dedupeKey: `payment-confirmed:${row.id}`,
    });
  });

  it("the payer is told a refusal with the operator's reason", async () => {
    const user = await prisma.user.create({ data: { email: "payer@example.test" } });
    const row = await transaction(user.id);

    await notices.notifyPayerOfRejection(row, "Wallet top-up", "Not our account.");

    const [key, payload, options] = sent();
    expect(key).toBe("payments.rejected");
    expect(Object.keys(payload).sort()).toEqual(declared(key));
    expect(payload.reason).toBe("Not our account.");
    expect(options).toMatchObject({ user: "payer@example.test" });
  });

  it("a payer with no account, or no address, is told nothing rather than somebody else", async () => {
    await notices.notifyPayerOfConfirmation(await transaction(null), "Wallet top-up");
    const phoneOnly = await prisma.user.create({ data: { email: null, phone: "+989120000001" } });
    await notices.notifyPayerOfRejection(await transaction(phoneOnly.id), "Wallet top-up", "No.");
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("the desk is told a receipt is waiting, with the payer's display name and never their address", async () => {
    const user = await prisma.user.create({
      data: { email: "payer@example.test", firstName: "Sara", lastName: "Ahmadi" },
    });
    const row = await transaction(user.id);

    await notices.notifyOpsOfReceipt(row);

    const [key, payload, options] = sent();
    expect(key).toBe("payments.receipt_submitted");
    expect(Object.keys(payload).sort()).toEqual(declared(key));
    expect(payload).toMatchObject({
      payer: "Sara Ahmadi",
      amount: "1234.50",
      kind: "wallet_deposit",
    });
    expect(JSON.stringify(payload)).not.toContain("payer@example.test");
    // The admin audience: no `user` recipient is named.
    expect(options.user).toBeUndefined();
    expect(options.dedupeKey).toBe(`payment-receipt:${row.id}`);
  });

  it("the desk is told a mismatch with both amounts in minor units, and `none` where none was reported", async () => {
    const row = await transaction(null);

    await notices.notifyOpsOfMismatch(row, {
      amountMinor: null,
      currencyCode: null,
      source: "payment-webhook:stripe",
    });

    const [key, payload, options] = sent();
    expect(key).toBe("payments.amount_mismatch");
    expect(Object.keys(payload).sort()).toEqual(declared(key));
    expect(payload).toMatchObject({
      expectedAmountMinor: "123450",
      expectedCurrency: "EUR",
      reportedAmountMinor: "none",
      reportedCurrency: "none",
      source: "payment-webhook:stripe",
    });
    expect(options.dedupeKey).toBe(`payment-amount-mismatch:${row.id}`);
  });

  it("the desk is told of money that was not applied, with the mark and why, once per attempt and mark (review P2)", async () => {
    const row = await transaction(null);

    await notices.notifyOpsOfReview(row, {
      flag: "payments.not_applied",
      reason: "The top-up was already credited by another payment.",
      source: "payment-return:zarinpal",
    });

    const [key, payload, options] = sent();
    expect(key).toBe("payments.needs_review");
    expect(Object.keys(payload).sort()).toEqual(declared(key));
    expect(payload).toMatchObject({
      transactionId: row.id,
      amountMinor: "123450",
      currency: "EUR",
      kind: "wallet_deposit",
      status: "PENDING",
      flag: "payments.not_applied",
      reason: "The top-up was already credited by another payment.",
      source: "payment-return:zarinpal",
    });
    // The admin audience, and a second mark on the same attempt is another notice.
    expect(options.user).toBeUndefined();
    expect(options.dedupeKey).toBe(`payment-needs-review:${row.id}:payments.not_applied`);
  });
});
