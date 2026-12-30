import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * 🔒 Another organisation's entry id is exactly a made-up one, on every
 * sub-resource (#866).
 *
 * ## What this pins, and why it is not the same test as the 404 one
 *
 * #866 was filed about a 200 that should have been a 404: two reads under
 * `/admin/entries/{id}/…` answered an empty list for an id nobody recognised.
 * Building the census its AC3 asks for turned up the other half — **seven** of
 * the family's 39 operations never resolved the parent in the caller's
 * ORGANISATION, and two of those seven are writes.
 *
 * The distinction matters because the two failures have different tells. An
 * unknown id is visible from one organisation with one request; a foreign id
 * needs two tenants to exist before anything looks wrong, which is why a
 * single-tenant test suite can be exhaustive about the first and say nothing
 * about the second. `GET /{id}/specs` and `GET /{id}/translation-coverage`
 * **already 404'd** an id that exists nowhere, so every scenario written about
 * them was green while they answered 200 with another tenant's content.
 *
 * ## The write half is the part to read twice
 *
 * `PUT /{id}/specs` and `PUT /{id}/terms` validated everything except who owns
 * the row: the spec values had to belong to the resolved form, the terms had to
 * exist and their taxonomy had to apply to the entry's type. Validating
 * everything except ownership is the shape that reads as thorough. So these
 * assert the refusal AND that nothing moved — a 404 that still wrote would be
 * strictly worse than the 200 that started this.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const unique = () => Math.random().toString(36).slice(2, 10);

interface World {
  H: { cookie: string };
  /** An entry in the caller's own (root) organisation — the control. */
  mine: string;
  /** The same shape, in an organisation the caller is not a member of. */
  theirs: string;
  /** A key of the spec form that applies to both entries' type. */
  specKeyId: string;
  /** A term of a taxonomy that applies to every content type. */
  termId: string;
}

/**
 * Two entries of one content type, in two organisations.
 *
 * `theirs` is written straight through Prisma rather than through the admin
 * API, because there is no way to ASK this instance for an entry in an
 * organisation the caller does not belong to — which is the point, and also
 * why the leak survived: nothing in the admin surface can produce the fixture
 * that exposes it.
 */
async function world(): Promise<World> {
  const { cookie } = await asAdmin(app);
  const H = { cookie };

  const typeId = (
    await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: H,
      payload: { key: `art-${unique()}`, name: "Article", kind: "COLLECTION", isRoutable: true },
    })
  ).json().contentType.id as string;

  const created = await app.inject({
    method: "POST",
    url: "/admin/entries",
    headers: H,
    payload: { contentTypeId: typeId, title: "Mine", slug: `mine-${unique()}`, data: {} },
  });
  expect(created.statusCode, `entry create failed: ${created.body.slice(0, 200)}`).toBe(201);
  const mine = created.json().entry.id as string;

  const other = await prisma.organization.create({
    data: { key: `other-${unique()}`, name: "Another tenant" },
  });
  const theirs = await prisma.entry.create({
    data: {
      organizationId: other.id,
      contentTypeId: typeId,
      title: "Theirs",
      slug: `theirs-${unique()}`,
      data: { headline: "another tenant's draft" },
    },
  });

  // 🔴 A spec form that APPLIES and a term that is ASSIGNABLE, or the write
  // half of this file measures nothing. Without a form, `PUT /{id}/specs`
  // refuses with 400 "no spec form applies" before it can reach the persist,
  // and `{ termIds: [] }` is a no-op — so the "nothing moved" assertions would
  // hold no matter what the handler did with the entry it was handed. The
  // sabotage is what proved it: the first version of this fixture kept every
  // count at zero while the parent resolution was deleted.
  const form = await prisma.specForm.create({
    data: {
      key: `form-${unique()}`,
      name: "Specs",
      groups: {
        create: [
          {
            name: "General",
            keys: { create: [{ key: "colour", label: "Colour", type: "TEXT" }] },
          },
        ],
      },
    },
  });
  await prisma.contentType.update({
    where: { id: typeId },
    data: { config: { specFormKey: form.key } },
  });
  const specKeyId = (await prisma.specKey.findFirstOrThrow({ where: { key: "colour" } })).id;

  const taxonomy = await prisma.taxonomy.create({
    data: { key: `tax-${unique()}`, name: "Tags", hierarchical: false, contentTypeKeys: [] },
  });
  const term = await prisma.term.create({
    data: { taxonomyId: taxonomy.id, slug: `t-${unique()}`, name: "Tag" },
  });

  return { H, mine, theirs: theirs.id, specKeyId, termId: term.id };
}

