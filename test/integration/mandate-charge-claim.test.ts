import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  MandateChargeOutcome,
  PaymentProvider,
} from "../../src/services/payments/providers/types.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");
const { chargeMandate, revokeMandate } =
  await import("../../src/services/membership/mandate.service.js");

/**
 * #1080 — charging a mandate decides from a write, and cannot overwrite a
 * revocation it raced.
 *
 * ## What the issue reported, and what is actually reachable
 *
 * The report is *"two concurrent renewals charge twice"*. That one is already
 * closed: `attemptRenewal` claims the renewal attempt under the subscription's
 * `FOR UPDATE` and hands the gateway the same idempotency key, so the scheduled
 * path cannot double-charge. Reading the issue and stopping there would have
 * produced a repair for a defect that is not there.
 *
 * What IS reachable is on the other side of the gateway call. `chargeMandate`
 * ends with an UNCONDITIONAL write:
 *
 * ```ts
 * await prisma.paymentMandate.update({ where: { id: row.id }, data: { status: "UNUSABLE", revokedAt, unusableReason } });
 * ```
 *
 * A gateway call is the widest window in the system — seconds, not
 * microseconds. A customer who deletes their card during it has their choice
 * silently overwritten: `REVOKED` becomes `UNUSABLE`, and `revokedAt` — which
 * `revokeMandate`'s own comment calls *"the time the customer actually chose"* —
 * is replaced by the decline's timestamp. The account surface then shows the
 * gateway's reason for a card the person removed themselves.
 */

describe("#1080 — a charge cannot overwrite a revocation it raced", () => {
  let outcome: MandateChargeOutcome;
  let calls = 0;
  /** Runs inside the gateway call — the window a real revocation lands in. */
  let duringCharge: (() => Promise<void>) | null = null;

  const fake: PaymentProvider = {
    key: "fake",
    label: "Fake gateway",
    startPayment: () =>
      Promise.resolve({ kind: "none" as const, providerRef: "pi_fake", status: "succeeded" }),
    refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
    supportsMandates: true,
    authoriseMandate: (input) =>
      Promise.resolve({
        providerToken: `pm_${input.reference}`,
        displayBrand: "visa",
        displayLast4: "4242",
        status: "succeeded",
      }),
    chargeMandate: async () => {
      calls += 1;
      if (duringCharge) await duringCharge();
      return outcome;
    },
    revokeMandate: () => Promise.resolve(),
  };

  let userId: string;

  beforeEach(async () => {
    await resetDatabase();
    calls = 0;
    duringCharge = null;
    outcome = { kind: "succeeded", providerRef: "pi_ok", status: "succeeded" };
    addTestPaymentProvider(fake);
    userId = (await prisma.user.create({ data: { email: "card@example.com" } })).id;
  });
  afterEach(() => removeTestPaymentProvider("fake"));

  const aMandate = () =>
    prisma.paymentMandate.create({
      data: { userId, providerKey: "fake", providerToken: "pm_1", status: "ACTIVE" },
    });

  const charge = (id: string) =>
    chargeMandate(id, {
      amountMinor: 1000,
      currencyCode: "EUR",
      reference: "ref-1",
      idempotencyKey: "key-1",
    });

  it("a card removed while the charge is in flight stays REVOKED, with the customer's own timestamp", async () => {
    const mandate = await aMandate();
    outcome = { kind: "hard_decline", reason: "card_closed", providerRef: "pi_no" };
    let chosenAt: Date | null = null;
    duringCharge = async () => {
      await revokeMandate(mandate.id);
      chosenAt = (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: mandate.id } }))
        .revokedAt;
    };

    await charge(mandate.id);

    const after = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: mandate.id } });
    expect(after.status, "the decline overwrote the customer's revocation").toBe("REVOKED");
    expect(after.revokedAt?.getTime(), "and re-stamped the time they chose").toBe(
      chosenAt!.getTime(),
    );
    expect(after.unusableReason, "with the gateway's reason on a card they removed").toBeNull();
  });

  it("a mandate that is not ACTIVE is refused without touching the gateway", async () => {
    const mandate = await aMandate();
    await revokeMandate(mandate.id);
    calls = 0;

    await expect(charge(mandate.id)).rejects.toThrow();
    expect(calls, "the gateway was called for a card that cannot be charged").toBe(0);
  });

  it("🔴 non-vacuity — an ACTIVE mandate charges, and a decline it did NOT race still marks it", async () => {
    // Without this, the first scenario passes against a service that never
    // writes UNUSABLE at all, and the second against one that refuses
    // everything.
    const ok = await aMandate();
    expect((await charge(ok.id)).kind).toBe("succeeded");
    expect(calls).toBe(1);
    expect(
      (await prisma.paymentMandate.findUniqueOrThrow({ where: { id: ok.id } })).lastUsedAt,
    ).not.toBeNull();

    await prisma.paymentMandate.deleteMany({ where: { id: ok.id } });
    const doomed = await aMandate();
    outcome = { kind: "hard_decline", reason: "card_closed", providerRef: "pi_no" };
    await charge(doomed.id);
    const after = await prisma.paymentMandate.findUniqueOrThrow({ where: { id: doomed.id } });
    expect(after.status).toBe("UNUSABLE");
    expect(after.unusableReason).toBe("card_closed");
  });
});
