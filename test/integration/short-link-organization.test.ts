import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client.js";

/**
 * A short link belongs to an organisation; its key belongs to the instance
 * (#1006).
 *
 * The admin surface's two-organisation scenarios live in
 * `test/endpoint/admin/short-links.test.ts`. This file holds the two halves
 * that surface cannot reach: the campaign report, which read the whole
 * instance while the model had no organisation column, and the automatic
 * mint, which has no request and so no acting organisation. The migration's
 * backfill of existing links was a transformation of rows a fresh install
 * never has, and its cases went with it at the squash (M73 T73.6, D73.6).
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { AUTO_SHORT_LINK_CONFIG_KEY } = await import("../../src/services/seo/short-link.service.js");
const { createEntry } = await import("../../src/repositories/content/entry.repository.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The reports are the modules' (M76 D76.4): this file runs them with no app.
await composeFirstParty();

const uid = () => Math.random().toString(36).slice(2, 10);

async function organisation(): Promise<string> {
  const org = await prisma.organization.create({
    data: { key: `links-${uid()}`, name: "Acme" },
  });
  return org.id;
}

async function contentType(config: Prisma.InputJsonObject = {}): Promise<string> {
  const type = await prisma.contentType.create({
    data: { key: `t${uid()}`, name: "Page", kind: "COLLECTION", isRoutable: true, config },
  });
  return type.id;
}

async function link(data: { targetEntryId?: string | null; organizationId?: string }) {
  return prisma.shortLink.create({
    data: {
      key: `k${uid()}`,
      targetType: data.targetEntryId ? "ENTRY" : "URL",
      targetUrl: data.targetEntryId ? null : "/promo",
      targetEntryId: data.targetEntryId ?? null,
      organizationId: data.organizationId ?? ROOT_ORGANIZATION_ID,
    },
  });
}

beforeEach(async () => resetDatabase());
afterAll(async () => prisma.$disconnect());

describe("links.short_link_campaigns — narrowed through the link (#1006)", () => {
  const WINDOW = { from: "2026-01-01", to: "2026-01-31" };

  async function clicked(organizationId: string, campaign: string) {
    const row = await link({ organizationId });
    await prisma.shortLinkClickDay.create({
      data: { shortLinkId: row.id, day: new Date("2026-01-10T00:00:00Z"), campaign, count: 5 },
    });
    return row;
  }

  async function run(organizationId: string, grants: string[]) {
    const user = await prisma.user.create({ data: { email: `r-${uid()}@x.com`, role: "ADMIN" } });
    return runReport(
      { key: "links.short_link_campaigns", ...WINDOW, filters: {}, refresh: "hard" as const },
      { id: user.id, organizationId, grants },
    );
  }

  it("shows a tenant its own links' campaigns and none of another's", async () => {
    const tenant = await organisation();
    const ours = await clicked(tenant, "spring");
    const theirs = await clicked(ROOT_ORGANIZATION_ID, "winter-sale");

    const result = await run(tenant, ["links.report"]);

    const keys = result.rows.map((row) => row.key);
    expect(keys).toContain(ours.key);
    // The key AND the campaign name: either one is another shop's marketing.
    expect(keys).not.toContain(theirs.key);
    expect(result.rows.map((row) => row.campaign)).not.toContain("winter-sale");
    expect(result.meta?.totalClicks).toBe(5);
    expect(result.meta?.distinctCampaigns).toBe(1);
  });

  it("shows both to a caller whose grant reaches every organisation", async () => {
    const tenant = await organisation();
    const ours = await clicked(tenant, "spring");
    const theirs = await clicked(ROOT_ORGANIZATION_ID, "winter-sale");

    const result = await run(ROOT_ORGANIZATION_ID, ["links.report:all_orgs"]);

    expect(result.rows.map((row) => row.key).sort()).toEqual([ours.key, theirs.key].sort());
    expect(result.meta?.distinctCampaigns).toBe(2);
  });

  it("does not let the key filter widen the narrowing", async () => {
    // The key filter and the organisation narrowing both address `shortLink`.
    // Written as two spreads, the second would replace the first — and a
    // tenant naming another's key would get its row.
    const tenant = await organisation();
    const theirs = await clicked(ROOT_ORGANIZATION_ID, "winter-sale");
    const user = await prisma.user.create({ data: { email: `r-${uid()}@x.com`, role: "ADMIN" } });

    const result = await runReport(
      {
        key: "links.short_link_campaigns",
        ...WINDOW,
        filters: { key: theirs.key },
        refresh: "hard" as const,
      },
      { id: user.id, organizationId: tenant, grants: ["links.report"] },
    );

    expect(result.rows).toEqual([]);
  });
});

describe("an automatic short link belongs to its entry's organisation (#1006)", () => {
  it("is owned, and audited, in the organisation whose entry it points at", async () => {
    const tenant = await organisation();
    const type = await contentType({ [AUTO_SHORT_LINK_CONFIG_KEY]: true });
    const entry = await createEntry({
      organizationId: tenant,
      contentTypeId: type,
      title: "Spring",
      slug: `spring-${uid()}`,
      urlEncode: `spring-${uid()}`,
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    });

    // Fire-and-forget, so wait for it rather than assuming.
    let minted = null;
    for (let i = 0; i < 100 && !minted; i += 1) {
      minted = await prisma.shortLink.findFirst({ where: { targetEntryId: entry.id } });
      if (!minted) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(minted?.organizationId).toBe(tenant);

    // The audit row is written after the link, by the same fire-and-forget
    // task, so it is waited for too: reading it once raced the write in CI.
    let audit = null;
    for (let i = 0; i < 100 && !audit; i += 1) {
      audit = await prisma.auditLog.findFirst({
        where: { action: "short_link.create", targetId: minted!.id },
      });
      if (!audit) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (!audit) throw new Error("the short link's audit row was never written");
    // No request, so no acting organisation to fall back on: the row names the
    // organisation the link belongs to, or the tenant's own log would miss it.
    expect(audit.organizationId).toBe(tenant);
  });
});
