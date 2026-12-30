import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { makeCoupon } from "../helpers/coupons.js";
import { createRulebook } from "../../src/repositories/coupon/coupon-rulebook.repository.js";
import { publishRulebookVersion } from "../../src/repositories/coupon/coupon-rulebook.repository.js";
import {
  previewRulebookForAdmin,
  publishRulebookForAdmin,
  updateRulebookDraftForAdmin,
} from "../../src/services/coupon/rulebook-admin.service.js";
import { resolveCartDiscounts } from "../../src/services/coupon/coupon-cart.service.js";
import { enCoupon } from "../../src/modules/commerce/messages/en/coupon.js";
import { faCoupon } from "../../src/modules/commerce/messages/fa/coupon.js";
import type { ResolvedCartLine } from "../../src/services/cart/cart-lines.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Draft, preview, publish (M55 T55.4c, #555).
 *
 * ## What each half of this file is for
 *
 * The BOUNDARY cases assert that editing a draft reaches no redemption, which
 * is the whole reason a draft exists: before this, editing a coupon's rules
 * changed what every code was worth the instant it was saved. They are written
 * as money before and money after, never as "the column changed".
 *
 * The CONCURRENCY cases stage a real race with an open transaction holding the
 * version number, because two `publishRulebookForAdmin()` calls awaited in
 * sequence would serialise and prove nothing. The property is not "one of them
 * fails" — it is that the loser is REFUSED rather than silently publishing a
 * draft its operator never read.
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

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(resetDatabase);

/** A rulebook whose draft is `rules`, with a code behind it. */
async function promotion(rules: unknown[]) {
  const rulebook = await createRulebook({
    organizationId: ORG,
    name: `RB-${uid()}`,
    draftRules: rules as never,
  });
  const coupon = await makeCoupon({
    data: { code: `C-${uid()}`.toUpperCase(), rules: rules as never, rulebookId: rulebook.id },
  });
  return { rulebook, coupon };
}

function subject(coupons: { couponId: string; rulebookVersionId?: string | null }[]) {
  return { userId: null, organizationId: ORG, coupons };
}

describe("M55 T55.4c — a draft reaches no redemption (AC1)", () => {
  it("leaves the money exactly where it was when the draft is rewritten", async () => {
    const { rulebook, coupon } = await promotion(GENEROUS);
    const published = await publishRulebookForAdmin(rulebook.id, ORG, null);
    const attached = [{ couponId: coupon.id, rulebookVersionId: published.version.id }];

    const before = await resolveCartDiscounts(subject(attached), LINES, EUR);
    await updateRulebookDraftForAdmin(rulebook.id, { draftRules: STINGY }, ORG);
    const after = await resolveCartDiscounts(subject(attached), LINES, EUR);

    // The figure, not a flag: 50% of €100, and a draft edit that would have
    // made it €10 if drafts were live.
    expect(before.discountMinor).toBe(5_000);
    expect(after.discountMinor, "a draft edit changed a live discount").toBe(5_000);
  });

  it("does not move the published version either", async () => {
    // The premise of the case above. Without it, "the money did not move" would
    // also pass against an implementation where publishing did nothing at all.
    const { rulebook } = await promotion(GENEROUS);
    const published = await publishRulebookForAdmin(rulebook.id, ORG, null);

    await updateRulebookDraftForAdmin(rulebook.id, { draftRules: STINGY }, ORG);

    const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
    expect(row.publishedVersionId).toBe(published.version.id);
    const version = await prisma.couponRulebookVersion.findUniqueOrThrow({
      where: { id: published.version.id },
    });
    expect(version.rules).toEqual(GENEROUS);
    // And the draft really did change — otherwise this file would be asserting
    // that a no-op is harmless.
    expect(row.draftRules).toEqual(STINGY);
  });
});

