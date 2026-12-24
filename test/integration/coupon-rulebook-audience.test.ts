import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { makeCoupon } from "../helpers/coupons.js";
import { createRulebook } from "../../src/repositories/coupon/coupon-rulebook.repository.js";
import {
  previewRulebookForAdmin,
  publishRulebookForAdmin,
  updateRulebookDraftForAdmin,
} from "../../src/services/coupon/rulebook-admin.service.js";
import { resolveCartDiscounts } from "../../src/services/coupon/coupon-cart.service.js";
import { AUDIENCE_FIELDS, audienceWhere } from "../../src/services/coupon/audience.js";
import { enCoupon } from "../../src/modules/commerce/messages/en/coupon.js";
import { faCoupon } from "../../src/modules/commerce/messages/fa/coupon.js";
import type { ResolvedCartLine } from "../../src/services/cart/cart-lines.js";
import type { Prisma } from "../../src/generated/prisma/client.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The audience, authored as a `SavedView` and frozen on publish
 * (M55 T55.4e, #555, D-3).
 *
 * ## AC4 is the specification, so it is asserted first and directly
 *
 * The membership predicate is built from a caller-supplied filter and an
 * identity. The obvious form spreads both into one object, and #560 already
 * proved one level down that two spreads writing one key is not a conjunction:
 * the later one wins, silently, and which one that is depends on the order of
 * two lines. Losing the `id` here yields **an audience that matches everybody**
 * — a coupon that works perfectly for every customer who tries it.
 *
 * So the premise is asserted over the built query itself, before any behaviour:
 * the identity predicate is IN there. A membership test alone cannot see the
 * difference, because a customer who is genuinely in the segment gets the right
 * answer either way.
 */

const EUR = { code: "EUR", minorUnit: 2 };
const uid = () => Math.random().toString(36).slice(2, 10);
const ORG = "org_root";

const AUDIENCE_RULES = [
  { type: "PERCENTAGE", config: { percent: 50 } },
  { type: "AUDIENCE", config: {} },
];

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
  userId: string | null,
) {
  return { userId, organizationId: ORG, coupons };
}

async function operator() {
  return prisma.user.create({
    data: { email: `op-${uid()}@example.com`, role: "ADMIN", status: "ACTIVE" },
  });
}

async function customer(status: "ACTIVE" | "DISABLED" = "ACTIVE") {
  return prisma.user.create({
    data: { email: `c-${uid()}@example.com`, role: "CUSTOMER", status },
  });
}

async function savedView(ownerId: string, query: Record<string, unknown>, name = "Active buyers") {
  return prisma.savedView.create({
    data: {
      ownerId,
      resource: "users",
      name: `${name} ${uid()}`,
      query: query as Prisma.InputJsonValue,
      scope: "PRIVATE",
    },
  });
}

/** A rulebook gated on `view`'s audience, published. */
async function gatedPromotion(ownerId: string, viewId: string) {
  const rulebook = await createRulebook({
    organizationId: ORG,
    name: `RB-${uid()}`,
    draftRules: AUDIENCE_RULES as never,
  });
  await updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: viewId }, ORG, ownerId);
  const published = await publishRulebookForAdmin(rulebook.id, ORG, ownerId);
  const coupon = await makeCoupon({
    data: { code: `AUD-${uid()}`.toUpperCase(), rules: [], rulebookId: rulebook.id },
  });
  return { rulebook, version: published.version, coupon };
}

describe("M55 T55.4e — the identity predicate survives into the query (AC4)", () => {
  it("puts the id in the built query, alongside the audience and not instead of it", () => {
    const where = audienceWhere({ status: "ACTIVE" }, "user-42");

    // Over the STRUCTURE, because the failure this guards is invisible in an
    // answer: an audience that lost its `id` matches everybody, and everybody
    // includes the customer the behavioural test happens to ask about.
    const clauses = (where.AND ?? []) as Record<string, unknown>[];
    expect(Array.isArray(where.AND), "the clauses are not conjoined under AND").toBe(true);
    expect(clauses, "the identity predicate is not in the executed query").toContainEqual({
      id: "user-42",
    });
    expect(clauses).toContainEqual(expect.objectContaining({ status: "ACTIVE" }));
  });

  it("cannot lose either half to the other, whatever the audience names", () => {
    // The specific collision #560 fixed one level down: an audience naming the
    // same column the identity uses. Under `AND` both survive; spread into one
    // object, one of them would not.
    const where = audienceWhere({ status: "DISABLED", createdFrom: "2026-01-01" }, "user-7");
    const clauses = (where.AND ?? []) as Record<string, unknown>[];

    expect(clauses).toContainEqual({ id: "user-7" });
    expect(clauses.some((c) => "createdAt" in c)).toBe(true);
    expect(clauses.some((c) => c.status === "DISABLED")).toBe(true);
  });
});

