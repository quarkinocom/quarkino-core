import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Admin entries: CRUD, publishing and scheduling (M30 T30.31, issue #600).
 *
 * Nine of the bundle's ten endpoints. AC4 describes preview tokens, whose two
 * endpoints are checklisted under T30.81 (#650) rather than here; the ruling
 * and the carry-forward are recorded on both issues.
 *
 * The rule this file is built on: **publication state is what the entire public
 * surface keys off, so the assertions are made on the public side of the wall.**
 * An admin 200 says a column moved. The claim being tested is what a visitor
 * sees, and the public read applies `deletedAt: null`, `status: "PUBLISHED"`
 * AND the per-entry visibility restriction — so `status === "PUBLISHED"` is not
 * the same statement.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectFieldValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { runDueContentSchedules } =
  await import("../../../src/services/content/content-schedule.service.js");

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
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const GARBAGE = { cookie: "access_token=not-a-real-token" };
const HOUR = 60 * 60 * 1000;

async function otherCapabilityAdmin(): Promise<{ cookie: string }> {
  const admin = await asAdminWithCapability(app, ["media:manage"]);
  return { cookie: admin.cookie };
}

function listEntries(headers: Record<string, string | undefined>, query = "") {
  return app.inject({ method: "GET", url: `/admin/entries${query}`, headers });
}
function readEntry(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "GET", url: `/admin/entries/${id}`, headers });
}
function createEntry(
  headers: Record<string, string | undefined>,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: "POST", url: "/admin/entries", headers, payload });
}
function patchEntry(
  headers: Record<string, string | undefined>,
  id: string,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: "PATCH", url: `/admin/entries/${id}`, headers, payload });
}
function deleteEntry(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "DELETE", url: `/admin/entries/${id}`, headers });
}
function publish(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "POST", url: `/admin/entries/${id}/publish`, headers });
}
function unpublish(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "POST", url: `/admin/entries/${id}/unpublish`, headers });
}
function schedule(
  headers: Record<string, string | undefined>,
  id: string,
  payload: Record<string, unknown>,
) {
  return app.inject({ method: "PATCH", url: `/admin/entries/${id}/schedule`, headers, payload });
}
function effective(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "GET", url: `/admin/entries/${id}/effective`, headers });
}
function coverage(headers: Record<string, string | undefined>, id: string, query = "") {
  return app.inject({
    method: "GET",
    url: `/admin/entries/${id}/translation-coverage${query}`,
    headers,
  });
}
/** The public read — the only surface that can answer "can a visitor see it". */
function publicRead(typeKey: string, slug: string) {
  return app.inject({ method: "GET", url: `/content/${typeKey}/${slug}` });
}

interface Scaffold {
  typeKey: string;
  typeId: string;
  scoreFieldId: string;
  cookie: string;
  H: { cookie: string };
}

/** A routable COLLECTION type with one NUMBER field capped at 0..10. */
async function scaffold(cookie: string, opts: { required?: boolean } = {}): Promise<Scaffold> {
  const H = { cookie };
  const typeKey = `art-${unique()}`;
  const type = await app.inject({
    method: "POST",
    url: "/admin/content-types",
    headers: H,
    payload: { key: typeKey, name: "Article", kind: "COLLECTION", isRoutable: true },
  });
  expect(type.statusCode, `type create failed: ${type.body.slice(0, 200)}`).toBe(201);
  const typeId = type.json().contentType.id as string;

  // The field pool is shared instance-wide, so a second scaffold in one test
  // reuses `score` rather than minting a rival — which is also how an operator
  // would build two types that ask for the same thing.
  const field = await app.inject({
    method: "POST",
    url: "/admin/content-fields",
    headers: H,
    payload: { key: "score", label: "Score", type: "NUMBER", config: { min: 0, max: 10 } },
  });
  expect([201, 409]).toContain(field.statusCode);
  const scoreFieldId =
    field.statusCode === 201
      ? (field.json().field.id as string)
      : (await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { key: "score" } })).id;

  const attach = await app.inject({
    method: "POST",
    url: `/admin/content-types/${typeId}/fields`,
    headers: H,
    payload: { fieldId: scoreFieldId, required: opts.required ?? false },
  });
  expect(attach.statusCode).toBe(200);

  return { typeKey, typeId, scoreFieldId, cookie, H };
}

/** An entry of the scaffolded type. Returns its id and slug. */
async function makeEntry(
  s: Scaffold,
  payload: Record<string, unknown> = {},
): Promise<{ id: string; slug: string }> {
  const slug = (payload.slug as string) ?? `p-${unique()}`;
  const res = await createEntry(s.H, {
    contentTypeId: s.typeId,
    title: "Hello",
    slug,
    data: { score: 5 },
    ...payload,
  });
  expect(res.statusCode, `entry create failed: ${res.body.slice(0, 240)}`).toBe(201);
  return { id: res.json().entry.id as string, slug };
}

/** An entry written straight to the table, so a scope under test is not the one that built it. */
async function rawEntry(
  contentTypeId: string,
  over: {
    title: string;
    organizationId?: string;
    visibleToRoleIds?: string[];
    data?: Record<string, unknown>;
  },
) {
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: over.title,
      slug: `r-${unique()}`,
      urlEncode: `u-${unique()}`,
      data: (over.data ?? {}) as object,
      ...(over.organizationId ? { organizationId: over.organizationId } : {}),
      ...(over.visibleToRoleIds ? { visibleToRoleIds: over.visibleToRoleIds } : {}),
    },
  });
}

/**
 * A type that inherits through `parent_ref`, with one open field and two the
 * editor role may not read: `margin` and `cost` are restricted to `orders.view`,
 * a permission `content:manage` does not carry.
 */
async function inheritingWorld(): Promise<{ typeId: string }> {
  const key = `inh-${unique()}`;
  const type = await prisma.contentType.create({
    data: {
      key,
      name: "Inheriting",
      kind: "COLLECTION",
      config: { inheritsFrom: { fieldKey: "parent_ref" } },
    },
  });
  const fields: [string, "TEXT" | "NUMBER" | "REFERENCE", string | null][] = [
    ["note", "TEXT", null],
    ["margin", "NUMBER", "orders.view"],
    ["cost", "NUMBER", "orders.view"],
    ["parent_ref", "REFERENCE", null],
  ];
  for (const [index, [fieldKey, fieldType, readPermission]] of fields.entries()) {
    const def = await prisma.contentFieldDefinition.create({
      data: {
        key: fieldKey,
        label: fieldKey,
        type: fieldType,
        ...(fieldType === "REFERENCE" ? { config: { refContentTypeKey: key } } : {}),
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: def.id, sortOrder: index, readPermission },
    });
  }
  return { typeId: type.id };
}

// ---------------------------------------------------------------------------

