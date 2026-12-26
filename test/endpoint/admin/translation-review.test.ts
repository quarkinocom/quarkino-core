import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asBareAdmin } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectRowCount } = await import("../../helpers/round-trip.js");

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
 * The review surface's HTTP contract (M61 T61.7). The workflow itself lives in
 * `test/integration/translation-review.test.ts`; this file pins the one thing
 * these four endpoints exist to separate — WHO may make machine text canon
 * (AC 6, both directions) — plus the gate order and the tenancy boundary.
 */
/** A machine-marked draft as the translation job leaves it, without the provider machinery. */
async function makeReviewable(organizationId?: string): Promise<string> {
  // The review sheet reads the machine's text out of the entry's data THROUGH
  // the content type's declared translatable fields, so a type with no fields
  // yields `machineText: null` however full the data column is. A fixture that
  // only wrote `data` would pass every count and prove nothing about the text.
  // Upserted rather than created: the definition's key is unique instance-wide,
  // and a scenario that builds two reviewable drafts would otherwise collide
  // with itself on the second one.
  const headline = await prisma.contentFieldDefinition.upsert({
    where: { key: "headline" },
    update: {},
    create: { key: "headline", label: "Headline", type: "TEXT" },
  });
  const type = await prisma.contentType.create({
    data: {
      key: `piece-${Math.random().toString(36).slice(2, 8)}`,
      name: "Piece",
      kind: "COLLECTION",
      fields: { create: [{ fieldId: headline.id, sortOrder: 0 }] },
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Sister",
      slug: `sister-${Math.random().toString(36).slice(2, 8)}`,
      locale: "fa",
      data: { headline: "متن ماشینی" },
      ...(organizationId ? { organizationId } : {}),
    },
  });
  await prisma.entryFieldOrigin.create({
    data: {
      entryId: entry.id,
      fieldPath: "headline",
      origin: "MACHINE",
      sourceLocale: "en",
      sourceRevision: 1,
      providerKey: "fake",
    },
  });
  return entry.id;
}

