import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  assertRulebookInOrganization,
  createRulebook,
  createRulebookVersion,
  updateRulebookVersionRules,
} from "../../src/repositories/coupon/coupon-rulebook.repository.js";
import { createCoupon, updateCoupon } from "../../src/repositories/coupon/coupon.repository.js";
import { expandAlias } from "../../src/services/authz/legacy-aliases.js";
import { grantCovers } from "../../src/services/authz/actions.js";
import { capabilitiesOfSystemRole, roleGranting } from "../helpers/actors.js";

/**
 * Coupon rulebooks (M55 T55.4a, #555, #687): the column every coupon points
 * through, the organisation a coupon and its rulebook share, a published
 * version's immutability, and the capability that publishes one.
 *
 * The migration that gave every existing coupon a rulebook was a backfill of
 * rows a fresh install never has, and the squash removed it (M73 T73.6,
 * D73.6); its cases were retired with it. What it left in the schema is
 * asserted against the catalogue.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

beforeEach(resetDatabase);

/** Rules with enough shape that a near-miss copy would be visible. */
const RICH_RULES = [
  { type: "min_subtotal", config: { cents: 5000 } },
  { type: "percent_off", config: { percent: 12.5 } },
  { type: "allowed_countries", config: { in: ["IT", "DE", "FR"] } },
];

