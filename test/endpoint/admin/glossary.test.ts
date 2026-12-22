import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const {
  asAdmin,
  asAdminWithCapability,
  asAdminWithout,
  asBareAdmin,
  asUser,
  giveSystemRole,
  ALL_CAPABILITIES,
} = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectFieldValidationError } =
  await import("../../helpers/contract.js");
const { expandAlias } = await import("../../../src/services/authz/legacy-aliases.js");
const { glossaryRevisionOf } = await import("../../../src/services/content/glossary.service.js");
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
 * The glossary's admin surface (M61 T61.2). The mechanics live in
 * `test/unit/glossary.test.ts` and the job behaviour in
 * `test/integration/glossary.test.ts`; this file pins the HTTP contract —
 * the gate, the strict bodies (#530), the #531 list shape, tenancy on the
 * write paths, and that the surface's writes move the revision.
 */
describe("/admin/i18n/glossary", () => {
  it("full CRUD round-trip, revision moving under it", async () => {
    const admin = await asAdmin(app);
    const base = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    const created = await app.inject({
      method: "POST",
      url: "/admin/i18n/glossary/",
      headers: { cookie: admin.cookie },
      payload: { term: "Quarkino", targets: { fa: "کوارکینو" } },
    });
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { term: { id: string } }).term.id;

    const listed = await app.inject({
      method: "GET",
      url: "/admin/i18n/glossary/?page=1&pageSize=10",
      headers: { cookie: admin.cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toMatchObject({
      total: 1,
      page: 1,
      pageSize: 10,
      terms: [{ term: "Quarkino", targets: { fa: "کوارکینو" } }],
    });

    const patched = await app.inject({
      method: "PATCH",
      url: `/admin/i18n/glossary/${id}`,
      headers: { cookie: admin.cookie },
      payload: { targets: {} },
    });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as { term: { targets: object } }).term.targets).toEqual({});

    const removed = await app.inject({
      method: "DELETE",
      url: `/admin/i18n/glossary/${id}`,
      headers: { cookie: admin.cookie },
    });
    expect(removed.statusCode).toBe(204);
    // Three writes = three revision advances, visible from the surface.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(base + 3);
  });

  it("imports rows with one revision advance, and refuses the unbounded (#530)", async () => {
    const admin = await asAdmin(app);
    // Relative: the counter is monotonic across the reset by design.
    const base = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    const imported = await app.inject({
      method: "POST",
      url: "/admin/i18n/glossary/import",
      headers: { cookie: admin.cookie },
      payload: { rows: [{ term: "Aria" }, { term: "Merino", targets: { fa: "مرینو" } }] },
    });
    expect(imported.statusCode).toBe(200);
    expect(imported.json()).toEqual({ created: 2, updated: 0 });
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(base + 1);

    const unknownKey = await app.inject({
      method: "POST",
      url: "/admin/i18n/glossary/import",
      headers: { cookie: admin.cookie },
      payload: { rows: [{ term: "x" }], mode: "merge" },
    });
    expect(unknownKey.statusCode).toBe(400);
    const oversized = await app.inject({
      method: "POST",
      url: "/admin/i18n/glossary/import",
      headers: { cookie: admin.cookie },
      payload: { rows: Array.from({ length: 501 }, (_, i) => ({ term: `t-${i}` })) },
    });
    expect(oversized.statusCode).toBe(400);
  });

  it("gates every path, answers a duplicate with 409 and another tenant's id with 404", async () => {
    // The permission hook is onRequest, so it answers before body validation
    // ever runs — an unauthorised caller learns nothing about the schema.
    const bare = await asBareAdmin(app);
    for (const [method, url] of [
      ["GET", "/admin/i18n/glossary/"],
      ["POST", "/admin/i18n/glossary/"],
      ["POST", "/admin/i18n/glossary/import"],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { cookie: bare.cookie },
        ...(method === "POST" ? { payload: {} } : {}),
      });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }

    const admin = await asAdmin(app);
    await app.inject({
      method: "POST",
      url: "/admin/i18n/glossary/",
      headers: { cookie: admin.cookie },
      payload: { term: "Quarkino" },
    });
    const duplicate = await app.inject({
      method: "POST",
      url: "/admin/i18n/glossary/",
      headers: { cookie: admin.cookie },
      payload: { term: "Quarkino" },
    });
    expect(duplicate.statusCode).toBe(409);

    // A term filed in another organisation answers as a made-up id does.
    const other = await prisma.organization.create({ data: { key: "acme-ge", name: "Acme" } });
    const foreign = await prisma.glossaryTerm.create({
      data: { organizationId: other.id, term: "Theirs", targets: {} },
    });
    const patched = await app.inject({
      method: "PATCH",
      url: `/admin/i18n/glossary/${foreign.id}`,
      headers: { cookie: admin.cookie },
      payload: { term: "Mine now" },
    });
    expect(patched.statusCode).toBe(404);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/admin/i18n/glossary/${foreign.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(deleted.statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// The five endpoints, one describe each (T30.166).
//
// The existing block above keeps the CRUD walk, the import's one advance and
// the tenancy 404s. What follows is the class-by-class surface: the list's
// shape, every refusal's own answer, the boundaries, and the revision — which
// is the only expensive number here, so every write scenario says what happened
// to it.
// ---------------------------------------------------------------------------

const URL_LIST = "/admin/i18n/glossary/";
const URL_IMPORT = "/admin/i18n/glossary/import";
const termUrl = (id: string) => `/admin/i18n/glossary/${id}`;

interface Body {
  [key: string]: unknown;
}

function headersFor(cookie: string | undefined, orgKey?: string): Record<string, string> {
  return {
    ...(cookie ? { cookie } : {}),
    // The acting-organisation header (M33 T33.4b): absent means the instance
    // itself, which is what every request meant before organisations existed.
    ...(orgKey ? { "x-organization": orgKey } : {}),
  };
}

async function get(cookie?: string, query = "", orgKey?: string): Promise<LightMyRequestResponse> {
  return await app.inject({
    method: "GET",
    url: `${URL_LIST}${query}`,
    headers: headersFor(cookie, orgKey),
  });
}

async function post(
  url: string,
  cookie: string | undefined,
  payload: Body,
  orgKey?: string,
): Promise<LightMyRequestResponse> {
  return await app.inject({ method: "POST", url, headers: headersFor(cookie, orgKey), payload });
}

async function patchTerm(
  id: string,
  cookie: string | undefined,
  payload: Body,
  orgKey?: string,
): Promise<LightMyRequestResponse> {
  return await app.inject({
    method: "PATCH",
    url: termUrl(id),
    headers: headersFor(cookie, orgKey),
    payload,
  });
}

async function del(
  id: string,
  cookie: string | undefined,
  orgKey?: string,
): Promise<LightMyRequestResponse> {
  return await app.inject({
    method: "DELETE",
    url: termUrl(id),
    headers: headersFor(cookie, orgKey),
  });
}

/** Create a term through the endpoint and hand back its id. */
async function makeTerm(cookie: string, body: Body, orgKey?: string): Promise<string> {
  const res = await post(URL_LIST, cookie, body, orgKey);
  expect(res.statusCode, `fixture create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return (res.json() as { term: { id: string } }).term.id;
}

/**
 * A second organisation this operator may act in.
 *
 * Acting inside an organisation REPLACES the caller's capabilities with the ones
 * their role grants THERE, so the membership carries the editor role — without
 * it the switch succeeds and every write is a 403 for a reason that has nothing
 * to do with the glossary.
 */
async function secondOrganisation(userId: string): Promise<{ id: string; key: string }> {
  const roleId = await giveSystemRole(userId, "editor");
  const org = await prisma.organization.create({ data: { key: "acme-glossary", name: "Acme" } });
  await prisma.membership.create({
    data: { userId, organizationId: org.id, roleId, status: "ACTIVE" },
  });
  return { id: org.id, key: org.key };
}

describe("GET /admin/i18n/glossary/ — the tenant's own vocabulary, alphabetically", () => {
  it("reads alphabetically, whatever order the terms arrived in", async () => {
    const admin = await asAdmin(app);
    for (const term of ["Zebrano", "Alcantara", "Merino"]) {
      await makeTerm(admin.cookie, { term });
    }

    const res = await get(admin.cookie);

    expect(res.statusCode).toBe(200);
    // A glossary is consulted the way a dictionary is; creation order answers
    // "is this term protected?" only by exhaustion.
    expect(res.json().terms.map((row: { term: string }) => row.term)).toEqual([
      "Alcantara",
      "Merino",
      "Zebrano",
    ]);
    expect(res.json()).toMatchObject({ total: 3, page: 1, pageSize: 20 });
  });

  it("pages with an envelope that counts every match, not the page", async () => {
    const admin = await asAdmin(app);
    for (const term of ["Alcantara", "Merino", "Zebrano"]) {
      await makeTerm(admin.cookie, { term });
    }

    const res = await get(admin.cookie, "?page=2&pageSize=1");

    expect(res.statusCode).toBe(200);
    expect(res.json().terms.map((row: { term: string }) => row.term)).toEqual(["Merino"]);
    expect(res.json()).toMatchObject({ total: 3, page: 2, pageSize: 1 });
  });

  it("answers an empty glossary with an empty page, not a 404", async () => {
    const admin = await asAdmin(app);
    const res = await get(admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ terms: [], total: 0, page: 1, pageSize: 20 });
  });

  it("refuses an oversized page and an unknown key, and accepts the injected locale", async () => {
    const admin = await asAdmin(app);

    // #531: asking for more than the maximum is REFUSED, not clamped.
    expectValidationError(await get(admin.cookie, "?pageSize=101"));
    expectValidationError(await get(admin.cookie, "?page=0"));
    expectValidationError(await get(admin.cookie, "?sort=term"));

    // …but `locale` is injected into EVERY querystring schema by
    // validation.plugin.ts, so it is never an unknown key — and it means
    // nothing here.
    expect((await get(admin.cookie, "?locale=fa")).statusCode).toBe(200);
  });

  it("shows one organisation's vocabulary to that organisation only", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const other = await secondOrganisation(admin.id);
    await makeTerm(admin.cookie, { term: "Quarkino", targets: { fa: "کوارکینو" } });
    await makeTerm(admin.cookie, { term: "Quarkino", targets: { fa: "دیگری" } }, other.key);

    const mine = await get(admin.cookie);
    const theirs = await get(admin.cookie, "", other.key);

    // The same term, two organisations, two different fixed targets — and
    // neither read can see the other's (AC 6).
    expect(mine.json()).toMatchObject({ total: 1, terms: [{ targets: { fa: "کوارکینو" } }] });
    expect(theirs.json()).toMatchObject({ total: 1, terms: [{ targets: { fa: "دیگری" } }] });
  });

  it("round-trips a Persian fixed target byte for byte", async () => {
    const admin = await asAdmin(app);
    await makeTerm(admin.cookie, { term: "Quarkino", targets: { fa: "کوارکینو" } });
    const res = await get(admin.cookie);
    expect(res.json().terms[0].targets.fa).toBe("کوارکینو");
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const guest = await get();
    expect(guest.statusCode).toBe(401);
    expect(guest.json().error.details?.fields).toBeUndefined();

    expect((await get("access_token=not-a-token")).statusCode).toBe(401);

    const customer = await asUser(app);
    expect((await get(customer.cookie)).statusCode).toBe(403);
  });

  it("refuses an admin whose role does not hold content:manage", async () => {
    const admin = await asAdminWithout(app, "content:manage");
    expectError(await get(admin.cookie), 403);
  });
});

describe("POST /admin/i18n/glossary/ — a term, and what it costs the memory", () => {
  it("creates a term with a fixed target and advances the revision exactly once", async () => {
    const admin = await asAdmin(app);
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const res = await post(URL_LIST, admin.cookie, {
      term: "Quarkino",
      targets: { fa: "کوارکینو" },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().term).toMatchObject({ term: "Quarkino", targets: { fa: "کوارکینو" } });
    // One term costs this organisation its whole translation memory: the
    // counter is what T61.1 judges a unit's staleness by.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before + 1);
    await expect(
      prisma.glossaryTerm.count({ where: { organizationId: ROOT_ORGANIZATION_ID } }),
    ).resolves.toBe(1);
  });

  it("creates a do-not-translate term when no targets are given", async () => {
    const admin = await asAdmin(app);
    const res = await post(URL_LIST, admin.cookie, { term: "Merino" });
    expect(res.statusCode).toBe(201);
    expect(res.json().term.targets).toEqual({});
  });

  it("answers a duplicate with 409 and leaves the revision where it was", async () => {
    const admin = await asAdmin(app);
    await makeTerm(admin.cookie, { term: "Quarkino" });
    const after = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const duplicate = await post(URL_LIST, admin.cookie, { term: "Quarkino" });

    expect(duplicate.statusCode).toBe(409);
    // A refused write must not cost the memory anything.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(after);
  });

  it("refuses a missing term, an unknown key and an over-long term", async () => {
    const admin = await asAdmin(app);
    expectValidationError(await post(URL_LIST, admin.cookie, {}), "term");
    expectValidationError(await post(URL_LIST, admin.cookie, { term: "x", extra: 1 }));
    expectValidationError(await post(URL_LIST, admin.cookie, { term: "x".repeat(201) }), "term");
  });

  it("refuses a whitespace-only term through the DOMAIN bound, not the schema's", async () => {
    const admin = await asAdmin(app);
    const res = await post(URL_LIST, admin.cookie, { term: " " });

    // One character, so `minLength: 1` passes and `validTerm` is the only thing
    // left to refuse it. This pair is the only proof the inner guard is alive:
    // every other over-length input is answered by the schema first.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("BAD_REQUEST");
    expect(res.json().error.code).not.toBe("REQUEST_VALIDATION");
    await expect(prisma.glossaryTerm.count()).resolves.toBe(0);
  });

  it("drops a blank target silently, which changes the instruction", async () => {
    const admin = await asAdmin(app);
    const res = await post(URL_LIST, admin.cookie, {
      term: "Aria",
      targets: { fa: "   ", en: "Aria" },
    });

    expect(res.statusCode).toBe(201);
    // `{ fa: "   " }` asked for a fixed blank target; what is stored is "keep
    // the term unchanged in fa". Deliberate, and silent.
    expect(res.json().term.targets).toEqual({ en: "Aria" });
  });

  it("keeps Quark and quark apart — case is part of a brand", async () => {
    const admin = await asAdmin(app);
    expect((await post(URL_LIST, admin.cookie, { term: "Quark" })).statusCode).toBe(201);
    expect((await post(URL_LIST, admin.cookie, { term: "quark" })).statusCode).toBe(201);
    await expect(prisma.glossaryTerm.count()).resolves.toBe(2);
  });

  it("stores the trimmed term, so the round trip is not the echo", async () => {
    const admin = await asAdmin(app);
    const res = await post(URL_LIST, admin.cookie, { term: "  Quarkino  " });
    expect(res.statusCode).toBe(201);
    expect(res.json().term.term).toBe("Quarkino");
    const listed = await get(admin.cookie);
    expect(listed.json().terms[0].term).toBe("Quarkino");
  });

  it("does not advance another organisation's revision", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const other = await secondOrganisation(admin.id);
    const rootBefore = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    const otherBefore = await glossaryRevisionOf(other.id);

    await makeTerm(admin.cookie, { term: "Theirs" }, other.key);

    // A cross-tenant bump would invalidate a tenant's memory on a neighbour's
    // edit — a cost that shows up as a translation bill, not as an error.
    expect(await glossaryRevisionOf(other.id)).toBe(otherBefore + 1);
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(rootBefore);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const guest = await post(URL_LIST, undefined, { term: "x" });
    expect(guest.statusCode).toBe(401);
    expect(guest.json().error.details?.fields).toBeUndefined();

    expect((await post(URL_LIST, "access_token=not-a-token", { term: "x" })).statusCode).toBe(401);

    const customer = await asUser(app);
    expect((await post(URL_LIST, customer.cookie, { term: "x" })).statusCode).toBe(403);
  });

  it("refuses an admin without content:manage, writing nothing", async () => {
    const admin = await asAdminWithout(app, "content:manage");
    expectError(await post(URL_LIST, admin.cookie, { term: "x" }), 403);
    await expect(prisma.glossaryTerm.count()).resolves.toBe(0);
  });

  it("carries no organisation, actor or revision in the created body", async () => {
    const admin = await asAdmin(app);
    const res = await post(URL_LIST, admin.cookie, { term: "Quarkino" });

    expect(res.statusCode).toBe(201);
    // Held by two layers — the DTO mapper and `additionalProperties: false` —
    // so it is asserted over the raw body and names the stored columns.
    expect(res.body).not.toContain("organizationId");
    expect(res.body).not.toContain("glossaryRevision");
    expect(res.body).not.toContain(admin.id);
    expect(Object.keys(res.json().term).sort()).toEqual(["id", "targets", "term", "updatedAt"]);
  });

  it("🔴 a read-only content operator reads the glossary and cannot change it (#981, AC 3)", async () => {
    // AC 3's second operator, built at last. It did not exist when this bundle
    // was written: `content:manage` was the only capability naming `content.*`
    // and its action set was every action, so the file left a tripwire here
    // instead of an assertion.
    //
    // The product answer is the one the surface already implied. A glossary
    // term is an instruction to the translator, and every edit advances the
    // organisation's `glossaryRevision` — which invalidates its translation
    // memory, so the next job re-translates and re-bills. Reading the
    // vocabulary is ordinary content work; changing what every future
    // translation costs is not.
    const owner = await asAdmin(app);
    await makeTerm(owner.cookie, { term: "Quarkino", targets: { fa: "کوارکینو" } });
    const reader = await asAdminWithCapability(app, ["content:read"]);
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const read = await get(reader.cookie);
    expect([read.statusCode, read.body], "the reader could not read the glossary").toEqual([
      200,
      read.body,
    ]);
    expect(read.json().terms).toHaveLength(1);

    expectError(await post(URL_LIST, reader.cookie, { term: "Invented" }), 403);
    await expect(prisma.glossaryTerm.count()).resolves.toBe(1);
    // The revision is the expensive half and the one a status code cannot show:
    // a 403 that had already advanced it would have re-billed every future job.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before);
  });

  it("the read and the write are still gated apart, as a property (#981)", () => {
    // The tripwire's surviving half, inverted. It used to assert that NO
    // capability separated the two, with instructions for whoever made it
    // possible; it now asserts that at least one does, so the scenario above
    // cannot quietly become "an actor holding nothing is refused".
    const separable = ALL_CAPABILITIES.filter((capability) => {
      const granted = new Set(expandAlias(capability));
      return granted.has("content.*.view") && !granted.has("content.*.edit");
    });

    expect(
      separable,
      "no capability grants `content.*.view` without `content.*.edit` any more, so the scenario " +
        "above no longer distinguishes a read-only operator from a stranger",
    ).not.toEqual([]);
  });
});

describe("PATCH /admin/i18n/glossary/{id} — changing a term, and the no-op that still costs", () => {
  it("renames a term, advances the revision once, and moves updatedAt", async () => {
    const admin = await asAdmin(app);
    const id = await makeTerm(admin.cookie, { term: "Quarkino", targets: { fa: "کوارکینو" } });
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    const created = await prisma.glossaryTerm.findUniqueOrThrow({ where: { id } });

    const res = await patchTerm(id, admin.cookie, { term: "Quarkino Core" });

    expect(res.statusCode).toBe(200);
    expect(res.json().term).toMatchObject({
      term: "Quarkino Core",
      // `term` alone was sent, so the targets stand.
      targets: { fa: "کوارکینو" },
    });
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before + 1);
    const after = await prisma.glossaryTerm.findUniqueOrThrow({ where: { id } });
    expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime());
    expect((await get(admin.cookie)).json().terms[0].term).toBe("Quarkino Core");
  });

  it("REPLACES the targets map rather than merging into it", async () => {
    const admin = await asAdmin(app);
    const id = await makeTerm(admin.cookie, {
      term: "Quarkino",
      targets: { fa: "کوارکینو", en: "Quarkino GmbH" },
    });

    const res = await patchTerm(id, admin.cookie, { targets: { fa: "کوارکینوی نو" } });

    expect(res.statusCode).toBe(200);
    // A merge would leave `en` standing, and an operator clearing a wrong
    // English target would not be able to tell that it had not gone.
    expect(res.json().term.targets).toEqual({ fa: "کوارکینوی نو" });
  });

  it("refuses an empty body with 400, revision unmoved (#985, #1058)", async () => {
    const admin = await asAdmin(app);
    const id = await makeTerm(admin.cookie, { term: "Quarkino", targets: { fa: "کوارکینو" } });
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    const row = await prisma.glossaryTerm.findUniqueOrThrow({ where: { id } });

    const res = await patchTerm(id, admin.cookie, {});

    // 🔴 The first version of this scenario asserted `before + 1` — the defect
    // #985 fixed: `{}` updated nothing and bumped the revision anyway, and a
    // panel's Save button with nothing edited threw away the tenant's whole
    // translation memory.
    //
    // #985 AC5 then kept `{}` as a 200 no-op. #1058 SUPERSEDES that, API-wide:
    // measured, forty-three PATCH routes accepted `{}` and twelve refused it,
    // and only the refusal can be enforced on the published contract — a
    // "no-op without a write" has to be remembered in every handler, which is
    // how this route came to bump a counter in the first place. So `{}` is a
    // 400 on every PATCH, `_conformance` holds it there, and what #985 cared
    // about — the revision — is still asserted unmoved.
    expectValidationError(res);
    expect((await prisma.glossaryTerm.findUniqueOrThrow({ where: { id } })).term).toBe(row.term);
    expect(
      await glossaryRevisionOf(ROOT_ORGANIZATION_ID),
      "an empty PATCH discarded the organisation's translation memory",
    ).toBe(before);
  });

  it("answers a rename onto an existing term with 409, revision unmoved", async () => {
    const admin = await asAdmin(app);
    await makeTerm(admin.cookie, { term: "Merino" });
    const id = await makeTerm(admin.cookie, { term: "Alcantara" });
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const res = await patchTerm(id, admin.cookie, { term: "Merino" });

    // The update path catches the unique violation, unlike some sibling
    // surfaces where the create does and the update answers 500.
    expect(res.statusCode).toBe(409);
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before);
    await expect(
      prisma.glossaryTerm.findUniqueOrThrow({ where: { id } }).then((r) => r.term),
    ).resolves.toBe("Alcantara");
  });

  it("refuses an unknown key, an over-long term and a whitespace-only term", async () => {
    const admin = await asAdmin(app);
    const id = await makeTerm(admin.cookie, { term: "Quarkino" });

    expectValidationError(await patchTerm(id, admin.cookie, { nope: 1 }));
    expectValidationError(await patchTerm(id, admin.cookie, { term: "x".repeat(201) }), "term");

    const blank = await patchTerm(id, admin.cookie, { term: "   " });
    expect(blank.statusCode).toBe(400);
    expect(blank.json().error.code).toBe("BAD_REQUEST");
  });

  it("answers a made-up id, a malformed id and another organisation's term identically", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const other = await secondOrganisation(admin.id);
    const foreignId = await makeTerm(admin.cookie, { term: "Theirs" }, other.key);
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const madeUp = await patchTerm("cmnope0000000000000000000", admin.cookie, { term: "Mine" });
    const malformed = await patchTerm("not-an-id", admin.cookie, { term: "Mine" });
    const foreign = await patchTerm(foreignId, admin.cookie, { term: "Mine" });

    expect([madeUp.statusCode, malformed.statusCode, foreign.statusCode]).toEqual([404, 404, 404]);
    expect(foreign.json().error.code).toBe(madeUp.json().error.code);
    // Refused writes cost nothing, and the foreign row is untouched.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before);
    await expect(
      prisma.glossaryTerm.findUniqueOrThrow({ where: { id: foreignId } }).then((r) => r.term),
    ).resolves.toBe("Theirs");
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const admin = await asAdmin(app);
    const id = await makeTerm(admin.cookie, { term: "Quarkino" });

    const guest = await patchTerm(id, undefined, { term: "x" });
    expect(guest.statusCode).toBe(401);
    expect(guest.json().error.details?.fields).toBeUndefined();

    expect((await patchTerm(id, "access_token=not-a-token", { term: "x" })).statusCode).toBe(401);

    const customer = await asUser(app);
    expect((await patchTerm(id, customer.cookie, { term: "x" })).statusCode).toBe(403);
  });

  it("refuses an admin without content:manage, leaving the term alone", async () => {
    const owner = await asAdmin(app);
    const id = await makeTerm(owner.cookie, { term: "Quarkino" });
    const other = await asAdminWithout(app, "content:manage");

    expectError(await patchTerm(id, other.cookie, { term: "Mine" }), 403);
    await expect(
      prisma.glossaryTerm.findUniqueOrThrow({ where: { id } }).then((r) => r.term),
    ).resolves.toBe("Quarkino");
  });
});

describe("DELETE /admin/i18n/glossary/{id} — the write max(updatedAt) could never see", () => {
  it("removes the term and advances the revision by exactly one", async () => {
    const admin = await asAdmin(app);
    const id = await makeTerm(admin.cookie, { term: "Quarkino" });
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const res = await del(id, admin.cookie);

    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    await expect(prisma.glossaryTerm.count()).resolves.toBe(0);
    expect((await get(admin.cookie)).json()).toMatchObject({ terms: [], total: 0 });
    // AC 2, on its own rather than inside a total: a deleted row has no
    // timestamp left to read, so the counter is the only thing that can carry
    // this change to the translation memory.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before + 1);
  });

  it("reports the second delete as a 404", async () => {
    const admin = await asAdmin(app);
    const id = await makeTerm(admin.cookie, { term: "Quarkino" });

    expect((await del(id, admin.cookie)).statusCode).toBe(204);
    const again = await del(id, admin.cookie);
    expect(again.statusCode).toBe(404);
  });

  it("answers a made-up id, a malformed id and another organisation's term identically", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const other = await secondOrganisation(admin.id);
    const foreignId = await makeTerm(admin.cookie, { term: "Theirs" }, other.key);
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const madeUp = await del("cmnope0000000000000000000", admin.cookie);
    const malformed = await del("not-an-id", admin.cookie);
    const foreign = await del(foreignId, admin.cookie);

    expect([madeUp.statusCode, malformed.statusCode, foreign.statusCode]).toEqual([404, 404, 404]);
    expect(foreign.json().error.code).toBe(madeUp.json().error.code);
    // A refused delete costs the memory nothing, and the row survives.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before);
    await expect(prisma.glossaryTerm.count({ where: { id: foreignId } })).resolves.toBe(1);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const admin = await asAdmin(app);
    const id = await makeTerm(admin.cookie, { term: "Quarkino" });

    expect((await del(id, undefined)).statusCode).toBe(401);
    expect((await del(id, "access_token=not-a-token")).statusCode).toBe(401);

    const customer = await asUser(app);
    expect((await del(id, customer.cookie)).statusCode).toBe(403);
    await expect(prisma.glossaryTerm.count()).resolves.toBe(1);
  });

  it("refuses an admin without content:manage, leaving the term standing", async () => {
    const owner = await asAdmin(app);
    const id = await makeTerm(owner.cookie, { term: "Quarkino" });
    const other = await asAdminWithout(app, "content:manage");

    expectError(await del(id, other.cookie), 403);
    await expect(prisma.glossaryTerm.count({ where: { id } })).resolves.toBe(1);
  });
});

describe("POST /admin/i18n/glossary/import — five hundred rows, one change", () => {
  it("replaces an existing term's targets and counts created and updated apart", async () => {
    const admin = await asAdmin(app);
    await makeTerm(admin.cookie, { term: "Merino", targets: { fa: "مرینو", en: "Merinowolle" } });

    const res = await post(URL_IMPORT, admin.cookie, {
      rows: [{ term: "Merino", targets: { fa: "مرینوی نو" } }, { term: "Alcantara" }],
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ created: 1, updated: 1 });
    // The file is the statement of record: targets are replaced, not merged, so
    // the German target the file omitted is gone.
    const merino = await prisma.glossaryTerm.findFirstOrThrow({ where: { term: "Merino" } });
    expect(merino.targets).toEqual({ fa: "مرینوی نو" });
  });

  it("an identical file leaves the revision where it was and writes nothing (F-596)", async () => {
    const admin = await asAdmin(app);
    const rows = [{ term: "Merino", targets: { fa: "مرینو" } }, { term: "Alcantara" }];
    expect((await post(URL_IMPORT, admin.cookie, { rows })).json()).toEqual({
      created: 2,
      updated: 0,
    });
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const again = await post(URL_IMPORT, admin.cookie, { rows });

    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ created: 0, updated: 0 });
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before);
    // One term different is a change again, so the shortcut is not "never".
    const changed = await post(URL_IMPORT, admin.cookie, {
      rows: [{ term: "Merino", targets: { fa: "مرینوی نو" } }, { term: "Alcantara" }],
    });
    expect(changed.json()).toEqual({ created: 0, updated: 2 });
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before + 1);
  });

  it("imports the full five hundred as ONE revision advance", async () => {
    const admin = await asAdmin(app);
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const res = await post(URL_IMPORT, admin.cookie, {
      rows: Array.from({ length: 500 }, (_, i) => ({ term: `term-${String(i).padStart(3, "0")}` })),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ created: 500, updated: 0 });
    await expect(prisma.glossaryTerm.count()).resolves.toBe(500);
    // AC 1: five hundred rows are one thing somebody did. A per-row bump would
    // turn the change counter into a row counter.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before + 1);
  });

  it("resolves a duplicated term last-row-wins, and counts distinct terms", async () => {
    const admin = await asAdmin(app);

    const res = await post(URL_IMPORT, admin.cookie, {
      rows: [
        { term: "Merino", targets: { fa: "اول" } },
        { term: "Alcantara" },
        { term: "Merino", targets: { fa: "آخر" } },
        { term: "Zebrano" },
      ],
    });

    expect(res.statusCode).toBe(200);
    // Four rows, three distinct terms: the counts are per term, not per row.
    expect(res.json()).toEqual({ created: 3, updated: 0 });
    const merino = await prisma.glossaryTerm.findFirstOrThrow({ where: { term: "Merino" } });
    // Deterministic, not "whichever upsert the database applied second".
    expect(merino.targets).toEqual({ fa: "آخر" });
  });

  it("refuses 501 rows with the SCHEMA's bound, not the service's message", async () => {
    const admin = await asAdmin(app);
    const res = await post(URL_IMPORT, admin.cookie, {
      rows: Array.from({ length: 501 }, (_, i) => ({ term: `t-${i}` })),
    });

    // Two bounds guard this — `maxItems: 500` and `MAX_IMPORT_ROWS` — and only
    // the schema's is reachable over HTTP. Asserting the code is what tells
    // them apart; the status cannot.
    expectValidationError(res, "rows");
    await expect(prisma.glossaryTerm.count()).resolves.toBe(0);
  });

  it("refuses an empty file, a row with no term, and an unknown key", async () => {
    const admin = await asAdmin(app);
    expectValidationError(await post(URL_IMPORT, admin.cookie, { rows: [] }), "rows");
    expectValidationError(await post(URL_IMPORT, admin.cookie, { rows: [{}] }));
    expectValidationError(
      await post(URL_IMPORT, admin.cookie, { rows: [{ term: "x" }], mode: "merge" }),
    );
  });

  it("refuses the whole file when one row's term is only whitespace", async () => {
    const admin = await asAdmin(app);
    const before = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const res = await post(URL_IMPORT, admin.cookie, {
      rows: [{ term: "Merino" }, { term: " " }, { term: "Alcantara" }],
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("BAD_REQUEST");
    // All or nothing: the good rows are not quietly imported around the bad one.
    await expect(prisma.glossaryTerm.count()).resolves.toBe(0);
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(before);
  });

  it("imports into the acting organisation only", async () => {
    const admin = await asAdmin(app, ["content:manage"]);
    const other = await secondOrganisation(admin.id);
    const rootBefore = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);

    const res = await post(URL_IMPORT, admin.cookie, { rows: [{ term: "Theirs" }] }, other.key);

    expect(res.statusCode).toBe(200);
    await expect(prisma.glossaryTerm.count({ where: { organizationId: other.id } })).resolves.toBe(
      1,
    );
    await expect(
      prisma.glossaryTerm.count({ where: { organizationId: ROOT_ORGANIZATION_ID } }),
    ).resolves.toBe(0);
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(rootBefore);
  });

  it("answers a guest, a garbage token and a signed-in customer each on its own terms", async () => {
    const rows = { rows: [{ term: "x" }] };
    const guest = await post(URL_IMPORT, undefined, rows);
    expect(guest.statusCode).toBe(401);
    expect(guest.json().error.details?.fields).toBeUndefined();

    expect((await post(URL_IMPORT, "access_token=not-a-token", rows)).statusCode).toBe(401);

    const customer = await asUser(app);
    expect((await post(URL_IMPORT, customer.cookie, rows)).statusCode).toBe(403);
  });

  it("refuses an admin without content:manage, importing nothing", async () => {
    const admin = await asAdminWithout(app, "content:manage");
    expectError(await post(URL_IMPORT, admin.cookie, { rows: [{ term: "x" }] }), 403);
    await expect(prisma.glossaryTerm.count()).resolves.toBe(0);
  });
});

describe("/admin/i18n/glossary — F-319 and F-320: every write leaves a row, and a language must be on", () => {
  const post = (cookie: string, payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/admin/i18n/glossary/",
      headers: { cookie },
      payload: payload as Record<string, unknown>,
    });

  it("🔴 F-319: create, update, delete and import each write an audit row that shows the revision", async () => {
    const admin = await asAdmin(app);
    const base = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    const created = await post(admin.cookie, { term: "Aria", targets: { fa: "آریا" } });
    const id = (created.json() as { term: { id: string } }).term.id;
    await app.inject({
      method: "PATCH",
      url: `/admin/i18n/glossary/${id}`,
      headers: { cookie: admin.cookie },
      payload: { targets: { fa: "آریای نو" } },
    });
    await app.inject({
      method: "POST",
      url: "/admin/i18n/glossary/import",
      headers: { cookie: admin.cookie },
      payload: { rows: [{ term: "Merino" }] },
    });
    await app.inject({
      method: "DELETE",
      url: `/admin/i18n/glossary/${id}`,
      headers: { cookie: admin.cookie },
    });

    const rows = await prisma.auditLog.findMany({
      where: { targetType: "glossary_term" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((row) => row.action)).toEqual([
      "glossary_term.create",
      "glossary_term.update",
      "glossary_term.import",
      "glossary_term.delete",
    ]);
    for (const [index, row] of rows.entries()) {
      expect(row.actorId).toBe(admin.id);
      expect(row.metadata).toMatchObject({
        glossaryRevisionFrom: base + index,
        glossaryRevisionTo: base + index + 1,
      });
    }
    expect(rows[0]!.targetId).toBe(id);
  });

  it("🔴 F-319: a no-op write advances nothing and records nothing", async () => {
    const admin = await asAdmin(app);
    const created = await post(admin.cookie, { term: "Aria" });
    const id = (created.json() as { term: { id: string } }).term.id;
    await app.inject({
      method: "PATCH",
      url: `/admin/i18n/glossary/${id}`,
      headers: { cookie: admin.cookie },
      payload: { term: "Aria" },
    });
    expect(await prisma.auditLog.count({ where: { action: "glossary_term.update" } })).toBe(0);
  });

  it("🔴 F-320: a language that is not an enabled locale is refused 422 naming the field", async () => {
    const admin = await asAdmin(app);
    const base = await glossaryRevisionOf(ROOT_ORGANIZATION_ID);
    expectFieldValidationError(
      await post(admin.cookie, { term: "Aria", targets: { farsi: "آریا" } }),
      "targets.farsi",
    );
    const ok = await post(admin.cookie, { term: "Aria", targets: { fa: "آریا" } });
    expect(ok.statusCode).toBe(201);
    const id = (ok.json() as { term: { id: string } }).term.id;
    expectFieldValidationError(
      await app.inject({
        method: "PATCH",
        url: `/admin/i18n/glossary/${id}`,
        headers: { cookie: admin.cookie },
        payload: { targets: { farsi: "x" } },
      }),
      "targets.farsi",
    );
    expectFieldValidationError(
      await app.inject({
        method: "POST",
        url: "/admin/i18n/glossary/import",
        headers: { cookie: admin.cookie },
        payload: { rows: [{ term: "Merino", targets: { farsi: "x" } }] },
      }),
      "rows.0.targets.farsi",
    );
    // Only the one good create moved the revision: a refused write costs the
    // memory nothing.
    expect(await glossaryRevisionOf(ROOT_ORGANIZATION_ID)).toBe(base + 1);
    expect(await prisma.glossaryTerm.count()).toBe(1);
  });
});
