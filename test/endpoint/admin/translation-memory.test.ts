import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asBareAdmin, asUser, giveSystemRole } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { meteredReasonFor } = await import("../../../src/config/rate-limit-tiers.js");
const { recordProviderFailure } =
  await import("../../../src/services/automation/provider-health.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

/**
 * The translation-memory reads over HTTP (M61 T61.1).
 *
 * The service's behaviour is asserted in
 * `test/integration/translation-memory.test.ts`; this file pins the SURFACE:
 * the gate, the strict querystring (#530), the list contract (#531), and that
 * the savings figures come through as the ledger recorded them.
 */
describe("GET /admin/i18n/translation-memory", () => {
  const seedUnit = (organizationId: string, n: number) =>
    prisma.translationUnit.create({
      data: {
        organizationId,
        sourceLocale: "en",
        targetLocale: "fa",
        context: "piece:headline",
        sourceHash: `${n}`.repeat(32).slice(0, 32),
        sourceText: `Coat ${n}`,
        targetText: `کت ${n}`,
        approvedVia: "human_edit",
      },
    });

  it("lists the operator's own organisation's units with the #531 page contract", async () => {
    await seedUnit(ROOT_ORGANIZATION_ID, 1);
    await seedUnit(ROOT_ORGANIZATION_ID, 2);
    const other = await prisma.organization.create({ data: { key: "acme-tm", name: "Acme" } });
    await seedUnit(other.id, 3);

    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/i18n/translation-memory/?page=1&pageSize=1",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      units: { sourceText: string; targetText: string; context: string }[];
      total: number;
      page: number;
      pageSize: number;
    };
    // Total counts the caller's organisation only — the other tenant's unit
    // is not merely off this page, it is not in the total.
    expect(body.total).toBe(2);
    expect(body.units).toHaveLength(1);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(1);
    expect(body.units[0]).toMatchObject({ context: "piece:headline" });
  });

  it("refuses an admin without content.*.view, and an unknown query key (#530)", async () => {
    const bare = await asBareAdmin(app);
    const forbidden = await app.inject({
      method: "GET",
      url: "/admin/i18n/translation-memory/",
      headers: { cookie: bare.cookie },
    });
    expect(forbidden.statusCode).toBe(403);

    const admin = await asAdmin(app);
    const unknown = await app.inject({
      method: "GET",
      url: "/admin/i18n/translation-memory/?limit=5",
      headers: { cookie: admin.cookie },
    });
    expect(unknown.statusCode).toBe(400);
  });

  it("serves the savings from the ledger's frozen rows", async () => {
    await prisma.modelUsage.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        purpose: "translation",
        providerKey: "memory",
        actorKind: "ADMIN",
        units: 6,
        unitKind: "characters",
        costMinor: 0,
        avoidedCostMinor: 12,
        currencyCode: "EUR",
        outcome: "MEMORY_HIT",
      },
    });

    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/i18n/translation-memory/savings?days=7",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      windowDays: 7,
      serves: 1,
      unitsServed: 6,
      avoidedByCurrency: [{ currencyCode: "EUR", avoidedCostMinor: 12 }],
    });

    const outOfRange = await app.inject({
      method: "GET",
      url: "/admin/i18n/translation-memory/savings?days=9000",
      headers: { cookie: admin.cookie },
    });
    expect(outOfRange.statusCode).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// The two reads, one describe each (T30.165).
//
// The block above keeps the page contract, the gate and the ledger read. What
// follows is the class-by-class surface — and the two questions this bundle is
// really about: does a tenant see only its own approvals, and is the savings
// figure a record rather than an estimate.
// ---------------------------------------------------------------------------

const URL_UNITS = "/admin/i18n/translation-memory/";
const URL_SAVINGS = "/admin/i18n/translation-memory/savings";

function headersFor(cookie: string | undefined, orgKey?: string): Record<string, string> {
  return { ...(cookie ? { cookie } : {}), ...(orgKey ? { "x-organization": orgKey } : {}) };
}