describe("M55 T55.4a — the schema a coupon's rulebook stands on (AC3, AC4)", () => {
  it("leaves the column NOT NULL in the live schema", async () => {
    const rows = await prisma.$queryRaw<{ is_nullable: string }[]>`
      SELECT is_nullable FROM information_schema.columns
       WHERE table_name = 'coupons' AND column_name = 'rulebook_id'`;
    expect(rows[0]?.is_nullable).toBe("NO");
  });

  it("keeps coupons.rules, so a rollback loses no promotion (AC3)", async () => {
    const rows = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_name = 'coupons' AND column_name = 'rules'`;
    expect(rows).toHaveLength(1);
  });
});

describe("M55 T55.4a — a coupon and its rulebook share an organisation (AC5)", () => {
  async function otherOrgRulebook() {
    const org = await prisma.organization.create({ data: { key: `x-${uid()}`, name: "X" } });
    return createRulebook({ organizationId: org.id, name: "Theirs" });
  }

  it("refuses to create a coupon against another organisation's rulebook", async () => {
    const theirs = await otherOrgRulebook();
    await expect(
      createCoupon({
        organizationId: "org_root",
        code: `CROSS-${uid()}`,
        rules: [],
        rulebookId: theirs.id,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(await prisma.coupon.count({ where: { rulebookId: theirs.id } })).toBe(0);
  });

  it("refuses to MOVE a coupon onto another organisation's rulebook", async () => {
    const theirs = await otherOrgRulebook();
    const mine = await createCoupon({
      organizationId: "org_root",
      code: `MINE-${uid()}`,
      rules: [],
    });

    await expect(
      updateCoupon(mine.id, "org_root", { rulebookId: theirs.id }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    const after = await prisma.coupon.findUniqueOrThrow({ where: { id: mine.id } });
    expect(after.rulebookId, "the coupon was moved to another organisation").not.toBe(theirs.id);
  });

  it("answers 404 the same way for a rulebook that does not exist at all", async () => {
    // The premise: the refusal above is not evidence that the id was rejected
    // FOR being another organisation's — both answers must be identical, or the
    // difference confirms that an id exists somewhere.
    await expect(assertRulebookInOrganization("rb_nonexistent", "org_root")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("allows a rulebook in the caller's own organisation", async () => {
    const mine = await createRulebook({ organizationId: "org_root", name: "Mine" });
    const coupon = await createCoupon({
      organizationId: "org_root",
      code: `OK-${uid()}`,
      rules: [],
      rulebookId: mine.id,
    });
    expect(coupon.rulebookId).toBe(mine.id);
  });

  /**
   * The same pair again, asked from a NON-root organisation (#826).
   *
   * Every case above was written against `org_root`, which is what both
   * hard-coded constants in `coupon.repository.ts` happened to be — so the
   * whole block was green while the create wrote its row into root and the
   * move checked its rulebook against root. Root is the one organisation in
   * which the constant and the correct answer are the same value, and it is
   * the organisation every fixture reached for.
   */
  it("mints a non-root organisation's coupon against ITS rulebook, and moves it onto another of its own", async () => {
    const org = await prisma.organization.create({ data: { key: `n-${uid()}`, name: "N" } });
    const first = await createRulebook({ organizationId: org.id, name: "Spring" });
    const second = await createRulebook({ organizationId: org.id, name: "Summer" });

    const coupon = await createCoupon({
      organizationId: org.id,
      code: `OWN-${uid()}`,
      rules: [],
      rulebookId: first.id,
    });
    expect(coupon.organizationId).toBe(org.id);

    await updateCoupon(coupon.id, org.id, { rulebookId: second.id });
    expect((await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).rulebookId).toBe(
      second.id,
    );
  });

  it("refuses that same organisation ROOT's rulebook, in both directions (#826)", async () => {
    const org = await prisma.organization.create({ data: { key: `n-${uid()}`, name: "N" } });
    const rootBook = await createRulebook({ organizationId: "org_root", name: "Root" });

    await expect(
      createCoupon({
        organizationId: org.id,
        code: `RB-${uid()}`,
        rules: [],
        rulebookId: rootBook.id,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });

    const mine = await createCoupon({ organizationId: org.id, code: `RB2-${uid()}`, rules: [] });
    await expect(updateCoupon(mine.id, org.id, { rulebookId: rootBook.id })).rejects.toMatchObject({
      statusCode: 404,
    });

    // The rulebook minted for a code that named none belongs to the same
    // organisation as the code — it was written into root as well.
    const auto = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: mine.rulebookId } });
    expect(auto.organizationId).toBe(org.id);
  });
});

describe("M55 T55.4a — a published version is immutable (AC10)", () => {
  it("refuses an edit and names the version", async () => {
    const rulebook = await createRulebook({ organizationId: "org_root", name: "Summer" });
    const version = await createRulebookVersion({
      rulebookId: rulebook.id,
      organizationId: "org_root",
      rules: RICH_RULES,
    });

    // The refusal NAMES the version, in the params rather than in a hardcoded
    // sentence — an operator who is told "conflict" has to go and find out
    // which of a rulebook's versions refused them.
    let thrown: unknown;
    try {
      updateRulebookVersionRules(version.id);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      statusCode: 409,
      messageKey: "coupon.rulebook_version_immutable",
      messageParams: { version: version.id },
    });
  });

  it("numbers versions from 1 and refuses two with the same number", async () => {
    const rulebook = await createRulebook({ organizationId: "org_root", name: "Summer" });
    const first = await createRulebookVersion({
      rulebookId: rulebook.id,
      organizationId: "org_root",
      rules: [],
    });
    const second = await createRulebookVersion({
      rulebookId: rulebook.id,
      organizationId: "org_root",
      rules: RICH_RULES,
    });

    expect([first.version, second.version]).toEqual([1, 2]);
    // The unique index is what makes the derived number safe under two
    // concurrent publishes: both compute the same next one, and one commits.
    await expect(
      prisma.couponRulebookVersion.create({
        data: { organizationId: "org_root", rulebookId: rulebook.id, version: 2, rules: [] },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("refuses to delete a rulebook that codes still point at", async () => {
    const coupon = await createCoupon({
      organizationId: "org_root",
      code: `KEEP-${uid()}`,
      rules: [],
    });
    await expect(
      prisma.couponRulebook.delete({ where: { id: coupon.rulebookId } }),
    ).rejects.toMatchObject({ code: "P2003" });
  });
});

describe("M55 T55.4a — an operator can actually HOLD coupons.publish (AC8, AC9)", () => {
  it("expands a real capability into a grant that covers the permission", () => {
    // NOT an assertion that the string is in a catalog. A fine-grained
    // permission no capability expands to is a gate nobody can pass, and it is
    // indistinguishable from one that works until somebody needs to pass it.
    const grants = expandAlias("coupon_publish:manage");
    expect(
      grants.some((grant) => grantCovers(grant, "coupons.publish.create")),
      `coupon_publish:manage expands to [${grants.join(", ")}], none of which covers the permission`,
    ).toBe(true);
  });

  it("is held by a role a test can actually build", () => {
    // `roleGranting` throws rather than returning an over-privileged role, so
    // this failing means no shipped role holds the capability — the state the
    // grant migration exists to prevent.
    //
    // That a MIGRATION grants it, rather than only the spec declaring it, is
    // `system-roles.test.ts` — deliberately not re-asserted here: this file
    // truncates, and `role_capabilities` after a truncation says nothing about
    // what the migration wrote.
    const roleKey = roleGranting(["coupon_publish:manage"]);
    expect(capabilitiesOfSystemRole(roleKey)).toContain("coupon_publish:manage");
  });

  it("is NOT covered by coupons:manage — drafting is not publishing", () => {
    // The separation is the whole point of the new resource: `grantCovers`
    // matches segment-wise, so a two-segment `coupons.*` can never cover a
    // three-segment `coupons.publish.create`.
    for (const grant of expandAlias("coupons:manage")) {
      expect(
        grantCovers(grant, "coupons.publish.create"),
        `${grant} covers publishing, so drafting and publishing are one right`,
      ).toBe(false);
    }
  });
});