/** Every GET under `/admin/entries/{id}/…` that this fixture can drive. */
const READS = [
  "/references/incoming",
  "/versions",
  "/specs",
  "/terms",
  "/translations",
  "/translation-coverage",
  "/rows",
  "/prices",
  "/effective",
];

describe("🔒 the entry sub-resources answer nothing about another organisation (#866)", () => {
  it("every read answers 404, and answers the caller's own entry", async () => {
    const w = await world();

    for (const path of READS) {
      const foreign = await app.inject({
        method: "GET",
        url: `/admin/entries/${w.theirs}${path}`,
        headers: w.H,
      });
      expect(
        foreign.statusCode,
        `GET /admin/entries/{id}${path} answered ${foreign.statusCode} for an entry in another ` +
          `organisation. It must be indistinguishable from an id that does not exist.`,
      ).toBe(404);
    }

    // The control, and it is not decoration: every assertion above is satisfied
    // by a surface that 404s unconditionally, and a repair that narrowed too
    // far would look exactly like a repair that narrowed correctly.
    const reachable = [
      "/references/incoming",
      "/versions",
      "/specs",
      "/translations",
      "/effective",
    ];
    for (const path of reachable) {
      const own = await app.inject({
        method: "GET",
        url: `/admin/entries/${w.mine}${path}`,
        headers: w.H,
      });
      expect(own.statusCode, `GET /admin/entries/{id}${path} on the caller's OWN entry`).toBe(200);
    }
  });

  it("the two writes refuse, and nothing moves", async () => {
    const w = await world();

    const specs = await app.inject({
      method: "PUT",
      url: `/admin/entries/${w.theirs}/specs`,
      headers: w.H,
      payload: { values: { [w.specKeyId]: "red" }, disabledGroupIds: [], disabledKeyIds: [] },
    });
    const terms = await app.inject({
      method: "PUT",
      url: `/admin/entries/${w.theirs}/terms`,
      headers: w.H,
      payload: { termIds: [w.termId] },
    });

    // 🔴 The database first, deliberately. Both handlers wrote before this
    // repair, and a 404 that still writes is strictly worse than the 200 that
    // started the issue — the operator is told it did not happen. Asserting the
    // status first would stop here on the refusal and never look, which is the
    // half of the claim that is easy to leave unmeasured.
    expect(
      await prisma.specValue.count({ where: { entryId: w.theirs } }),
      "a spec value was written onto another organisation's entry",
    ).toBe(0);
    expect(
      await prisma.entrySpec.count({ where: { entryId: w.theirs } }),
      "a spec row was written onto another organisation's entry",
    ).toBe(0);
    expect(
      await prisma.entryTerm.count({ where: { entryId: w.theirs } }),
      "a term was assigned to another organisation's entry",
    ).toBe(0);

    expectError(specs, 404, "NOT_FOUND");
    expectError(terms, 404, "NOT_FOUND");
  });

  it("a single version under another organisation's entry is a 404, not a snapshot", async () => {
    const w = await world();

    // The version exists and belongs to the entry named in the path, which was
    // the whole of the old check — and the snapshot carries `data` and `seo`.
    const version = await prisma.entryVersion.create({
      data: {
        entryId: w.theirs,
        versionNumber: 1,
        event: "SAVE",
        title: "Theirs",
        slug: "theirs",
        locale: "en",
        status: "DRAFT",
        data: { secret: "another tenant's draft" },
      },
    });

    expectError(
      await app.inject({
        method: "GET",
        url: `/admin/entries/${w.theirs}/versions/${version.id}`,
        headers: w.H,
      }),
      404,
    );
  });
});
