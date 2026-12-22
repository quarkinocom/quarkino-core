import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { asAdminWithCapability, asAdminWithout, type Actor } from "../../helpers/actors.js";
import { expectError, expectValidationError, expectNoPii } from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";

/**
 * Making an entry out of another entry (M30 T30.83, #563).
 *
 * Three endpoints, and what they have in common is DERIVATION: the output is a
 * new row whose content came from an existing one. So the interesting question
 * is never the status code — it is **what the derived row carries and what it
 * drops**, and that is invisible from the response.
 *
 * Duplication answers with the copies, so half of it can be read from the wire.
 * Translation answers with a job id before a single word has been translated,
 * so most of its assertions are made against the `TranslationJob` row and the
 * queue, not the 202.
 *
 * The three endpoints also make one comparison worth writing down, because it
 * is the whole of #991. `postEntryDuplicate` resolves the source through the
 * acting organisation AND the viewer, once, and answers 404 either way.
 * `postEntryTranslateRequest`, eleven lines further down the same controller,
 * resolves neither. The guard exists, it is correct, and it was not reused.
 *
 * Four defects came out of this bundle:
 *
 *   #991  an editor in one organisation can queue a machine translation of
 *         another organisation's entry — the worker then writes sisters into
 *         that organisation — and can read ANY translation job by id, because
 *         the entry id in the read's path is never used. Also reachable on the
 *         role axis: a source the operator may not read is still translatable.
 *   #993  `staleOnly` is refused every time unless `force` rides with it, and
 *         the refusal names a different problem than the one it hit.
 *   #992  the two adjacent routes disagreed with themselves about 422 — one
 *         could return it and did not declare it, the other declared it and
 *         could not. **Repaired in W7.8**; both scenarios assert the agreement
 *         now, against the generated document rather than the route file.
 *
 * `test/integration/entry-duplicate-surfaces.test.ts` owns the per-concern copy
 * matrix at the service level, `translate-service.test.ts` and
 * `translate-job.test.ts` own the provider seam and the worker's outcomes, and
 * `entry-coverage.test.ts` owns staleness. None of them is restated here; this
 * file carries the wire contract, the status classes and the access model.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

const translationQueue = () =>
  mockQueues.contentTranslationQueue as { add: ReturnType<typeof vi.fn> };

let app: FastifyInstance;
let editor: Actor;
let outsider: Actor;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  // `asAdminWithCapability`, not `asAdmin([...])`: the latter resolves UPWARD to
  // the first system role holding the ask, and that role holds whatever else it
  // holds — here `editor`, with five more capabilities nobody asked for (#1014).
  // Every scenario below is about content, so the extras change no outcome, but
  // a fixture whose actor is not what its name says is a fixture that will
  // mislead the next reader of it.
  // F-333: a translation start asks the kill switch, so these scenarios switch it on.
  const { setFeature } = await import("../../../src/services/features/feature-flags.service.js");
  await setFeature("content_automation", true, { id: "system" });
  editor = await asAdminWithCapability(app, ["content:manage"]);
  outsider = await asAdminWithout(app, "content:manage");
});

const uid = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";

/**
 * The statuses a POST operation declares, read from the generated document.
 *
 * Not from the route file: the document is what a client is generated from, and
 * asserting the route file would be asserting a copy against itself (#992).
 */
function declaredStatuses(path: string): string[] {
  const spec = app.swagger() as unknown as {
    paths: Record<string, { post?: { responses?: Record<string, unknown> } }>;
  };
  const responses = spec.paths[path]?.post?.responses;
  expect(responses, `no POST ${path} in the document`).toBeDefined();
  return Object.keys(responses ?? {});
}

type Headers = Record<string, string>;

