import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { createRulebook } from "../../src/repositories/coupon/coupon-rulebook.repository.js";
import { createCouponsOnRulebook } from "../../src/repositories/coupon/coupon.repository.js";
import {
  publishRulebookForAdmin,
  updateRulebookDraftForAdmin,
} from "../../src/services/coupon/rulebook-admin.service.js";
import { resolveCartDiscounts } from "../../src/services/coupon/coupon-cart.service.js";
import {
  createDivision,
  reparentDivision,
} from "../../src/repositories/geo/division.repository.js";
import { deleteDivisionForAdmin } from "../../src/services/geo/division-admin.service.js";
import type { ResolvedCartLine } from "../../src/services/cart/cart-lines.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A destination promotion, frozen (M54 T54.7 AC 4 and AC 5).
 *
 * The gate itself is unit-tested — that is what the registry seam buys. Two
 * things cross a boundary a unit test cannot:
 *
 * **Freezing (AC 4).** A published version carries the rules as they were. If
 * somebody later reorganises the tree, a coupon already sold must keep meaning
 * what it meant. That is a property of `CouponRulebookVersion`, and only an
 * integration test can move a tree under a frozen rule and re-evaluate it.
 *
 * **Deleting a place a promotion names (AC 5).** The declared answer is that it
 * is REFUSED. The alternative is the silent one: the frozen rule keeps an id
 * that resolves to nothing, and every code behind that promotion stops applying
 * with no error and nothing for an operator to read.
 */

const EUR = { code: "EUR", minorUnit: 2 };
const ORG = "org_root";
const uid = () => Math.random().toString(36).slice(2, 10);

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

/** Iran → Tehran province → Tehran city, plus a second province to move into. */
async function tree() {
  const country = await createDivision({ name: "Iran", level: "COUNTRY" }, null);
  const tehran = await createDivision({ name: "Tehran", level: "PROVINCE" }, country);
  const isfahan = await createDivision({ name: "Isfahan", level: "PROVINCE" }, country);
  const city = await createDivision({ name: "Tehran City", level: "CITY" }, tehran);
  return { country, tehran, isfahan, city };
}

/** A published promotion: free shipping, but only to these places. */
async function campaign(divisionIds: string[]) {
  const rules = [
    { type: "SHIP_TO_DIVISION", config: { divisionIds } },
    { type: "FREE_SHIPPING", config: {} },
    { type: "PERCENTAGE", config: { percent: 10 } },
  ];
  const rulebook = await createRulebook({
    organizationId: ORG,
    name: `RB-${uid()}`,
    draftRules: rules as never,
  });
  const published = await publishRulebookForAdmin(rulebook.id, ORG, null);
  const [coupon] = await createCouponsOnRulebook({
    rulebookId: rulebook.id,
    organizationId: ORG,
    codes: [`SHIP-${uid()}`],
  });
  return { rulebook, version: published.version, coupon: coupon! };
}

/** A buyer whose default address sits in `divisionId` — the cart's destination. */
async function buyerIn(divisionId: string) {
  const user = await prisma.user.create({ data: { email: `buyer-${uid()}@x.com` } });
  await prisma.address.create({
    data: {
      userId: user.id,
      firstName: "Sara",
      lastName: "Ahmadi",
      address1: "Vali Asr 1",
      city: "Tehran",
      zip: "1001234567",
      countryCode: "IR",
      isDefault: true,
      divisionId,
    },
  });
  return user;
}

function subject(userId: string | null, couponId: string, rulebookVersionId: string) {
  return { userId, organizationId: ORG, coupons: [{ couponId, rulebookVersionId }] };
}