describe("M55 T55.4e — in, out, and a guest (AC1, AC3)", () => {
  it("lets a customer inside the audience redeem", async () => {
    const op = await operator();
    const view = await savedView(op.id, { status: "ACTIVE" });
    const { coupon, version } = await gatedPromotion(op.id, view.id);
    const buyer = await customer("ACTIVE");

    const result = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: version.id }], buyer.id),
      LINES,
      EUR,
    );

    expect(result.discountMinor).toBe(5_000);
  });

  it("refuses one outside it, naming the audience rather than saying 'ineligible'", async () => {
    // The segment is a DATE range rather than a status, deliberately: a
    // DISABLED account never reaches the engine at all — `loadCustomer` refuses
    // it — so it would have proved the guest branch and been labelled as the
    // audience one. The outsider here is a perfectly good customer who simply
    // joined too early.
    const op = await operator();
    const view = await savedView(op.id, { createdFrom: "2026-06-01T00:00:00.000Z" });
    const { coupon, version } = await gatedPromotion(op.id, view.id);
    const outsider = await prisma.user.create({
      data: {
        email: `early-${uid()}@example.com`,
        role: "CUSTOMER",
        status: "ACTIVE",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    });

    const result = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: version.id }], outsider.id),
      LINES,
      EUR,
    );

    expect(result.discountMinor).toBe(0);
    // A distinguishable reason: the admin and the storefront can both say WHY,
    // and `coupon.ineligible_generic` would leave a customer guessing.
    expect(result.dropped[0]?.reasonKey).toBe("coupon.not_in_audience");
  });

  it("refuses a guest without erroring", async () => {
    const op = await operator();
    const view = await savedView(op.id, { status: "ACTIVE" });
    const { coupon, version } = await gatedPromotion(op.id, view.id);

    const result = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: version.id }], null),
      LINES,
      EUR,
    );

    expect(result.dropped[0]?.reasonKey).toBe("coupon.signin_to_use");
  });
});

describe("M55 T55.4e — the query is COPIED, not followed (AC2)", () => {
  it("keeps working after the saved view is deleted", async () => {
    const op = await operator();
    const view = await savedView(op.id, { status: "ACTIVE" });
    const { coupon, version } = await gatedPromotion(op.id, view.id);
    const buyer = await customer("ACTIVE");

    await prisma.savedView.delete({ where: { id: view.id } });

    const result = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: version.id }], buyer.id),
      LINES,
      EUR,
    );

    expect(result.discountMinor, "the promotion followed a reference it should have copied").toBe(
      5_000,
    );
  });

  it("survives the operator who built it leaving", async () => {
    // Deleting the operator used to take the view with it — `SavedView.owner`
    // was `onDelete: Cascade`, which is the failure D-3 exists to prevent and
    // the reason the query is copied rather than referenced. #689 changed the
    // cascade to SET NULL, so what this now proves is the stronger version of
    // the same thing: the published promotion does not care EITHER WAY, because
    // it dereferenced at publish time and never reads the view again.
    const op = await operator();
    const view = await savedView(op.id, { status: "ACTIVE" });
    const { rulebook, coupon, version } = await gatedPromotion(op.id, view.id);
    const buyer = await customer("ACTIVE");

    await prisma.user.delete({ where: { id: op.id } });

    // The row is still there, with no owner. A raw `user.delete` is not the
    // supported way to remove an account — erasure is, and it deletes PRIVATE
    // views explicitly (#689) — so this is the schema's answer rather than the
    // product's, and it is the safe one: nothing was destroyed by surprise.
    const orphan = await prisma.savedView.findUniqueOrThrow({ where: { id: view.id } });
    expect(orphan.ownerId).toBeNull();
    const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
    // The DRAFT pointer survives with the view now; what matters is below.
    expect(row.draftAudienceViewId).toBe(view.id);

    const result = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: version.id }], buyer.id),
      LINES,
      EUR,
    );
    expect(result.discountMinor, "a departing colleague broke a live promotion").toBe(5_000);
  });

  it("ignores an edit to the view made after publishing", async () => {
    const op = await operator();
    const view = await savedView(op.id, { status: "ACTIVE" });
    const { coupon, version } = await gatedPromotion(op.id, view.id);
    const buyer = await customer("ACTIVE");

    // The view now names a different segment. The published version must not
    // move — recording "saved view 7" is what this design refuses.
    await prisma.savedView.update({
      where: { id: view.id },
      data: { query: { status: "DISABLED" } },
    });

    const result = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: version.id }], buyer.id),
      LINES,
      EUR,
    );
    expect(result.discountMinor).toBe(5_000);
  });
});