describe("M55 T55.4c — the version and the pointer are one act (AC2)", () => {
  it("moves the pointer to the version it just wrote", async () => {
    const { rulebook } = await promotion(GENEROUS);
    const { version } = await publishRulebookForAdmin(rulebook.id, ORG, null);

    const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
    expect(row.publishedVersionId).toBe(version.id);
    expect(version.version).toBe(1);
  });

  it("writes NO version when the pointer cannot move", async () => {
    // The forced failure, and it is a real one rather than a mock: the pointer
    // swap is narrowed to the acting organisation, so publishing another
    // organisation's rulebook fails on the SECOND write with the first already
    // issued. A version row surviving that is exactly the state the transaction
    // exists to make impossible — an operator's promotion recorded as published
    // with nothing pointing at it.
    const { rulebook } = await promotion(GENEROUS);
    const stranger = await prisma.organization.create({
      data: { key: `stranger-${uid()}`, name: "Stranger" },
    });

    await expect(
      publishRulebookVersion({
        rulebookId: rulebook.id,
        organizationId: stranger.id,
        rules: GENEROUS as never,
      }),
    ).rejects.toMatchObject({ messageKey: "coupon.rulebook_not_found" });

    const versions = await prisma.couponRulebookVersion.findMany({
      where: { rulebookId: rulebook.id },
    });
    expect(
      versions,
      "a version row survived a publish whose pointer swap failed — the two are not one transaction",
    ).toEqual([]);
    const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
    expect(row.publishedVersionId).toBeNull();
  });
});