function post(
  url: string,
  payload: Record<string, unknown> = {},
  opts: { cookie?: string | undefined; headers?: Headers } = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : editor.cookie;
  return app.inject({
    method: "POST",
    url,
    payload,
    headers: { ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
  });
}

function get(
  url: string,
  opts: { cookie?: string | undefined; headers?: Headers } = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : editor.cookie;
  return app.inject({
    method: "GET",
    url,
    headers: { ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
  });
}

const duplicate = (id: string, body: Record<string, unknown> = {}, opts = {}) =>
  post(`/admin/entries/${id}/duplicate`, body, opts);
const translate = (id: string, body: Record<string, unknown> = {}, opts = {}) =>
  post(`/admin/entries/${id}/translate`, body, opts);
const readJob = (entryId: string, jobId: string, opts = {}) =>
  get(`/admin/entries/${entryId}/translate/${jobId}`, opts);

// --- fixtures ---------------------------------------------------------------

/**
 * A content type with two text fields and an inheritance edge declared.
 *
 * `inheritsFrom.fieldKey` is what makes the `children` copy concern mean
 * anything — without it `planSubtree` finds no edge to walk and every subtree
 * scenario would pass by measuring an empty tree.
 */
async function typeWithFields(over: Record<string, unknown> = {}) {
  const key = `t${uid()}`;
  const type = await prisma.contentType.create({
    data: {
      key,
      name: "Page",
      kind: "COLLECTION",
      config: { inheritsFrom: { fieldKey: "parent" } },
      ...over,
    },
  });
  const fields: [string, "TEXT" | "REFERENCE", { refContentTypeKey: string } | null][] = [
    ["body", "TEXT", null],
    ["summary", "TEXT", null],
    // `inheritsFrom.fieldKey` must name a REFERENCE field OF this type — the
    // content-type PATCH enforces it with `assertRelationConfigRefs`. Declaring
    // the config without the field is a state the API cannot produce, and the
    // duplication walk 500s on it; a fixture in that state would have been
    // reported as a defect in the endpoint.
    ["parent", "REFERENCE", { refContentTypeKey: key }],
  ];
  for (const [index, [fieldKey, fieldType, config]] of fields.entries()) {
    const def = await prisma.contentFieldDefinition.create({
      data: {
        key: fieldKey,
        label: fieldKey,
        type: fieldType,
        ...(config ? { config } : {}),
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: def.id, sortOrder: index },
    });
  }
  return type;
}

async function entry(
  contentTypeId: string,
  over: {
    organizationId?: string;
    status?: "DRAFT" | "PUBLISHED";
    deletedAt?: Date;
    visibleToRoleIds?: string[];
    title?: string;
    locale?: string;
    translationGroupId?: string;
    seo?: { title: string };
  } = {},
) {
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: over.title ?? "Source",
      slug: `s${uid()}`,
      urlEncode: `u${uid()}`,
      locale: over.locale ?? "en",
      status: over.status ?? "DRAFT",
      ...(over.status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
      ...(over.organizationId ? { organizationId: over.organizationId } : {}),
      ...(over.deletedAt ? { deletedAt: over.deletedAt } : {}),
      ...(over.visibleToRoleIds ? { visibleToRoleIds: over.visibleToRoleIds } : {}),
      ...(over.translationGroupId ? { translationGroupId: over.translationGroupId } : {}),
      data: { body: "the source text", summary: "a summary" },
      seo: over.seo ?? { title: "SEO title" },
    },
  });
}

/**
 * An editor of an unrelated organisation — no root standing, no membership here.
 *
 * Seeded through Prisma rather than through the admin API on purpose: the API
 * path would exercise the very scoping the cross-tenant scenarios are about, so
 * the fixture would stop working the day #991 is repaired and the scenario it
 * feeds would start passing for the wrong reason.
 */
