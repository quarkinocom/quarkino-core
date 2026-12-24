import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { makeCoupon } from "../helpers/coupons.js";
import {
  createRulebook,
  createRulebookVersion,
} from "../../src/repositories/coupon/coupon-rulebook.repository.js";
import { resolveCartDiscounts } from "../../src/services/coupon/coupon-cart.service.js";
import { buildOrderRulesSnapshot } from "../../src/services/order/order-rules-snapshot.js";
import type { ResolvedCartLine } from "../../src/services/cart/cart-lines.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A redemption reads the rules it was made under (M55 T55.4b, #687).
 *
 * ## What was actually wrong
 *
 * M29's rules snapshot froze the money and #10's capstone asserts it. It never
 * froze the COUPON RULES: `OrderCoupon` stored only `couponId` and the snapshot
 * only `couponCodes: string[]`, so editing a live coupon silently rewrote the
 * reasoning behind every order it had ever discounted. This task ESTABLISHES
 * that invariant rather than preserving one.
 *
 * ## Why every assertion here is about MONEY
 *
 * A test asserting "the version id was recorded" passes against an
 * implementation that records it and then ignores it. So the load-bearing cases
 * publish a materially different version and assert the DISCOUNT did not move.
 */

const EUR = { code: "EUR", minorUnit: 2 };
const uid = () => Math.random().toString(36).slice(2, 10);

beforeEach(resetDatabase);

/** €50 off, versus €10 off — a difference no rounding could disguise. */
const GENEROUS = [{ type: "PERCENTAGE", config: { percent: 50 } }];
const STINGY = [{ type: "PERCENTAGE", config: { percent: 10 } }];

async function promotion(rules: unknown[]) {
  const rulebook = await createRulebook({ organizationId: "org_root", name: `RB-${uid()}` });
  const version = await createRulebookVersion({
    rulebookId: rulebook.id,
    organizationId: "org_root",
    rules: rules as never,
  });
  await prisma.couponRulebook.update({
    where: { id: rulebook.id },
    data: { publishedVersionId: version.id },
  });
  const coupon = await makeCoupon({
    data: { code: `C-${uid()}`.toUpperCase(), rules: rules as never, rulebookId: rulebook.id },
  });
  return { rulebook, version, coupon };
}

/** Publish a new version of an existing rulebook, and make it the live one. */
async function publish(rulebookId: string, rules: unknown[]) {
  const version = await createRulebookVersion({
    rulebookId,
    organizationId: "org_root",
    rules: rules as never,
  });
  await prisma.couponRulebook.update({
    where: { id: rulebookId },
    data: { publishedVersionId: version.id },
  });
  return version;
}

const LINES: ResolvedCartLine[] = [
  {
    id: "line-1",
    productId: "product-1",
    quantity: 1,
    unitPriceMinor: 10_000,
    lineTotalMinor: 10_000,
    kind: "PHYSICAL",
  } as unknown as ResolvedCartLine,
];

function subject(
  coupons: { couponId: string; rulebookVersionId?: string | null; appliedAt?: Date | null }[],
) {
  return { userId: null, organizationId: "org_root", coupons };
}

describe("M55 T55.4b — a publish after the fact reaches nothing (AC2)", () => {
  it("keeps the DISCOUNT where it was when a new version is published", async () => {
    const { rulebook, version, coupon } = await promotion(GENEROUS);

    const before = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: version.id }]),
      LINES,
      EUR,
    );
    await publish(rulebook.id, STINGY);
    const after = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: version.id }]),
      LINES,
      EUR,
    );

    // The money, not a flag. 50% of €100 is €50, and it stays €50 after a
    // publish that would have made it €10.
    expect(before.discountMinor).toBe(5_000);
    expect(
      after.discountMinor,
      "the discount moved under a publish made after the code was applied",
    ).toBe(5_000);
    expect(after.applied[0]?.rulesBasis).toBe("frozen");
  });

  it("USES the new version for a code applied after the publish", async () => {
    // The premise of the case above: the new version is not inert. Without
    // this, "the discount did not move" would also pass against an
    // implementation that ignored rulebooks entirely.
    const { rulebook, coupon } = await promotion(GENEROUS);
    const second = await publish(rulebook.id, STINGY);

    const out = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: second.id }]),
      LINES,
      EUR,
    );

    expect(out.discountMinor).toBe(1_000);
  });
});