describe("/admin/i18n/review — the authority boundary and the tenancy answer", () => {
  it("gates every path for a bare admin, before anything else answers", async () => {
    const bare = await asBareAdmin(app);
    for (const [method, url] of [
      ["GET", "/admin/i18n/review/"],
      ["GET", "/admin/i18n/review/some-id"],
      ["POST", "/admin/i18n/review/some-id/approve"],
      ["POST", "/admin/i18n/review/some-id/reject"],
    ] as const) {
      const res = await app.inject({ method, url, headers: { cookie: bare.cookie } });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
  });

  /** 🔒 AC 6 — the verbs answer to their own grant, in both directions. */
  it("refuses the content wildcard on approve, and admits the review grant", async () => {
    const entryId = await makeReviewable();

    // The whole of content:manage — every content.* action — is NOT enough:
    // requesting (and paying for) a translation is a different power from
    // declaring its output canon, and `grantCovers` is segment-wise on purpose.
    const contentManager = await asAdminWithCapability(app, ["content:manage"]);
    const refused = await app.inject({
      method: "POST",
      url: `/admin/i18n/review/${entryId}/approve`,
      headers: { cookie: contentManager.cookie },
    });
    expect(refused.statusCode).toBe(403);
    expect(await prisma.entryFieldOrigin.count({ where: { entryId } })).toBe(1);

    // The supervisory grant, held through a minted role, passes — proving the
    // permission is one an operator can actually HOLD, not just a catalog row.
    const reviewer = await asAdminWithCapability(app, ["translation_review:manage"]);
    const approved = await app.inject({
      method: "POST",
      url: `/admin/i18n/review/${entryId}/approve`,
      headers: { cookie: reviewer.cookie },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toEqual({ approved: 1, learned: 0 });
    expect(await prisma.entryFieldOrigin.count({ where: { entryId } })).toBe(0);
  });

  it("reads with content view; the review grant alone reads nothing", async () => {
    const entryId = await makeReviewable();

    const viewer = await asAdminWithCapability(app, ["content:manage"]);
    const queue = await app.inject({
      method: "GET",
      url: "/admin/i18n/review/",
      headers: { cookie: viewer.cookie },
    });
    expect(queue.statusCode).toBe(200);
    expect(queue.json().total).toBe(1);
    const sheet = await app.inject({
      method: "GET",
      url: `/admin/i18n/review/${entryId}`,
      headers: { cookie: viewer.cookie },
    });
    expect(sheet.statusCode).toBe(200);
    expect(sheet.json().entryId).toBe(entryId);

    // The verb grant is not a read grant: a reviewer who may approve still
    // needs content view to see what they are approving.
    const reviewerOnly = await asAdminWithCapability(app, ["translation_review:manage"]);
    const denied = await app.inject({
      method: "GET",
      url: "/admin/i18n/review/",
      headers: { cookie: reviewerOnly.cookie },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("answers another tenant's draft and a made-up id identically, with 404", async () => {
    const admin = await asAdmin(app);
    const other = await prisma.organization.create({ data: { key: "acme-tr", name: "Acme" } });
    const foreignId = await makeReviewable(other.id);

    const foreign = await app.inject({
      method: "POST",
      url: `/admin/i18n/review/${foreignId}/approve`,
      headers: { cookie: admin.cookie },
    });
    expect(foreign.statusCode).toBe(404);
    // The refused attempt released nothing in the other tenant.
    expect(await prisma.entryFieldOrigin.count({ where: { entryId: foreignId } })).toBe(1);

    const madeUp = await app.inject({
      method: "POST",
      url: "/admin/i18n/review/cmnope0000000000000000000/approve",
      headers: { cookie: admin.cookie },
    });
    expect(madeUp.statusCode).toBe(404);
    expect(foreign.json().error.code).toBe(madeUp.json().error.code);
  });

  it("refuses to approve or reject an entry with nothing to review", async () => {
    const admin = await asAdmin(app);
    const type = await prisma.contentType.create({
      data: { key: "plain-tr", name: "Plain", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Human", slug: "human-tr", data: {} },
    });
    for (const verb of ["approve", "reject"] as const) {
      const res = await app.inject({
        method: "POST",
        url: `/admin/i18n/review/${entry.id}/${verb}`,
        headers: { cookie: admin.cookie },
      });
      expect(res.statusCode, verb).toBe(400);
      expect(res.json().error.message).toBe(
        "This entry has no machine-written fields awaiting review.",
      );
    }
  });
});

// =============================================================================
// M30 T30.168 — the four routes AS ENDPOINTS.
//
// 🔴 Everything above this line is invisible to `_meta/conventions.test.ts`: the
// describe is titled `/admin/i18n/review`, which has no METHOD, so the registry
// reads no endpoints out of this file and all four showed as untested. Third
// instance of #944 in this lane.
//
// The bundle's claims are proved across two files already — this one for the
// authority boundary and the tenancy answer, and
// `test/integration/translation-review.test.ts` for the consequences (the
// derived verdict, the memory, the publish gate, the setting that only
// tightens). The scenario documents audit both by block name. What these add is
// the endpoint contract neither had reason to state: the paging bounds, the
// exact wire shapes, the 401, a read that writes nothing, and the asymmetry
// between the two verbs.
// =============================================================================

describe("GET /admin/i18n/review/ — the queue a machine filled", () => {
  const queue = (cookie: string | undefined, query = "") =>
    app.inject({
      method: "GET",
      url: `/admin/i18n/review/${query}`,
      ...(cookie ? { headers: { cookie } } : {}),
    });

  it("S1 200 — one row per draft, carrying what a reviewer triages on", async () => {
    const admin = await asAdmin(app);
    await makeReviewable();

    const res = await queue(admin.cookie);
    expect(res.statusCode).toBe(200);
    const [row] = res.json().entries;
    expect(Object.keys(row).sort()).toEqual(
      [
        "id",
        "locale",
        "machineFields",
        "providerKeys",
        "rejectedAt",
        "rejectionReason",
        "title",
        "updatedAt",
      ].sort(),
    );
    // The count and the provider are what make the queue triageable: how much
    // of this entry a machine wrote, and which machine.
    expect(row.machineFields).toBe(1);
    expect(row.providerKeys).toEqual(["fake"]);
    expect([res.json().total, res.json().page, res.json().pageSize]).toEqual([1, 1, 20]);
  });

  it("S2 200 — nothing awaiting review is an empty queue with its meta", async () => {
    const admin = await asAdmin(app);
    expect((await queue(admin.cookie)).json()).toEqual({
      entries: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
  });

  it("S3 400 — the paging bounds, and a query key the queue does not have", async () => {
    const admin = await asAdmin(app);
    expectValidationError(await queue(admin.cookie, "?page=0"), "page");
    expectValidationError(await queue(admin.cookie, "?pageSize=101"), "pageSize");
    // There is nothing to filter by: the queue IS the set of drafts carrying
    // machine-origin rows, so a `status` parameter would be a second idea of
    // what the queue is.
    expectError(await queue(admin.cookie, "?status=DRAFT"), 400, "REQUEST_VALIDATION");
    // 🔴 But `?locale=` is NOT an unknown key anywhere in this API. The
    // validator injects an optional `locale` into every querystring schema that
    // does not declare one — "every request carries an optional locale",
    // written once rather than in seventy schemas. A scenario asserting that an
    // unknown query parameter is refused will reach for `locale` sooner or
    // later and be wrong about a protocol rule rather than about this endpoint.
    expect((await queue(admin.cookie, "?locale=fa")).statusCode).toBe(200);
  });

  it("S4 200 — it pages, and the total counts what the page does not show", async () => {
    const admin = await asAdmin(app);
    for (let i = 0; i < 3; i += 1) await makeReviewable();
    const page1 = await queue(admin.cookie, "?pageSize=2");
    expect(page1.json().entries).toHaveLength(2);
    expect(page1.json().total).toBe(3);
    expect((await queue(admin.cookie, "?pageSize=2&page=2")).json().entries).toHaveLength(1);
  });

  it("S5 401 — no session on any of the four paths, before the grant is consulted", async () => {
    const entryId = await makeReviewable();
    for (const [method, url] of [
      ["GET", "/admin/i18n/review/"],
      ["GET", `/admin/i18n/review/${entryId}`],
      ["POST", `/admin/i18n/review/${entryId}/approve`],
      ["POST", `/admin/i18n/review/${entryId}/reject`],
    ] as const) {
      expectError(await app.inject({ method, url }), 401, "UNAUTHORIZED");
    }
    // The sibling scenario above this block asserts 403 for a bare admin on the
    // same four paths; 401 and 403 are different guards and this is the half
    // that says the session is checked first.
    expect(await prisma.entryFieldOrigin.count({ where: { entryId } })).toBe(1);
  });
});

describe("GET /admin/i18n/review/{id} — the sheet a reviewer judges from", () => {
  it("S1 200 — the source, the machine's text, and whether the source has moved", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();

    const res = await app.inject({
      method: "GET",
      url: `/admin/i18n/review/${entryId}`,
      headers: { cookie: admin.cookie },
    });
    expect(Object.keys(res.json()).sort()).toEqual(
      [
        "entryId",
        "fields",
        "locale",
        "rejectedAt",
        "rejectionReason",
        "status",
        "title",
        "version",
      ].sort(),
    );
    const [field] = res.json().fields;
    expect(Object.keys(field).sort()).toEqual(
      [
        "fieldPath",
        "machineText",
        "providerKey",
        "sourceChanged",
        "sourceLocale",
        "sourceText",
      ].sort(),
    );
    // Staleness is a flag on the sheet rather than a refusal: a source that
    // moved after the machine read it is something a reviewer must SEE, and
    // deciding for them would be the wrong call.
    expect(field.sourceChanged).toBe(false);
    expect(field.machineText).toBe("متن ماشینی");
  });

  it("S2 200 — 🔴 the sheet stores nothing, and that is assertable by counting", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    const before = {
      origins: await prisma.entryFieldOrigin.count(),
      audits: await prisma.auditLog.count(),
      memory: await prisma.translationUnit.count(),
    };

    await app.inject({
      method: "GET",
      url: `/admin/i18n/review/${entryId}`,
      headers: { cookie: admin.cookie },
    });

    // AC3. The reviewer's own edit goes through the ordinary validated entry
    // update; this read is a projection of rows that already exist, and a
    // review surface that wrote a "seen" marker would be a second state to
    // keep true — which is exactly what deriving the queue avoids.
    expect({
      origins: await prisma.entryFieldOrigin.count(),
      audits: await prisma.auditLog.count(),
      memory: await prisma.translationUnit.count(),
    }).toEqual(before);
  });

  it("S3 404 — an id that is not an entry, in the standard envelope", async () => {
    const admin = await asAdmin(app);
    expectError(
      await app.inject({
        method: "GET",
        url: "/admin/i18n/review/cmnope0000000000000000000",
        headers: { cookie: admin.cookie },
      }),
      404,
      "NOT_FOUND",
    );
  });
});

describe("POST /admin/i18n/review/{id}/approve — make the machine text canon", () => {
  const approve = (cookie: string, entryId: string) =>
    app.inject({
      method: "POST",
      url: `/admin/i18n/review/${entryId}/approve`,
      headers: { cookie },
    });

  it("S1 200 — the two counters, and the origin rows that were holding publication", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();

    const res = await approve(admin.cookie, entryId);
    expect(res.statusCode).toBe(200);
    // No body on the way in and exactly two numbers on the way out: the verdict
    // is derived from what survived untouched, never claimed by the client.
    expect(Object.keys(res.json()).sort()).toEqual(["approved", "learned"]);
    expect(res.json().approved).toBe(1);
    // 🔴 The round-trip that matters: clearing the origin rows IS what releases
    // the entry to publish, so the response's `1` means nothing without it.
    await expectRowCount("entryFieldOrigin", { entryId }, 0);
  });

  it("S2 400 — 🔴 approving twice, because the first approval left nothing to approve", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    expect((await approve(admin.cookie, entryId)).statusCode).toBe(200);

    const second = await approve(admin.cookie, entryId);
    // Not idempotent, and not arbitrarily: approval consumes the thing it acts
    // on. A second 200 would be a claim that something was re-approved, which
    // is the same objection as approving an entry that never had machine text.
    expectError(second, 400, "BAD_REQUEST");
    expect(second.json().error.message).toBe(
      "This entry has no machine-written fields awaiting review.",
    );
  });

  it("S3 200 — the approval is written to the audit trail against the entry", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    await approve(admin.cookie, entryId);

    // Making somebody else's machine text canon is an act with an author.
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "translation_review.approved", targetId: entryId },
    });
    expect(audit.actorId).toBe(admin.id);
  });
});

describe("POST /admin/i18n/review/{id}/reject — looked at and refused", () => {
  const reject = (cookie: string, entryId: string) =>
    app.inject({
      method: "POST",
      url: `/admin/i18n/review/${entryId}/reject`,
      headers: { cookie },
    });

  it("S1 200 — one counter, and the marks STAY so the draft stays unpublishable", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();

    const res = await reject(admin.cookie, entryId);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ rejected: 1 });
    // 🔴 Reject releases nothing. The machine text was looked at and refused,
    // so the entry is still carrying machine-written fields and still cannot be
    // published — a later re-run or a human rewrite takes it from there.
    await expectRowCount("entryFieldOrigin", { entryId }, 1);
  });

  it("S2 200 — 🔴 rejecting twice is allowed, which is the asymmetry with approve", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    expect((await reject(admin.cookie, entryId)).statusCode).toBe(200);

    // The two verbs differ because of what they CLEAR, not because of a rule
    // about repetition: approve consumes the origin rows and cannot run again,
    // reject consumes nothing and can. Recording a second refusal of text that
    // is still there is a true statement.
    const second = await reject(admin.cookie, entryId);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ rejected: 1 });
    await expectRowCount("entryFieldOrigin", { entryId }, 1);
  });

  it("S3 200 — the refusal is written to the audit trail with what was refused", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    await reject(admin.cookie, entryId);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "translation_review.rejected", targetId: entryId },
    });
    expect(audit.actorId).toBe(admin.id);
    // The count and the locale, because "a rejection happened" does not say
    // what the reviewer was looking at.
    expect(JSON.stringify(audit.metadata)).toContain('"fields":1');
    expect(JSON.stringify(audit.metadata)).toContain("fa");
  });
});