describe("POST /admin/entries/ — two kinds of invalid, two status codes", () => {
  it("S1/S2 creates two different entries as DRAFT and reads them back", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);

    const first = await makeEntry(s, { slug: `alpha-${unique()}`, title: "Alpha" });
    await expectPersisted(
      "entry",
      { id: first.id },
      {
        status: "DRAFT",
        slug: first.slug,
        data: { score: 5 },
      },
    );

    const second = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Beta",
      slug: `beta-${unique()}`,
      data: { score: 9 },
      sortOrder: 3,
    });
    expect(second.statusCode).toBe(201);
    const row = await expectPersisted<{ urlEncode: string }>(
      "entry",
      { id: second.json().entry.id },
      { data: { score: 9 }, sortOrder: 3 },
    );
    // `urlEncode` is generated from the TITLE and frozen at create so links
    // persist; `slug` is what the public route resolves by and may move.
    expect(row.urlEncode).toBe("Beta");
  });

  it("S3/S4 refuses a field VALUE with 422 and details.fields, creating nothing", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);

    // The rule being enforced was written by an operator into the field's
    // `config`, not by a developer into a schema — and it still names the field.
    const outOfRange = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Bad",
      slug: `bad-${unique()}`,
      data: { score: 99 },
    });
    const envelope = expectError(outOfRange, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("score");

    const required = await scaffold(cookie, { required: true });
    const missing = await createEntry(required.H, {
      contentTypeId: required.typeId,
      title: "Empty",
      slug: `empty-${unique()}`,
      data: {},
    });
    const missingEnvelope = expectError(missing, 422, "VALIDATION_FAILED");
    expect(Object.keys(missingEnvelope.details?.fields ?? {})).toContain("score");

    expect(await prisma.entry.count()).toBe(0);
  });

  it("S5 refuses a malformed REQUEST with 400 — a different code from S3", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);

    expectValidationError(
      await createEntry(s.H, { contentTypeId: s.typeId, slug: `x-${unique()}`, data: {} }),
      "title",
    );
    expectValidationError(
      await createEntry(s.H, {
        contentTypeId: s.typeId,
        title: "X",
        slug: `x-${unique()}`,
        data: {},
        nonsense: 1,
      }),
      "nonsense",
    );
    expect(await prisma.entry.count()).toBe(0);
  });

  it("S6 refuses a duplicate slug within the type and locale", async () => {
    // Unchanged by #858, and that is the point of leaving it here untouched:
    // the name indexes were made PARTIAL (`WHERE deleted_at IS NULL`), not
    // dropped. A migration that removed the constraint instead of narrowing it
    // would satisfy S6c below and break the site; this is what says it did not.
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const first = await makeEntry(s);

    const dup = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Duplicate",
      slug: first.slug,
      data: { score: 1 },
    });
    expectError(dup, 409, "CONFLICT");

    const rows = await prisma.entry.findMany({ where: { slug: first.slug } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(first.id);
  });

  it("S6c 🔴 a soft-deleted entry releases its slug AND its url key (#858)", async () => {
    // The defect: both name indexes covered live and dead rows alike, so
    // deleting a piece took its address out of circulation for ever. The row
    // vanished from every admin surface, and the next editor to want that slug
    // got a 409 naming a row they could not see, could not rename and could not
    // restore. The name was owned by a ghost.
    //
    // §6.12 took option A — partial indexes, `WHERE deleted_at IS NULL`. B
    // (rename on delete) destroys the original name at the exact moment it
    // matters most, which is somebody deleting a draft by mistake.
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const first = await makeEntry(s, { slug: `ghost-${unique()}` });

    // The url key is server-minted, so read what this entry actually took.
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: first.id } });

    expect((await deleteEntry(s.H, first.id)).statusCode).toBeLessThan(300);

    // 🔴 AC4 — one question, two columns. A fix that freed the slug and left
    // the url key held would move the ghost rather than remove it, and the url
    // key is the PUBLIC address: the half that matters to a reader.
    const reclaimed = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Second life",
      slug: first.slug,
      data: { score: 1 },
    });
    expect(reclaimed.statusCode, reclaimed.body.slice(0, 300)).toBe(201);

    const live = await prisma.entry.findMany({
      where: { contentTypeId: s.typeId, slug: first.slug },
      orderBy: { createdAt: "asc" },
    });
    // Two rows on one slug — legal now, because exactly one of them is alive.
    expect(live).toHaveLength(2);
    expect(live.filter((e) => e.deletedAt === null)).toHaveLength(1);

    // And the url key the dead row holds is claimable too. Written directly
    // rather than through the API because the url key is minted from the
    // title, so no request can ASK for a specific one — and the index is what
    // is under test, not the minting.
    await expect(
      prisma.entry.update({
        where: { id: live.find((e) => e.deletedAt === null)!.id },
        data: { urlEncode: before.urlEncode },
      }),
    ).resolves.toMatchObject({ urlEncode: before.urlEncode });
  });

  it("S6b refuses a slug the public router has taken, on create and on rename (#959)", async () => {
    // 🔴 `/content/{typeKey}/filters` is a static segment and Fastify prefers
    // it over `/:typeKey/:slug`, correctly — otherwise the discovery route
    // would be unreachable. Nothing at write time reserved the name, so an
    // entry slugged `filters` published, read back in the panel, and answered a
    // filter document at its canonical address. The failure was silent in both
    // directions: a successful publish and a successful read of two different
    // things.
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);

    const created = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Filters",
      slug: "filters",
      data: { score: 1 },
    });
    expectFieldValidationError(created, "slug");
    // The message lists the reserved names, and they come from the route table
    // rather than from a list in this file — so a static route added later is
    // named here without anybody editing the message.
    expect(created.json().error.message).toContain("filters");
    expect(await prisma.entry.count()).toBe(0);

    // The pipeline decides the stored value, so the refusal has to survive a
    // different spelling of the same address.
    const shouted = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Filters",
      slug: "Filters!",
      data: { score: 1 },
    });
    expectFieldValidationError(shouted, "slug");

    // And on the rename, which is the half a create-only check would miss.
    const entry = await makeEntry(s);
    const renamed = await app.inject({
      method: "PATCH",
      url: `/admin/entries/${entry.id}`,
      headers: s.H,
      payload: { slug: "filters" },
    });
    expectFieldValidationError(renamed, "slug");
    await expectPersisted("entry", { id: entry.id }, { slug: entry.slug });

    // The control: a slug that merely STARTS with a reserved name is fine. The
    // collision is a whole segment, and refusing `filters-for-authors` would be
    // this guard inventing a rule.
    const nearby = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Filters for authors",
      slug: "filters-for-authors",
      data: { score: 1 },
    });
    expect(nearby.statusCode, nearby.body.slice(0, 200)).toBe(201);
  });

  it("S7 refuses an unknown content type without a 500", async () => {
    const { cookie } = await asAdmin(app);
    const res = await createEntry(
      { cookie },
      { contentTypeId: MISSING, title: "X", slug: `x-${unique()}`, data: {} },
    );
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(await prisma.entry.count()).toBe(0);
  });

  it("S8/S9 refuses the unauthenticated and unprivileged, creating nothing", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const body = {
      contentTypeId: s.typeId,
      title: "X",
      slug: `x-${unique()}`,
      data: { score: 1 },
    };

    expectError(await createEntry({}, body), 401);
    expectError(await createEntry(GARBAGE, body), 401);
    expectError(await createEntry(await otherCapabilityAdmin(), body), 403, "FORBIDDEN");
    expectError(await createEntry({ cookie: (await asUser(app)).cookie }, body), 403);

    expect(await prisma.entry.count()).toBe(0);
  });

  it("S10 creates a template when asked to, and the 201 says so (#860)", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const slug = `tpl-${unique()}`;

    const created = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Starter",
      slug,
      data: { score: 5 },
      isTemplate: true,
    });

    // Three readings of one column, because the defect passed the first two:
    // the property was on the request schema, defaulted by the service and
    // carried in the repository's input type, and `createEntry`'s hand-built
    // `data` literal was one key short. The 201 said `false` to a caller who
    // had sent `true`, and nothing reads a response back to notice.
    expect(created.statusCode).toBe(201);
    expect(created.json().entry.isTemplate).toBe(true);
    await expectPersisted("entry", { slug }, { isTemplate: true });
  });

  it("S10b leaves the template rules alone, whichever way the template arrived", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);

    /*
     * The re-check the fix owes (#860's own closing note): the rules were
     * written when a template could only arrive by UPDATE.
     *
     * A PUBLISHED template cannot be asked for here at all — `status` is not a
     * property of the create request, and the schema is strict — so the state
     * `entries_template_never_published` refuses is unreachable from this
     * endpoint by construction rather than by a guard. What IS reachable is the
     * other order: create the template, then try to publish it.
     */
    const rejected = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Starter",
      slug: `t-${unique()}`,
      data: {},
      isTemplate: true,
      status: "PUBLISHED",
    });
    expectError(rejected, 400, "REQUEST_VALIDATION");

    const template = await makeEntry(s, { isTemplate: true });
    expectError(await publish(s.H, template.id), 400);
    await expectPersisted("entry", { id: template.id }, { status: "DRAFT", isTemplate: true });
  });

  it("🔴 F-050 — `translationOf` naming another organisation's entry is a 404 and creates nothing", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const orgA = await prisma.organization.create({ data: { key: `a${unique()}`, name: "A" } });
    const orgB = await prisma.organization.create({ data: { key: `b${unique()}`, name: "B" } });
    const inA = await asOperatorIn(app, orgA, ["content:manage"]);
    const theirs = await rawEntry(s.typeId, { title: "Theirs", organizationId: orgB.id });
    const mine = await rawEntry(s.typeId, { title: "Mine", organizationId: orgA.id });
    const before = await prisma.entry.count();

    const refused = await createEntry(inA.headers, {
      contentTypeId: s.typeId,
      title: "Sister",
      slug: `sis-${unique()}`,
      locale: "fa",
      translationOf: theirs.id,
      data: {},
    });
    expectError(refused, 404, "NOT_FOUND");
    expect(await prisma.entry.count()).toBe(before);
    // Nothing joined the other organisation's translation group either.
    expect(
      await prisma.entry.count({ where: { translationGroupId: theirs.translationGroupId } }),
    ).toBe(1);

    // An entry of the caller's own organisation is still a valid source.
    const ok = await createEntry(inA.headers, {
      contentTypeId: s.typeId,
      title: "Sister",
      slug: `sis-${unique()}`,
      locale: "fa",
      translationOf: mine.id,
      data: {},
    });
    expect(ok.statusCode, ok.body.slice(0, 300)).toBe(201);
    await expectPersisted(
      "entry",
      { id: ok.json().entry.id as string },
      { translationGroupId: mine.translationGroupId, organizationId: orgA.id },
    );
  });

  it("🔴 F-050 — `translationOf` naming an entry restricted to roles the caller lacks is a 404", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const editor = await asAdminWithCapability(app, ["content:manage"]);
    const pinned = await prisma.role.create({
      data: { key: `sec${unique()}`, name: "Secret", level: 90 },
    });
    const hidden = await rawEntry(s.typeId, { title: "Hidden", visibleToRoleIds: [pinned.id] });
    const open = await rawEntry(s.typeId, { title: "Open" });
    const before = await prisma.entry.count();

    const refused = await createEntry(
      { cookie: editor.cookie },
      {
        contentTypeId: s.typeId,
        title: "Sister",
        slug: `sis-${unique()}`,
        locale: "fa",
        translationOf: hidden.id,
        data: {},
      },
    );
    // The same answer a missing id gets: the source's existence is not confirmed.
    expectError(refused, 404, "NOT_FOUND");
    expect(await prisma.entry.count()).toBe(before);
    const missing = await createEntry(
      { cookie: editor.cookie },
      {
        contentTypeId: s.typeId,
        title: "Sister",
        slug: `sis-${unique()}`,
        locale: "fa",
        translationOf: MISSING,
        data: {},
      },
    );
    expect(missing.statusCode).toBe(refused.statusCode);
    expect(missing.json().error?.messageKey ?? missing.json().message).toBe(
      refused.json().error?.messageKey ?? refused.json().message,
    );

    const ok = await createEntry(
      { cookie: editor.cookie },
      {
        contentTypeId: s.typeId,
        title: "Sister",
        slug: `sis-${unique()}`,
        locale: "fa",
        translationOf: open.id,
        data: {},
      },
    );
    expect(ok.statusCode, ok.body.slice(0, 300)).toBe(201);
    await expectPersisted(
      "entry",
      { id: ok.json().entry.id as string },
      { translationGroupId: open.translationGroupId },
    );
  });
});

