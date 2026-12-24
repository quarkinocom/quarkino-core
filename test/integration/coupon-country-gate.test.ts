import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { createRulebook } from "../../src/repositories/coupon/coupon-rulebook.repository.js";
import { createCouponsOnRulebook } from "../../src/repositories/coupon/coupon.repository.js";
import { publishRulebookForAdmin } from "../../src/services/coupon/rulebook-admin.service.js";
import { resolveCartDiscounts } from "../../src/services/coupon/coupon-cart.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import type { ResolvedCartLine } from "../../src/services/cart/cart-lines.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A country-restricted promotion is actually restricted (#746).
 *
 * ## Why this is an integration test and not another unit one
 *
 * The gate was never the broken part. `engine.test.ts` exercised it with a
 * destination and it behaved correctly every time — while no production caller
 * ever gave it one. The defect lived in the wiring between
 * `resolveCartDiscounts` and the gate, which is precisely the seam a unit test
 * of the gate cannot see, and it survived for as long as it did BECAUSE the
 * unit test looked complete.
 *
 * So everything here goes through `resolveCartDiscounts`: a real rulebook, a
 * real published version, a real coupon, and a destination that has to be
 * resolved rather than handed over.
 */

const ORG = ROOT_ORGANIZATION_ID;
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
const EUR = { code: "EUR", minorUnit: 2 } as never;

beforeEach(resetDatabase);

/** A published promotion for these countries only. */
async function campaign(countries: string[]) {
  const rulebook = await createRulebook({
    organizationId: ORG,
    name: `RB-${uid()}`,
    draftRules: [
      { type: "COUNTRY", config: { in: countries } },
      { type: "PERCENTAGE", config: { percent: 10 } },
    ] as never,
  });
  const published = await publishRulebookForAdmin(rulebook.id, ORG, null);
  const [coupon] = await createCouponsOnRulebook({
    rulebookId: rulebook.id,
    organizationId: ORG,
    codes: [`GEO-${uid()}`],
  });
  return { version: published.version, coupon: coupon! };
}

/** A buyer whose DEFAULT address is in `countryCode` — what checkout pre-fills. */
async function buyerIn(countryCode: string) {
  const user = await prisma.user.create({ data: { email: `b-${uid()}@x.com` } });
  await prisma.address.create({
    data: {
      userId: user.id,
      firstName: "Sara",
      lastName: "Ahmadi",
      address1: "Via Roma 1",
      city: "Rome",
      zip: "00100",
      countryCode,
      isDefault: true,
    },
  });
  return user;
}

const subject = (userId: string | null, couponId: string, rulebookVersionId: string) => ({
  userId,
  organizationId: ORG,
  coupons: [{ couponId, rulebookVersionId }],
});

describe("a country-restricted promotion is restricted (#746)", () => {
  it("🔴 refuses a buyer OUTSIDE the named country — the defect, stated as a test", async () => {
    // On `main` before this, the coupon applied. The gate was reached with
    // `destinationCountry: null` (hard-coded at the only real builder) and null
    // meant allow, so every country-restricted promotion on the instance was
    // claimable by anyone anywhere.
    const { coupon, version } = await campaign(["IT"]);
    const user = await buyerIn("US");

    const result = await resolveCartDiscounts(subject(user.id, coupon.id, version.id), LINES, EUR);

    expect(result.applied, "a US buyer took an Italy-only discount").toHaveLength(0);
    expect(result.dropped[0]?.reasonKey).toBe("coupon.wrong_destination");
    expect(result.discountMinor).toBe(0);
  });

  it("applies for a buyer inside it, resolved from their default address", async () => {
    // The other half, and the one that makes the refusal above meaningful: a
    // gate that refused everybody would also pass the test above.
    const { coupon, version } = await campaign(["IT"]);
    const user = await buyerIn("IT");

    const result = await resolveCartDiscounts(subject(user.id, coupon.id, version.id), LINES, EUR);

    expect(result.applied).toHaveLength(1);
    expect(result.discountMinor).toBe(1_000);
  });

  it("a stated destination beats the buyer's default address", async () => {
    // The order desk knows where the parcel is actually going, and a customer
    // buying a gift for another country is the ordinary case. The desk's answer
    // must win over whichever address the buyer happens to have marked default.
    const { coupon, version } = await campaign(["IT"]);
    const user = await buyerIn("US");

    const result = await resolveCartDiscounts(subject(user.id, coupon.id, version.id), LINES, EUR, {
      countryCode: "it",
    });

    // Case-insensitively, because an address column is whatever was typed.
    expect(result.applied).toHaveLength(1);
  });

  it("refuses a guest, with a reason they can act on", async () => {
    // A guest has no address and therefore no destination. The refusal is
    // deliberate — an unasked question is not a passed one — and the reason is
    // its own key, because "add an address" and "this is not for your country"
    // are different things to be told.
    const { coupon, version } = await campaign(["IT"]);

    const result = await resolveCartDiscounts(subject(null, coupon.id, version.id), LINES, EUR);

    expect(result.applied).toHaveLength(0);
    expect(result.dropped[0]?.reasonKey).toBe("coupon.destination_unknown");
  });

  it("a promotion with no COUNTRY rule never asks, and is unaffected", async () => {
    // The predicate pays for itself: no destination rule, no address query, and
    // a guest is not refused for a question nobody asked.
    const rulebook = await createRulebook({
      organizationId: ORG,
      name: `RB-${uid()}`,
      draftRules: [{ type: "PERCENTAGE", config: { percent: 10 } }] as never,
    });
    const published = await publishRulebookForAdmin(rulebook.id, ORG, null);
    const [coupon] = await createCouponsOnRulebook({
      rulebookId: rulebook.id,
      organizationId: ORG,
      codes: [`ANY-${uid()}`],
    });

    const result = await resolveCartDiscounts(
      subject(null, coupon!.id, published.version.id),
      LINES,
      EUR,
    );

    expect(result.applied).toHaveLength(1);
  });
});