describe("M55 T55.4e — what a published audience may say (AC5, AC9)", () => {
  it("refuses to publish an audience naming a dimension the resource does not expose", async () => {
    const op = await operator();
    const view = await savedView(op.id, { passwordHash: "x" });
    const rulebook = await createRulebook({
      organizationId: ORG,
      name: `RB-${uid()}`,
      draftRules: AUDIENCE_RULES as never,
    });
    await updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: view.id }, ORG, op.id);

    await expect(publishRulebookForAdmin(rulebook.id, ORG, op.id)).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "coupon.rulebook_audience_invalid",
    });
  });

  it.each(["ids", "notIds", "q"])(
    "refuses an audience naming an individual through %s (AC9)",
    async (field) => {
      // AC9's answer, and it is a REFUSAL rather than a classification change.
      // A frozen audience naming a person would make every published version a
      // record ABOUT that customer — exportable with them, erasable with them —
      // which is a large obligation to acquire by accident in exchange for a
      // feature `CUSTOMER_ALLOWLIST` already provides, visibly.
      const op = await operator();
      const view = await savedView(op.id, { [field]: "someone@example.com" });
      const rulebook = await createRulebook({
        organizationId: ORG,
        name: `RB-${uid()}`,
        draftRules: AUDIENCE_RULES as never,
      });
      await updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: view.id }, ORG, op.id);

      await expect(publishRulebookForAdmin(rulebook.id, ORG, op.id)).rejects.toMatchObject({
        messageKey: "coupon.rulebook_audience_invalid",
      });
      expect(AUDIENCE_FIELDS).not.toContain(field);
    },
  );

  it("refuses an audience whose view was filtered in a calendar (#708)", async () => {
    // The users grid takes `dateCalendar` since #708, so a view saved from it
    // can carry one. An audience is dereferenced at publish and holds its
    // query frozen: a Persian civil day would have to be read again at every
    // redemption, against a timezone setting that may have moved since. So it
    // is refused at publish, like any other key that is not a dimension, and
    // `audienceWhere` never meets a calendar it has no context for.
    const op = await operator();
    const view = await savedView(op.id, { createdFrom: "1405-01-01", dateCalendar: "persian" });
    const rulebook = await createRulebook({
      organizationId: ORG,
      name: `RB-${uid()}`,
      draftRules: AUDIENCE_RULES as never,
    });
    await updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: view.id }, ORG, op.id);

    await expect(publishRulebookForAdmin(rulebook.id, ORG, op.id)).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "coupon.rulebook_audience_invalid",
    });
    expect(AUDIENCE_FIELDS).not.toContain("dateCalendar");
  });

  it("refuses to publish an AUDIENCE rule with no audience named", async () => {
    const op = await operator();
    const rulebook = await createRulebook({
      organizationId: ORG,
      name: `RB-${uid()}`,
      draftRules: AUDIENCE_RULES as never,
    });

    // A gate with nothing to compare against refuses everybody, so publishing
    // it would ship a promotion nobody can redeem and no error to explain it.
    await expect(publishRulebookForAdmin(rulebook.id, ORG, op.id)).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "coupon.rulebook_audience_missing",
    });
  });

  it("allows the dimensions it does expose", () => {
    expect([...AUDIENCE_FIELDS].sort()).toEqual([
      "createdFrom",
      "createdTo",
      "role",
      "status",
      "updatedFrom",
      "updatedTo",
    ]);
  });
});