async function editorOfAnotherTenant() {
  const key = `org${uid()}`;
  const org = await prisma.organization.create({ data: { key, name: key } });
  const role = await prisma.role.create({ data: { key: `r${uid()}`, name: "R", level: 30 } });
  await prisma.roleCapability.create({ data: { roleId: role.id, capability: "content:manage" } });
  const user = await prisma.user.create({ data: { email: `x-${uid()}@x.test`, role: "ADMIN" } });
  await prisma.membership.create({
    data: { userId: user.id, organizationId: org.id, status: "ACTIVE", roleId: role.id },
  });
  await invalidateUser(user.id);
  return {
    org,
    headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}`, "x-organization": key },
  };
}

/**
 * A parent and one inheritance child, wired through BOTH halves of the edge.
 *
 * `EntryReference` is derived from `data` by `syncEntryReferences`, so an edge
 * row with no matching field value is a state the API cannot produce — and the
 * duplication walk 500s on it. A fixture in that state would have been reported
 * as a defect in the endpoint.
 */
async function subtree(contentTypeId: string, parentTitle: string, childTitle: string) {
  const parent = await entry(contentTypeId, { title: parentTitle });
  const child = await entry(contentTypeId, { title: childTitle });
  await prisma.entry.update({
    where: { id: child.id },
    data: { data: { body: "child text", summary: "child summary", parent: parent.id } },
  });
  await prisma.entryReference.create({
    data: { fromEntryId: child.id, toEntryId: parent.id, fieldKey: "parent" },
  });
  return { parent, child };
}

/** A role nobody in these tests holds — what `visibleToRoleIds` is pinned to. */
const restrictingRole = () =>
  prisma.role.create({ data: { key: `sec${uid()}`, name: "Secret", level: 90 } });

const copiesOf = (sourceId: string) =>
  prisma.entry.count({ where: { duplicatedFromEntryId: sourceId } });

describe("POST /admin/entries/{id}/duplicate — a copy is defined by what it drops", () => {
  it("copies one entry, with a fresh slug and a suffixed title", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    const res = await duplicate(source.id);
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      entries: { id: string; title: string; slug: string; urlEncode: string }[];
      children: { rule: string; copied: number; depth: number };
      scope: Record<string, boolean>;
    };
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]!.title).toBe("Source (copy)");
    expect(body.entries[0]!.slug).not.toBe(source.slug);
    expect(body.entries[0]!.urlEncode).not.toBe(source.urlEncode);
    // Every concern comes back stated, including the ones nobody named.
    expect(Object.values(body.scope).every((on) => on === true)).toBe(true);
  });

  it("makes `count` copies, each with its own slug and url key", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    const res = await duplicate(source.id, { count: 3 });
    expect(res.statusCode).toBe(201);
    const made = (res.json() as { entries: { slug: string; urlEncode: string }[] }).entries;
    expect(made).toHaveLength(3);
    // The de-collision is the point: three rows sharing a slug would be three
    // rows only one of which the storefront can ever reach.
    expect(new Set(made.map((e) => e.slug)).size).toBe(3);
    expect(new Set(made.map((e) => e.urlEncode)).size).toBe(3);
  });

  it("🔴 writes a DRAFT in its own translation group, whatever the source was", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id, { status: "PUBLISHED" });

    const res = await duplicate(source.id);
    const copyId = (res.json() as { entries: { id: string }[] }).entries[0]!.id;

    // Publishing a copy is a human act, and the template flag is a claim about
    // the row that carries it — neither is inherited.
    const copy = await expectPersisted<{ translationGroupId: string; publishedAt: Date | null }>(
      "entry",
      { id: copyId },
      { status: "DRAFT", isTemplate: false, locale: "en" },
    );
    expect(copy.publishedAt).toBeNull();
    expect(copy.translationGroupId).not.toBe(source.translationGroupId);
  });

  it("🔴 records provenance that survives the source's deletion", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    const res = await duplicate(source.id);
    const copyId = (res.json() as { entries: { id: string }[] }).entries[0]!.id;

    await expectPersisted(
      "entry",
      { id: copyId },
      {
        duplicatedFromEntryId: source.id,
        duplicatedByUserId: editor.id,
        authorId: editor.id,
      },
    );
  });

  it("🔴 carries the source's role restriction to the copy", async () => {
    // A copy of a restricted page that anybody could read would be a way to
    // launder the restriction through a button the restricted-page editor has.
    const type = await typeWithFields();
    // The editor's OWN role — the restriction has to be one they satisfy, or
    // this measures the refusal two scenarios below instead of the copy rule.
    const held = await prisma.roleAssignment.findFirstOrThrow({ where: { userId: editor.id } });
    const source = await entry(type.id, { visibleToRoleIds: [held.roleId] });

    const res = await duplicate(source.id);
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const copyId = (res.json() as { entries: { id: string }[] }).entries[0]!.id;
    const copy = await expectPersisted<{ visibleToRoleIds: string[] }>("entry", { id: copyId });
    expect(copy.visibleToRoleIds).toEqual([held.roleId]);
  });

  it("🔴 `scope: { fields: false }` drops the authored values and the SEO", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    const withFields = await duplicate(source.id);
    const withoutFields = await duplicate(source.id, { scope: { fields: false } });
    expect(withoutFields.statusCode).toBe(201);

    const full = await expectPersisted<{ data: Record<string, unknown>; seo: unknown }>("entry", {
      id: (withFields.json() as { entries: { id: string }[] }).entries[0]!.id,
    });
    const bare = await expectPersisted<{ data: Record<string, unknown>; seo: unknown }>("entry", {
      id: (withoutFields.json() as { entries: { id: string }[] }).entries[0]!.id,
    });

    // Both halves, because "the copy has no body" is also true of a copy that
    // failed to write anything at all.
    expect(full.data.body).toBe("the source text");
    expect(bare.data.body).toBeUndefined();
    expect(full.seo).not.toBeNull();
    expect(bare.seo).toBeNull();
  });

  it("🔴 `scope: { children: false }` excludes the subtree, and the default carries it", async () => {
    const type = await typeWithFields();
    // Distinct titles, deliberately: #996 makes the same-title case a 500, and
    // a fixture that tripped it here would report the subtree rule as broken.
    const { parent, child } = await subtree(type.id, "Guide", "Chapter");

    const excluded = await duplicate(parent.id, { scope: { children: false } });
    expect(excluded.statusCode, excluded.body.slice(0, 200)).toBe(201);
    expect(
      (excluded.json() as { children: { rule: string; copied: number } }).children,
    ).toMatchObject({ rule: "excluded", copied: 0 });
    expect(await copiesOf(child.id)).toBe(0);

    const carried = await duplicate(parent.id);
    expect(carried.statusCode, carried.body.slice(0, 300)).toBe(201);
    expect(
      (carried.json() as { children: { rule: string; copied: number } }).children,
    ).toMatchObject({ rule: "carried", copied: 1 });
    expect(await copiesOf(child.id)).toBe(1);
  });

  it("🔴 #996 — copies a subtree whose parent and child share a title (AC1)", async () => {
    // The root used to de-collide its url key against a list it carried
    // forward, while each child rebuilt that list through the MODULE prisma
    // client rather than `tx` — so inside the transaction a child could see
    // neither the root's rows nor its siblings'. The slug on the adjacent line
    // read through `tx` and was right, and that asymmetry is what made this
    // look like a url-key bug rather than a visibility one.
    const type = await typeWithFields();
    const { parent, child } = await subtree(type.id, "Overview", "Overview");

    const res = await duplicate(parent.id);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(await copiesOf(child.id)).toBe(1);

    // The assertion the status code alone does not make: every node minted a
    // name of its own. A 201 with two identical url keys would need the unique
    // index to be missing, but the point of the repair is the DISTINCTNESS,
    // not the absence of a throw.
    const keys = await prisma.entry.findMany({
      where: { contentTypeId: type.id },
      select: { slug: true, urlEncode: true },
    });
    expect(new Set(keys.map((k) => k.urlEncode)).size).toBe(keys.length);
    expect(new Set(keys.map((k) => k.slug)).size).toBe(keys.length);
  });

  it("🔴 #996 — copies a subtree three times in one call (AC2)", async () => {
    // The case the issue says ALWAYS failed: with every title distinct, `count`
    // above 1 on an entry with any inheritance child never worked at all — and
    // `children` defaults to on, so this is the ordinary editorial act the
    // endpoint exists for. Three, not two, because two copies can collide by
    // accident and three cannot: a carry that only ever holds ONE previous name
    // passes at two and fails at three.
    const type = await typeWithFields();
    const { parent, child } = await subtree(type.id, "Guide", "Chapter");

    const res = await duplicate(parent.id, { count: 3 });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(await copiesOf(child.id)).toBe(3);
    expect(await copiesOf(parent.id)).toBe(3);

    const keys = await prisma.entry.findMany({
      where: { contentTypeId: type.id },
      select: { slug: true, urlEncode: true },
    });
    expect(keys).toHaveLength(8); // 2 sources + 3 root copies + 3 child copies
    expect(new Set(keys.map((k) => k.urlEncode)).size).toBe(8);
    expect(new Set(keys.map((k) => k.slug)).size).toBe(8);
  });

  it("🔴 #996 — duplicating a subtree twice in a row does not collide with the first (AC3)", async () => {
    // The carried set is per CALL, and the second call must therefore read what
    // the first one wrote. A taken-set cached across calls, or one read before
    // the transaction that the first call's writes never reached, both pass the
    // single-call scenarios above and fail here.
    const type = await typeWithFields();
    const { parent } = await subtree(type.id, "Guide", "Chapter");

    const first = await duplicate(parent.id);
    const second = await duplicate(parent.id);
    expect([first.statusCode, second.statusCode], second.body.slice(0, 300)).toEqual([201, 201]);

    const keys = await prisma.entry.findMany({
      where: { contentTypeId: type.id },
      select: { slug: true, urlEncode: true },
    });
    expect(keys).toHaveLength(6);
    expect(new Set(keys.map((k) => k.urlEncode)).size).toBe(6);
    expect(new Set(keys.map((k) => k.slug)).size).toBe(6);
  });

  it("🔴 #996 — the slug and the url key are de-collided from the SAME view (AC4)", async () => {
    // The asymmetry that hid the bug, asserted directly rather than inferred
    // from a status code. Both names for every copied node come from one read,
    // through `tx` — so if one spelling is transaction-visible and the other is
    // not, the two sets diverge here even when nothing throws.
    const type = await typeWithFields();
    const { parent } = await subtree(type.id, "Same", "Same");

    const res = await duplicate(parent.id, { count: 2 });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);

    const rows = await prisma.entry.findMany({
      where: { contentTypeId: type.id },
      select: { slug: true, urlEncode: true },
    });
    // Every node is uniquely named under BOTH spellings, and the two agree on
    // how many distinct names there are. One view, two renderings of it.
    expect(new Set(rows.map((r) => r.slug)).size).toBe(rows.length);
    expect(new Set(rows.map((r) => r.urlEncode)).size).toBe(rows.length);
  });

  it("🔴 #996 AC6 — the taken set is read once per namespace, not once per node", async () => {
    // The non-functional half, asserted rather than assumed: the shape being
    // replaced issued TWO reads per child — a `tx.entry.findMany` for the slug
    // and a `listUrlEncodesForType` for the url key — so a 50-node subtree
    // meant 100 queries to mint 50 names.
    //
    // 🔴 Counted on the TRANSACTION client, not the module one. The first
    // version of this spy wrapped `prisma.entry.findMany` and counted zero,
    // which is the repair working — the whole point is that these reads go
    // through `tx`. A spy on the wrong client reports "no queries at all" and
    // reads as a pass.
    const type = await typeWithFields();
    const { parent } = await subtree(type.id, "Guide", "Chapter");

    const realTransaction = prisma.$transaction.bind(prisma);
    let namespaceReads = 0;
    prisma.$transaction = ((run: unknown, options: unknown) => {
      if (typeof run !== "function") return realTransaction(run as never, options as never);
      return realTransaction(
        ((tx: typeof prisma) => {
          const realFindMany = tx.entry.findMany.bind(tx.entry);
          tx.entry.findMany = ((args: { select?: Record<string, boolean> }) => {
            // The taken-set read is the one asking for both spellings at once.
            if (args?.select?.slug && args?.select?.urlEncode) namespaceReads += 1;
            return realFindMany(args as never);
          }) as typeof tx.entry.findMany;
          return run(tx);
        }) as never,
        options as never,
      );
    }) as typeof prisma.$transaction;

    try {
      const res = await duplicate(parent.id, { count: 3 });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    } finally {
      prisma.$transaction = realTransaction as typeof prisma.$transaction;
    }

    // Six copies, one (content type, locale) — so ONE read, not six and not
    // twelve. The count scales with namespaces touched, never with nodes.
    expect(
      namespaceReads,
      `${namespaceReads} namespace reads for 6 copies — the set is being re-read per node`,
    ).toBe(1);
    expect(await prisma.entry.count({ where: { contentTypeId: type.id } })).toBe(8);
  });

  it("🔴 #996 AC5 — duplicates racing for the same name answer 409, never 500", async () => {
    // The genuine race: each transaction reads its own snapshot, all mint the
    // same next name, and the losers lose at the unique index. Nothing in the
    // process can prevent that — the index is what decides — so what is under
    // test is the ANSWER.
    //
    // Every request is started before any is awaited; without that they
    // serialise, the later ones see the earlier rows, and this becomes the
    // "twice in a row" case, which passes for a different reason.
    const type = await typeWithFields();
    const source = await entry(type.id);

    const codes = (await Promise.all([1, 2, 3, 4].map(() => duplicate(source.id)))).map(
      (r) => r.statusCode,
    );

    // 🔴 Measured, not assumed: three runs of this scenario gave
    // `409,409,409,201` every time, so the race is real and reproducible and
    // the assertions below are not passing over an empty set. A scenario where
    // all four won would satisfy every line here while testing nothing — which
    // is the failure mode this lane has now hit twice.
    expect(
      codes.filter((c) => c === 409).length,
      `no request lost the race (${codes.join(", ")}) — this scenario proves nothing unless one does`,
    ).toBeGreaterThanOrEqual(1);
    // A race where everybody loses is not a race.
    expect(codes.filter((c) => c === 201).length).toBeGreaterThanOrEqual(1);
    // And nothing may answer 5xx: a loser is a 409 the caller can retry.
    expect(
      codes.filter((c) => c >= 500),
      `a losing duplicate answered ${codes.join(", ")} — the index decided and the caller was told nothing`,
    ).toEqual([]);
    expect(codes.filter((c) => c !== 201 && c !== 409)).toEqual([]);

    // Whatever the split, every row that landed is uniquely named.
    const rows = await prisma.entry.findMany({
      where: { contentTypeId: type.id },
      select: { slug: true, urlEncode: true },
    });
    expect(new Set(rows.map((r) => r.slug)).size).toBe(rows.length);
    expect(new Set(rows.map((r) => r.urlEncode)).size).toBe(rows.length);
  });

  it("duplicating twice is two copies, not a conflict", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    const first = await duplicate(source.id);
    const second = await duplicate(source.id);
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    const slugs = [first, second].flatMap((r) =>
      (r.json() as { entries: { slug: string }[] }).entries.map((e) => e.slug),
    );
    expect(new Set(slugs).size).toBe(2);
  });

  it("refuses a count outside the bound, and an undeclared property", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    // 400, and the route declares no 422 for it to be mistaken for (#992). The
    // schema's bound is reached first, so the service's identical guard — kept,
    // for the two in-process callers — is unreachable from the wire.
    expectValidationError(await duplicate(source.id, { count: 21 }), "count");
    expectValidationError(await duplicate(source.id, { count: 0 }), "count");
    expectValidationError(await duplicate(source.id, { nope: 1 }), "nope");
    expectValidationError(await duplicate(source.id, { title: "" }), "title");

    // The declaration, from the document the client is generated from rather
    // than from the route file. There is no derived guard for a status that is
    // declared and unreachable — reachability in THAT direction deletes
    // declarations, which is the mistake wave 2 made twice — so this route's
    // half is asserted by hand, where the reasoning for it is written down.
    expect(declaredStatuses("/admin/entries/{id}/duplicate")).not.toContain("422");
    expect(declaredStatuses("/admin/entries/{id}/duplicate")).toContain("400");
  });

  it("answers 404 for a missing source and for a soft-deleted one", async () => {
    const type = await typeWithFields();
    const deleted = await entry(type.id, { deletedAt: new Date() });

    expectError(await duplicate(MISSING), 404, "NOT_FOUND");
    expectError(await duplicate(deleted.id), 404, "NOT_FOUND");
    expect(await copiesOf(deleted.id)).toBe(0);
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    expectError(await duplicate(source.id, {}, { cookie: undefined }), 401);
    expectError(await duplicate(source.id, {}, { cookie: "access_token=not-a-real-token" }), 401);
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    expectError(await duplicate(source.id, {}, { cookie: outsider.cookie }), 403, "FORBIDDEN");
    expect(await copiesOf(source.id)).toBe(0);
  });

  it("🔴 refuses another organisation's entry, and writes nothing either side", async () => {
    // The reference implementation for this surface: the organisation and the
    // viewer are both resolved once, at the top of the service, and a source
    // outside them is a 404 rather than a 403.
    const type = await typeWithFields();
    const other = await editorOfAnotherTenant();
    const theirs = await entry(type.id, { organizationId: other.org.id });

    expectError(await duplicate(theirs.id), 404, "NOT_FOUND");
    expect(await copiesOf(theirs.id)).toBe(0);

    const mine = await entry(type.id);
    expectError(await duplicate(mine.id, {}, { cookie: undefined, headers: other.headers }), 404);
    expect(await copiesOf(mine.id)).toBe(0);
  });

  it("🔴 refuses a source restricted to a role the operator lacks", async () => {
    const role = await restrictingRole();
    const type = await typeWithFields();
    const source = await entry(type.id, { visibleToRoleIds: [role.id] });

    // The same refusal the plain read gives — asserted together, because the
    // claim is that duplication uses the READ's access model and not a weaker one.
    expectError(await get(`/admin/entries/${source.id}`), 404);
    expectError(await duplicate(source.id), 404, "NOT_FOUND");
    expect(await copiesOf(source.id)).toBe(0);
  });

  it("leaks no credential material, over the whole body", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);
    expectNoPii((await duplicate(source.id)).json());
  });

  it("🔴 F-049 — a child the operator may not open is not copied, nor anything under it", async () => {
    const role = await restrictingRole();
    const type = await typeWithFields();
    const root = await entry(type.id, { title: "Root" });
    const open = await entry(type.id, { title: "Open child" });
    const hidden = await entry(type.id, { title: "Hidden child", visibleToRoleIds: [role.id] });
    const under = await entry(type.id, { title: "Under the hidden one" });
    const other = await editorOfAnotherTenant();
    const foreign = await entry(type.id, { title: "Foreign child", organizationId: other.org.id });
    for (const [child, parent] of [
      [open, root],
      [hidden, root],
      [under, hidden],
      [foreign, root],
    ] as const) {
      await prisma.entry.update({
        where: { id: child.id },
        data: { data: { body: "text", summary: "s", parent: parent.id } },
      });
      await prisma.entryReference.create({
        data: { fromEntryId: child.id, toEntryId: parent.id, fieldKey: "parent" },
      });
    }
    // The hidden child is a 404 to this operator, so it cannot be copied into a draft they own.
    expectError(await get(`/admin/entries/${hidden.id}`), 404);

    const res = await duplicate(root.id);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);

    expect(await copiesOf(root.id)).toBe(1);
    expect(await copiesOf(open.id)).toBe(1);
    expect(await copiesOf(hidden.id)).toBe(0);
    expect(await copiesOf(under.id)).toBe(0);
    expect(await copiesOf(foreign.id)).toBe(0);
    // Only the entries the operator could open were written: root + open child, once each.
    expect(await prisma.entry.count({ where: { duplicatedFromEntryId: { not: null } } })).toBe(2);
    expect(await prisma.entry.count({ where: { title: { contains: "Hidden child" } } })).toBe(1);
  });
});

describe("POST /admin/entries/{id}/translate — a 202 is a spend commitment, not a translation", () => {
  it("queues a job for a named locale", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    const res = await translate(source.id, { targetLocales: ["fa"] });
    expect(res.statusCode).toBe(202);
    expect((res.json() as { job: Record<string, unknown> }).job).toMatchObject({
      status: "QUEUED",
      sourceLocale: "en",
      targetLocales: ["fa"],
      force: false,
    });
  });

  it("with no body at all, targets every enabled locale that has no sister", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    const res = await translate(source.id);
    expect(res.statusCode).toBe(202);
    // `fa` and not `en`: the source's own locale is never a target.
    expect((res.json() as { job: { targetLocales: string[] } }).job.targetLocales).toEqual(["fa"]);
  });

  it("🔴 writes the job row before queueing, and hands the worker its id", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    const res = await translate(source.id, { targetLocales: ["fa"] });
    const jobId = (res.json() as { job: { id: string } }).job.id;

    // The ROW first, so a crash between the two leaves something to answer on.
    await expectPersisted(
      "translationJob",
      { id: jobId },
      {
        entryId: source.id,
        status: "QUEUED",
        sourceLocale: "en",
        usageUnits: 0,
      },
    );
    expect(translationQueue().add).toHaveBeenCalledTimes(1);
    expect(translationQueue().add).toHaveBeenCalledWith("translate", { jobId });
  });

  it("🔴 resolves `staleOnly` into a field list at create time, not at run time", async () => {
    // The job record says exactly what it was asked to do, so an operator
    // reading it afterwards sees the fields rather than a flag to re-derive.
    // `force` rides along here to pin that it is HARMLESS with `staleOnly`
    // rather than required — the scenario below sends `staleOnly` alone (#993).
    const type = await typeWithFields();
    const source = await entry(type.id);
    const sister = await entry(type.id, {
      locale: "fa",
      translationGroupId: source.translationGroupId,
    });
    await prisma.entryFieldOrigin.create({
      data: {
        entryId: sister.id,
        fieldPath: "body",
        origin: "MACHINE",
        sourceLocale: "en",
        sourceRevision: 0,
        sourceHash: "",
        providerKey: "test",
      },
    });
    await prisma.entryVersion.create({
      data: {
        entryId: source.id,
        versionNumber: 1,
        event: "SAVE",
        title: source.title,
        slug: source.slug,
        locale: "en",
        status: "DRAFT",
        data: {},
      },
    });

    const res = await translate(source.id, {
      staleOnly: true,
      targetLocales: ["fa"],
      force: true,
    });
    expect(res.statusCode).toBe(202);
    expect((res.json() as { job: { onlyFields: string[] } }).job.onlyFields).toEqual(["body"]);
  });

  it("🔴 tells NOTHING TRANSLATED YET apart from NOTHING STALE — two cases, two sentences", async () => {
    // AC2. They were one message over two situations, and the operator most
    // likely to hit the first was handed the sentence belonging to neither:
    // "every enabled language already has a version" (#993).
    const type = await typeWithFields();

    // (1) No sister in any locale: there is nothing that COULD be stale.
    const virgin = await entry(type.id);
    const first = await translate(virgin.id, { staleOnly: true });
    expectError(first, 400, "BAD_REQUEST");

    // (2) A sister exists and every machine-written field was made from the
    // source as it stands.
    const source = await entry(type.id);
    await entry(type.id, { locale: "fa", translationGroupId: source.translationGroupId });
    const second = await translate(source.id, { staleOnly: true });
    expectError(second, 400, "BAD_REQUEST");

    const say = (res: { json: () => unknown }): string =>
      (res.json() as { error: { message: string } }).error.message;
    expect(say(first)).not.toBe(say(second));
    // And neither is the one that used to be given for both — the sentence
    // about every language already having a version, which describes the
    // OPPOSITE of what a `staleOnly` caller is reporting.
    for (const said of [say(first), say(second)])
      expect(said).not.toContain("already has a version");
    expect(await prisma.translationJob.count()).toBe(0);
  });

  it("🔴 #993 — `staleOnly` alone queues the stale fields of an existing sister", async () => {
    // `force` is not sent, and must not be needed: a sister is what `staleOnly`
    // NEEDS, and `staleFields` is by construction "what a machine wrote and no
    // person has touched" — the one operation here that cannot overwrite
    // somebody's work was the one demanding the flag that guards against it.
    const type = await typeWithFields();
    const source = await entry(type.id);
    const sister = await entry(type.id, {
      locale: "fa",
      translationGroupId: source.translationGroupId,
    });
    await prisma.entryFieldOrigin.create({
      data: {
        entryId: sister.id,
        fieldPath: "body",
        origin: "MACHINE",
        sourceLocale: "en",
        sourceRevision: 0,
        sourceHash: "",
        providerKey: "test",
      },
    });
    await prisma.entryVersion.create({
      data: {
        entryId: source.id,
        versionNumber: 1,
        event: "SAVE",
        title: source.title,
        slug: source.slug,
        locale: "en",
        status: "DRAFT",
        data: {},
      },
    });

    const res = await translate(source.id, { staleOnly: true });
    expect(res.statusCode).toBe(202);
    expect((res.json() as { job: { onlyFields: string[] } }).job.onlyFields).toEqual(["body"]);
  });

  it("refuses when every target is the source's own locale", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    expectError(await translate(source.id, { targetLocales: ["en"] }), 400, "BAD_REQUEST");
    expect(await prisma.translationJob.count()).toBe(0);
  });

  it("accepts an unknown field path — the run reports it, the request does not refuse", async () => {
    // Deliberate and worth pinning: the collection happens on the worker, so
    // "no field matched" is not knowable here. The job finishes with
    // `nothing_translatable` and nothing is bought from the provider.
    const type = await typeWithFields();
    const source = await entry(type.id);

    const res = await translate(source.id, { targetLocales: ["fa"], only: ["no-such-field"] });
    expect(res.statusCode).toBe(202);
    expect((res.json() as { job: { onlyFields: string[] } }).job.onlyFields).toEqual([
      "no-such-field",
    ]);
  });

  it("answers 422 for a well-formed locale that is not enabled, and says so", async () => {
    // The other half of #992, and the opposite mistake: this one CAN answer 422
    // and did not declare it. The body schema bounds `targetLocales` items to
    // 2–10 characters with no enum — which is right, because the enabled set is
    // a runtime setting and not a compile-time list — so a locale that is
    // well-formed and switched off is the normal answer here, not an edge.
    const type = await typeWithFields();
    const source = await entry(type.id);

    const res = await translate(source.id, { targetLocales: ["zz"] });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("locale");
    expect(await prisma.translationJob.count()).toBe(0);

    // Declared now — by W7.6's derived sweep, before this issue's own task
    // reached it, which is the argument for the derivation in one line.
    expect(declaredStatuses("/admin/entries/{id}/translate")).toContain("422");
  });

  it("refuses a malformed body at the wire", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    expectValidationError(await translate(source.id, { nope: 1 }), "nope");
    expectValidationError(await translate(source.id, { force: "yes" }), "force");
    expectValidationError(
      await translate(source.id, { targetLocales: Array.from({ length: 51 }, () => "fa") }),
      "targetLocales",
    );
  });

  it("answers 404 for a missing source and for a soft-deleted one, writing no job", async () => {
    const type = await typeWithFields();
    const deleted = await entry(type.id, { deletedAt: new Date() });

    expectError(await translate(MISSING), 404, "NOT_FOUND");
    expectError(await translate(deleted.id), 404, "NOT_FOUND");
    expect(await prisma.translationJob.count()).toBe(0);
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    expectError(await translate(source.id, {}, { cookie: undefined }), 401);
    expectError(await translate(source.id, {}, { cookie: "access_token=not-a-real-token" }), 401);
    expect(await prisma.translationJob.count()).toBe(0);
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    expectError(await translate(source.id, {}, { cookie: outsider.cookie }), 403, "FORBIDDEN");
    expect(await prisma.translationJob.count()).toBe(0);
  });

  it("refuses a locale that already has a sister, and accepts it with `force`", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);
    await entry(type.id, { locale: "fa", translationGroupId: source.translationGroupId });

    // Without `force` a job would silently overwrite somebody's work, so the
    // only named target is skipped and there is nothing left to queue.
    expectError(await translate(source.id, { targetLocales: ["fa"] }), 400, "BAD_REQUEST");

    const forced = await translate(source.id, { targetLocales: ["fa"], force: true });
    expect(forced.statusCode).toBe(202);
    expect((forced.json() as { job: { force: boolean } }).job.force).toBe(true);
  });

  it("refuses another organisation's entry", async () => {
    // Today: 202, and the worker then writes sisters into the other tenant's
    // organisation, compiled against their glossary, spending the instance's
    // metered provider quota. `postEntryDuplicate` eleven lines up the same
    // controller does this correctly.
    const type = await typeWithFields();
    const other = await editorOfAnotherTenant();
    const theirs = await entry(type.id, { organizationId: other.org.id });

    expectError(await translate(theirs.id, { targetLocales: ["fa"] }), 404, "NOT_FOUND");
    expect(await prisma.translationJob.count()).toBe(0);
  });

  it("refuses a source restricted to a role the operator lacks", async () => {
    // Today: `GET /admin/entries/{id}` answers 404 and this answers 202.
    const role = await restrictingRole();
    const type = await typeWithFields();
    const source = await entry(type.id, { visibleToRoleIds: [role.id] });

    expectError(await get(`/admin/entries/${source.id}`), 404);
    expectError(await translate(source.id, { targetLocales: ["fa"] }), 404, "NOT_FOUND");
    expect(await prisma.translationJob.count()).toBe(0);
  });

  it("leaks no credential material, over the whole body", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);
    expectNoPii((await translate(source.id, { targetLocales: ["fa"] })).json());
  });
});

describe("GET /admin/entries/{id}/translate/{jobId} — where the 202 is actually answered", () => {
  it("serves a queued job with its empty outcome", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);
    const jobId = (
      (await translate(source.id, { targetLocales: ["fa"] })).json() as { job: { id: string } }
    ).job.id;

    const res = await readJob(source.id, jobId);
    expect(res.statusCode).toBe(200);
    expect((res.json() as { job: Record<string, unknown> }).job).toMatchObject({
      id: jobId,
      entryId: source.id,
      status: "QUEUED",
      results: [],
      usageUnits: 0,
      finishedAt: null,
    });
  });

  it("🔴 serves a finished job's per-field outcomes, and PARTIAL is its own status", async () => {
    // PARTIAL is not a flavour of completed: some sisters were written and some
    // were not, and an operator has to be able to tell which.
    const type = await typeWithFields();
    const source = await entry(type.id);
    const finishedAt = new Date();
    const job = await prisma.translationJob.create({
      data: {
        entryId: source.id,
        sourceLocale: "en",
        targetLocales: ["fa", "en"],
        status: "PARTIAL",
        usageUnits: 4000,
        finishedAt,
        results: [
          { locale: "fa", path: "body", ok: true },
          { locale: "en", path: "summary", ok: false, errorClass: "rate_limited" },
        ],
      },
    });

    const res = await readJob(source.id, job.id);
    expect(res.statusCode).toBe(200);
    const read = (res.json() as { job: Record<string, unknown> }).job;
    expect(read).toMatchObject({ status: "PARTIAL", usageUnits: 4000 });
    expect(read.finishedAt).toBe(finishedAt.toISOString());
    expect(read.results).toEqual([
      { locale: "fa", path: "body", ok: true },
      { locale: "en", path: "summary", ok: false, errorClass: "rate_limited" },
    ]);
  });

  it("answers 404 for a job id nothing has, and for a malformed one", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);

    expectError(await readJob(source.id, MISSING), 404, "NOT_FOUND");
    expectError(await readJob(source.id, "not-an-id"), 404, "NOT_FOUND");
  });

  it("answers 401 with no credentials and 401 with a garbage token", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);
    const job = await prisma.translationJob.create({
      data: { entryId: source.id, sourceLocale: "en", targetLocales: ["fa"] },
    });

    expectError(await readJob(source.id, job.id, { cookie: undefined }), 401);
    expectError(await readJob(source.id, job.id, { cookie: "access_token=not-a-real-token" }), 401);
  });

  it("answers 403 to an admin who holds every capability but this one", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);
    const job = await prisma.translationJob.create({
      data: { entryId: source.id, sourceLocale: "en", targetLocales: ["fa"] },
    });

    expectError(await readJob(source.id, job.id, { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("refuses a job that does not belong to the entry in the path", async () => {
    // Today: 200. `getEntryTranslationJob` never reads `request.params.id`, so
    // the nesting reads as scoping to everyone except the handler — the same
    // shape as #946. Any job id is served through any entry's path.
    const type = await typeWithFields();
    const mine = await entry(type.id);
    const unrelated = await entry(type.id);
    const job = await prisma.translationJob.create({
      data: { entryId: unrelated.id, sourceLocale: "en", targetLocales: ["fa"] },
    });

    expectError(await readJob(mine.id, job.id), 404, "NOT_FOUND");
  });

  it("refuses a job belonging to another organisation's entry", async () => {
    // Today: 200, in both directions, disclosing the other tenant's entry id,
    // their content type's field paths and their `usageUnits` billing number.
    const type = await typeWithFields();
    const other = await editorOfAnotherTenant();
    const theirs = await entry(type.id, { organizationId: other.org.id });
    const theirJob = await prisma.translationJob.create({
      data: { entryId: theirs.id, sourceLocale: "en", targetLocales: ["fa"] },
    });

    expectError(await readJob(theirs.id, theirJob.id), 404, "NOT_FOUND");

    const mine = await entry(type.id);
    const myJob = await prisma.translationJob.create({
      data: { entryId: mine.id, sourceLocale: "en", targetLocales: ["fa"] },
    });
    expectError(
      await readJob(mine.id, myJob.id, { cookie: undefined, headers: other.headers }),
      404,
    );
  });

  it("leaks no credential material, and carries no translated text", async () => {
    const type = await typeWithFields();
    const source = await entry(type.id);
    const job = await prisma.translationJob.create({
      data: {
        entryId: source.id,
        sourceLocale: "en",
        targetLocales: ["fa"],
        results: [{ locale: "fa", path: "body", ok: true }],
      },
    });

    const body = (await readJob(source.id, job.id)).json();
    expectNoPii(body);
    // `results` carries outcomes and never values — which is why a leaked job
    // is a smaller event than a leaked entry.
    expect(JSON.stringify(body)).not.toContain("the source text");
  });
});
