import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { makeCoupon } from "../helpers/coupons.js";
import {
  createRulebook,
  findRulebookWithPublished,
} from "../../src/repositories/coupon/coupon-rulebook.repository.js";
import { createCouponsOnRulebook } from "../../src/repositories/coupon/coupon.repository.js";
import {
  publishRulebookForAdmin,
  updateRulebookDraftForAdmin,
} from "../../src/services/coupon/rulebook-admin.service.js";
import { resolveCartDiscounts } from "../../src/services/coupon/coupon-cart.service.js";
import { usesRulebookScope } from "../../src/services/coupon/rules/gates.js";
import { enCoupon } from "../../src/modules/commerce/messages/en/coupon.js";
import { faCoupon } from "../../src/modules/commerce/messages/fa/coupon.js";
import type { ResolvedCartLine } from "../../src/services/cart/cart-lines.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Many codes, one rulebook (M55 T55.4d, #555).
 *
 * ## D55.4d-1 — a usage limit counts PER CODE unless it says otherwise
 *
 * `USAGE_LIMIT.config.scope` is `"code"` (the default) or `"rulebook"`.
 *
 * The default is a compatibility decision, not a preference: every coupon
 * authored before rulebooks existed carries a `USAGE_LIMIT` with no scope, and
 * reading those as campaign-wide would change what every shipped promotion
 * means — in the direction that gives customers fewer redemptions than the
 * operator sold them. `"rulebook"` is what a rulebook is FOR: fifty influencer
 * codes under one cap of five hundred is a different product from fifty codes
 * with ten each, and before this there was no way to say the first.
 *
 * Both directions are tested, which is the point of the AC: an unspecified
 * choice is a bug in waiting, and a choice tested in one direction only is the
 * same bug with a test beside it.
 *
 * `timesUsed` stays on `Coupon` and no counter moved. The campaign-wide total
 * is DERIVED from paid orders across the rulebook's codes, from the same column
 * the per-code count reads — so the campaign total and the sum of its codes
 * cannot disagree.
 */

const EUR = { code: "EUR", minorUnit: 2 };
const uid = () => Math.random().toString(36).slice(2, 10);
const ORG = "org_root";

const GENEROUS = [{ type: "PERCENTAGE", config: { percent: 50 } }];
const STINGY = [{ type: "PERCENTAGE", config: { percent: 10 } }];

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

beforeEach(resetDatabase);

function subject(
  coupons: { couponId: string; rulebookVersionId?: string | null }[],
  userId: string | null = null,
) {
  return { userId, organizationId: ORG, coupons };
}

/** A rulebook with `count` codes behind it, published at `rules`. */
async function campaign(rules: unknown[], count: number) {
  const rulebook = await createRulebook({
    organizationId: ORG,
    name: `RB-${uid()}`,
    draftRules: rules as never,
  });
  const published = await publishRulebookForAdmin(rulebook.id, ORG, null);
  const coupons = await createCouponsOnRulebook({
    rulebookId: rulebook.id,
    organizationId: ORG,
    codes: Array.from({ length: count }, (_, i) => `INF${i}-${uid()}`),
  });
  return { rulebook, version: published.version, coupons };
}