// ---------------------------------------------------------------------------

describe("🔒 rich text is sanitised on the way in (#1285, BUG-CONTENT-01)", () => {
  const HOSTILE =
    '<p class="lead" style="text-align:center;position:fixed">Hi<script>alert(1)</script> ' +
    '<a href="javascript:alert(2)" onclick="steal()">x</a> <a href="https://example.test/">ok</a>' +
    '<img src="data:image/svg+xml,<svg onload=alert(3)>"><img src="https://cdn.example.test/a.png" alt="A">' +
    '<iframe src="https://evil.example.test"></iframe></p>';
  const CLEAN =
    '<p class="lead" style="text-align:center">Hi <a>x</a> <a href="https://example.test/">ok</a>' +
    '<img /><img src="https://cdn.example.test/a.png" alt="A" /></p>';

  async function richScaffold(cookie: string) {
    const s = await scaffold(cookie);
    const field = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: s.H,
      payload: { key: "body", label: "Body", type: "RICHTEXT" },
    });
    expect([201, 409]).toContain(field.statusCode);
    const fieldId = (
      await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { key: "body" } })
    ).id;
    const attach = await app.inject({
      method: "POST",
      url: `/admin/content-types/${s.typeId}/fields`,
      headers: s.H,
      payload: { fieldId },
    });
    expect(attach.statusCode).toBe(200);
    return s;
  }

  it("S1 stores and answers the cleaned HTML on create, and on a patch", async () => {
    const { cookie } = await asAdmin(app);
    const s = await richScaffold(cookie);

    const created = await makeEntry(s, { data: { score: 5, body: HOSTILE } });
    await expectPersisted("entry", { id: created.id }, { data: { score: 5, body: CLEAN } });
    const read = await readEntry(s.H, created.id);
    expect(read.json().entry.data.body).toBe(CLEAN);

    const patched = await patchEntry(s.H, created.id, { data: { score: 5, body: HOSTILE } });
    expect(patched.statusCode).toBe(200);
    await expectPersisted("entry", { id: created.id }, { data: { score: 5, body: CLEAN } });
  });
});

describe("POST /admin/entries/{id}/publish — asserted on the public side of the wall", () => {
  it("S1 makes the entry readable at its public URL, and it was not before", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    // The claim is about what a visitor sees, so it is asked of the visitor's
    // endpoint. `status === "PUBLISHED"` would be a claim about a column.
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);

    const res = await publish(s.H, entry.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().entry.status).toBe("PUBLISHED");
    await expectPersisted("entry", { id: entry.id }, { status: "PUBLISHED" });

    const visitor = await publicRead(s.typeKey, entry.slug);
    expect(visitor.statusCode).toBe(200);
    expect(visitor.json().slug).toBe(entry.slug);
  });

  it("S2 publishes one entry without disturbing another", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const published = await makeEntry(s);
    const untouched = await makeEntry(s);

    expect((await publish(s.H, published.id)).statusCode).toBe(200);
    await expectPersisted("entry", { id: untouched.id }, { status: "DRAFT" });
    expect((await publicRead(s.typeKey, untouched.slug)).statusCode).toBe(404);
  });

  it("S3 is idempotent in status — the second publish leaves it published", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    expect((await publish(s.H, entry.id)).statusCode).toBe(200);
    expect((await publish(s.H, entry.id)).statusCode).toBe(200);
    await expectPersisted("entry", { id: entry.id }, { status: "PUBLISHED" });
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(200);
  });

  it("🔴 S3b is idempotent in publishedAt too (#861)", async () => {
    // "Publish" is the button an editor presses after fixing a typo on a live
    // page. It used to re-stamp `publishedAt`, and that column is on the PUBLIC
    // response body and in the sitemap — so a two-year-old article corrected
    // today read as published today.
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    expect((await publish(s.H, entry.id)).statusCode).toBe(200);
    const once = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect((await publish(s.H, entry.id)).statusCode).toBe(200);
    const twice = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });

    expect(twice.publishedAt?.getTime()).toBe(once.publishedAt?.getTime());
    // AC4: the EDIT still moves, so the page does not look frozen to a crawler.
    // This is the whole reason the repair is safe — two columns, two questions.
    expect(twice.updatedAt.getTime()).toBeGreaterThan(once.publishedAt!.getTime());
  });

  it("🔴 S3c §6.9 — an unpublish and a republish IS a new publication", async () => {
    // The case the decision exists for. A typo fix must not re-date the page; a
    // page taken down and put back a month later is a new publication by any
    // reading, and the two have to be told apart.
    //
    // No extra column was needed: `unpublishEntry` sets `publishedAt` to NULL,
    // so "has no date" already means "is not currently published". The state
    // machine had written the distinction down before anybody needed it.
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    await publish(s.H, entry.id);
    const first = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    await unpublish(s.H, entry.id);
    expect(
      (await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).publishedAt,
    ).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 25));
    await publish(s.H, entry.id);
    const again = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(again.publishedAt!.getTime()).toBeGreaterThan(first.publishedAt!.getTime());
  });

  it("S4/S5 answers 404 for a missing id, a malformed id and a deleted entry", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    expectError(await publish(s.H, MISSING), 404, "NOT_FOUND");
    expectError(await publish(s.H, "not-an-id-at-all"), 404, "NOT_FOUND");

    const entry = await makeEntry(s);
    expect((await deleteEntry(s.H, entry.id)).statusCode).toBe(204);
    // A deleted row cannot be published back into public view.
    expectError(await publish(s.H, entry.id), 404, "NOT_FOUND");
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);
  });

  it("S6/S7 refuses the unauthenticated and unprivileged, leaving it a DRAFT", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    expectError(await publish({}, entry.id), 401);
    expectError(await publish(GARBAGE, entry.id), 401);
    expectError(await publish(await otherCapabilityAdmin(), entry.id), 403, "FORBIDDEN");

    await expectPersisted("entry", { id: entry.id }, { status: "DRAFT" });
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);
  });
});

// ---------------------------------------------------------------------------