describe("M55 T55.4e — authoring is the operator's own view (AC7)", () => {
  it("accepts a PRIVATE view its author owns", async () => {
    const op = await operator();
    const view = await savedView(op.id, { status: "ACTIVE" });

    const updated = await updateRulebookDraftForAdmin(
      (await createRulebook({ organizationId: ORG, name: `RB-${uid()}` })).id,
      { audienceViewId: view.id },
      ORG,
      op.id,
    );

    // So `SavedViewScope` needs no change, and none is made.
    expect(updated.audienceViewId).toBe(view.id);
  });

  it("🔴 F-144: the one who publishes need not be the one who wrote it", async () => {
    const writer = await operator();
    const publisher = await operator();
    const view = await savedView(writer.id, { status: "ACTIVE" });
    const rulebook = await createRulebook({
      organizationId: ORG,
      name: `RB-${uid()}`,
      draftRules: AUDIENCE_RULES as never,
    });
    await updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: view.id }, ORG, writer.id);

    const { version } = await publishRulebookForAdmin(rulebook.id, ORG, publisher.id);
    expect(version.version).toBe(1);

    // A view deleted since the draft is still a refusal, not a promotion for nobody.
    await prisma.savedView.delete({ where: { id: view.id } });
    await expect(publishRulebookForAdmin(rulebook.id, ORG, publisher.id)).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "coupon.rulebook_audience_missing",
    });
  });

  it("refuses somebody else's view with the same answer a missing one gives", async () => {
    const mine = await operator();
    const theirs = await operator();
    const view = await savedView(theirs.id, { status: "ACTIVE" });
    const rulebook = await createRulebook({ organizationId: ORG, name: `RB-${uid()}` });

    await expect(
      updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: view.id }, ORG, mine.id),
    ).rejects.toMatchObject({ statusCode: 404, messageKey: "coupon.audience_view_not_found" });

    await expect(
      updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: "no-such-view" }, ORG, mine.id),
    ).rejects.toMatchObject({ statusCode: 404, messageKey: "coupon.audience_view_not_found" });
  });
});

describe("M55 T55.4e — an audience narrows and never widens (AC8)", () => {
  it("cannot rescue a coupon the other gates already refused", async () => {
    const op = await operator();
    const view = await savedView(op.id, { status: "ACTIVE" });
    const rulebook = await createRulebook({
      organizationId: ORG,
      name: `RB-${uid()}`,
      draftRules: [
        { type: "PERCENTAGE", config: { percent: 50 } },
        { type: "AUDIENCE", config: {} },
        // €1,000 minimum against a €100 cart.
        { type: "MIN_TOTAL", config: { cents: 100_000 } },
      ] as never,
    });
    await updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: view.id }, ORG, op.id);
    const published = await publishRulebookForAdmin(rulebook.id, ORG, op.id);
    const coupon = await makeCoupon({
      data: { code: `AUD-${uid()}`.toUpperCase(), rules: [], rulebookId: rulebook.id },
    });
    const buyer = await customer("ACTIVE");

    const result = await resolveCartDiscounts(
      subject([{ couponId: coupon.id, rulebookVersionId: published.version.id }], buyer.id),
      LINES,
      EUR,
    );

    expect(result.discountMinor).toBe(0);
    expect(result.dropped[0]?.reasonKey).toBe("coupon.min_subtotal");
  });
});

describe("M55 T55.4e — the preview states its hypothesis", () => {
  it("refuses an audience-gated draft until the operator says the customer is in it", async () => {
    const op = await operator();
    const view = await savedView(op.id, { status: "ACTIVE" });
    const rulebook = await createRulebook({
      organizationId: ORG,
      name: `RB-${uid()}`,
      draftRules: AUDIENCE_RULES as never,
    });
    await updateRulebookDraftForAdmin(rulebook.id, { audienceViewId: view.id }, ORG, op.id);

    const unstated = await previewRulebookForAdmin(
      rulebook.id,
      { currency: "EUR", lines: [{ unitPriceMinor: 10_000 }], customer: {} },
      ORG,
    );
    const stated = await previewRulebookForAdmin(
      rulebook.id,
      { currency: "EUR", lines: [{ unitPriceMinor: 10_000 }], customer: {}, inAudience: true },
      ORG,
    );

    // Which is how an operator finds out the draft gates on an audience at all.
    expect(unstated.eligible).toBe(false);
    expect(unstated.reasonKey).toBe("coupon.not_in_audience");
    expect(stated.discountMinor).toBe(5_000);
  });
});

describe("M55 T55.4e — every new string is in both catalogues", () => {
  it.each([
    "coupon.not_in_audience",
    "coupon.audience_view_not_found",
    "coupon.rulebook_audience_invalid",
    "coupon.rulebook_audience_missing",
  ])("%s is in en and fa, with the same placeholders", (key) => {
    expect(enCoupon[key]).toBeTruthy();
    expect(faCoupon[key]).toBeTruthy();
    const placeholders = (text: string) => (text.match(/\{(\w+)\}/g) ?? []).sort();
    expect(placeholders(faCoupon[key]!)).toEqual(placeholders(enCoupon[key]!));
  });
});