describe("M55 T55.4d — three codes, one promotion (AC1, AC2)", () => {
  it("gives every code the same discount on the same cart", async () => {
    const { coupons, version } = await campaign(GENEROUS, 3);

    const results = [];
    for (const coupon of coupons) {
      results.push(
        await resolveCartDiscounts(
          subject([{ couponId: coupon.id, rulebookVersionId: version.id }]),
          LINES,
          EUR,
        ),
      );
    }

    // 50% of €100, three times, from three different codes.
    expect(results.map((r) => r.discountMinor)).toEqual([5_000, 5_000, 5_000]);
    expect(results.every((r) => r.applied[0]?.rulesBasis === "frozen")).toBe(true);
  });

  it("moves all three together on a publish", async () => {
    const { rulebook, coupons } = await campaign(GENEROUS, 3);
    await updateRulebookDraftForAdmin(rulebook.id, { draftRules: STINGY }, ORG);
    const second = await publishRulebookForAdmin(rulebook.id, ORG, null);

    const results = [];
    for (const coupon of coupons) {
      results.push(
        await resolveCartDiscounts(
          subject([{ couponId: coupon.id, rulebookVersionId: second.version.id }]),
          LINES,
          EUR,
        ),
      );
    }

    // One edit, three codes corrected. That is the whole reason a rulebook
    // exists, and it is asserted as money rather than as a pointer.
    expect(results.map((r) => r.discountMinor)).toEqual([1_000, 1_000, 1_000]);
  });

  it("keeps a cart that already applied one on its frozen version", async () => {
    const { rulebook, coupons, version } = await campaign(GENEROUS, 3);
    const early = coupons[0]!;

    await updateRulebookDraftForAdmin(rulebook.id, { draftRules: STINGY }, ORG);
    await publishRulebookForAdmin(rulebook.id, ORG, null);

    const held = await resolveCartDiscounts(
      subject([{ couponId: early.id, rulebookVersionId: version.id }]),
      LINES,
      EUR,
    );
    const fresh = await resolveCartDiscounts(
      subject([{ couponId: coupons[1]!.id, rulebookVersionId: null }]),
      LINES,
      EUR,
    );

    // T55.4b's freeze, asserted through the many-codes path: the basket that
    // applied the code before the correction keeps the terms it was shown.
    expect(held.discountMinor, "a publish reached back into a basket").toBe(5_000);
    expect(fresh.discountMinor, "a code applied after the publish read the old rules").toBe(1_000);
  });
});