describe("POST /admin/entries/{id}/unpublish — the half that has to be immediate", () => {
  it("S1 removes it from the public URL at once", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    await publish(s.H, entry.id);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(200);

    const res = await unpublish(s.H, entry.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().entry.status).toBe("DRAFT");
    await expectPersisted("entry", { id: entry.id }, { status: "DRAFT" });
    // No cache step in between: the reason somebody presses this is that the
    // page should not be readable now.
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);
  });

  it("S2 unpublishes one entry without disturbing another", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const taken = await makeEntry(s);
    const kept = await makeEntry(s);
    await publish(s.H, taken.id);
    await publish(s.H, kept.id);

    expect((await unpublish(s.H, taken.id)).statusCode).toBe(200);
    await expectPersisted("entry", { id: kept.id }, { status: "PUBLISHED" });
    expect((await publicRead(s.typeKey, kept.slug)).statusCode).toBe(200);
  });

  it("S3/S4 is idempotent, and unpublishing a draft is not an error", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    await publish(s.H, entry.id);

    expect((await unpublish(s.H, entry.id)).statusCode).toBe(200);
    expect((await unpublish(s.H, entry.id)).statusCode).toBe(200);
    await expectPersisted("entry", { id: entry.id }, { status: "DRAFT" });

    const neverPublished = await makeEntry(s);
    expect((await unpublish(s.H, neverPublished.id)).statusCode).toBe(200);
    await expectPersisted("entry", { id: neverPublished.id }, { status: "DRAFT" });
  });

  it("S5 gives the URL back — unpublish, then publish again", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    await publish(s.H, entry.id);
    await unpublish(s.H, entry.id);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);

    // The difference from DELETE, which keeps the slug and never gives it back.
    expect((await publish(s.H, entry.id)).statusCode).toBe(200);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(200);
  });

  it("S6/S7/S8 refuses the missing, the unauthenticated and the unprivileged", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    expectError(await unpublish(s.H, MISSING), 404, "NOT_FOUND");

    const entry = await makeEntry(s);
    await publish(s.H, entry.id);

    expectError(await unpublish({}, entry.id), 401);
    expectError(await unpublish(GARBAGE, entry.id), 401);
    expectError(await unpublish(await otherCapabilityAdmin(), entry.id), 403, "FORBIDDEN");

    // Still published — the refusal did not take the page down on its way out.
    await expectPersisted("entry", { id: entry.id }, { status: "PUBLISHED" });
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/entries/{id}/schedule — three states, and the middle one is the point", () => {
  it("S1/S2 writes a publish time and an unpublish time without changing status", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const draft = await makeEntry(s);

    const at = new Date(Date.now() + HOUR);
    expect((await schedule(s.H, draft.id, { publishAt: at.toISOString() })).statusCode).toBe(200);
    await expectPersisted(
      "entry",
      { id: draft.id },
      {
        scheduledPublishAt: at,
        status: "DRAFT",
      },
    );

    const live = await makeEntry(s);
    await publish(s.H, live.id);
    const off = new Date(Date.now() + 2 * HOUR);
    expect((await schedule(s.H, live.id, { unpublishAt: off.toISOString() })).statusCode).toBe(200);
    await expectPersisted(
      "entry",
      { id: live.id },
      {
        scheduledUnpublishAt: off,
        status: "PUBLISHED",
      },
    );
  });

  it("S3/S4 stays invisible until the sweep passes its time, then appears", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    await schedule(s.H, entry.id, { publishAt: new Date(Date.now() + HOUR).toISOString() });

    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);

    // The state that matters. A test that only sweeps at a due time cannot tell
    // a working scheduler from one that publishes everything it finds — which
    // is the failure that puts an embargoed page live early.
    const early = await runDueContentSchedules(new Date(Date.now() - 1000));
    expect(early.published).toBe(0);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);
    await expectPersisted("entry", { id: entry.id }, { status: "DRAFT" });

    const due = await runDueContentSchedules(new Date(Date.now() + 2 * HOUR));
    expect(due.published).toBe(1);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(200);
  });

  it("S5 refuses a time in the past and leaves the row alone", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    const res = await schedule(s.H, entry.id, {
      publishAt: new Date(Date.now() - 86_400_000).toISOString(),
    });
    // Service-raised, so no `details.fields` — the #833 family. Asserted as it stands.
    const envelope = expectError(res, 400, "BAD_REQUEST");
    expect(envelope.details?.fields).toBeUndefined();
    await expectPersisted("entry", { id: entry.id }, { scheduledPublishAt: null });
  });

  it("S6 a manual publish does not cancel a pending unpublish", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    const off = new Date(Date.now() + HOUR);
    await schedule(s.H, entry.id, { unpublishAt: off.toISOString() });

    expect((await publish(s.H, entry.id)).statusCode).toBe(200);
    // The schedule survives the manual publish. Defensible — "take it down at
    // midnight" is about the content, not the route it took to get live — and
    // asserted so the decision stays a visible one.
    await expectPersisted(
      "entry",
      { id: entry.id },
      {
        status: "PUBLISHED",
        scheduledUnpublishAt: off,
      },
    );

    const later = await runDueContentSchedules(new Date(Date.now() + 2 * HOUR));
    expect(later.unpublished).toBe(1);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);
  });

  it("S7 refuses a malformed body by name", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    expectValidationError(await schedule(s.H, entry.id, { publishAt: "not-a-date" }), "publishAt");
    expectValidationError(await schedule(s.H, entry.id, { nonsense: 1 }), "nonsense");
  });

  it("S8/S9/S10 refuses the missing, deleted, unauthenticated and unprivileged", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const at = new Date(Date.now() + HOUR).toISOString();
    expectError(await schedule(s.H, MISSING, { publishAt: at }), 404, "NOT_FOUND");

    const gone = await makeEntry(s);
    await deleteEntry(s.H, gone.id);
    expectError(await schedule(s.H, gone.id, { publishAt: at }), 404, "NOT_FOUND");

    const entry = await makeEntry(s);
    expectError(await schedule({}, entry.id, { publishAt: at }), 401);
    expectError(await schedule(GARBAGE, entry.id, { publishAt: at }), 401);
    expectError(await schedule(await otherCapabilityAdmin(), entry.id, { publishAt: at }), 403);
    await expectPersisted("entry", { id: entry.id }, { scheduledPublishAt: null });
  });
});

// ---------------------------------------------------------------------------