async function read(
  url: string,
  cookie?: string,
  orgKey?: string,
): Promise<LightMyRequestResponse> {
  return await app.inject({ method: "GET", url, headers: headersFor(cookie, orgKey) });
}

/** An approved unit, as an approval would have left it. */
async function unit(input: {
  organizationId: string;
  sourceText: string;
  targetText: string;
  hash: string;
  context?: string;
  updatedAt?: Date;
}) {
  const row = await prisma.translationUnit.create({
    data: {
      organizationId: input.organizationId,
      sourceLocale: "en",
      targetLocale: "fa",
      context: input.context ?? "piece:headline",
      sourceHash: input.hash.repeat(32).slice(0, 32),
      sourceText: input.sourceText,
      targetText: input.targetText,
      approvedVia: "human_edit",
    },
  });
  if (input.updatedAt) {
    await prisma.translationUnit.update({
      where: { id: row.id },
      data: { updatedAt: input.updatedAt },
    });
  }
  return row;
}

/** A ledger row, as a serve or a purchase would have left it. */
async function ledgerRow(input: {
  organizationId?: string;
  outcome: string;
  units: number;
  avoidedCostMinor: number;
  currencyCode?: string;
  createdAt?: Date;
}) {
  const row = await prisma.modelUsage.create({
    data: {
      organizationId: input.organizationId ?? ROOT_ORGANIZATION_ID,
      purpose: "translation",
      providerKey: "memory",
      actorKind: "ADMIN",
      units: input.units,
      unitKind: "characters",
      costMinor: 0,
      avoidedCostMinor: input.avoidedCostMinor,
      currencyCode: input.currencyCode ?? "EUR",
      outcome: input.outcome,
    },
  });
  if (input.createdAt) {
    await prisma.modelUsage.update({ where: { id: row.id }, data: { createdAt: input.createdAt } });
  }
  return row;
}

/** A second organisation, and an operator who can act inside it. */
async function secondOrganisation(userId: string): Promise<{ id: string; key: string }> {
  const roleId = await giveSystemRole(userId, "editor");
  const org = await prisma.organization.create({ data: { key: "acme-memory", name: "Acme" } });
  await prisma.membership.create({
    data: { userId, organizationId: org.id, roleId, status: "ACTIVE" },
  });
  return { id: org.id, key: org.key };
}