describe("M55 T55.4d — a batch happens or it does not (AC3)", () => {
  it("mints every code in one call", async () => {
    const rulebook = await createRulebook({ organizationId: ORG, name: `RB-${uid()}` });

    const created = await createCouponsOnRulebook({
      rulebookId: rulebook.id,
      organizationId: ORG,
      codes: ["alpha", "beta", "gamma"],
    });

    expect(created.map((c) => c.code)).toEqual(["ALPHA", "BETA", "GAMMA"]);
    expect(created.every((c) => c.rulebookId === rulebook.id)).toBe(true);
  });

  it("writes NONE of them when one code is already taken, naming it and its place", async () => {
    const rulebook = await createRulebook({ organizationId: ORG, name: `RB-${uid()}` });
    await makeCoupon({ data: { code: "TAKEN", rules: [] } });

    await expect(
      createCouponsOnRulebook({
        rulebookId: rulebook.id,
        organizationId: ORG,
        codes: ["fresh-one", "TAKEN", "fresh-two"],
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "coupon.bulk_code_exists",
      // The code AND its place in the batch. An operator pasting fifty codes
      // cannot act on "one of these already exists".
      messageParams: { code: "TAKEN", index: 2 },
    });

    // The one before it must not have survived — that is the whole claim.
    expect(await prisma.coupon.findUnique({ where: { code: "FRESH-ONE" } })).toBeNull();
    expect(await prisma.coupon.findUnique({ where: { code: "FRESH-TWO" } })).toBeNull();
    expect(await prisma.coupon.count({ where: { rulebookId: rulebook.id } })).toBe(0);
  });

  it("catches a code repeated INSIDE the batch, before writing anything", async () => {
    const rulebook = await createRulebook({ organizationId: ORG, name: `RB-${uid()}` });

    await expect(
      createCouponsOnRulebook({
        rulebookId: rulebook.id,
        organizationId: ORG,
        codes: ["one", "two", "ONE"],
      }),
    ).rejects.toMatchObject({
      messageKey: "coupon.bulk_code_duplicated",
      // Both positions, because the operator needs to know which of the two to
      // delete — and the message must not send them looking for a code
      // somebody else owns, which is what the database's own error would.
      messageParams: { code: "ONE", index: 3, first: 1 },
    });

    expect(await prisma.coupon.count()).toBe(0);
  });

  it("refuses another organisation's rulebook before writing", async () => {
    const stranger = await prisma.organization.create({
      data: { key: `stranger-${uid()}`, name: "Stranger" },
    });
    const theirs = await createRulebook({ organizationId: stranger.id, name: "Theirs" });

    await expect(
      createCouponsOnRulebook({ rulebookId: theirs.id, organizationId: ORG, codes: ["mine"] }),
    ).rejects.toMatchObject({ messageKey: "coupon.rulebook_not_found" });

    expect(await prisma.coupon.count()).toBe(0);
  });
});

describe("M55 T55.4d — what a usage limit counts (AC4, D55.4d-1)", () => {
  /**
   * One spent redemption of `code`.
   *
   * 🔴 The order AND the ledger row (#829, W3.10). This used to be the paid
   * order alone, because the counts were derived from `orders.coupon_code`;
   * since the caps are counted from `coupon_redemptions` an order written
   * without a claim spends nothing, and all four cases below would assert a cap
   * against a budget nobody had taken. The order is kept because that is what a
   * redemption looks like from the customer's side, and because the campaign
   * cases read across codes — which is the whole point of the rulebook scope.
   */
  async function redemptionOf(code: string, userId: string | null = null) {
    const order = await prisma.order.create({
      data: {
        orderNumber: `ORD-${uid()}`,
        email: `buyer-${uid()}@example.com`,
        ...(userId ? { userId } : {}),
        couponCode: code,
        paymentStatus: "PAID",
        currency: "EUR",
        subtotalCents: 10_000,
        totalCents: 10_000,
        netCents: 10_000,
        vatCents: 0,
      },
    });
    const coupon = await prisma.coupon.findUniqueOrThrow({ where: { code } });
    await prisma.couponRedemption.create({
      data: {
        couponId: coupon.id,
        rulebookId: coupon.rulebookId,
        orderId: order.id,
        userId,
        status: "CONFIRMED",
        confirmedAt: new Date(),
      },
    });
    return order;
  }

  const capOf = (max: number, scope?: string) => [
    { type: "PERCENTAGE", config: { percent: 50 } },
    { type: "USAGE_LIMIT", config: { maxTotal: max, ...(scope ? { scope } : {}) } },
  ];

  it("per CODE by default: one code's redemptions do not exhaust its sibling", async () => {
    const { coupons, version } = await campaign(capOf(1), 2);
    await redemptionOf(coupons[0]!.code);

    const spent = await resolveCartDiscounts(
      subject([{ couponId: coupons[0]!.id, rulebookVersionId: version.id }]),
      LINES,
      EUR,
    );
    const sibling = await resolveCartDiscounts(
      subject([{ couponId: coupons[1]!.id, rulebookVersionId: version.id }]),
      LINES,
      EUR,
    );

    expect(spent.dropped[0]?.reasonKey).toBe("coupon.usage_limit_reached");
    expect(sibling.discountMinor, "a sibling code was exhausted by its neighbour").toBe(5_000);
  });

  it("across the RULEBOOK when the rule says so: one redemption ends the campaign", async () => {
    const { coupons, version } = await campaign(capOf(1, "rulebook"), 2);
    await redemptionOf(coupons[0]!.code);

    const sibling = await resolveCartDiscounts(
      subject([{ couponId: coupons[1]!.id, rulebookVersionId: version.id }]),
      LINES,
      EUR,
    );

    // The SAME fixture as the case above, differing only in the scope, so the
    // two cases together are the choice rather than two unrelated facts.
    expect(sibling.discountMinor).toBe(0);
    expect(sibling.dropped[0]?.reasonKey).toBe("coupon.usage_limit_reached");
  });

  it("lets a sibling through while the campaign-wide cap is NOT yet reached", async () => {
    // The discriminating case, and the file is wrong without it. Every other
    // rulebook-scope assertion here is a REFUSAL — and `null`, the value the
    // context carries when the counts were never taken, also refuses. So they
    // would all pass against an implementation that never counted anything.
    // This one passes only if the count was actually taken and is actually 1.
    const { coupons, version } = await campaign(capOf(2, "rulebook"), 2);
    await redemptionOf(coupons[0]!.code);

    const sibling = await resolveCartDiscounts(
      subject([{ couponId: coupons[1]!.id, rulebookVersionId: version.id }]),
      LINES,
      EUR,
    );

    expect(sibling.discountMinor, "a campaign-wide count was never taken").toBe(5_000);
  });

  it("counts a campaign-wide per-customer cap across codes too", async () => {
    const buyer = await prisma.user.create({
      data: { email: `buyer-${uid()}@example.com`, status: "ACTIVE" },
    });
    const rules = [
      { type: "PERCENTAGE", config: { percent: 50 } },
      { type: "USAGE_LIMIT", config: { maxPerCustomer: 1, scope: "rulebook" } },
    ];
    const { coupons, version } = await campaign(rules, 2);
    await redemptionOf(coupons[0]!.code, buyer.id);

    const again = await resolveCartDiscounts(
      subject([{ couponId: coupons[1]!.id, rulebookVersionId: version.id }], buyer.id),
      LINES,
      EUR,
    );

    expect(again.dropped[0]?.reasonKey).toBe("coupon.usage_limit_reached_customer");
  });

  it("refuses a campaign-wide cap whose count was never taken", async () => {
    // The fail-closed half. `null` means "not counted", and treating it as zero
    // is how a promotion with a five-hundred limit silently becomes unlimited —
    // invisibly, because every code would simply keep working.
    const { evaluateCoupon } = await import("../../src/services/coupon/engine.js");
    const context = {
      now: new Date(),
      currency: "EUR",
      destinationCountry: null,
      destinationDivisionPath: null,
      lines: [
        { productId: "p", unitPriceCents: 10_000, quantity: 1, brandId: null, collectionIds: [] },
      ],
      subtotalCents: 10_000,
      customer: null,
      hasPriorOrders: false,
      couponGlobalRedemptions: 0,
      couponCustomerRedemptions: 0,
      rulebookRedemptions: null,
      rulebookCustomerRedemptions: null,
      inAudience: null,
    };

    const result = evaluateCoupon({ isActive: true, rules: capOf(500, "rulebook") }, context);

    expect(result.eligible).toBe(false);
    expect(result.reasonKey).toBe("coupon.usage_limit_reached");
  });

  it("uses ONE predicate to decide whether the counts are needed", () => {
    // The caller spends two queries iff this says so, and the gate refuses iff
    // the caller did not. Written twice they would be two answers to one
    // question, and the day they disagreed a cap would read a count nobody took.
    expect(usesRulebookScope(capOf(1, "rulebook"))).toBe(true);
    expect(usesRulebookScope(capOf(1))).toBe(false);
    expect(usesRulebookScope(capOf(1, "code"))).toBe(false);
    expect(usesRulebookScope(GENEROUS)).toBe(false);
  });

  it("refuses to publish a draft whose scope is neither", async () => {
    const rulebook = await createRulebook({ organizationId: ORG, name: `RB-${uid()}` });
    await updateRulebookDraftForAdmin(
      rulebook.id,
      { draftRules: [{ type: "USAGE_LIMIT", config: { maxTotal: 5, scope: "everything" } }] },
      ORG,
    );

    await expect(publishRulebookForAdmin(rulebook.id, ORG, null)).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "coupon.rulebook_draft_invalid",
    });
  });
});