describe("DELETE /admin/entries/{id} — a soft delete that keeps the slug", () => {
  it("S1 removes it from the public URL and from the admin record", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    await publish(s.H, entry.id);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(200);

    expect((await deleteEntry(s.H, entry.id)).statusCode).toBe(204);

    const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(row.deletedAt).not.toBeNull();
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);
    expectError(await readEntry(s.H, entry.id), 404, "NOT_FOUND");
  });

  it("S2/S3 refuses while another entry references it, and allows it once cleared", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const target = await makeEntry(s);

    const refField = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: s.H,
      payload: {
        key: "related",
        label: "Related",
        type: "REFERENCE",
        config: { refContentTypeKey: s.typeKey },
      },
    });
    expect(refField.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${s.typeId}/fields`,
      headers: s.H,
      payload: { fieldId: refField.json().field.id },
    });

    const referrer = await makeEntry(s, {
      title: "Referrer",
      data: { score: 1, related: target.id },
    });

    // Publishing a page whose REFERENCE points at a DRAFT is refused, naming
    // the field — so a live page can never link to something a visitor cannot
    // open. Worth asserting on the way past: it is the guard that keeps AC5's
    // "never leaves a public read 500ing" from ever being tested in anger.
    const premature = await publish(s.H, referrer.id);
    const prematureEnvelope = expectError(premature, 422, "VALIDATION_FAILED");
    // 🔴 #96: by a key, and with the title an editor knows it by, not an id alone.
    const { title } = await prisma.entry.findUniqueOrThrow({ where: { id: target.id } });
    expect(prematureEnvelope.details).toMatchObject({
      fieldKeys: { related: "reference.entries_not_published" },
      fieldParams: { related: { titles: title, entryIds: target.id } },
    });
    expect(prematureEnvelope.details?.fields?.related).toContain(title);

    expect((await publish(s.H, target.id)).statusCode).toBe(200);
    expect((await publish(s.H, referrer.id)).statusCode).toBe(200);

    const refused = await deleteEntry(s.H, target.id);
    expectError(refused, 409, "CONFLICT");
    expect(refused.json().error.message).toMatch(/1 other entry/);
    // The row survives, and — AC5's second clause — the referrer's public read
    // is still a 200 rather than a 500 over a dangling reference.
    await expectPersisted("entry", { id: target.id }, { deletedAt: null });
    expect((await publicRead(s.typeKey, referrer.slug)).statusCode).toBe(200);

    // Clear the reference; the refusal lifts.
    expect((await patchEntry(s.H, referrer.id, { data: { score: 1 } })).statusCode).toBe(200);
    expect((await deleteEntry(s.H, target.id)).statusCode).toBe(204);
    expect((await publicRead(s.typeKey, referrer.slug)).statusCode).toBe(200);
  });

  it("S4 refuses publish, patch and schedule on a deleted entry", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    await deleteEntry(s.H, entry.id);

    expectError(await publish(s.H, entry.id), 404, "NOT_FOUND");
    expectError(await patchEntry(s.H, entry.id, { title: "Zombie" }), 404, "NOT_FOUND");
    expectError(
      await schedule(s.H, entry.id, { publishAt: new Date(Date.now() + HOUR).toISOString() }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("entry", { id: entry.id }, { title: "Hello", status: "DRAFT" });
  });

  it("S5 drops it from the admin list", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const kept = await makeEntry(s);
    const gone = await makeEntry(s);

    expect((await listEntries(s.H)).json().total).toBe(2);
    await deleteEntry(s.H, gone.id);

    const after = await listEntries(s.H);
    expect(after.json().total).toBe(1);
    expect((after.json().entries as { id: string }[]).map((e) => e.id)).toEqual([kept.id]);
  });

  it("S6 frees the slug for a new entry (#858)", async () => {
    // Skipped until #858, which recorded a 409 naming a row no admin surface
    // would show. Both name indexes are partial on `deleted_at` since, and
    // S6c in the create block holds the url key half of the same rule.
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    await deleteEntry(s.H, entry.id);

    const recreated = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Reuse",
      slug: entry.slug,
      data: { score: 1 },
    });
    expect(recreated.statusCode).toBe(201);
  });

  it("S7/S8/S9 refuses the missing, the unauthenticated and the unprivileged", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    expectError(await deleteEntry(s.H, MISSING), 404, "NOT_FOUND");
    expectError(await deleteEntry(s.H, "not-an-id-at-all"), 404, "NOT_FOUND");

    const entry = await makeEntry(s);
    expectError(await deleteEntry({}, entry.id), 401);
    expectError(await deleteEntry(GARBAGE, entry.id), 401);
    expectError(await deleteEntry(await otherCapabilityAdmin(), entry.id), 403, "FORBIDDEN");

    await expectPersisted("entry", { id: entry.id }, { deletedAt: null });
  });
});

// ---------------------------------------------------------------------------

function restore(headers: Record<string, string | undefined>, id: string) {
  return app.inject({ method: "POST", url: `/admin/entries/${id}/restore`, headers });
}

describe("POST /admin/entries/{id}/restore — the delete undone, as a draft (#1103)", () => {
  it("R1 brings a published page back as a DRAFT under its own names", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    expect((await publish(s.H, entry.id)).statusCode).toBe(200);
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect((await deleteEntry(s.H, entry.id)).statusCode).toBe(204);

    const res = await restore(s.H, entry.id);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json()).toMatchObject({
      renamed: {},
      reparented: null,
      translationDetached: false,
      entry: { id: entry.id, status: "DRAFT", publishedAt: null, deletedAt: null },
    });
    await expectPersisted(
      "entry",
      { id: entry.id },
      {
        deletedAt: null,
        status: "DRAFT",
        publishedAt: null,
        slug: before.slug,
        urlEncode: before.urlEncode,
      },
    );
    expect((await readEntry(s.H, entry.id)).statusCode).toBe(200);
    // A draft: the public URL comes back when a person publishes it, not before.
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);
    expect((await publish(s.H, entry.id)).statusCode).toBe(200);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(200);
  });

  it("R2 🔴 takes the next free name for EACH spelling taken meanwhile, and says so", async () => {
    // The obligation #858 created. Its partial indexes let somebody take a
    // deleted page's names; clearing `deleted_at` then would be a P2002. The
    // slug is taken twice over (the name and its `-2`), the url key once, so the
    // two columns must be answered independently to come out right.
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const slug = `about-${unique()}`;
    const first = await makeEntry(s, { slug });
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: first.id } });
    expect((await deleteEntry(s.H, first.id)).statusCode).toBe(204);

    const taker = await makeEntry(s, { slug, title: "Taker" });
    await prisma.entry.update({ where: { id: taker.id }, data: { urlEncode: before.urlEncode } });
    const second = await makeEntry(s, { slug: `${slug}-2`, title: "Second" });

    const res = await restore(s.H, first.id);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().renamed).toEqual({
      slug: { from: slug, to: `${slug}-3` },
      urlEncode: { from: before.urlEncode, to: `${before.urlEncode}-2` },
    });
    await expectPersisted(
      "entry",
      { id: first.id },
      { slug: `${slug}-3`, urlEncode: `${before.urlEncode}-2`, deletedAt: null },
    );
    // Nobody else's name moved.
    await expectPersisted("entry", { id: taker.id }, { slug, urlEncode: before.urlEncode });
    await expectPersisted("entry", { id: second.id }, { slug: `${slug}-2` });
    // No redirect was minted from the old name: it belongs to the taker now.
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("R3 clears a schedule set before the delete, so it cannot publish itself later", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    const at = new Date(Date.now() + HOUR).toISOString();
    expect((await schedule(s.H, entry.id, { publishAt: at })).statusCode).toBe(200);
    expect((await deleteEntry(s.H, entry.id)).statusCode).toBe(204);

    expect((await restore(s.H, entry.id)).statusCode).toBe(200);

    await expectPersisted(
      "entry",
      { id: entry.id },
      { scheduledPublishAt: null, scheduledUnpublishAt: null, status: "DRAFT" },
    );
  });

  it("R4 rebuilds the references the delete removed, so their target is protected again", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const target = await makeEntry(s);
    const refField = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: s.H,
      payload: {
        key: "related",
        label: "Related",
        type: "REFERENCE",
        config: { refContentTypeKey: s.typeKey },
      },
    });
    expect(refField.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${s.typeId}/fields`,
      headers: s.H,
      payload: { fieldId: refField.json().field.id },
    });
    const referrer = await makeEntry(s, { data: { score: 1, related: target.id } });
    expect(await prisma.entryReference.count({ where: { fromEntryId: referrer.id } })).toBe(1);

    expect((await deleteEntry(s.H, referrer.id)).statusCode).toBe(204);
    expect(await prisma.entryReference.count({ where: { fromEntryId: referrer.id } })).toBe(0);

    expect((await restore(s.H, referrer.id)).statusCode).toBe(200);

    expect(await prisma.entryReference.count({ where: { fromEntryId: referrer.id } })).toBe(1);
    // The edge is not bookkeeping: it is what refuses to delete a page that is
    // still linked to, and that refusal is back.
    expectError(await deleteEntry(s.H, target.id), 409, "CONFLICT");
  });

  it("R5 is recorded: a RESTORE version, a change record, and an audit row naming the renames", async () => {
    const { cookie, id: adminId } = await asAdmin(app);
    const s = await scaffold(cookie);
    const slug = `hist-${unique()}`;
    const entry = await makeEntry(s, { slug });
    expect((await deleteEntry(s.H, entry.id)).statusCode).toBe(204);
    await makeEntry(s, { slug, title: "Taker" });

    expect((await restore(s.H, entry.id)).statusCode).toBe(200);

    const latest = await prisma.entryVersion.findFirstOrThrow({
      where: { entryId: entry.id },
      orderBy: { versionNumber: "desc" },
    });
    expect(latest).toMatchObject({ event: "RESTORE", slug: `${slug}-2` });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "entry.restore" } });
    expect(audit).toMatchObject({ actorId: adminId, targetType: "entry", targetId: entry.id });
    expect(audit.metadata).toMatchObject({
      renamed: { slug: { from: slug, to: `${slug}-2` } },
      translationDetached: false,
    });
  });

  it("R6 answers 409 for a live entry, and for a second restore of the same one", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    expectError(await restore(s.H, entry.id), 409, "CONFLICT");

    expect((await deleteEntry(s.H, entry.id)).statusCode).toBe(204);
    expect((await restore(s.H, entry.id)).statusCode).toBe(200);
    expectError(await restore(s.H, entry.id), 409, "CONFLICT");
  });

  it("R6b 🔴 two restores at once: one brings it back, the other is told it already came back", async () => {
    // The re-read inside the transaction answers a restore that already
    // happened. It cannot answer one happening NOW: under READ COMMITTED both
    // transactions read the row deleted, and an unconditional write let both
    // through — two RESTORE versions and two audit rows for one act.
    //
    // Two concurrent requests alone do not produce that interleaving: without
    // a barrier the first restore commits before the second reads, and an
    // unconditional write passed this test five runs out of five. So the row
    // is held FOR UPDATE by the test while both restores run. Their reads are
    // not blocked, their writes are, and the lock is released only once two
    // sessions are observed waiting on it — both have read "deleted" by then.
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    expect((await deleteEntry(s.H, entry.id)).statusCode).toBe(204);

    let held: () => void = () => {};
    let release: () => void = () => {};
    const holding = new Promise<void>((resolve) => (held = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const locker = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM entries WHERE id = ${entry.id} FOR UPDATE`;
        held();
        await released;
      },
      { timeout: 30_000 },
    );
    await holding;

    const both = Promise.all([restore(s.H, entry.id), restore(s.H, entry.id)]);
    let blocked = 0;
    for (let attempt = 0; attempt < 400 && blocked < 2; attempt += 1) {
      const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND cardinality(pg_blocking_pids(pid)) > 0
      `;
      blocked = row?.blocked ?? 0;
      if (blocked < 2) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    release();
    await locker;
    const answers = await both;

    expect(blocked, "both restores reached the write while the row was held").toBe(2);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(
      await prisma.entryVersion.count({ where: { entryId: entry.id, event: "RESTORE" } }),
    ).toBe(1);
  });

  it("R7 🔒 answers 404 for a missing id and for another organisation's deleted entry", async () => {
    const { cookie } = await asAdmin(app, ["content:manage"]);
    const s = await scaffold(cookie);
    expectError(await restore(s.H, MISSING), 404, "NOT_FOUND");

    const other = await prisma.organization.create({
      data: { key: `other-${unique()}`, name: "Other" },
    });
    const theirs = await prisma.entry.create({
      data: {
        organizationId: other.id,
        contentTypeId: s.typeId,
        title: "Theirs",
        slug: `theirs-${unique()}`,
        urlEncode: `theirs-${unique()}`,
        status: "DRAFT",
        data: {},
        deletedAt: new Date(),
      },
    });

    // The same answer a missing id gets: a restore must not be a way to learn
    // that another tenant deleted something.
    expectError(await restore(s.H, theirs.id), 404, "NOT_FOUND");
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: theirs.id } });
    expect(row.deletedAt).not.toBeNull();
  });

  it("R8 refuses the unauthenticated, and an author who may edit but not delete", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    expect((await deleteEntry(s.H, entry.id)).statusCode).toBe(204);
    const author = await asAdminWithCapability(app, ["content:author"]);

    expectError(await restore({}, entry.id), 401);
    expectError(await restore(GARBAGE, entry.id), 401);
    expectError(await restore({ cookie: author.cookie }, entry.id), 403, "FORBIDDEN");

    const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(row.deletedAt).not.toBeNull();
  });
});