describe("M55 T55.4b — an order placed before this says so (AC5)", () => {
  it("falls back to the current published version and LABELS the figure", async () => {
    const { rulebook, coupon } = await promotion(GENEROUS);
    await publish(rulebook.id, STINGY);

    // No recorded version: the row predates the milestone.
    const out = await resolveCartDiscounts(subject([{ couponId: coupon.id }]), LINES, EUR);

    expect(out.discountMinor).toBe(1_000);
    expect(out.applied[0]?.rulesBasis, "a fallback figure was presented as frozen").toBe(
      "fallback",
    );
  });

  it("marks a fallback even when the fallback happens to agree", async () => {
    // The label is about PROVENANCE, not about whether the number differs. A
    // basis derived from whether the figures match would be silent in exactly
    // the case where nothing had been published yet.
    const { coupon } = await promotion(GENEROUS);

    const out = await resolveCartDiscounts(subject([{ couponId: coupon.id }]), LINES, EUR);

    expect(out.discountMinor).toBe(5_000);
    expect(out.applied[0]?.rulesBasis).toBe("fallback");
  });
});

describe("M55 T55.4b — a recorded version that is gone (AC8)", () => {
  it("treats the code as one that stopped applying, rather than guessing", async () => {
    const { rulebook, coupon } = await promotion(GENEROUS);
    const doomed = await publish(rulebook.id, STINGY);
    // A cart's key is SetNull, so this is reachable there; an ORDER's is
    // Restrict and it is not. The reader must not assume its own invariant.
    await prisma.couponRulebook.update({
      where: { id: rulebook.id },
      data: { publishedVersionId: null },
    });
    await prisma.couponRulebookVersion.delete({ where: { id: doomed.id } });

    const out = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: doomed.id }]),
      LINES,
      EUR,
    );

    expect(out.discountMinor, "a vanished version silently fell back to live rules").toBe(0);
    expect(out.dropped[0]?.couponId).toBe(coupon.id);
  });
});

describe("M55 T55.4b — a version a placed order points at cannot be deleted (AC6)", () => {
  it("refuses the delete at the database, rather than by convention", async () => {
    const { version, coupon } = await promotion(GENEROUS);
    const order = await prisma.order.create({
      data: {
        orderNumber: `O-${uid()}`,
        email: "buyer@example.com",
        currency: "EUR",
        subtotalCents: 10_000,
        totalCents: 5_000,
        netCents: 5_000,
        vatCents: 0,
        paidAt: new Date(),
      },
    });
    await prisma.orderCoupon.create({
      data: { orderId: order.id, couponId: coupon.id, rulebookVersionId: version.id },
    });

    // `retention/policy.ts` files versions as `retained` because they are what
    // makes an old order explainable. A convention nothing enforces holds until
    // somebody writes a cleanup script.
    await expect(
      prisma.couponRulebookVersion.delete({ where: { id: version.id } }),
    ).rejects.toMatchObject({ code: "P2003" });
  });

  it("does not take the order's line with it — the key REFUSES rather than cascades", async () => {
    const { version, coupon } = await promotion(GENEROUS);
    const order = await prisma.order.create({
      data: {
        orderNumber: `O-${uid()}`,
        email: "buyer@example.com",
        currency: "EUR",
        subtotalCents: 10_000,
        totalCents: 5_000,
        netCents: 5_000,
        vatCents: 0,
        paidAt: new Date(),
      },
    });
    await prisma.orderCoupon.create({
      data: { orderId: order.id, couponId: coupon.id, rulebookVersionId: version.id },
    });
    await prisma.couponRulebookVersion.delete({ where: { id: version.id } }).catch(() => null);

    // The distinction AC6 draws: a cascading key would have removed this row.
    const line = await prisma.orderCoupon.findFirst({ where: { orderId: order.id } });
    expect(line, "the order's coupon line was taken with the version").not.toBeNull();
    expect(line?.rulebookVersionId).toBe(version.id);
  });
});