describe("M55 T55.4d — a rulebook outlives one of its codes (AC5)", () => {
  it("survives a deleted code, and the siblings still redeem", async () => {
    const { rulebook, coupons, version } = await campaign(GENEROUS, 3);

    await prisma.coupon.delete({ where: { id: coupons[0]!.id } });

    const survivor = await findRulebookWithPublished(rulebook.id, ORG);
    expect(survivor, "the rulebook went with one of its codes").not.toBeNull();
    expect(survivor?.publishedVersionId).toBe(version.id);

    const still = await resolveCartDiscounts(
      subject([{ couponId: coupons[1]!.id, rulebookVersionId: version.id }]),
      LINES,
      EUR,
    );
    expect(still.discountMinor).toBe(5_000);
  });

  it("refuses to delete a rulebook that codes still point at", async () => {
    const { rulebook } = await campaign(GENEROUS, 2);

    // `onDelete: Restrict` on `Coupon.rulebookId`. Cascading would silently
    // unback every code; leaving no key would orphan them.
    await expect(
      prisma.couponRulebook.delete({ where: { id: rulebook.id } }),
    ).rejects.toMatchObject({ code: "P2003" });
  });
});

describe("M55 T55.4d — every new string is in both catalogues", () => {
  it.each(["coupon.bulk_code_exists", "coupon.bulk_code_duplicated"])(
    "%s is in en and fa, with the same placeholders",
    (key) => {
      expect(enCoupon[key]).toBeTruthy();
      expect(faCoupon[key]).toBeTruthy();
      const placeholders = (text: string) => (text.match(/\{(\w+)\}/g) ?? []).sort();
      expect(placeholders(faCoupon[key]!)).toEqual(placeholders(enCoupon[key]!));
    },
  );
});