describe("GET /admin/i18n/review/ and GET /admin/i18n/review/{id} — an entry restricted to other roles (F-046)", () => {
  // Both narrowed by organisation alone, so an operator with `content.*.view`
  // read the title and machine text of a draft restricted to a role they lack.
  async function restricted(): Promise<string> {
    const id = await makeReviewable();
    const pinned = await prisma.role.create({
      data: { key: `vis_${Math.random().toString(36).slice(2, 8)}`, name: "Editors", level: 40 },
    });
    await prisma.entry.update({ where: { id }, data: { visibleToRoleIds: [pinned.id] } });
    return id;
  }

  it("🔴 leaves it out of the queue and 404s its sheet for an operator without the role", async () => {
    const id = await restricted();
    const outsider = await asAdminWithCapability(app, ["content:manage"]);
    const headers = { cookie: outsider.cookie };

    const queue = await app.inject({ method: "GET", url: "/admin/i18n/review/", headers });
    expect(queue.statusCode).toBe(200);
    expect(queue.json()).toMatchObject({ entries: [], total: 0 });

    const sheet = await app.inject({ method: "GET", url: `/admin/i18n/review/${id}`, headers });
    expectError(sheet, 404, "NOT_FOUND");
  });

  it.each(["approve", "reject"])(
    "🔴 POST /admin/i18n/review/{id}/%s — 404 for a reviewer without the role, and the machine marks stay",
    async (verb) => {
      const id = await restricted();
      const reviewer = await asAdminWithCapability(app, [
        "content:manage",
        "translation_review:manage",
      ]);

      const res = await app.inject({
        method: "POST",
        url: `/admin/i18n/review/${id}/${verb}`,
        headers: { cookie: reviewer.cookie },
      });

      expectError(res, 404, "NOT_FOUND");
      await expectRowCount("entryFieldOrigin", { entryId: id }, 1);
    },
  );

  it("the instance's own tier still sees it", async () => {
    const id = await restricted();
    const admin = await asAdminWithCapability(app, ["content:manage", "instance:manage"]);
    const queue = await app.inject({
      method: "GET",
      url: "/admin/i18n/review/",
      headers: { cookie: admin.cookie },
    });
    expect(queue.json().entries.map((row: { id: string }) => row.id)).toEqual([id]);
  });
});

