import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { RELATED_SUPPORT_FLOOR, recomputeRelatedEntries, relatedEntriesFor } =
  await import("../../src/services/content/related-entries.service.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { activate } = await import("../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../src/lib/cache/entitlement-cache.js");
const { ENTRY_ENTITLEMENT_FIELD } = await import("../../src/services/membership/content-gate.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/** Related entries, round 2 of #14: F-391 (the reader's language), F-392 (entitlements per organisation). */
let typeId: string;
let seq = 0;

beforeEach(async () => {
  await resetDatabase();
  await bustEntitlements();
  typeId = (
    await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    })
  ).id;
  seq = 0;
});

const makeEntry = async (
  extra: { locale?: string; group?: string; organizationId?: string; data?: object } = {},
) => {
  seq += 1;
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title: `Entry ${seq}`,
      slug: `entry-${seq}`,
      urlEncode: `entry-${seq}`,
      locale: extra.locale ?? "en",
      ...(extra.group ? { translationGroupId: extra.group } : {}),
      ...(extra.organizationId ? { organizationId: extra.organizationId } : {}),
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: extra.data ?? {},
    },
  });
};

async function relate(subject: string, others: { id: string; weight: number }[]) {
  for (const { id, weight } of others) {
    for (let i = 0; i < RELATED_SUPPORT_FLOOR + weight; i++) {
      seq += 1;
      const user = await prisma.user.create({ data: { email: `reader-${seq}@example.com` } });
      for (const target of [subject, id]) {
        await prisma.userRelation.create({
          data: { userId: user.id, targetType: "entry", targetId: target, type: "favourite" },
        });
      }
    }
  }
  await recomputeRelatedEntries();
}

describe("relatedEntriesFor — F-391: the reader's language", () => {
  it("🔴 F-391: a related entry is shown as its sister in the reader's language, where one exists", async () => {
    const subject = await makeEntry({ locale: "fa" });
    const english = await makeEntry({ locale: "en" });
    const persian = await makeEntry({ locale: "fa", group: english.translationGroupId });
    const lonely = await makeEntry({ locale: "en" });
    await relate(subject.id, [
      { id: english.id, weight: 2 },
      { id: lonely.id, weight: 0 },
    ]);
    const asPersian = (await relatedEntriesFor(subject.id, null, undefined, null, "fa")).map(
      (r) => r.id,
    );
    expect(asPersian, "the sister replaces the English row; the one with no sister stays").toEqual([
      persian.id,
      lonely.id,
    ]);
    const asEnglish = (await relatedEntriesFor(subject.id, null, undefined, null, "en")).map(
      (r) => r.id,
    );
    expect(asEnglish).toEqual([english.id, lonely.id]);
  });
});

describe("relatedEntriesFor — F-392: entitlements are resolved per organisation", () => {
  it("🔴 F-392: a member of the second organisation reads its gated entry, whatever row comes first", async () => {
    const second = await prisma.organization.create({
      data: { key: "second", name: "Second" },
    });
    const actor = { id: "admin_1", organizationId: second.id, orgScope: "own_org" as const };
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    const planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        entitlements: ["content.read"],
      })
    ).plan.id;
    const member = await prisma.user.create({ data: { email: "member@example.com" } });
    await activate({ userId: member.id, planId, source: "PURCHASED" });

    const subject = await makeEntry({ organizationId: ROOT_ORGANIZATION_ID });
    const open = await makeEntry({ organizationId: ROOT_ORGANIZATION_ID });
    const gated = await makeEntry({
      organizationId: second.id,
      data: { [ENTRY_ENTITLEMENT_FIELD]: "content.read" },
    });
    // The open row comes first (the stronger support), so it names the organisation.
    await relate(subject.id, [
      { id: open.id, weight: 3 },
      { id: gated.id, weight: 0 },
    ]);
    const ids = (await relatedEntriesFor(subject.id, member.id)).map((r) => r.id);
    expect(ids).toEqual([open.id, gated.id]);
  });
});