function snapshotWith(over: Record<string, unknown>) {
  return buildOrderRulesSnapshot({
    currency: { code: "EUR", minorUnit: 2 },
    taxContext: {
      place: { countryCode: "IT" },
      zone: { key: "it" },
      supplyKind: "PHYSICAL",
      treatment: { reverseCharge: false, zeroRatedReason: null },
    },
    priceContext: { priceListId: null, group: null, campaigns: [], baseCurrency: "EUR" },
    shippingBasis: "STANDARD",
    workflowVersion: 1,
    couponCodes: [],
    ...over,
  } as never);
}

describe("M55 T55.4b — the snapshot carries the pointer (AC4)", () => {
  it("records which version each code was redeemed under, and how sure it is", () => {
    const snapshot = snapshotWith({
      couponCodes: ["SUMMER", "LEGACY"],
      couponVersions: [
        { code: "SUMMER", rulebookVersionId: "v_1", basis: "frozen" },
        { code: "LEGACY", rulebookVersionId: "v_9", basis: "fallback" },
      ],
    });

    expect(snapshot?.couponVersions).toEqual([
      { code: "SUMMER", rulebookVersionId: "v_1", basis: "frozen" },
      { code: "LEGACY", rulebookVersionId: "v_9", basis: "fallback" },
    ]);
  });

  it("does NOT bump the snapshot version for an additive field", () => {
    // `ORDER_RULES_SNAPSHOT_VERSION`'s contract is that an unknown version
    // falls back to stored totals — so bumping it would make every EXISTING
    // order fall back rather than read fine. A v1 reader ignores a field it
    // does not know, which is exactly why adding one is safe.
    const snapshot = snapshotWith({
      couponVersions: [{ code: "X", rulebookVersionId: null, basis: "fallback" }],
    });
    expect(snapshot?.version).toBe(1);
  });

  it("omits the field entirely when there is nothing to record", () => {
    const snapshot = snapshotWith({});
    expect(snapshot).not.toHaveProperty("couponVersions");
  });
});

describe("M55 T55.4b — the key is RESTRICT, in the catalogue", () => {
  it("declares ON DELETE RESTRICT for the order's key and SET NULL for the cart's", async () => {
    // Two directions on one column. The behavioural case above proves the live
    // database refuses the delete; this names each constraint's rule. Read
    // from the catalogue since the squash (M73 T73.6): the test database is
    // rebuilt when the baseline changes, so an edit to it reaches this case.
    const rows = await prisma.$queryRaw<{ name: string; definition: string }[]>`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
       WHERE conname IN ('order_coupons_rulebook_version_id_fkey',
                         'cart_coupons_rulebook_version_id_fkey')`;
    const definition = (name: string) => rows.find((row) => row.name === name)?.definition ?? "";
    const order = definition("order_coupons_rulebook_version_id_fkey");
    const cart = definition("cart_coupons_rulebook_version_id_fkey");

    expect(order, "the order's key is missing").not.toBe("");
    expect(order, "an order's frozen version could be deleted").toContain("ON DELETE RESTRICT");
    expect(order, "deleting a version would take the order's line with it").not.toContain(
      "ON DELETE CASCADE",
    );

    expect(cart, "the cart's key is missing").not.toBe("");
    expect(cart, "a cart's key must clear rather than refuse — a cart is transient").toContain(
      "ON DELETE SET NULL",
    );
  });
});

describe("🔴 F-485 — a basket keeps its rulebook version for as long as it holds its prices, no longer", () => {
  const HOUR = 60 * 60 * 1000;

  it("honours the recorded version inside the hold and rebuilds from the current one after it", async () => {
    // The hold is `reserve_ttl_hours` (48 by default): the time the shop keeps a basket's pieces.
    const { rulebook, version, coupon } = await promotion(GENEROUS);
    await publish(rulebook.id, STINGY);
    const at = (hoursAgo: number) => ({
      couponId: coupon.id,
      rulebookVersionId: version.id,
      appliedAt: new Date(Date.now() - hoursAgo * HOUR),
    });

    const inside = await resolveCartDiscounts(subject([at(47)]), LINES, EUR);
    expect(inside.discountMinor, "inside the hold the quoted rules stand").toBe(5_000);
    expect(inside.applied[0]?.rulesBasis).toBe("frozen");

    const after = await resolveCartDiscounts(subject([at(49)]), LINES, EUR);
    expect(after.discountMinor, "past the hold the current rules apply").toBe(1_000);
    expect(after.applied[0]?.rulesBasis).toBe("fallback");
  });
});
