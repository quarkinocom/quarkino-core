import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { rootAccess } = await import("../../helpers/access.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asBareAdmin, asUser, ALL_CAPABILITIES } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
// Mocked NOWHERE in this file, on purpose: see the header note below.
const { contentTranslationQueue } = await import("../../../src/lib/queue/queues.js");
const { createContentType, attachField } =
  await import("../../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin } =
  await import("../../../src/services/content/entry-admin.service.js");
const { createProviderForAdmin } =
  await import("../../../src/services/automation/provider-config.service.js");
const providerRegistry = await import("../../../src/services/automation/providers/registry.js");
const { recordProviderFailure } =
  await import("../../../src/services/automation/provider-health.service.js");
const { setFeature } = await import("../../../src/services/features/feature-flags.service.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");
const { RATE_LIMIT_TIERS } = await import("../../../src/config/rate-limit-tiers.js");
const { expandAlias } = await import("../../../src/services/authz/legacy-aliases.js");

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
 * The bulk-translation HTTP contract (M61 T61.6, QA T30.167).
 *
 * The economics live in `test/integration/bulk-translate.test.ts` — the memory's
 * share priced apart, the per-entry isolation, the repeat that skips — and are
 * referenced from the scenario documents rather than repeated here. What this
 * file owns is the HTTP surface those service-level tests never see: the
 * statuses, the validation details, the three gates, the meter, and the
 * absences.
 *
 * 🔴 **Nothing here mocks the queue.** The integration file does, so it asserts
 * *what* is enqueued and never whether BullMQ accepts it — the gap that let
 * every notification enqueue in the system be rejected for months behind 193
 * mocking files (BUG-NOTIFY-01), with the request still answering 2xx. A spend
 * endpoint whose children never reach the queue has taken the money and done
 * nothing, so the accepted path asserts against the real queue and the refused
 * paths assert it stayed empty.
 */
describe("/admin/i18n/bulk-translate", () => {
  it("gates every path before validating anything", async () => {
    const bare = await asBareAdmin(app);
    for (const [method, url] of [
      ["POST", "/admin/i18n/bulk-translate/estimate"],
      ["POST", "/admin/i18n/bulk-translate/"],
      ["GET", "/admin/i18n/bulk-translate/some-id"],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { cookie: bare.cookie },
        ...(method === "POST" ? { payload: {} } : {}),
      });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  it("refuses a loose or shapeless body (#530)", async () => {
    const admin = await asAdmin(app);
    const empty = await app.inject({
      method: "POST",
      url: "/admin/i18n/bulk-translate/estimate",
      headers: { cookie: admin.cookie },
      payload: {},
    });
    expect(empty.statusCode).toBe(400);

    const extra = await app.inject({
      method: "POST",
      url: "/admin/i18n/bulk-translate/",
      headers: { cookie: admin.cookie },
      payload: { entryIds: ["x"], confirm: true },
    });
    // There is no confirm flag: confirmation IS calling this endpoint after
    // the estimate, and an unknown key is refused rather than ignored.
    expect(extra.statusCode).toBe(400);

    const oversized = await app.inject({
      method: "POST",
      url: "/admin/i18n/bulk-translate/estimate",
      headers: { cookie: admin.cookie },
      payload: { entryIds: Array.from({ length: 201 }, (_, i) => `e-${i}`) },
    });
    expect(oversized.statusCode).toBe(400);
  });

  it("answers another tenant's run and a made-up id identically, with 404", async () => {
    const admin = await asAdmin(app);
    const other = await prisma.organization.create({ data: { key: "acme-bt", name: "Acme" } });
    const foreignRun = await prisma.bulkTranslationRun.create({
      data: { organizationId: other.id, targetLocales: ["fa"], currencyCode: "EUR" },
    });

    const foreign = await app.inject({
      method: "GET",
      url: `/admin/i18n/bulk-translate/${foreignRun.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(foreign.statusCode).toBe(404);

    const madeUp = await app.inject({
      method: "GET",
      url: "/admin/i18n/bulk-translate/cmnope0000000000000000000",
      headers: { cookie: admin.cookie },
    });
    expect(madeUp.statusCode).toBe(404);
    expect(foreign.json().error.code).toBe(madeUp.json().error.code);
  });
});

// ---------------------------------------------------------------------------
// Fixtures for the three endpoint describes below.
//
// A bulk translation needs more standing around it than most endpoints: two
// active locales, a registered adapter, a PRICED provider row, a content type
// with translatable fields, and entries carrying text. The adapter is a module
// registration so it is made once; everything else is a row and `resetDatabase`
// takes it, so it is rebuilt per test.
// ---------------------------------------------------------------------------

const ESTIMATE_URL = "/admin/i18n/bulk-translate/estimate";
const START_URL = "/admin/i18n/bulk-translate/";

/** 2,000,000 minor per million units = 2 minor per source character. */
const PRICE_PER_MILLION = 2_000_000;
const MINOR_PER_UNIT = PRICE_PER_MILLION / 1_000_000;

const A_HEADLINE = "A wool coat";
const A_BODY = "Lined and handmade.";
const B_HEADLINE = "A silk scarf";
const B_BODY = "Woven in Como.";
const A_UNITS = A_HEADLINE.length + A_BODY.length;
const B_UNITS = B_HEADLINE.length + B_BODY.length;

interface Content {
  typeId: string;
  entryA: string;
  entryB: string;
  groupA: string;
  groupB: string;
}

beforeAll(() => {
  providerRegistry.addTestTranslationProvider({
    key: "fake",
    label: "Fake",
    credentialFields: [],
    // Never reached: no worker runs in an endpoint test, and every assertion
    // here is about what the REQUEST did. A call would be the bug.
    translate: () => Promise.reject(new Error("an endpoint test must not reach a vendor")),
  });
});
afterAll(() => providerRegistry.removeTestTranslationProvider("fake"));

/** Two active locales and the content automation flag — the standing config. */
async function seedLocales(): Promise<void> {
  await setFeature("content_automation", true, { id: "system" });
  await prisma.setting.create({
    data: {
      key: "i18n_active_locales",
      group: "locales",
      label: "Active locales",
      type: "TEXT",
      value: JSON.stringify(["en", "fa"]),
    },
  });
  await bustLocaleConfig();
}

/** An enabled, priced translation provider. */
async function seedProvider(price = PRICE_PER_MILLION): Promise<string> {
  const provider = await createProviderForAdmin({
    key: "fake",
    name: "Fake",
    providerKey: "fake",
    purpose: "translation",
    enabled: true,
    settings: { pricePerMillionMinor: price },
  });
  return provider.id;
}

/** A content type with two translatable fields, and two English entries in it. */
async function seedContent(actorId: string): Promise<Content> {
  const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
  const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
  const body = await createContentField({ key: "body", label: "Body", type: "TEXTAREA" });
  for (const [index, field] of [headline, body].entries()) {
    await attachField(type.id, {
      fieldId: field.id,
      sortOrder: index,
      required: false,
      labelOverride: null,
      group: null,
    });
  }
  const a = await createEntryForAdmin(
    {
      contentTypeId: type.id,
      title: "coat-1",
      slug: "coat-1",
      data: { headline: A_HEADLINE, body: A_BODY },
    },
    actorId,
    rootAccess(),
  );
  const b = await createEntryForAdmin(
    {
      contentTypeId: type.id,
      title: "scarf-1",
      slug: "scarf-1",
      data: { headline: B_HEADLINE, body: B_BODY },
    },
    actorId,
    rootAccess(),
  );
  const rows = await prisma.entry.findMany({
    where: { id: { in: [a.id, b.id] } },
    select: { id: true, translationGroupId: true },
  });
  const groupOf = (id: string) => rows.find((row) => row.id === id)!.translationGroupId;
  return {
    typeId: type.id,
    entryA: a.id,
    entryB: b.id,
    groupA: groupOf(a.id),
    groupB: groupOf(b.id),
  };
}

/** A Persian sister for an entry, so the target resolver finds nothing to do. */
async function giveSister(content: Content, group: string, slug: string): Promise<void> {
  await prisma.entry.create({
    data: {
      contentTypeId: content.typeId,
      title: `${slug}-fa`,
      slug: `${slug}-fa`,
      locale: "fa",
      translationGroupId: group,
      data: { headline: "کت", body: "دست‌دوز" },
    },
  });
}

async function post(
  url: string,
  cookie: string | undefined,
  payload: Record<string, unknown>,
): Promise<LightMyRequestResponse> {
  return await app.inject({
    method: "POST",
    url,
    ...(cookie ? { headers: { cookie } } : {}),
    payload,
  });
}

async function get(url: string, cookie?: string): Promise<LightMyRequestResponse> {
  return await app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });
}

/** Everything an estimate must NOT have written. */
async function sideEffectCounts() {
  return {
    runs: await prisma.bulkTranslationRun.count(),
    jobs: await prisma.translationJob.count(),
    audits: await prisma.auditLog.count({ where: { action: { startsWith: "bulk." } } }),
    ledger: await prisma.modelUsage.count(),
    queued: await contentTranslationQueue.getJobCountByTypes("wait", "delayed"),
  };
}

describe("POST /admin/i18n/bulk-translate/estimate — the price said before anything is spent", () => {
  it("prices the selection with the job's own arithmetic", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);

    const res = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      entries: 2,
      translatable: 2,
      skipped: [],
      targetLocales: ["fa"],
      units: A_UNITS + B_UNITS,
      memoryUnits: 0,
      estimatedCostMinor: Math.ceil((A_UNITS + B_UNITS) * MINOR_PER_UNIT),
      estimatedAvoidedCostMinor: 0,
      providerConfigured: true,
    });
    expect(typeof res.json().currencyCode).toBe("string");
  });

  it("falls back to every active locale but the entry's own when none is named", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);

    const res = await post(ESTIMATE_URL, admin.cookie, { entryIds: [content.entryA] });

    expect(res.statusCode).toBe(200);
    // en and fa are active; the entry is en, so fa is the only target.
    expect(res.json()).toMatchObject({
      entries: 1,
      translatable: 1,
      targetLocales: ["fa"],
      units: A_UNITS,
    });
  });

  it("writes nothing and meters nothing", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await contentTranslationQueue.obliterate({ force: true });

    const res = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });
    expect(res.statusCode).toBe(200);

    // The whole point of an estimate: asking costs nothing, leaves nothing, and
    // is invisible to the ledger the spend alerts are measured against.
    expect(await sideEffectCounts()).toEqual({ runs: 0, jobs: 0, audits: 0, ledger: 0, queued: 0 });
  });

  it("is still free the second time", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await contentTranslationQueue.obliterate({ force: true });
    const body = { entryIds: [content.entryA, content.entryB], targetLocales: ["fa"] };

    const first = await post(ESTIMATE_URL, admin.cookie, body);
    const second = await post(ESTIMATE_URL, admin.cookie, body);

    expect(first.statusCode).toBe(200);
    expect(second.body).toBe(first.body);
    expect(await sideEffectCounts()).toEqual({ runs: 0, jobs: 0, audits: 0, ledger: 0, queued: 0 });
  });

  it("answers zero figures and says they are unpriced when no provider is configured", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    const content = await seedContent(admin.id);

    const res = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(200);
    // Every figure PRESENT at zero, plus the flag that says the zero means
    // "nobody to ask" rather than "this is free".
    expect(res.json()).toMatchObject({
      providerConfigured: false,
      estimatedCostMinor: 0,
      estimatedAvoidedCostMinor: 0,
      units: A_UNITS,
    });
  });

  it("names the missing field on an empty body", async () => {
    const admin = await asAdmin(app);
    const res = await post(ESTIMATE_URL, admin.cookie, {});
    expectValidationError(res, "entryIds");
  });

  it("refuses an empty selection, an oversized one, and a locale this instance does not have", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);

    const empty = await post(ESTIMATE_URL, admin.cookie, { entryIds: [] });
    expectValidationError(empty, "entryIds");

    const oversized = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: Array.from({ length: 201 }, (_, i) => `e-${i}`),
    });
    expectValidationError(oversized, "entryIds");

    const unknownLocale = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["zz"],
    });
    // 422 from the domain `ValidationError` in `assertEnabledLocale` — a status
    // the route declared nowhere until W7.6 (#969), so a client generated from
    // the document had no branch for it. The behaviour was always right; the
    // declaration is asserted below, beside the body it describes.
    expect(unknownLocale.statusCode).toBe(422);
    expect(unknownLocale.json().error.code).toBe("VALIDATION_FAILED");
    expect(unknownLocale.json().error.details.fields).toHaveProperty("locale");

    // The document half (#969). Both POSTs, because the start recomputes the
    // estimate and reaches the same refusal — declaring it on one of the pair
    // would leave the other exactly as undocumented as before.
    const spec = (
      app as unknown as {
        swagger: () => {
          paths: Record<
            string,
            Record<string, { responses: Record<string, { content?: Record<string, unknown> }> }>
          >;
        };
      }
    ).swagger();
    for (const path of ["/admin/i18n/bulk-translate/estimate", "/admin/i18n/bulk-translate/"]) {
      const operation = spec.paths[path]!.post!;
      expect(Object.keys(operation.responses), `${path} must declare 422`).toContain("422");
      const schema = (
        operation.responses["422"]!.content?.["application/json"] as
          { schema?: { $ref?: string } } | undefined
      )?.schema;
      expect(schema?.$ref, `${path} 422 must use ErrorResponse`).toContain("ErrorResponse");
    }
  });

  it("refuses the whole selection when one id does not exist", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);

    const res = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA, "cmnope0000000000000000000"],
      targetLocales: ["fa"],
    });

    // Not a partial estimate. A figure that silently dropped the missing entry
    // would UNDERSTATE the spend by exactly the entries it dropped.
    expect(res.statusCode).toBe(404);
    expect(res.json().error.message).toContain("Entry not found");
  });

  it("takes its ceiling from the setting, and says the number in the refusal", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    const third = await createEntryForAdmin(
      {
        contentTypeId: content.typeId,
        title: "belt-1",
        slug: "belt-1",
        data: { headline: "A belt", body: "Plain." },
      },
      admin.id,
      rootAccess(),
    );
    await prisma.setting.create({
      data: {
        key: "bulk_translate_max_entries",
        group: "automation",
        label: "Bulk translate ceiling",
        type: "NUMBER",
        value: 2,
      },
    });

    const over = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB, third.id],
      targetLocales: ["fa"],
    });
    expect(over.statusCode).toBe(400);
    // The OPERATIVE ceiling is the setting's 2, not the schema's 200 — and the
    // message carries the number, which is how a test can tell which bound spoke.
    expect(over.json().error.message).toContain("at most 2");

    const within = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });
    expect(within.statusCode).toBe(200);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const guest = await post(ESTIMATE_URL, undefined, { entryIds: ["x"] });
    expect(guest.statusCode).toBe(401);
    // The gate runs in `onRequest`, ahead of schema validation (#78), so a
    // refusal never leaks which fields the body got wrong.
    expect(guest.json().error.details?.fields).toBeUndefined();

    const garbage = await post(ESTIMATE_URL, "access_token=not-a-token", { entryIds: ["x"] });
    expect(garbage.statusCode).toBe(401);

    const customer = await asUser(app);
    const signedIn = await post(ESTIMATE_URL, customer.cookie, { entryIds: ["x"] });
    // 403, not 401: `authenticateAdmin` knows who this is and refuses the tier.
    expect(signedIn.statusCode).toBe(403);
  });

  it("refuses an admin whose role does not hold content:manage", async () => {
    const admin = await asAdminWithout(app, "content:manage");
    const res = await post(ESTIMATE_URL, admin.cookie, { entryIds: ["x"] });
    expectError(res, 403);
    expect(res.json().error.details?.fields).toBeUndefined();
  });
});

describe("POST /admin/i18n/bulk-translate/ — the one act that spends", () => {
  it("accepts with 202 and really queues one child per entry", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await contentTranslationQueue.obliterate({ force: true });

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });

    // 202, not 200: nothing has been translated when this answers, and the
    // operator's next move is the run read.
    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body).toMatchObject({
      jobs: 2,
      estimate: { translatable: 2, units: A_UNITS + B_UNITS },
    });

    const run = await prisma.bulkTranslationRun.findUniqueOrThrow({ where: { id: body.id } });
    expect(run.estimatedUnits).toBe(A_UNITS + B_UNITS);
    expect(run.estimatedCostMinor).toBe(Math.ceil((A_UNITS + B_UNITS) * MINOR_PER_UNIT));
    expect(run.requestedById).toBe(admin.id);

    const children = await prisma.translationJob.findMany({ where: { bulkRunId: body.id } });
    expect(children).toHaveLength(2);
    expect(children.every((child) => child.status === "QUEUED")).toBe(true);

    // 🔴 The assertion a mocked queue cannot make: BullMQ accepted both jobs,
    // and each one carries the id of a row that exists.
    const queued = await contentTranslationQueue.getJobs(["wait", "delayed"]);
    expect(queued).toHaveLength(2);
    expect(queued.map((job) => (job.data as { jobId: string }).jobId).sort()).toEqual(
      children.map((child) => child.id).sort(),
    );
  });

  it("accepts a differently shaped selection — one entry, one named locale", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryB],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ jobs: 1, estimate: { entries: 1, units: B_UNITS } });
    await expect(prisma.translationJob.count()).resolves.toBe(1);
  });

  it("🔴 refuses with 409 when the price moved between the quote and the click (#967)", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    const providerId = await seedProvider();
    const content = await seedContent(admin.id);
    await contentTranslationQueue.obliterate({ force: true });
    const selection = { entryIds: [content.entryA], targetLocales: ["fa"] };

    const quote = await post(ESTIMATE_URL, admin.cookie, selection);
    const quotedCostMinor = quote.json().estimatedCostMinor;
    const quotedUnits = quote.json().units;
    expect(quotedCostMinor).toBe(Math.ceil(A_UNITS * MINOR_PER_UNIT));

    // 🔴 The window, driven and not described: the vendor's price moves while
    // the operator is reading the figure. Nine times the price, which is the
    // €12-becomes-€54 of the issue.
    await prisma.automationProvider.update({
      where: { id: providerId },
      data: { settings: { pricePerMillionMinor: 9_000_000 } },
    });

    const started = await post(START_URL, admin.cookie, {
      ...selection,
      quotedCostMinor,
      quotedUnits,
    });

    expect(started.statusCode).toBe(409);
    // Both figures, because "the price changed" is not actionable and
    // "1043 is now 9387" is — and `moved` says WHICH of the two shifted, so a
    // price change is distinguishable from a selection change.
    const message = started.json().error.message;
    const money = (minor: number) => (minor / 100).toFixed(2);
    expect(message).toContain(`${money(quotedCostMinor)} for`);
    expect(message).toContain(`${money(Math.ceil(A_UNITS * 9))} for`);
    expect(message).toContain("cost");
    expect(message, "a rendered message, not a template").not.toContain("{");

    // 🔴 Refused means nothing happened. A confirm step that refuses AND
    // starts the run is worse than one that cannot refuse at all.
    expect(await sideEffectCounts()).toEqual({ runs: 0, jobs: 0, audits: 0, ledger: 0, queued: 0 });
  });

  it("🔴 refuses when the SELECTION moved, and says that is what moved (#967)", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    const selection = { entryIds: [content.entryA, content.entryB], targetLocales: ["fa"] };

    const quote = await post(ESTIMATE_URL, admin.cookie, selection);
    const quotedUnits = quote.json().units;
    expect(quotedUnits).toBe(A_UNITS + B_UNITS);

    // Nobody touched the price. Somebody else translated one of the two
    // entries in the meantime, so there is LESS to buy — cheaper, and still a
    // different run from the one the operator agreed to.
    const started = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
      quotedUnits,
    });

    expect(started.statusCode).toBe(409);
    expect(started.json().error.message).toContain("units");
    expect(
      started.json().error.message,
      "a drop refuses too — the confirm step is not a budget control",
    ).toContain(String(A_UNITS));
  });

  it("starts, and records the quote it matched, when the figures still agree (#967)", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    const selection = { entryIds: [content.entryA], targetLocales: ["fa"] };

    const quote = await post(ESTIMATE_URL, admin.cookie, selection);
    const started = await post(START_URL, admin.cookie, {
      ...selection,
      quotedCostMinor: quote.json().estimatedCostMinor,
      quotedUnits: quote.json().units,
    });

    expect(started.statusCode).toBe(202);
    // The 202's figures are the CHARGED ones — the server's recomputation.
    // Equal to the quote here precisely because a disagreement would have
    // refused, which is what makes them safe to read as the confirmed number.
    expect(started.json().estimate.estimatedCostMinor).toBe(quote.json().estimatedCostMinor);

    const read = await get(`/admin/i18n/bulk-translate/${started.json().id}`, admin.cookie);
    expect(read.json().quotedCostMinor).toBe(quote.json().estimatedCostMinor);
    expect(read.json().quotedUnits).toBe(quote.json().units);
  });

  it("🔴 an unchecked start is recorded as unchecked, not as an agreement (#967)", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    const providerId = await seedProvider();
    const content = await seedContent(admin.id);
    const selection = { entryIds: [content.entryA], targetLocales: ["fa"] };

    const quote = await post(ESTIMATE_URL, admin.cookie, selection);
    await prisma.automationProvider.update({
      where: { id: providerId },
      data: { settings: { pricePerMillionMinor: 9_000_000 } },
    });

    // AC2: optional means optional. The same request an existing client sends
    // today still starts, at the recomputed price, exactly as it did before.
    const started = await post(START_URL, admin.cookie, selection);
    expect(started.statusCode).toBe(202);
    const frozen = started.json().estimate.estimatedCostMinor;
    expect(frozen).toBe(Math.ceil(A_UNITS * 9));
    expect(frozen).not.toBe(quote.json().estimatedCostMinor);

    // 🔴 And the run says so. `null` is the informative value: this run
    // confirmed nothing, which is a different fact from "confirmed and agreed"
    // and the one the run row could not previously express.
    const read = await get(`/admin/i18n/bulk-translate/${started.json().id}`, admin.cookie);
    expect(read.json().quotedCostMinor).toBeNull();
    expect(read.json().quotedUnits).toBeNull();

    // The half that always held: a price change AFTER the start cannot rewrite
    // the run. The read returns the figure frozen at start, not today's price.
    await prisma.automationProvider.update({
      where: { id: providerId },
      data: { settings: { pricePerMillionMinor: 1_000_000 } },
    });
    const again = await get(`/admin/i18n/bulk-translate/${started.json().id}`, admin.cookie);
    expect(again.json().estimatedCostMinor).toBe(frozen);
  });

  it("refuses a quote that is not a number, and one that is negative (#967)", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    const selection = { entryIds: [content.entryA], targetLocales: ["fa"] };

    expectValidationError(
      await post(START_URL, admin.cookie, { ...selection, quotedCostMinor: "1200" }),
      "quotedCostMinor",
    );
    expectValidationError(
      await post(START_URL, admin.cookie, { ...selection, quotedUnits: -1 }),
      "quotedUnits",
    );
  });

  it("refuses with 400 and writes nothing when no provider is configured", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    const content = await seedContent(admin.id);
    await contentTranslationQueue.obliterate({ force: true });

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("No model provider is configured");
    // #974: the message declares a `{purpose}` placeholder and this throw site
    // supplied no params, so an operator was shown the brace. Asserted over the
    // rendered message rather than a prefix — a prefix match is what hid it.
    expect(res.json().error.message).toContain("translation");
    expect(res.json().error.message).not.toContain("{");
    expect(await sideEffectCounts()).toEqual({ runs: 0, jobs: 0, audits: 0, ledger: 0, queued: 0 });
  });

  it("refuses with 400 when every provider's breaker is open, leaving an empty queue", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    const providerId = await seedProvider();
    const content = await seedContent(admin.id);
    await contentTranslationQueue.obliterate({ force: true });
    // Five consecutive unavailable-classed failures — the breaker's own default.
    for (let i = 0; i < 5; i += 1) {
      await recordProviderFailure({ id: providerId, key: "fake" }, "transient");
    }

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });

    // One refusal that names the outage, not sixty queued jobs that will each
    // fail — and a DIFFERENT message from the unconfigured case, because the
    // operator's next action is different.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain(
      "Every translation provider is currently unavailable",
    );
    expect(await sideEffectCounts()).toEqual({ runs: 0, jobs: 0, audits: 0, ledger: 0, queued: 0 });

    // Pricing needs no provider to be UP, so the estimate still answers.
    const estimate = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });
    expect(estimate.statusCode).toBe(200);
    expect(estimate.json().translatable).toBe(2);
  });

  it("refuses a selection whose every entry is already translated, and records no run", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await giveSister(content, content.groupA, "coat-1");
    await giveSister(content, content.groupB, "scarf-1");

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("Nothing would be bought");
    // No run row either: a refused repeat must not leave a record that reads
    // like a spend.
    await expect(prisma.bulkTranslationRun.count()).resolves.toBe(0);
  });

  it("🔴 #349: a second press while the first run is open is a 409, and records no empty run", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await contentTranslationQueue.obliterate({ force: true });
    const body = { entryIds: [content.entryA], targetLocales: ["fa"] };

    const first = await post(START_URL, admin.cookie, body);
    expect(first.statusCode, first.body).toBe(202);
    const second = await post(START_URL, admin.cookie, body);
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json().error.key).toBe("translation_bulk.already_running");
    const runs = await prisma.bulkTranslationRun.findMany({ select: { id: true } });
    expect(runs).toEqual([{ id: first.json().id }]);

    // One entry that is free is a run, and says which it left out.
    const mixed = await post(START_URL, admin.cookie, {
      ...body,
      entryIds: [content.entryA, content.entryB],
    });
    expect(mixed.statusCode, mixed.body).toBe(202);
    const read = await app.inject({
      method: "GET",
      url: `/admin/i18n/bulk-translate/${mixed.json().id}`,
      headers: { cookie: admin.cookie },
    });
    expect(read.json().skipped).toEqual([{ entryId: content.entryA, reason: "already_running" }]);
  });

  it("starts only the new entry and records the skipped one with its reason", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await giveSister(content, content.groupA, "coat-1");

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(202);
    expect(res.json().jobs).toBe(1);

    const read = await get(`/admin/i18n/bulk-translate/${res.json().id}`, admin.cookie);
    expect(read.statusCode).toBe(200);
    // The run says which entries it did NOT buy and why — a thinner run with
    // no explanation is indistinguishable from a dropped selection.
    expect(read.json().skipped).toEqual([
      { entryId: content.entryA, reason: "already_translated" },
    ]);
    expect(read.json().counts.total).toBe(1);
  });

  it("refuses an unknown entry id before creating the run", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA, "cmnope0000000000000000000"],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(404);
    await expect(prisma.bulkTranslationRun.count()).resolves.toBe(0);
    await expect(prisma.translationJob.count()).resolves.toBe(0);
  });

  it("takes its ceiling from the setting at request time", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    const third = await createEntryForAdmin(
      {
        contentTypeId: content.typeId,
        title: "belt-2",
        slug: "belt-2",
        data: { headline: "A belt", body: "Plain." },
      },
      admin.id,
      rootAccess(),
    );
    await prisma.setting.create({
      data: {
        key: "bulk_translate_max_entries",
        group: "automation",
        label: "Bulk translate ceiling",
        type: "NUMBER",
        value: 2,
      },
    });

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB, third.id],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("at most 2");
    await expect(prisma.bulkTranslationRun.count()).resolves.toBe(0);
  });

  it("refuses an unknown key and an empty selection", async () => {
    const admin = await asAdmin(app);

    // There is no `confirm` flag: confirmation IS calling this endpoint after
    // the estimate, and an unknown key is refused rather than ignored (#530).
    const extra = await post(START_URL, admin.cookie, { entryIds: ["x"], confirm: true });
    expectValidationError(extra);

    const empty = await post(START_URL, admin.cookie, { entryIds: [] });
    expectValidationError(empty, "entryIds");
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const guest = await post(START_URL, undefined, { entryIds: ["x"] });
    expect(guest.statusCode).toBe(401);
    expect(guest.json().error.details?.fields).toBeUndefined();

    const garbage = await post(START_URL, "access_token=not-a-token", { entryIds: ["x"] });
    expect(garbage.statusCode).toBe(401);

    const customer = await asUser(app);
    const signedIn = await post(START_URL, customer.cookie, { entryIds: ["x"] });
    expect(signedIn.statusCode).toBe(403);
  });

  it("refuses an admin without content:manage, writing nothing", async () => {
    const admin = await asAdminWithout(app, "content:manage");
    await seedLocales();
    await seedProvider();
    const owner = await asAdmin(app);
    const content = await seedContent(owner.id);

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
    });

    expectError(res, 403);
    await expect(prisma.bulkTranslationRun.count()).resolves.toBe(0);
  });

  it("meters the spend at 30 an hour per actor while the estimate stays answerable", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    const content = await seedContent(admin.id);
    // No provider: every start below is refused at the first check, which keeps
    // the scenario cheap AND asserts the right thing — a refused attempt still
    // spends the meter, or an actor could retry a spend endpoint for free.
    const metered = RATE_LIMIT_TIERS.metered;
    expect(metered.max, "this scenario sends exactly `max` priming calls").toBe(30);
    expect(metered.timeWindow).toBe("1 hour");

    for (let i = 0; i < metered.max; i += 1) {
      const res = await post(START_URL, admin.cookie, { entryIds: [content.entryA] });
      expect(res.statusCode, `priming call ${i + 1} of ${metered.max}`).toBe(400);
    }

    const refused = await post(START_URL, admin.cookie, { entryIds: [content.entryA] });
    expectError(refused, 429, "RATE_LIMITED");
    expect(refused.headers["retry-after"]).toBeDefined();

    // 🔴 The half that tells the two possible 429s apart. The abuse gate's
    // refusal is byte-identical to the limiter's by design (#683), and it
    // blocks the CALLER; this one is the route's meter. So the same actor's
    // estimate must still answer — and it must, for the product reason too:
    // refusing the price alongside the spend is what makes an operator start
    // blind.
    const estimate = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
    });
    expect(estimate.statusCode).toBe(200);
  });

  it("🔴 prices the job for an operator who may not buy it (#981, T30.167 AC 3)", async () => {
    // The scenario this file carried a TRIPWIRE for instead of an assertion,
    // because the actor did not exist. The route gates the estimate on
    // `content.*.view` and the start on `content.*.create`; permissions come
    // only from expanding coarse capabilities, and `content:manage` expanded to
    // both — so the real bar on SPENDING was "may edit content", and a
    // forbidden case phrased "may price it but not buy it" was inexpressible.
    // `asAdminWithout` would have handed back a fully privileged actor and the
    // scenario would have asserted nothing.
    //
    // Wave 2 minted `content:read` (#981), and the product answer is the one the
    // route already implied: the estimate SPENDS NOTHING — it is declared a
    // POST-as-query, "no run, no job, no audit row, no provider call" — while
    // the start is the largest single spend one click can cause in an instance
    // with no hard spend ceiling, by design (T45.0a). A reader may ask the
    // price. A reader may not pay it.
    const reader = await asAdminWithCapability(app, ["content:read"]);
    await seedLocales();
    await seedProvider();
    const owner = await asAdmin(app);
    const content = await seedContent(owner.id);

    const priced = await post(ESTIMATE_URL, reader.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
    });
    expect([priced.statusCode, priced.body], "the reader could not price the job").toEqual([
      200,
      priced.body,
    ]);

    const bought = await post(START_URL, reader.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
    });
    expectError(bought, 403);
    // Nothing spent and nothing queued — a 403 after the run is created would be
    // the saved-view shape, and a spend endpoint is where it costs the most.
    await expect(prisma.bulkTranslationRun.count()).resolves.toBe(0);
  });

  it("the estimate and the start are still gated apart, as a property (#981)", () => {
    // The tripwire's surviving half, inverted. It used to assert that NO
    // capability separated the two, with instructions for whoever made it
    // possible; it now asserts that at least one does, so the scenario above
    // cannot quietly stop distinguishing anything.
    const separable = ALL_CAPABILITIES.filter((capability) => {
      const granted = new Set(expandAlias(capability));
      return granted.has("content.*.view") && !granted.has("content.*.create");
    });

    expect(
      separable,
      "no capability grants the estimate's permission without the start's any more, so the " +
        "scenario above is refusing an actor who holds nothing rather than an actor who may " +
        "price but not buy — which is the state this assertion was written to end",
    ).not.toEqual([]);
  });

  it("carries no actor identity and no entry text in the accepted body", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
    });

    expect(res.statusCode).toBe(202);
    // TWO layers hold this absence: the mapper returns `{id, jobs, estimate}`
    // and the response schema is `additionalProperties: false`. Breaking either
    // one alone leaves the assertion green, so it is written over the raw body
    // and names the stored column that must not arrive.
    expect(res.body, "the requester's id is stored on the run, not published").not.toContain(
      "requestedById",
    );
    expect(res.body).not.toContain(admin.id);
    expect(res.body).not.toContain(admin.email);
    expect(res.body, "figures, never content — the audit line follows the same rule").not.toContain(
      A_HEADLINE,
    );
    expectNoPii(res.json());
  });
});

/**
 * A run with children, built directly.
 *
 * The read derives everything from the child rows, so the cheapest honest
 * fixture is the rows themselves — no provider, no locale config, no queue.
 * Going through the start instead would test the start.
 */
async function seedRun(
  actorId: string,
  children: { status: string; usageUnits?: number }[],
  overrides: { skipped?: unknown; organizationId?: string } = {},
): Promise<{ runId: string; entryId: string; jobIds: string[] }> {
  const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "coat-1",
      slug: "coat-1",
      data: { headline: A_HEADLINE },
    },
  });
  const run = await prisma.bulkTranslationRun.create({
    data: {
      requestedById: actorId,
      targetLocales: ["fa"],
      currencyCode: "EUR",
      estimatedUnits: A_UNITS,
      estimatedCostMinor: Math.ceil(A_UNITS * MINOR_PER_UNIT),
      ...(overrides.skipped ? { skipped: overrides.skipped as object } : {}),
      ...(overrides.organizationId ? { organizationId: overrides.organizationId } : {}),
    },
  });
  const jobIds: string[] = [];
  for (const child of children) {
    const job = await prisma.translationJob.create({
      data: {
        entryId: entry.id,
        sourceLocale: "en",
        targetLocales: ["fa"],
        status: child.status,
        usageUnits: child.usageUnits ?? 0,
        bulkRunId: run.id,
      },
    });
    jobIds.push(job.id);
  }
  return { runId: run.id, entryId: entry.id, jobIds };
}

describe("GET /admin/i18n/bulk-translate/{id} — progress derived from the children", () => {
  it("reads RUNNING, not QUEUED, while its children are queued", async () => {
    const admin = await asAdmin(app);
    const { runId, entryId } = await seedRun(admin.id, [
      { status: "QUEUED" },
      { status: "QUEUED" },
    ]);

    const res = await get(`/admin/i18n/bulk-translate/${runId}`, admin.cookie);

    expect(res.statusCode).toBe(200);
    // The response enum declares QUEUED because it is the single job's shared
    // vocabulary, but `readBulkTranslationRun` can never answer it: any pending
    // child makes the run RUNNING. A client waiting for QUEUED waits forever.
    expect(res.json().status).toBe("RUNNING");
    expect(res.json().counts).toEqual({
      total: 2,
      completed: 0,
      partial: 0,
      failed: 0,
      pending: 2,
    });
    // Nothing has been bought yet: the estimate stands beside a zero actual.
    expect(res.json().usageUnits).toBe(0);
    expect(res.json().estimatedUnits).toBe(A_UNITS);
    expect(res.json().jobs.map((job: { entryId: string }) => job.entryId)).toEqual([
      entryId,
      entryId,
    ]);
  });

  it("derives PARTIAL from the children and sums the units actually spent", async () => {
    const admin = await asAdmin(app);
    const { runId } = await seedRun(admin.id, [
      { status: "COMPLETED", usageUnits: 40 },
      { status: "FAILED" },
    ]);

    const res = await get(`/admin/i18n/bulk-translate/${runId}`, admin.cookie);

    expect(res.statusCode).toBe(200);
    // "Some of it exists" is the true answer at the top, not an error.
    expect(res.json().status).toBe("PARTIAL");
    expect(res.json().counts).toMatchObject({ total: 2, completed: 1, failed: 1, pending: 0 });
    // The two numbers side by side, and neither overwrote the other.
    expect(res.json().usageUnits).toBe(40);
    expect(res.json().estimatedUnits).toBe(A_UNITS);
  });

  it("reads COMPLETED once every child has, with no status stored anywhere", async () => {
    const admin = await asAdmin(app);
    const { runId } = await seedRun(admin.id, [
      { status: "COMPLETED", usageUnits: 12 },
      { status: "COMPLETED", usageUnits: 30 },
    ]);

    const res = await get(`/admin/i18n/bulk-translate/${runId}`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("COMPLETED");
    expect(res.json().usageUnits).toBe(42);
    // The derivation is the whole design: there is no status column to drift.
    expect(Object.keys(await prisma.bulkTranslationRun.findFirstOrThrow())).not.toContain("status");
  });

  it("round-trips the skipped entries through the JSON column", async () => {
    const admin = await asAdmin(app);
    const skipped = [
      { entryId: "e-1", reason: "already_translated" },
      { entryId: "e-2", reason: "nothing_translatable" },
    ];
    const { runId } = await seedRun(admin.id, [{ status: "QUEUED" }], { skipped });

    const res = await get(`/admin/i18n/bulk-translate/${runId}`, admin.cookie);

    expect(res.statusCode).toBe(200);
    expect(res.json().skipped).toEqual(skipped);
  });

  it("answers 404 for an id that is not cuid-shaped", async () => {
    const admin = await asAdmin(app);
    const res = await get("/admin/i18n/bulk-translate/not-an-id", admin.cookie);
    // 404 in the standard envelope, never a 500 out of an id parser.
    expect(res.statusCode).toBe(404);
    expect(res.json().error.message).toContain("bulk translation run was not found");
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const admin = await asAdmin(app);
    const { runId } = await seedRun(admin.id, [{ status: "QUEUED" }]);

    const guest = await get(`/admin/i18n/bulk-translate/${runId}`);
    expect(guest.statusCode).toBe(401);

    const garbage = await app.inject({
      method: "GET",
      url: `/admin/i18n/bulk-translate/${runId}`,
      headers: { cookie: "access_token=not-a-token" },
    });
    expect(garbage.statusCode).toBe(401);

    const customer = await asUser(app);
    const signedIn = await get(`/admin/i18n/bulk-translate/${runId}`, customer.cookie);
    expect(signedIn.statusCode).toBe(403);
  });

  it("refuses an admin whose role does not hold content:manage", async () => {
    const owner = await asAdmin(app);
    const { runId } = await seedRun(owner.id, [{ status: "QUEUED" }]);
    const other = await asAdminWithout(app, "content:manage");

    const res = await get(`/admin/i18n/bulk-translate/${runId}`, other.cookie);
    expectError(res, 403);
  });

  it("carries no actor identity and no entry text", async () => {
    const admin = await asAdmin(app);
    const { runId } = await seedRun(admin.id, [{ status: "COMPLETED", usageUnits: 8 }]);

    const res = await get(`/admin/i18n/bulk-translate/${runId}`, admin.cookie);

    expect(res.statusCode).toBe(200);
    // `requestedById` is on the row and must not be on the wire — two layers
    // again, the mapper and `additionalProperties: false`.
    expect(res.body).not.toContain("requestedById");
    expect(res.body).not.toContain(admin.id);
    expect(res.body).not.toContain(admin.email);
    expect(res.body).not.toContain(A_HEADLINE);
    expectNoPii(res.json());
  });
});

describe("POST /admin/i18n/bulk-translate/ and /admin/entries/{id}/translate — F-333, F-334: refused at the start", () => {
  it("🔴 F-333: with content_automation off a bulk start and a single translate answer 400 automation.disabled and create nothing", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await setFeature("content_automation", false, { id: "system" });
    await contentTranslationQueue.obliterate({ force: true });

    const bulk = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });
    expect(expectError(bulk, 400).key).toBe("automation.disabled");
    const single = await post(`/admin/entries/${content.entryA}/translate`, admin.cookie, {
      targetLocales: ["fa"],
    });
    expect(expectError(single, 400).key).toBe("automation.disabled");

    expect(await sideEffectCounts()).toMatchObject({ runs: 0, jobs: 0, queued: 0 });
  });

  it("🔒 a published sister is rewritten only by somebody who may take a page down (#258)", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await giveSister(content, content.groupA, "coat");
    const live = await prisma.entry.updateManyAndReturn({
      where: { translationGroupId: content.groupA, locale: "fa" },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    // The author tier: may make and edit, may not publish.
    const translator = await asAdminWithCapability(app, ["content:author"]);
    const force = { targetLocales: ["fa"], force: true };

    const single = await post(
      `/admin/entries/${content.entryA}/translate`,
      translator.cookie,
      force,
    );
    expect(expectError(single, 403, "FORBIDDEN").key).toBe(
      "translation_job.published_needs_publish",
    );
    expect(await prisma.translationJob.count()).toBe(0);

    // Nothing but that page: refused in its own words, not "already translated" (#349).
    const alone = await post(START_URL, translator.cookie, {
      entryIds: [content.entryA],
      ...force,
    });
    expect(expectError(alone, 403, "FORBIDDEN").key).toBe(
      "translation_bulk.published_needs_publish",
    );
    expect(await prisma.bulkTranslationRun.count()).toBe(0);

    // In a selection that page is left out, with its reason, and the rest goes on.
    const both = { entryIds: [content.entryA, content.entryB], ...force };
    const skipped = [{ entryId: content.entryA, reason: "published_needs_publish" }];
    const quote = await post(ESTIMATE_URL, translator.cookie, both);
    expect(quote.json()).toMatchObject({ translatable: 1, skipped });
    const started = await post(START_URL, translator.cookie, both);
    expect(started.statusCode, started.body).toBe(202);
    expect(started.json()).toMatchObject({ jobs: 1, estimate: { skipped } });
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: live[0]!.id } })).status).toBe(
      "PUBLISHED",
    );

    // A draft sister is theirs to rewrite, and a publisher may rewrite the live one.
    await prisma.entry.update({ where: { id: live[0]!.id }, data: { status: "DRAFT" } });
    const draft = await post(
      `/admin/entries/${content.entryA}/translate`,
      translator.cookie,
      force,
    );
    expect(draft.statusCode, draft.body).toBe(202);
    await prisma.translationJob.deleteMany();
    await prisma.entry.update({ where: { id: live[0]!.id }, data: { status: "PUBLISHED" } });
    const publisher = await post(`/admin/entries/${content.entryA}/translate`, admin.cookie, force);
    expect(publisher.statusCode, publisher.body).toBe(202);
  });

  it("🔴 F-334: a run needing more calls than the operator has left is refused 422, naming both numbers, and creates nothing", async () => {
    const admin = await asAdmin(app);
    await seedLocales();
    await seedProvider();
    const content = await seedContent(admin.id);
    await prisma.setting.create({
      data: {
        key: "automation_actor_calls_per_hour",
        group: "automation",
        label: "Calls per operator per hour",
        type: "NUMBER",
        value: 1,
      },
    });
    await contentTranslationQueue.obliterate({ force: true });

    const estimate = await post(ESTIMATE_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });
    expect(estimate.json()).toMatchObject({ calls: 2 });

    const res = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA, content.entryB],
      targetLocales: ["fa"],
    });
    expect(res.statusCode, res.body).toBe(422);
    const error = res.json().error;
    expect(error.key).toBe("automation.run_exceeds_hourly_limit");
    expect(error.message).toContain("2");
    expect(error.message).toContain("1");
    expect(error.details).toMatchObject({ needed: 2, remaining: 1 });
    expect(await sideEffectCounts()).toMatchObject({ runs: 0, jobs: 0, queued: 0 });

    // What fits still starts.
    const fits = await post(START_URL, admin.cookie, {
      entryIds: [content.entryA],
      targetLocales: ["fa"],
    });
    expect(fits.statusCode).toBe(202);
  });
});