describe("a destination promotion, frozen (M54 T54.7)", () => {
  it("applies to a buyer inside the named place, resolved from their address", async () => {
    const { tehran, city } = await tree();
    const { coupon, version } = await campaign([tehran.id]);
    const user = await buyerIn(city.id);

    // The end-to-end proof that the path is RESOLVED and reaches the gate: the
    // buyer is in a city, the promotion names the province above it.
    const result = await resolveCartDiscounts(subject(user.id, coupon.id, version.id), LINES, EUR);
    expect(result.dropped).toEqual([]);
    expect(result.discountMinor).toBe(1_000);
    expect(result.freeShipping).toBe(true);
  });

  it("drops for a buyer outside it, with the destination reason", async () => {
    const { tehran, isfahan } = await tree();
    const { coupon, version } = await campaign([tehran.id]);
    const user = await buyerIn(isfahan.id);

    const result = await resolveCartDiscounts(subject(user.id, coupon.id, version.id), LINES, EUR);
    expect(result.discountMinor).toBe(0);
    expect(result.dropped[0]?.reasonKey).toBe("coupon.wrong_destination");
  });

  it("AC3 — a guest, who has no address at all, is refused rather than passed", async () => {
    const { tehran } = await tree();
    const { coupon, version } = await campaign([tehran.id]);

    // Not "wrong destination" — "we do not know your destination". Different
    // things to tell somebody, and the difference is what stops the refusal
    // being read as a bug and "fixed" into a pass.
    const result = await resolveCartDiscounts(subject(null, coupon.id, version.id), LINES, EUR);
    expect(result.discountMinor).toBe(0);
    expect(result.dropped[0]?.reasonKey).toBe("coupon.destination_unknown");
  });

  // --- AC 4: the tree moves, the promotion does not ------------------------

  it("AC4 — reorganising the tree does not retroactively change what a published version means", async () => {
    const { tehran, isfahan, city } = await tree();
    const { coupon, version } = await campaign([tehran.id]);
    const user = await buyerIn(city.id);

    expect(
      (await resolveCartDiscounts(subject(user.id, coupon.id, version.id), LINES, EUR))
        .discountMinor,
    ).toBe(1_000);

    // An operator reorganises: Tehran City is moved under Isfahan. The frozen
    // rule still names Tehran province, and the buyer is now genuinely outside
    // it — so the coupon stops applying, and it stops applying because the
    // WORLD changed, not because the promotion did.
    await reparentDivision(city, isfahan);
    const after = await resolveCartDiscounts(subject(user.id, coupon.id, version.id), LINES, EUR);
    expect(after.discountMinor).toBe(0);
    expect(after.dropped[0]?.reasonKey).toBe("coupon.wrong_destination");

    // And the version itself is byte-identical: the rules a code was sold under
    // are the rules it is still judged by (AC 4).
    const frozen = await prisma.couponRulebookVersion.findUniqueOrThrow({
      where: { id: version.id },
    });
    expect(JSON.stringify(frozen.rules)).toContain(tehran.id);
  });

  it("AC4 — publishing a new version leaves the old one saying what it said", async () => {
    const { tehran, isfahan, city } = await tree();
    const { rulebook, coupon, version } = await campaign([tehran.id]);
    const user = await buyerIn(city.id);

    // The promotion is re-aimed at Isfahan and republished. A code still
    // attached to version 1 keeps version 1's meaning.
    await updateRulebookDraftForAdmin(
      rulebook.id,
      {
        draftRules: [
          { type: "SHIP_TO_DIVISION", config: { divisionIds: [isfahan.id] } },
          { type: "PERCENTAGE", config: { percent: 10 } },
        ],
      },
      ORG,
    );
    const second = await publishRulebookForAdmin(rulebook.id, ORG, null);
    expect(second.version.id).not.toBe(version.id);

    const stillV1 = await resolveCartDiscounts(subject(user.id, coupon.id, version.id), LINES, EUR);
    expect(stillV1.discountMinor).toBe(1_000);
  });

  // --- AC 5: the place a live promotion names ------------------------------

  it("AC5 — a place a published promotion names cannot be deleted, and the refusal says why", async () => {
    const { tehran, city } = await tree();
    await campaign([tehran.id]);

    // `tehran` still contains `city`, so remove that first — otherwise this
    // would be the has-children refusal wearing the other one's name, which is
    // the overlapping-guard trap.
    await deleteDivisionForAdmin(city.id);

    // The KEY, not the status: `geo.has_children` is also a 400, and the two
    // refusals mean opposite things to the operator reading them.
    await expect(deleteDivisionForAdmin(tehran.id)).rejects.toMatchObject({
      messageKey: "geo.named_by_promotion",
    });
    expect(await prisma.division.findUnique({ where: { id: tehran.id } })).not.toBeNull();
  });

  it("🔴 #349 — published again without the place, the promotion lets it go; until then it is named", async () => {
    const { tehran, isfahan, city } = await tree();
    const { rulebook } = await campaign([tehran.id]);
    await deleteDivisionForAdmin(city.id);
    await expect(deleteDivisionForAdmin(tehran.id)).rejects.toMatchObject({
      messageKey: "geo.named_by_promotion",
      messageParams: { promotions: rulebook.name },
      details: { promotions: [{ id: rulebook.id, name: rulebook.name }] },
    });

    // The older version still names it, and nothing can change that.
    await updateRulebookDraftForAdmin(
      rulebook.id,
      {
        draftRules: [
          { type: "SHIP_TO_DIVISION", config: { divisionIds: [isfahan.id] } },
          { type: "PERCENTAGE", config: { percent: 10 } },
        ],
      },
      ORG,
    );
    await publishRulebookForAdmin(rulebook.id, ORG, null);
    await expect(deleteDivisionForAdmin(tehran.id)).resolves.toBeUndefined();
    await expect(deleteDivisionForAdmin(isfahan.id)).rejects.toMatchObject({
      messageKey: "geo.named_by_promotion",
    });
  });

  it("AC5 — a place NO published promotion names deletes normally", async () => {
    const { tehran, isfahan, city } = await tree();
    await campaign([tehran.id]);
    await deleteDivisionForAdmin(city.id);

    // The guard is narrow: it refuses the place the promotion actually names
    // and nothing else. A rule that refused every delete once any promotion
    // existed would be indistinguishable from a broken query.
    await expect(deleteDivisionForAdmin(isfahan.id)).resolves.toBeUndefined();
  });

  it("AC5 — a DRAFT naming a place does not lock it, because a draft promises nobody anything", async () => {
    const { tehran, city } = await tree();
    await deleteDivisionForAdmin(city.id);
    await createRulebook({
      organizationId: ORG,
      name: `RB-${uid()}`,
      draftRules: [{ type: "SHIP_TO_DIVISION", config: { divisionIds: [tehran.id] } }] as never,
    });

    await expect(deleteDivisionForAdmin(tehran.id)).resolves.toBeUndefined();
  });
});