describe("POST /admin/i18n/review/{id}/approve — F-335: approve carries the version it was read at", () => {
  const approve = (cookie: string, entryId: string, payload?: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/i18n/review/${entryId}/approve`,
      headers: { cookie },
      ...(payload ? { payload } : {}),
    });

  it("🔴 F-335: the sheet gives the version, and an approve over a draft rewritten since is a 409 that releases nothing", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    const sheet = await app.inject({
      method: "GET",
      url: `/admin/i18n/review/${entryId}`,
      headers: { cookie: admin.cookie },
    });
    const version = sheet.json().version as string;
    expect(version).toBe(
      (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).updatedAt.toISOString(),
    );

    // A job rewrites the draft after the reviewer opened it.
    await prisma.entry.update({
      where: { id: entryId },
      data: { data: { headline: "متن تازهٔ ماشین" } },
    });

    const stale = await approve(admin.cookie, entryId, { version });
    expect(expectError(stale, 409).key).toBe("common.changed_since_read");
    await expectRowCount("entryFieldOrigin", { entryId }, 1);
    expect(await prisma.auditLog.count({ where: { action: "translation_review.approved" } })).toBe(
      0,
    );

    // Read again, approved on what is there now.
    const fresh = (
      await app.inject({
        method: "GET",
        url: `/admin/i18n/review/${entryId}`,
        headers: { cookie: admin.cookie },
      })
    ).json().version as string;
    expect((await approve(admin.cookie, entryId, { version: fresh })).statusCode).toBe(200);
    await expectRowCount("entryFieldOrigin", { entryId }, 0);
  });

  it("F-335: without a version the last approval wins, and a malformed version is a 400", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    expectValidationError(
      await approve(admin.cookie, entryId, { version: "yesterday" }),
      "version",
    );
    expect((await approve(admin.cookie, entryId)).statusCode).toBe(200);
  });
});

describe("POST /admin/i18n/review/{id}/reject — F-336: a rejection is recorded and shown", () => {
  const reject = (cookie: string, entryId: string, payload?: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/i18n/review/${entryId}/reject`,
      headers: { cookie },
      ...(payload ? { payload } : {}),
    });

  it("🔴 F-336: the queue and the sheet show that a draft was rejected, with its reason and when", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    const before = await app.inject({
      method: "GET",
      url: "/admin/i18n/review/",
      headers: { cookie: admin.cookie },
    });
    expect(before.json().entries[0]).toMatchObject({ rejectedAt: null, rejectionReason: null });

    expect((await reject(admin.cookie, entryId, { reason: "Wrong register" })).statusCode).toBe(
      200,
    );

    const queue = await app.inject({
      method: "GET",
      url: "/admin/i18n/review/",
      headers: { cookie: admin.cookie },
    });
    const row = queue.json().entries[0];
    expect(row.rejectionReason).toBe("Wrong register");
    expect(typeof row.rejectedAt).toBe("string");
    const sheet = await app.inject({
      method: "GET",
      url: `/admin/i18n/review/${entryId}`,
      headers: { cookie: admin.cookie },
    });
    expect(sheet.json()).toMatchObject({ rejectionReason: "Wrong register" });
    expect(typeof sheet.json().rejectedAt).toBe("string");
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "translation_review.rejected", targetId: entryId },
    });
    expect(JSON.stringify(audit.metadata)).toContain("Wrong register");
  });

  it("🔴 #261: a refused page goes behind those nobody has refused, across the pages too", async () => {
    const admin = await asAdmin(app);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push(await makeReviewable());
    for (const [i, id] of ids.entries()) {
      await prisma.entry.update({ where: { id }, data: { updatedAt: new Date(2026, 0, i + 1) } });
    }
    const page = async (query: string) => {
      const res = await app.inject({
        method: "GET",
        url: `/admin/i18n/review/${query}`,
        headers: { cookie: admin.cookie },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().total).toBe(3);
      return (res.json().entries as { id: string }[]).map((row) => row.id);
    };
    const [oldest, middle, newest] = ids as [string, string, string];
    expect(await page("")).toEqual([oldest, middle, newest]);

    expect((await reject(admin.cookie, oldest)).statusCode).toBe(200);
    expect(await page("")).toEqual([middle, newest, oldest]);
    expect(await page("?pageSize=2")).toEqual([middle, newest]);
    expect(await page("?pageSize=2&page=2")).toEqual([oldest]);
    await reject(admin.cookie, middle);
    // A page that holds the end of the one and the start of the other.
    expect(await page("?pageSize=2")).toEqual([newest, oldest]);
    expect(await page("?pageSize=2&page=2")).toEqual([middle]);
  });

  it("F-336: a reason is optional, bounded, and a later machine rewrite clears the rejection", async () => {
    const admin = await asAdmin(app);
    const entryId = await makeReviewable();
    expectValidationError(
      await reject(admin.cookie, entryId, { reason: "x".repeat(501) }),
      "reason",
    );
    expect((await reject(admin.cookie, entryId)).statusCode).toBe(200);
    const stored = await prisma.entryFieldOrigin.findFirstOrThrow({ where: { entryId } });
    expect(stored.rejectedAt).not.toBeNull();
    expect(stored.rejectionReason).toBeNull();

    // A re-run writes the field again: what was refused is not what stands.
    const { recordMachineFields } =
      await import("../../../src/services/content/machine-origin.service.js");
    await recordMachineFields(
      entryId,
      [{ fieldPath: "headline", sourceLocale: "en", sourceRevision: 2, sourceHash: "h" }],
      "fake",
    );
    const after = await prisma.entryFieldOrigin.findFirstOrThrow({ where: { entryId } });
    expect(after.rejectedAt).toBeNull();
  });
});