describe("GET /admin/entries?deleted= — the trash (#1103)", () => {
  it("T1 lists the deleted with `only`, both with `include`, and neither by default", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const kept = await makeEntry(s, { title: "Kept" });
    const gone = await makeEntry(s, { title: "Gone" });
    expect((await deleteEntry(s.H, gone.id)).statusCode).toBe(204);

    const ids = async (query: string) => {
      const res = await listEntries(s.H, query);
      expect(res.statusCode, query).toBe(200);
      const body = res.json() as {
        entries: { id: string; deletedAt: string | null }[];
        total: number;
      };
      expect(body.total, `${query}: the total counts the listed set`).toBe(body.entries.length);
      return body.entries;
    };

    expect((await ids("")).map((e) => e.id)).toEqual([kept.id]);
    const trash = await ids("?deleted=only");
    expect(trash.map((e) => e.id)).toEqual([gone.id]);
    expect(trash[0]!.deletedAt).not.toBeNull();
    expect((await ids("?deleted=include")).map((e) => e.id).sort()).toEqual(
      [kept.id, gone.id].sort(),
    );
    // The search branch is raw SQL and applied the soft-delete rule on its own
    // line; it takes the same three answers (#675's lesson, one column over).
    expect((await ids("?q=gone&deleted=only")).map((e) => e.id)).toEqual([gone.id]);
    expect((await ids("?q=gone")).map((e) => e.id)).toEqual([]);
  });

  it("T2 🔒 refuses the trash to an operator who may not delete, and a value it does not know", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const gone = await makeEntry(s);
    expect((await deleteEntry(s.H, gone.id)).statusCode).toBe(204);
    const author = await asAdminWithCapability(app, ["content:author"]);

    expectError(await listEntries({ cookie: author.cookie }, "?deleted=only"), 403, "FORBIDDEN");
    // …while the ordinary list is theirs as before.
    expect((await listEntries({ cookie: author.cookie })).statusCode).toBe(200);
    expectValidationError(await listEntries(s.H, "?deleted=everything"), "deleted");
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/entries/{id} — values re-validated, and a URL that can move", () => {
  it("S1/S2 applies two different payloads and reads them back", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    expect((await patchEntry(s.H, entry.id, { title: "Renamed" })).statusCode).toBe(200);
    await expectPersisted(
      "entry",
      { id: entry.id },
      {
        title: "Renamed",
        slug: entry.slug,
        data: { score: 5 },
      },
    );

    expect((await patchEntry(s.H, entry.id, { data: { score: 3 } })).statusCode).toBe(200);
    expect((await readEntry(s.H, entry.id)).json().entry.data).toEqual({ score: 3 });
  });

  it("S3 re-validates field values on update, not only on create", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    // An update path that skipped validation would be invisible to a
    // create-only test, and it is a common place for exactly that to happen.
    const res = await patchEntry(s.H, entry.id, { data: { score: 99 } });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("score");
    await expectPersisted("entry", { id: entry.id }, { data: { score: 5 } });
  });

  it("S4 refuses a malformed body by name", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    expectValidationError(await patchEntry(s.H, entry.id, { nonsense: 1 }), "nonsense");
    expectValidationError(await patchEntry(s.H, entry.id, { title: "" }), "title");
  });

  it("S5 moves a published entry's URL and leaves a redirect behind", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    await publish(s.H, entry.id);
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });

    const moved = `moved-${unique()}`;
    expect((await patchEntry(s.H, entry.id, { slug: moved })).statusCode).toBe(200);

    expect((await publicRead(s.typeKey, moved)).statusCode).toBe(200);
    expect((await publicRead(s.typeKey, entry.slug)).statusCode).toBe(404);
    // A bookmarked URL keeps working through M47's redirect layer.
    expect(await prisma.redirect.count()).toBeGreaterThan(0);
    // …and `urlEncode` does NOT move: it is frozen at create so links persist.
    const after = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(after.urlEncode).toBe(before.urlEncode);
  });

  it("S6 refuses a slug another entry of the type already holds", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const first = await makeEntry(s);
    const second = await makeEntry(s);

    expectError(await patchEntry(s.H, second.id, { slug: first.slug }), 409, "CONFLICT");
    await expectPersisted("entry", { id: second.id }, { slug: second.slug });
    await expectPersisted("entry", { id: first.id }, { slug: first.slug });
  });

  it("S7/S8/S9 refuses the missing, deleted, unauthenticated and unprivileged", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    expectError(await patchEntry(s.H, MISSING, { title: "X" }), 404, "NOT_FOUND");

    const entry = await makeEntry(s);
    const before = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });

    expectError(await patchEntry({}, entry.id, { title: "Hijacked" }), 401);
    expectError(await patchEntry(GARBAGE, entry.id, { title: "Hijacked" }), 401);
    expectError(
      await patchEntry(await otherCapabilityAdmin(), entry.id, { title: "Hijacked" }),
      403,
    );

    expect(await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).toEqual(before);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/entries/ — two hidden categories, one on purpose", () => {
  it("S1/S2 lists everything, then filters by type and by status", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const other = await scaffold(cookie);
    const published = await makeEntry(s);
    await makeEntry(s);
    await makeEntry(other);
    await publish(s.H, published.id);

    expect((await listEntries(s.H)).json().total).toBe(3);
    expect((await listEntries(s.H, `?contentTypeId=${s.typeId}`)).json().total).toBe(2);
    expect((await listEntries(s.H, "?status=PUBLISHED")).json().total).toBe(1);
  });

  it("🔴 #93 — narrows by the language an entry is written in, with a search and without one", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const english = await makeEntry(s, { title: "Harbour", locale: "en" });
    // Written in a language the instance does not offer (F-383 refuses it on write): re-labelled.
    const italian = await makeEntry(s, { title: "Harbour", locale: "fa" });
    await prisma.entry.update({ where: { id: italian.id }, data: { locale: "it" } });
    const ids = async (query: string) => {
      const body = (await listEntries(s.H, query)).json();
      expect(body.total).toBe(body.entries.length);
      return body.entries.map((entry: { id: string }) => entry.id);
    };
    expect(await ids("?locale=it")).toEqual([italian.id]);
    expect(await ids("?locale=en")).toEqual([english.id]);
    expect(await ids("?locale=it&q=harbour")).toEqual([italian.id]);
    expect(await ids("?locale=de")).toEqual([]);
  });

  it("S3 answers an empty catalogue with an empty set", async () => {
    const { cookie } = await asAdmin(app);
    const res = await listEntries({ cookie });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ entries: [], total: 0 });
  });

  it("S4/S8 pages without repeating or losing a row", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    for (let i = 0; i < 3; i += 1) await makeEntry(s);

    const first = await listEntries(s.H, "?pageSize=2&page=1");
    const second = await listEntries(s.H, "?pageSize=2&page=2");
    expect(first.json().total).toBe(3);
    const seen = [...first.json().entries, ...second.json().entries] as { id: string }[];
    expect(new Set(seen.map((e) => e.id)).size).toBe(3);

    const past = await listEntries(s.H, "?pageSize=2&page=50");
    expect(past.statusCode).toBe(200);
    expect(past.json().entries).toEqual([]);
    expect(past.json().total).toBe(3);
  });

  it("S5 refuses bad bounds, unknown parameters and an unknown status by name", async () => {
    const { cookie } = await asAdmin(app);
    expectValidationError(await listEntries({ cookie }, "?page=0"), "page");
    expectValidationError(await listEntries({ cookie }, "?pageSize=99999"), "pageSize");
    // A mis-typed filter that were ignored would return MORE rows than asked
    // for and look like it worked.
    expectValidationError(await listEntries({ cookie }, "?bogus=1"), "bogus");
    expectValidationError(await listEntries({ cookie }, "?status=WAT"), "status");
  });

  it("S7 lists templates alongside real entries by default", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    await makeEntry(s);
    const template = await makeEntry(s, { title: "Starter" });
    // Marked through PATCH deliberately, now that the CREATE honours the column
    // too (#860): this keeps the update path exercised while S7b covers the
    // create, and it keeps this scenario about the LIST's default either way.
    expect((await patchEntry(s.H, template.id, { isTemplate: true })).statusCode).toBe(200);

    // Deliberate: hiding templates unless asked for makes them invisible to an
    // operator who does not know the feature exists, and the first thing that
    // happens then is somebody rebuilding one that is already there.
    expect((await listEntries(s.H)).json().total).toBe(2);
    expect((await listEntries(s.H, "?isTemplate=false")).json().total).toBe(1);
    expect((await listEntries(s.H, "?isTemplate=true")).json().total).toBe(1);
  });

  it("S7b lists a template made at CREATE time the same way (#860)", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    await makeEntry(s);
    const created = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Starter",
      slug: `t-${unique()}`,
      data: { score: 5 },
      isTemplate: true,
    });

    // The list's own question: the same answer as S7, with the template made
    // at CREATE time rather than by a PATCH afterwards. `POST_admin_entries`'s
    // S10 next door is where the create's own round trip is read.
    expect(created.statusCode).toBe(201);
    expect((await listEntries(s.H, "?isTemplate=true")).json().total).toBe(1);
    expect((await listEntries(s.H, "?isTemplate=false")).json().total).toBe(1);
  });

  it("S9/S10 refuses the unauthenticated and unprivileged", async () => {
    expectError(await listEntries({}), 401);
    expectError(await listEntries(GARBAGE), 401);
    expectError(await listEntries(await otherCapabilityAdmin()), 403);
    expectError(await listEntries({ cookie: (await asUser(app)).cookie }), 403);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/entries/{id} — a 404 that means three things", () => {
  it("S1/S2 returns the record for a draft and for a published entry", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const draft = await makeEntry(s);

    const one = await readEntry(s.H, draft.id);
    expect(one.statusCode).toBe(200);
    expect(one.json().entry).toMatchObject({
      id: draft.id,
      slug: draft.slug,
      status: "DRAFT",
      locale: "en",
      data: { score: 5 },
    });

    const live = await makeEntry(s, { data: { score: 8 } });
    await publish(s.H, live.id);
    expect((await readEntry(s.H, live.id)).json().entry.data).toEqual({ score: 8 });
  });

  it("S3/S4 answers 404 for a deleted entry, a missing id and a malformed id", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);
    await deleteEntry(s.H, entry.id);

    // The opposite of GET /admin/content-fields/{id}, which keeps returning a
    // deactivated field because the editor still has to render its values.
    expectError(await readEntry(s.H, entry.id), 404, "NOT_FOUND");
    expectError(await readEntry(s.H, MISSING), 404, "NOT_FOUND");
    expectError(await readEntry(s.H, "not-an-id-at-all"), 404, "NOT_FOUND");
  });

  it("S5/S6/S7 leaks nothing and refuses the unauthenticated and unprivileged", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    expectNoPii((await readEntry(s.H, entry.id)).json());
    expectError(await readEntry({}, entry.id), 401);
    expectError(await readEntry(GARBAGE, entry.id), 401);
    expectError(await readEntry(await otherCapabilityAdmin(), entry.id), 403);
    expectError(await readEntry({ cookie: (await asUser(app)).cookie }, entry.id), 403);
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/entries/{id}/effective — three objects, not one", () => {
  it("S1 returns own === effective when nothing is inherited", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    const res = await effective(s.H, entry.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      own: { score: 5 },
      inherited: {},
      effective: { score: 5 },
    });
  });

  it("S2/S3 separates an inherited value from an own one", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);

    // `inheritsFrom.fieldKey` must name a REFERENCE field OF this type —
    // enforced by assertRelationConfigRefs on the content-type PATCH.
    const parentField = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: s.H,
      payload: {
        key: "parent_ref",
        label: "Parent",
        type: "REFERENCE",
        config: { refContentTypeKey: s.typeKey },
      },
    });
    expect(parentField.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${s.typeId}/fields`,
      headers: s.H,
      payload: { fieldId: parentField.json().field.id },
    });
    const configured = await app.inject({
      method: "PATCH",
      url: `/admin/content-types/${s.typeId}`,
      headers: s.H,
      payload: { config: { inheritsFrom: { fieldKey: "parent_ref" } } },
    });
    expect(
      configured.statusCode,
      `inheritance config failed: ${configured.body.slice(0, 200)}`,
    ).toBe(200);

    const parent = await makeEntry(s, { title: "Parent", data: { score: 7 } });
    const child = await createEntry(s.H, {
      contentTypeId: s.typeId,
      title: "Child",
      slug: `child-${unique()}`,
      data: { parent_ref: parent.id },
    });
    expect(child.statusCode).toBe(201);

    const res = await effective(s.H, child.json().entry.id);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      own: Record<string, unknown>;
      inherited: Record<string, unknown>;
      effective: Record<string, unknown>;
    };
    // The assertion that can tell a real merge from an implementation that
    // returns `own` three times: the value is in two of the three objects.
    expect(body.inherited.score).toBe(7);
    expect(body.effective.score).toBe(7);
    // `own` carries the key with a null value rather than omitting it — the
    // editor needs to know the field exists and is unset, which is a different
    // statement from "this field does not apply here".
    expect(body.own.score ?? undefined).toBeUndefined();
  });

  it("S4/S5/S6/S7 refuses the missing, deleted, unauthenticated and unprivileged", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    expectError(await effective(s.H, MISSING), 404, "NOT_FOUND");

    const entry = await makeEntry(s);
    expectNoPii((await effective(s.H, entry.id)).json());
    await deleteEntry(s.H, entry.id);
    expectError(await effective(s.H, entry.id), 404, "NOT_FOUND");

    const live = await makeEntry(s);
    expectError(await effective({}, live.id), 401);
    expectError(await effective(GARBAGE, live.id), 401);
    expectError(await effective(await otherCapabilityAdmin(), live.id), 403);
  });

  it("🔴 F-047 — a field the caller may not read is withheld from own, inherited and effective", async () => {
    const root = await asAdmin(app);
    const editor = await asAdminWithCapability(app, ["content:manage"]);
    const w = await inheritingWorld();
    const parent = await rawEntry(w.typeId, {
      title: "Parent",
      data: { note: "from the parent", margin: 4200 },
    });
    const child = await rawEntry(w.typeId, {
      title: "Child",
      data: { parent_ref: parent.id, cost: 17 },
    });

    const res = await effective({ cookie: editor.cookie }, child.id);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const body = res.json() as Record<"own" | "inherited" | "effective", Record<string, unknown>>;
    // Absent in all three views, whichever entry of the chain the value came
    // from: `margin` is the parent's (inherited), `cost` is the child's own.
    for (const view of [body.own, body.inherited, body.effective]) {
      expect("margin" in view).toBe(false);
      expect("cost" in view).toBe(false);
    }
    // The rule is not "nothing is shown": the open inherited field still is.
    expect(body.inherited.note).toBe("from the parent");
    expect(body.effective.note).toBe("from the parent");

    // Whoever holds the permission still reads every value.
    const full = (await effective({ cookie: root.cookie }, child.id)).json() as typeof body;
    expect(full.inherited.margin).toBe(4200);
    expect(full.own.cost).toBe(17);
    expect(full.effective.margin).toBe(4200);
    expect(full.effective.cost).toBe(17);
  });

  it("🔴 F-047 — a parent restricted to roles the caller lacks is not walked", async () => {
    const editor = await asAdminWithCapability(app, ["content:manage"]);
    const w = await inheritingWorld();
    const pinned = await prisma.role.create({
      data: { key: `sec${unique()}`, name: "Secret", level: 90 },
    });
    // The role the parent is pinned to, held by an operator who can reach content.
    await prisma.roleCapability.create({
      data: { roleId: pinned.id, capability: "content:manage" },
    });
    const insider = await prisma.user.create({
      data: { email: `in-${unique()}@x.test`, role: "ADMIN" },
    });
    await prisma.roleAssignment.create({ data: { userId: insider.id, roleId: pinned.id } });
    await invalidateUser(insider.id);
    const parent = await rawEntry(w.typeId, {
      title: "Parent",
      data: { note: "restricted parent text" },
      visibleToRoleIds: [pinned.id],
    });
    const child = await rawEntry(w.typeId, { title: "Child", data: { parent_ref: parent.id } });

    // The parent itself is a 404 to this caller, and so is what it carries.
    expectError(await readEntry({ cookie: editor.cookie }, parent.id), 404);
    const res = await effective({ cookie: editor.cookie }, child.id);
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<"own" | "inherited" | "effective", Record<string, unknown>>;
    expect(body.inherited).toEqual({});
    expect(body.effective.note ?? undefined).toBeUndefined();
    expect(res.body).not.toContain("restricted parent text");

    // Someone who may open the parent still sees what it passes down.
    const full = (
      await effective({ cookie: `access_token=${app.jwt.sign({ userId: insider.id })}` }, child.id)
    ).json() as typeof body;
    expect(full.inherited.note).toBe("restricted parent text");
  });

  it("🔴 F-047 — a parent in another organisation is not walked", async () => {
    const orgA = await prisma.organization.create({ data: { key: `a${unique()}`, name: "A" } });
    const orgB = await prisma.organization.create({ data: { key: `b${unique()}`, name: "B" } });
    const inA = await asOperatorIn(app, orgA, ["content:manage"]);
    const w = await inheritingWorld();
    const parent = await rawEntry(w.typeId, {
      title: "Parent",
      organizationId: orgB.id,
      data: { note: "belongs to B" },
    });
    const child = await rawEntry(w.typeId, {
      title: "Child",
      organizationId: orgA.id,
      data: { parent_ref: parent.id },
    });

    const res = await effective(inA.headers, child.id);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect((res.json() as { inherited: unknown }).inherited).toEqual({});
    expect(res.body).not.toContain("belongs to B");
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/entries/{id}/translation-coverage — the locales with nothing in them", () => {
  it("S1/S3 reports a locale that has no sister at all, and the counters add up", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    const res = await coverage(s.H, entry.id);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      sourceLocale: string;
      covered: number;
      stale: number;
      missing: number;
      locales: { locale: string; state: string; entryId: string | null }[];
    };

    expect(body.sourceLocale).toBe("en");
    // The endpoint's real job: a locale with NO sister is reported, not
    // omitted. Omitting it would produce the same empty array as "fully
    // covered", which is the failure that makes a coverage report worse than none.
    const farsi = body.locales.find((l) => l.locale === "fa");
    expect(farsi).toBeDefined();
    expect(farsi?.state).toBe("missing");
    expect(farsi?.entryId).toBeNull();

    // Two representations of one answer, computed together.
    expect(body.covered + body.stale + body.missing).toBe(body.locales.length);
  });

  it("S4 describes the content, not the reader — the report ignores ?locale", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    const entry = await makeEntry(s);

    const english = await coverage(s.H, entry.id);
    const farsi = await coverage(s.H, entry.id, "?locale=fa");
    expect(farsi.statusCode).toBe(200);
    expect(farsi.json().sourceLocale).toBe(english.json().sourceLocale);
    expect(farsi.json().missing).toBe(english.json().missing);
  });

  it("S5/S6/S7/S8 refuses the missing, deleted, unauthenticated and unprivileged", async () => {
    const { cookie } = await asAdmin(app);
    const s = await scaffold(cookie);
    expectError(await coverage(s.H, MISSING), 404, "NOT_FOUND");

    const entry = await makeEntry(s);
    expectNoPii((await coverage(s.H, entry.id)).json());
    await deleteEntry(s.H, entry.id);
    expectError(await coverage(s.H, entry.id), 404, "NOT_FOUND");

    const live = await makeEntry(s);
    expectError(await coverage({}, live.id), 401);
    expectError(await coverage(GARBAGE, live.id), 401);
    expectError(await coverage(await otherCapabilityAdmin(), live.id), 403);
  });
});

describe("POST /admin/entries/ — a price the index can read, and one it need not (#1130)", () => {
  // The editor's half of #1130. The index half, and its proof on the old
  // indexes, is `test/integration/price-key-indexes.test.ts`.

  it("S1 422 — through the editor, a text `price_cents` on any type is the price rule's refusal, not the index's", async () => {
    // M29's rule, unchanged: any entry carrying the key is priced, so "on
    // request" is refused naming the field. What #1130 changes is underneath —
    // no index refuses the write any more (`price-key-indexes.test.ts`).
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const type = await app.inject({
      method: "POST",
      url: "/admin/content-types",
      headers: H,
      payload: { key: `service-${unique()}`, name: "Service", kind: "COLLECTION" },
    });
    const field = await app.inject({
      method: "POST",
      url: "/admin/content-fields",
      headers: H,
      payload: { key: "price_cents", label: "Price", type: "TEXT" },
    });
    await app.inject({
      method: "POST",
      url: `/admin/content-types/${type.json().contentType.id}/fields`,
      headers: H,
      payload: { fieldId: field.json().field.id },
    });

    const res = await createEntry(H, {
      contentTypeId: type.json().contentType.id,
      title: "Bespoke fitting",
      slug: `fitting-${unique()}`,
      data: { price_cents: "on request" },
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(envelope.details?.fields).toEqual({ price_cents: expect.any(String) });
  });

  it("S2 422 — a product price that is not whole cents names its field, rather than a 500", async () => {
    const { catalogFixture } = await import("../../fixtures/catalog.js");
    await catalogFixture();
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const product = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const priced = (data: Record<string, unknown>) =>
      createEntry(H, { contentTypeId: product.id, title: "Bag", slug: `bag-${unique()}`, data });

    for (const bad of [{ price_cents: 1250.5 }, { price_cents: 1250, compare_at_cents: 99.9 }]) {
      const res = await priced(bad);
      const envelope = expectError(res, 422, "VALIDATION_FAILED");
      expect(Object.keys(envelope.details?.fields ?? {})).toEqual(
        Object.keys(bad).filter((k) => !Number.isInteger(bad[k as keyof typeof bad])),
      );
    }
    // More than the index's nine digits is refused on the field too, rather
    // than saved as a price every sort and filter would then treat as none.
    expectError(await priced({ price_cents: 1_000_000_000 }), 422, "VALIDATION_FAILED");
    expect(await prisma.entry.count({ where: { contentTypeId: product.id } })).toBe(0);

    expect((await priced({ price_cents: 125_000, compare_at_cents: 150_000 })).statusCode).toBe(
      201,
    );
  });

  it("S3 — an install writes the price definitions with the option", async () => {
    // An instance that predated the option got it from a migration, which the
    // squash removed (M73 T73.6, D73.6). An install writes it from the
    // catalogue's reference data, which is what runs here.
    const { syncReference } = await import("../../helpers/reference.js");
    const { productFields } = await import("../../../src/services/catalog/reference-data.js");
    await syncReference(productFields);

    const config = async (key: string) =>
      (await prisma.contentFieldDefinition.findUniqueOrThrow({ where: { key } })).config;
    expect(await config("price_cents")).toEqual({ integer: true, max: 999_999_999 });
    expect(await config("compare_at_cents")).toEqual({ integer: true, max: 999_999_999 });
  });
});