describe("M55 T55.4c — two publishes, one winner (AC3, AC4)", () => {
  it("refuses the loser, naming the version that won", async () => {
    const { rulebook } = await promotion(GENEROUS);

    // The open-transaction recipe. Two awaited calls would serialise and both
    // succeed, proving only that the code runs twice; this holds version 1
    // UNCOMMITTED so the publish under test blocks on the unique index and
    // discovers the collision the way a real second operator would.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.couponRulebookVersion.create({
          data: {
            organizationId: ORG,
            rulebookId: rulebook.id,
            version: 1,
            rules: STINGY as never,
          },
        });
        await gate;
      },
      { timeout: 20_000, maxWait: 20_000 },
    );

    await delay(200); // the holder's insert has landed and is uncommitted
    const loser = publishRulebookForAdmin(rulebook.id, ORG, null);
    await delay(200); // the loser is now blocked on the index, not racing it
    release();
    await holder;

    await expect(loser).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "coupon.rulebook_version_taken",
      // The number it lost to, read back rather than assumed: an operator told
      // "somebody beat you" with no version to look at cannot act on it.
      messageParams: { version: 1 },
    });

    const versions = await prisma.couponRulebookVersion.findMany({
      where: { rulebookId: rulebook.id },
    });
    expect(versions, "two publishes produced two versions of one number").toHaveLength(1);
    expect(versions[0]?.rules).toEqual(STINGY);

    // AC2's other direction, and the only place it can be staged: the loser's
    // VERSION insert is what failed, and its pointer swap must have gone with
    // it. The winner here is a bare insert holding the number, so nothing has
    // legitimately moved the pointer either — it is still null.
    const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
    expect(row.publishedVersionId, "a publish whose version failed moved the pointer anyway").toBe(
      null,
    );
  });

  it("numbers versions 1, 2, 3 with no gap", async () => {
    const { rulebook } = await promotion(GENEROUS);
    const numbers: number[] = [];
    for (let i = 0; i < 3; i++) {
      const { version } = await publishRulebookForAdmin(rulebook.id, ORG, null);
      numbers.push(version.version);
    }
    expect(numbers).toEqual([1, 2, 3]);
  });

  it("holds the unique index under its name, over exactly these two columns", async () => {
    // The behavioural case above proves the index refuses the duplicate; this
    // pins its definition. A plain `CREATE INDEX` in the baseline would still
    // sort versions and would let a new database hold two version 1s. Read
    // from the catalogue since the squash (M73 T73.6): the test database is
    // rebuilt when the baseline changes, so an edit reaches it.
    const rows = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
       WHERE tablename = 'coupon_rulebook_versions'
         AND indexname = 'coupon_rulebook_versions_rulebook_id_version_key'`;
    expect(rows.map((row) => row.indexdef)).toEqual([
      "CREATE UNIQUE INDEX coupon_rulebook_versions_rulebook_id_version_key " +
        "ON public.coupon_rulebook_versions USING btree (rulebook_id, version)",
    ]);
  });
});

describe("M55 T55.4c — a draft may be invalid, a version may not (AC5)", () => {
  it("saves a draft naming a rule type that does not exist", async () => {
    const { rulebook } = await promotion(GENEROUS);
    const bad = [{ type: "NOT_A_RULE", config: {} }];

    const updated = await updateRulebookDraftForAdmin(rulebook.id, { draftRules: bad }, ORG);

    expect(updated.draftRules).toEqual(bad);
    const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
    expect(row.draftRules, "an operator could not save half-finished work").toEqual(bad);
  });

  it("refuses to publish it, naming the index and the type", async () => {
    const { rulebook } = await promotion(GENEROUS);
    await updateRulebookDraftForAdmin(
      rulebook.id,
      { draftRules: [{ type: "PERCENTAGE", config: { percent: 10 } }, { type: "NOT_A_RULE" }] },
      ORG,
    );

    await expect(publishRulebookForAdmin(rulebook.id, ORG, null)).rejects.toMatchObject({
      statusCode: 400,
      messageKey: "coupon.rulebook_draft_invalid",
    });

    const versions = await prisma.couponRulebookVersion.findMany({
      where: { rulebookId: rulebook.id },
    });
    expect(versions, "an invalid draft was published").toEqual([]);
  });

  it("names WHICH rule is wrong, because a draft has many", async () => {
    const { rulebook } = await promotion(GENEROUS);
    await updateRulebookDraftForAdmin(
      rulebook.id,
      { draftRules: [{ type: "PERCENTAGE", config: { percent: 10 } }, { type: "NOT_A_RULE" }] },
      ORG,
    );

    const error = await publishRulebookForAdmin(rulebook.id, ORG, null).catch((e: unknown) => e);
    expect((error as { messageTerms?: unknown }).messageTerms).toEqual({
      reason: {
        key: "coupon.rule_type_unknown",
        params: { index: 1, type: "NOT_A_RULE", place: 2 },
      },
    });
    // And by key, at its place in the draft (#222).
    expect((error as { details?: unknown }).details).toEqual({
      fields: { "draftRules[1].type": "coupon.rule_type_unknown" },
      fieldParams: { "draftRules[1].type": { index: 1, type: "NOT_A_RULE" } },
    });
  });
});

describe("M55 T55.4c — the preview reads the draft (AC6)", () => {
  it("evaluates the DRAFT, not the published version", async () => {
    const { rulebook } = await promotion(GENEROUS);
    await publishRulebookForAdmin(rulebook.id, ORG, null);
    await updateRulebookDraftForAdmin(rulebook.id, { draftRules: STINGY }, ORG);

    const preview = await previewRulebookForAdmin(
      rulebook.id,
      { currency: "EUR", lines: [{ unitPriceMinor: 10_000 }] },
      ORG,
    );

    // €10 of €100, which is the DRAFT. The published version would say €50, so
    // this assertion cannot pass against a preview that read the live rules.
    expect(preview.eligible).toBe(true);
    expect(preview.discountMinor).toBe(1_000);
  });

  it("previews an INVALID draft rather than refusing it", async () => {
    const { rulebook } = await promotion(GENEROUS);
    await updateRulebookDraftForAdmin(rulebook.id, { draftRules: [{ type: "NOPE" }] }, ORG);

    const preview = await previewRulebookForAdmin(
      rulebook.id,
      { currency: "EUR", lines: [{ unitPriceMinor: 10_000 }] },
      ORG,
    );

    // This is how an operator finds out what publish will refuse, before they
    // press publish.
    expect(preview.eligible).toBe(false);
    expect(preview.reasonKey).toBe("coupon.unknown_rule");
    expect(preview.reasonParams).toEqual({ type: "NOPE" });
    expect(preview.discountMinor).toBe(0);
  });
});

describe("M55 T55.4c — every new string is in both catalogues (AC9)", () => {
  it.each(["coupon.rulebook_draft_invalid", "coupon.rulebook_version_taken"])(
    "%s is in en and fa, with the same placeholders",
    (key) => {
      expect(enCoupon[key]).toBeTruthy();
      expect(faCoupon[key]).toBeTruthy();
      const placeholders = (text: string) => (text.match(/\{(\w+)\}/g) ?? []).sort();
      expect(placeholders(faCoupon[key]!)).toEqual(placeholders(enCoupon[key]!));
    },
  );
});