describe("GET /admin/i18n/translation-memory/ — what this tenant's memory holds", () => {
  it("lists newest change first, not newest row", async () => {
    const admin = await asAdmin(app);
    const older = await unit({
      organizationId: ROOT_ORGANIZATION_ID,
      sourceText: "A wool coat",
      targetText: "کت پشمی",
      hash: "a",
    });
    await unit({
      organizationId: ROOT_ORGANIZATION_ID,
      sourceText: "A silk scarf",
      targetText: "شال ابریشمی",
      hash: "b",
      // Created second, touched first — so row order and change order disagree.
      updatedAt: new Date(Date.now() - 60_000),
    });

    const res = await read(URL_UNITS, admin.cookie);

    expect(res.statusCode).toBe(200);
    // An operator asks what the memory has learned LATELY; `updatedAt desc` is
    // the order that answers it.
    expect(res.json().units.map((u: { sourceText: string }) => u.sourceText)).toEqual([
      "A wool coat",
      "A silk scarf",
    ]);
    expect(res.json().units[0].id).toBe(older.id);
    expect(res.json()).toMatchObject({ total: 2, page: 1, pageSize: 20 });
  });

  it("answers an empty memory with an empty page", async () => {
    const admin = await asAdmin(app);
    const res = await read(URL_UNITS, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ units: [], total: 0, page: 1, pageSize: 20 });
  });

  it("serves each organisation its own approval of the same source string", async () => {
    const mine = await asAdmin(app);
    const theirs = await asAdmin(app, ["content:manage"]);
    const other = await secondOrganisation(theirs.id);
    await unit({
      organizationId: ROOT_ORGANIZATION_ID,
      sourceText: "A wool coat",
      targetText: "کت پشمی",
      hash: "a",
    });
    await unit({
      organizationId: other.id,
      sourceText: "A wool coat",
      targetText: "پالتوی پشمی",
      hash: "a",
    });

    const ours = await read(URL_UNITS, mine.cookie);
    const acme = await read(URL_UNITS, theirs.cookie, other.key);

    // The same English sentence, two approved Persian targets. A leak here
    // would publish the other tenant's phrasing, and both answers look
    // plausible — which is why it has to be asserted from both sides (AC 1).
    expect(ours.json()).toMatchObject({ total: 1, units: [{ targetText: "کت پشمی" }] });
    expect(acme.json()).toMatchObject({ total: 1, units: [{ targetText: "پالتوی پشمی" }] });
  });

  it("refuses an oversized page and an unknown key, and accepts the injected locale", async () => {
    const admin = await asAdmin(app);
    expectValidationError(await read(`${URL_UNITS}?pageSize=101`, admin.cookie));
    expectValidationError(await read(`${URL_UNITS}?page=0`, admin.cookie));
    expectValidationError(await read(`${URL_UNITS}?sort=updatedAt`, admin.cookie));
    expect((await read(`${URL_UNITS}?locale=fa`, admin.cookie)).statusCode).toBe(200);
  });

  it("has no write surface at all", async () => {
    const admin = await asAdmin(app);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const res = await app.inject({
        method,
        url: URL_UNITS,
        headers: { cookie: admin.cookie },
        payload: { sourceText: "A wool coat", targetText: "کت پشمی" },
      });
      // Not 401, not 403, not 400 — there is no route. A unit enters the memory
      // only through an approval, and an endpoint that pasted one in would be a
      // way to approve a thousand translations nobody read.
      expect(res.statusCode, `${method} ${URL_UNITS}`).toBe(404);
    }
    await expect(prisma.translationUnit.count()).resolves.toBe(0);
  });

  it("writes no ledger row and reaches no provider", async () => {
    const admin = await asAdmin(app);
    await unit({
      organizationId: ROOT_ORGANIZATION_ID,
      sourceText: "A wool coat",
      targetText: "کت پشمی",
      hash: "a",
    });

    expect((await read(URL_UNITS, admin.cookie)).statusCode).toBe(200);

    // Reading what the memory saved must not itself cost anything (AC 4).
    await expect(prisma.modelUsage.count()).resolves.toBe(0);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const guest = await read(URL_UNITS);
    expect(guest.statusCode).toBe(401);
    expect(guest.json().error.details?.fields).toBeUndefined();

    expect((await read(URL_UNITS, "access_token=not-a-token")).statusCode).toBe(401);

    const customer = await asUser(app);
    expect((await read(URL_UNITS, customer.cookie)).statusCode).toBe(403);
  });

  it("refuses an admin whose role does not hold content:manage", async () => {
    const admin = await asAdminWithout(app, "content:manage");
    expectError(await read(URL_UNITS, admin.cookie), 403);
  });

  it("carries the vocabulary and nothing about the row behind it", async () => {
    const admin = await asAdmin(app);
    await unit({
      organizationId: ROOT_ORGANIZATION_ID,
      sourceText: "A wool coat",
      targetText: "کت پشمی",
      hash: "a",
    });

    const res = await read(URL_UNITS, admin.cookie);

    // The text IS the asset, so it is here. The lookup hash and the owning
    // organisation are not — two layers hold that: the DTO mapper and
    // `additionalProperties: false`.
    expect(res.body).toContain("A wool coat");
    expect(res.body).not.toContain("sourceHash");
    expect(res.body).not.toContain("organizationId");
    expect(res.body).not.toContain(admin.id);
    expect(Object.keys(res.json().units[0]).sort()).toEqual([
      "approvedVia",
      "context",
      "id",
      "sourceLocale",
      "sourceText",
      "targetLocale",
      "targetText",
      "updatedAt",
    ]);
  });
});

describe("GET /admin/i18n/translation-memory/savings — a record, not an estimate", () => {
  it("sums each serve's own frozen figure", async () => {
    const admin = await asAdmin(app);
    // The same work, priced differently — what a price change between two
    // serves leaves behind.
    await ledgerRow({ outcome: "MEMORY_HIT", units: 6, avoidedCostMinor: 12 });
    await ledgerRow({ outcome: "MEMORY_HIT", units: 6, avoidedCostMinor: 54 });

    const res = await read(`${URL_SAVINGS}?days=7`, admin.cookie);

    expect(res.statusCode).toBe(200);
    // 66 can only come from adding the two frozen figures. Recomputing 12
    // units at any single price gives an even multiple of that price — never
    // 12 + 54 (AC 2).
    expect(res.json()).toEqual({
      windowDays: 7,
      serves: 2,
      unitsServed: 12,
      avoidedByCurrency: [{ currencyCode: "EUR", avoidedCostMinor: 66 }],
    });
  });

  it("keeps two currencies apart rather than adding them", async () => {
    const admin = await asAdmin(app);
    await ledgerRow({ outcome: "MEMORY_HIT", units: 4, avoidedCostMinor: 8, currencyCode: "EUR" });
    await ledgerRow({
      outcome: "MEMORY_HIT",
      units: 5,
      avoidedCostMinor: 900,
      currencyCode: "IRR",
    });

    const res = await read(URL_SAVINGS, admin.cookie);

    expect(res.statusCode).toBe(200);
    // A domestic and a foreign provider bill in different currencies; adding
    // them would produce a figure in no currency at all.
    const byCode = Object.fromEntries(
      res
        .json()
        .avoidedByCurrency.map((r: { currencyCode: string; avoidedCostMinor: number }) => [
          r.currencyCode,
          r.avoidedCostMinor,
        ]),
    );
    expect(byCode).toEqual({ EUR: 8, IRR: 900 });
    expect(res.json()).toMatchObject({ serves: 2, unitsServed: 9 });
  });

  it("excludes a serve older than the window", async () => {
    const admin = await asAdmin(app);
    await ledgerRow({ outcome: "MEMORY_HIT", units: 6, avoidedCostMinor: 12 });
    await ledgerRow({
      outcome: "MEMORY_HIT",
      units: 99,
      avoidedCostMinor: 999,
      createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
    });

    const res = await read(`${URL_SAVINGS}?days=7`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ windowDays: 7, serves: 1, unitsServed: 6 });
  });

  it("counts a memory serve and never a purchase", async () => {
    const admin = await asAdmin(app);
    await ledgerRow({ outcome: "MEMORY_HIT", units: 6, avoidedCostMinor: 12 });
    // A real purchase that happens to carry an avoided figure. It is not a
    // saving: the instance paid for it.
    await ledgerRow({ outcome: "OK", units: 500, avoidedCostMinor: 5000 });

    const res = await read(URL_SAVINGS, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      serves: 1,
      unitsServed: 6,
      avoidedByCurrency: [{ currencyCode: "EUR", avoidedCostMinor: 12 }],
    });
  });

  it("answers zero for an empty ledger, and defaults the window to thirty days", async () => {
    const admin = await asAdmin(app);
    const res = await read(URL_SAVINGS, admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      windowDays: 30,
      serves: 0,
      unitsServed: 0,
      avoidedByCurrency: [],
    });
  });

  it("takes the window's inclusive bounds and refuses everything outside them", async () => {
    const admin = await asAdmin(app);

    expect((await read(`${URL_SAVINGS}?days=1`, admin.cookie)).json().windowDays).toBe(1);
    expect((await read(`${URL_SAVINGS}?days=365`, admin.cookie)).json().windowDays).toBe(365);

    // Refused, not clamped (AC 3): a window nobody asked for is worse than an
    // error, because the figure would look answered.
    expectValidationError(await read(`${URL_SAVINGS}?days=0`, admin.cookie), "days");
    expectValidationError(await read(`${URL_SAVINGS}?days=366`, admin.cookie), "days");
    expectValidationError(await read(`${URL_SAVINGS}?days=1.5`, admin.cookie), "days");
    expectValidationError(await read(`${URL_SAVINGS}?foo=1`, admin.cookie));
  });

  it("sums only the acting organisation's MEMORY_HIT rows (#988)", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const other = await secondOrganisation(admin.id);
    await ledgerRow({ outcome: "MEMORY_HIT", units: 6, avoidedCostMinor: 12 });
    await ledgerRow({
      organizationId: other.id,
      outcome: "MEMORY_HIT",
      units: 100,
      avoidedCostMinor: 200,
    });

    const asRoot = await read(URL_SAVINGS, admin.cookie);
    const asTenant = await read(URL_SAVINGS, admin.cookie, other.key);

    // `ModelUsage` stays instance-scoped in scoped-tables.ts — deliberately,
    // for the spend alerts, which must see the whole bill or a tenant could
    // filter itself out of the month it contributed to. That argument is about
    // the alerts; this is the only endpoint where the decision reached a
    // tenant-facing read, and each context now sees its own figure.
    expect(asRoot.json()).toMatchObject({ serves: 1, unitsServed: 6 });
    expect(asRoot.json().avoidedByCurrency).toEqual([
      { currencyCode: "EUR", avoidedCostMinor: 12 },
    ]);

    // Both directions. A read that answered the caller's own rows and a read
    // that answered nothing look the same from one side.
    expect(asTenant.json()).toMatchObject({ serves: 1, unitsServed: 100 });
    expect(asTenant.json().avoidedByCurrency).toEqual([
      { currencyCode: "EUR", avoidedCostMinor: 200 },
    ]);
  });

  it("answers with every provider disabled and every breaker open", async () => {
    const admin = await asAdmin(app);
    await ledgerRow({ outcome: "MEMORY_HIT", units: 6, avoidedCostMinor: 12 });
    const disabled = await prisma.automationProvider.create({
      data: {
        key: "off",
        name: "Off",
        providerKey: "fake",
        purpose: "translation",
        enabled: false,
        settings: {},
      },
    });
    const broken = await prisma.automationProvider.create({
      data: {
        key: "broken",
        name: "Broken",
        providerKey: "fake",
        purpose: "translation",
        enabled: true,
        settings: {},
      },
    });
    for (let i = 0; i < 5; i += 1) {
      await recordProviderFailure({ id: broken.id, key: broken.key }, "transient");
    }
    const ledgerBefore = await prisma.modelUsage.count();

    const res = await read(URL_SAVINGS, admin.cookie);

    // The figures are a record of what already happened; an outage cannot
    // change them, and reading them asks no vendor anything (AC 4).
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ serves: 1, unitsServed: 6 });
    await expect(prisma.modelUsage.count()).resolves.toBe(ledgerBefore);
    expect(disabled.enabled).toBe(false);
  });

  it("is not in the metered tier, and neither is the unit list", () => {
    // AC 4's structural half, asserted against the config rather than assumed:
    // a metered endpoint is one that spends money or a provider quota, and
    // neither of these can reach a provider at all.
    expect(meteredReasonFor("GET /admin/i18n/translation-memory/savings")).toBeUndefined();
    expect(meteredReasonFor("GET /admin/i18n/translation-memory/")).toBeUndefined();
  });

  it("has no write surface at all", async () => {
    const admin = await asAdmin(app);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const res = await app.inject({
        method,
        url: URL_SAVINGS,
        headers: { cookie: admin.cookie },
        payload: { days: 7 },
      });
      expect(res.statusCode, `${method} ${URL_SAVINGS}`).toBe(404);
    }
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    expect((await read(URL_SAVINGS)).statusCode).toBe(401);
    expect((await read(URL_SAVINGS, "access_token=not-a-token")).statusCode).toBe(401);
    const customer = await asUser(app);
    expect((await read(URL_SAVINGS, customer.cookie)).statusCode).toBe(403);
  });

  it("refuses an admin whose role does not hold content:manage", async () => {
    const admin = await asAdminWithout(app, "content:manage");
    expectError(await read(URL_SAVINGS, admin.cookie), 403);
  });
});
