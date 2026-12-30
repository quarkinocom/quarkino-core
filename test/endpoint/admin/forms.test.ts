import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { collectStream } from "../../helpers/storage.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";
import type { Capability } from "../../../src/services/authz/capabilities.js";

/**
 * Forms, field composition and the submissions file (M30 T30.54, #623).
 *
 * The CRUD half of this surface already has coverage in
 * `test/integration/form-admin.test.ts` — ordered field assignments, the
 * `notifyEmails` normalisation, an unknown or duplicated `fieldId`, a duplicate
 * slug, and the whole-set replacement on update. The export's own file format
 * has more: `test/integration/submissions-export-migration.test.ts` pins it
 * byte for byte against a fixture captured before the migration, including the
 * formula neutralisation, the `"; "` join, the column order and an unanswered
 * field's empty cell. Neither is repeated here. Two tests of one rule disagree
 * the day the rule changes.
 *
 * What is written here is what those do not reach: the scenario classes the
 * bundle contract requires, and the four acceptance criteria — which is where
 * every one of this bundle's defects turned out to live.
 *
 * Four defects came out of it. Two are being fixed now and two are not, and
 * the scenarios are written differently for each pair.
 *
 * **#846 and #847 are ruled and in flight.** The owner has decided: a form with
 * submissions answers **409**, like `removeField` one function above it, and a
 * form belonging to another organisation answers **404** on read, edit and
 * delete. So the scenarios below are written to that contract and are
 * `skip`ped, not to the behaviour shipping today — a test asserting what is
 * about to stop being true is worse than no test, because it goes red at the
 * rebase and reads as breakage.
 *
 * 🔴 **Unskip S7 of DELETE, S9 of GET-by-id and S12 of PATCH on the rebase that
 * brings the tenancy fix.** They are the whole of this file's coverage of both
 * defects from the outside; the regressions from the inside are the
 * coordinator's, in `test/integration/form-admin-tenancy.test.ts`, so nothing
 * here duplicates them.
 *
 * **#848 is fixed in wave 2** — the route declares what the exporter enforces,
 * and the tier without `personal_data:export` gets the impersonal file instead
 * of a 400 about a reason it never supplied.
 *
 * **#849 is not being fixed**, so its live behaviour is asserted as it is, with
 * the issue named: the export resolves its columns from the form's CURRENT
 * fields, so removing a field erases every historical answer from the file.
 *
 * 🔴 **On actors.** `asAdmin(app, caps)` resolves to the least-privileged
 * SYSTEM role granting `caps`, and that role may hold more. Measuring a
 * capability BOUNDARY with it produced two "tiers" that were the same actor and
 * an identical pair of files, which read exactly like "the gate does nothing".
 * Every tier below is built with `asAdminWithCapability`, which mints a role
 * holding exactly what is listed.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

// The export runs inline and writes its file through the media storage, so the
// bucket has to exist in-process or the request hangs until the test times out.
const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? `media/${objects.size}.bin`, body);
    return key ?? "media/0.bin";
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => {
    objects.delete(key);
  },
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asGuest } =
  await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");

const BASE = "/admin/forms/";
const MISSING = "cl00000000000000000000000";
/** Long enough that the inline export always settles inside the request. */
const EXPORT_TIMEOUT = 60_000;

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------

const editor = () => asAdmin(app, ["forms:manage"]);
const outsider = () => asAdminWithout(app, "forms:manage");

/** Exactly these capabilities, through a role minted for them — see the header. */
const exactly = (...capabilities: Capability[]) => asAdminWithCapability(app, capabilities);

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  cookie: string | undefined,
  payload?: Record<string, unknown>,
  extra: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...extra },
    ...(payload ? { payload } : {}),
  });

/**
 * The `forms` feature flag, off.
 *
 * 🔴 Same caveat as `form-fields.test.ts`, and it applies to six scenarios here
 * rather than five. `resetDatabase()` busts the flag cache on every test, so a
 * scenario that turns the feature off and immediately reads is reading a COLD
 * cache: it proves the flag is consulted, not that turning it off defeats a
 * cache that is already warm.
 *
 * **`GET /admin/forms/` S11 is the only one that proves the second thing.** It
 * asserts a 200 while the feature is ON first, and that read is what warms the
 * cache. The other five — POST S8, GET-by-id S7, PATCH S9, DELETE S5 and the
 * export's S13 — would stay green with the bust below removed.
 */
async function setFeature(key: string, enabled: boolean): Promise<void> {
  await prisma.featureFlag.upsert({
    where: { key },
    update: { enabled },
    create: { key, enabled },
  });
  await bustFeatureStatesCache();
}

let sequence = 0;
const uid = () => `${(sequence += 1)}-${Math.random().toString(36).slice(2, 8)}`;

const makeField = (overrides: Record<string, unknown> = {}) =>
  prisma.formFieldDefinition.create({
    data: { key: `k_${uid().replace(/-/g, "_")}`, label: "Field", type: "TEXT", ...overrides },
  });

const makeForm = (overrides: Record<string, unknown> = {}) =>
  prisma.form.create({
    data: { slug: `f-${uid()}`, title: "A form", ...overrides },
  });

/** A published form with an EMAIL field, which every public submission needs. */
async function publishedForm(slug: string, extraFields: { id: string }[] = []) {
  const email = await makeField({ key: "email", label: "Email", type: "EMAIL" });
  return {
    email,
    form: await prisma.form.create({
      data: {
        slug,
        title: "Apply",
        status: "PUBLISHED",
        fields: {
          create: [
            { fieldId: email.id, sortOrder: 0, required: true },
            ...extraFields.map((f, i) => ({ fieldId: f.id, sortOrder: i + 1, required: false })),
          ],
        },
      },
    }),
  };
}

const submit = (slug: string, values: Record<string, unknown>) =>
  app.inject({ method: "POST", url: `/forms/${slug}/submissions`, payload: { values } });

/** Two tenants and an administrator who acts inside one of them. */
async function twoOrganisations(capabilities: Capability[] = ["forms:manage"]) {
  const a = await prisma.organization.create({ data: { key: `o-a-${uid()}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `o-b-${uid()}`, name: "B" } });
  const actor = await asAdminWithCapability(app, capabilities);
  const role = await prisma.role.create({
    data: {
      key: `r-${uid()}`,
      name: "R",
      level: 40,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  await prisma.membership.create({
    data: { userId: actor.id, organizationId: a.id, status: "ACTIVE", roleId: role.id },
  });
  return { a, b, actor, headers: { "x-organization": a.key } };
}

// ---------------------------------------------------------------------------

describe("GET /admin/forms/ — the form list", () => {
  it("S1 200 — an instance with no forms answers with the empty set and its page metadata", async () => {
    const admin = await editor();
    const res = await send("GET", BASE, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json()).toMatchObject({ forms: [], total: 0, page: 1 });
  });

  it("S2 200 — the page metadata describes the whole set, not the page", async () => {
    // `total` counting only the returned rows is the defect #531 fixed; it is
    // silent, and it looks exactly like a short last page.
    const admin = await editor();
    for (let i = 0; i < 5; i += 1) await makeForm();
    const res = await send("GET", `${BASE}?page=1&pageSize=2`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json()).toMatchObject({ total: 5, page: 1, pageSize: 2 });
    expect(res.json().forms).toHaveLength(2);
  });

  it("S3 200 — a page beyond the end is an empty page, not an error", async () => {
    const admin = await editor();
    await makeForm();
    const res = await send("GET", `${BASE}?page=99`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().forms).toEqual([]);
    expect(res.json().total).toBe(1);
  });

  it("S4 200 — both sort directions are honoured and disagree", async () => {
    const admin = await editor();
    const first = await makeForm({ title: "First" });
    // Distinct timestamps: `createdAt` is the sort key and two rows written in
    // the same millisecond would order by nothing in particular, so the two
    // directions could agree by accident.
    await prisma.form.update({
      where: { id: first.id },
      data: { createdAt: new Date(Date.now() - 60_000) },
    });
    const second = await makeForm({ title: "Second" });

    const ascending = await send("GET", `${BASE}?sort=createdAt`, admin.cookie);
    const descending = await send("GET", `${BASE}?sort=-createdAt`, admin.cookie);
    expect(ascending.json().forms.map((f: { id: string }) => f.id)).toEqual([first.id, second.id]);
    expect(descending.json().forms.map((f: { id: string }) => f.id)).toEqual([second.id, first.id]);
  });

  it("S5 400 — an unknown query parameter is refused rather than silently ignored", async () => {
    // `additionalProperties: false` is what stops `?limit=5` reading as "no
    // pagination at all" and returning the whole table with a 200.
    const admin = await editor();
    expectValidationError(await send("GET", `${BASE}?limit=5`, admin.cookie));
  });

  it("S6 400 — an oversized pageSize is refused, not clamped", async () => {
    const admin = await editor();
    expectValidationError(await send("GET", `${BASE}?pageSize=101`, admin.cookie), "pageSize");
  });

  it("S7 400 — an unsortable column is refused by name", async () => {
    const admin = await editor();
    expectValidationError(await send("GET", `${BASE}?sort=title`, admin.cookie), "sort");
  });

  it("S8 401 — anonymous, and 401 for a garbage token, with no field errors", async () => {
    const anonymous = await send("GET", BASE, asGuest().cookie);
    expectError(anonymous, 401, "UNAUTHORIZED");
    expect(anonymous.json().error.details).toBeUndefined();
    expectError(await send("GET", BASE, "access_token=not.a.jwt"), 401, "UNAUTHORIZED");
  });

  it("S9 403 — an authenticated admin without `forms:manage` is refused", async () => {
    const other = await outsider();
    expectError(await send("GET", BASE, other.cookie), 403, "FORBIDDEN");
  });

  it("S10 200 — the list carries no credential material", async () => {
    const admin = await editor();
    await makeForm();
    expectNoPii((await send("GET", BASE, admin.cookie)).json());
  });

  it("S11 404 — with the `forms` feature off the collection does not exist", async () => {
    const admin = await editor();
    await setFeature("forms", true);
    expect(
      (await send("GET", BASE, admin.cookie)).statusCode,
      "the feature is off before the scenario starts — the 404 would prove nothing",
    ).toBe(200);
    await setFeature("forms", false);
    expectError(await send("GET", BASE, admin.cookie), 404, "NOT_FOUND");
  });

  it("S12 200 — the list shows only the acting organisation's forms", async () => {
    // The half that is correct, and the reason #846 was invisible: this guard
    // exists and works, so the surface looks scoped.
    const { b, actor, headers } = await twoOrganisations();
    await prisma.form.create({
      data: { organizationId: b.id, slug: "b-private", title: "B's form" },
    });
    const res = await send("GET", BASE, actor.cookie, undefined, headers);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().forms).toEqual([]);
    expect(
      res.json().total,
      "a total that counts rows the caller cannot see is the same leak",
    ).toBe(0);
  });

  it("S13 200 — `slug` finds the one form that has it, exactly, and the total says one (#368)", async () => {
    const admin = await editor();
    await makeForm({ slug: "contact" });
    await makeForm({ slug: "contact-us", status: "PUBLISHED" });
    const asked = async (query: string) => {
      const res = await send("GET", `${BASE}?${query}`, admin.cookie);
      expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
      const { forms, total } = res.json() as { forms: { slug: string }[]; total: number };
      return { slugs: forms.map((form) => form.slug), total };
    };
    expect(await asked("slug=contact")).toEqual({ slugs: ["contact"], total: 1 });
    expect(await asked("slug=nobody-has-it")).toEqual({ slugs: [], total: 0 });
    // Beside the other filters, not instead of them.
    expect(await asked("slug=contact-us&status=DRAFT")).toEqual({ slugs: [], total: 0 });
    expectValidationError(await send("GET", `${BASE}?slug=`, admin.cookie), "slug");
  });

  it("S14 200 — another organisation's slug is the empty page a slug nobody has is", async () => {
    const { b, actor, headers } = await twoOrganisations();
    await prisma.form.create({
      data: { organizationId: b.id, slug: "b-private", title: "B's form" },
    });
    const ask = (slug: string) =>
      send("GET", `${BASE}?slug=${slug}`, actor.cookie, undefined, headers);
    expect((await ask("b-private")).json()).toEqual((await ask("nobody")).json());
  });
});

// ---------------------------------------------------------------------------

describe("POST /admin/forms/ — creating a form and composing its fields", () => {
  it("S1 201 — a bare form persists its settings", async () => {
    const admin = await editor();
    const res = await send("POST", BASE, admin.cookie, {
      slug: "contact-us",
      title: "Contact us",
      description: "Say hello",
      status: "DRAFT",
      honeypotKey: "company_url",
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    await expectPersisted(
      "form",
      { id: res.json().form.id },
      {
        slug: "contact-us",
        title: "Contact us",
        description: "Say hello",
        status: "DRAFT",
        honeypotKey: "company_url",
      },
    );
  });

  it("🔴 F-229 201 — an omitted `required` takes the question's requiredByDefault; a sent one wins", async () => {
    const admin = await editor();
    const mandatory = await makeField({ label: "Mandatory", requiredByDefault: true });
    const sent = await makeField({ label: "Sent", requiredByDefault: true });
    const plain = await makeField({ label: "Plain" });
    const res = await send("POST", BASE, admin.cookie, {
      slug: "defaults",
      title: "Defaults",
      fields: [
        { fieldId: mandatory.id },
        { fieldId: sent.id, required: false },
        { fieldId: plain.id },
      ],
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const formId = res.json().form.id as string;
    await expectPersisted("formField", { formId, fieldId: mandatory.id }, { required: true });
    await expectPersisted("formField", { formId, fieldId: sent.id }, { required: false });
    await expectPersisted("formField", { formId, fieldId: plain.id }, { required: false });
  });

  it("🔴 F-229 422 — a deactivated question cannot be added; one the form already has stays", async () => {
    const admin = await editor();
    const retired = await makeField({ label: "Retired", isActive: false });
    const live = await makeField({ label: "Live" });

    const refused = await send("POST", BASE, admin.cookie, {
      slug: "no-retired",
      title: "No retired",
      fields: [{ fieldId: retired.id }],
    });
    expect(expectError(refused, 422, "VALIDATION_FAILED").key).toBe("form.field_inactive");
    await expectRowCount("form", { slug: "no-retired" }, 0);

    // A form that already carries a question later retired still saves.
    const form = await makeForm({
      fields: { create: [{ fieldId: retired.id, sortOrder: 0, required: false }] },
    });
    const kept = await send("PATCH", `${BASE}${form.id}`, admin.cookie, {
      fields: [{ fieldId: retired.id }, { fieldId: live.id }],
    });
    expect(kept.statusCode, kept.body.slice(0, 200)).toBe(200);
    await expectRowCount("formField", { formId: form.id }, 2);
  });

  it("S2 201 — a form with an ordered field set persists one assignment per field", async () => {
    const admin = await editor();
    const one = await makeField({ label: "One" });
    const two = await makeField({ label: "Two" });
    const res = await send("POST", BASE, admin.cookie, {
      slug: "apply",
      title: "Apply",
      fields: [
        { fieldId: two.id, sortOrder: 1, required: true, labelOverride: "Second" },
        { fieldId: one.id, sortOrder: 0 },
      ],
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    const formId = res.json().form.id as string;
    await expectRowCount("formField", { formId }, 2);
    await expectPersisted(
      "formField",
      { formId, fieldId: two.id },
      {
        sortOrder: 1,
        required: true,
        labelOverride: "Second",
      },
    );
    await expectPersisted(
      "formField",
      { formId, fieldId: one.id },
      {
        sortOrder: 0,
        required: false,
      },
    );
  });

  it("S3 400 — a missing title names itself in details.fields", async () => {
    const admin = await editor();
    expectValidationError(await send("POST", BASE, admin.cookie, { slug: "apply" }), "title");
  });

  it("S4 400 — a slug that is not a slug names `slug`, and nothing is created", async () => {
    const admin = await editor();
    expectValidationError(
      await send("POST", BASE, admin.cookie, { slug: "Contact Us", title: "Contact us" }),
      "slug",
    );
    await expectRowCount("form", {}, 0);
  });

  it("S5 409 — a duplicate slug is a conflict and the first form is untouched", async () => {
    const admin = await editor();
    const payload = { slug: "contact-us", title: "Contact us" };
    expect((await send("POST", BASE, admin.cookie, payload)).statusCode).toBe(201);
    expectError(
      await send("POST", BASE, admin.cookie, { ...payload, title: "Second" }),
      409,
      "CONFLICT",
    );
    await expectRowCount("form", { slug: "contact-us" }, 1);
    await expectPersisted("form", { slug: "contact-us" }, { title: "Contact us" });
  });

  it("S6 401 — anonymous and garbage-token writes are refused and create nothing", async () => {
    const anonymous = await send("POST", BASE, asGuest().cookie, { slug: "x", title: "X" });
    expectError(anonymous, 401, "UNAUTHORIZED");
    expect(anonymous.json().error.details).toBeUndefined();
    expectError(
      await send("POST", BASE, "access_token=not.a.jwt", { slug: "x", title: "X" }),
      401,
      "UNAUTHORIZED",
    );
    await expectRowCount("form", {}, 0);
  });

  it("S7 403 — an admin without the capability creates nothing", async () => {
    const other = await outsider();
    expectError(
      await send("POST", BASE, other.cookie, { slug: "smuggled", title: "Smuggled" }),
      403,
      "FORBIDDEN",
    );
    await expectRowCount("form", { slug: "smuggled" }, 0);
  });

  it("S8 404 — with the `forms` feature off nothing can be created", async () => {
    const admin = await editor();
    await setFeature("forms", false);
    expectError(
      await send("POST", BASE, admin.cookie, { slug: "x", title: "X" }),
      404,
      "NOT_FOUND",
    );
    await expectRowCount("form", {}, 0);
  });

  it("S9 201 — RTL copy survives the round trip byte for byte", async () => {
    const admin = await editor();
    const title = "تماس با ما";
    const ackBody = "درخواست شما ثبت شد — ﷼";
    const res = await send("POST", BASE, admin.cookie, { slug: "tamas", title, ackBody });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    await expectPersisted("form", { slug: "tamas" }, { title, ackBody });
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/forms/{id} — one form with its fields", () => {
  it("S1 200 — the form comes back with its assignments in order", async () => {
    const admin = await editor();
    const one = await makeField({ key: "a_one", label: "One" });
    const two = await makeField({ key: "a_two", label: "Two" });
    const form = await prisma.form.create({
      data: {
        slug: "apply",
        title: "Apply",
        fields: {
          create: [
            { fieldId: two.id, sortOrder: 1, labelOverride: "Second" },
            { fieldId: one.id, sortOrder: 0 },
          ],
        },
      },
    });
    const res = await send("GET", `${BASE}${form.id}`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().form.fields.map((f: { key: string }) => f.key)).toEqual(["a_one", "a_two"]);
    expect(res.json().form.fields[1]).toMatchObject({ labelOverride: "Second", sortOrder: 1 });
    // When it was made and last changed (#222), here and on the list's row.
    const dates = {
      createdAt: form.createdAt.toISOString(),
      updatedAt: form.updatedAt.toISOString(),
    };
    expect(res.json().form).toMatchObject(dates);
    const list = await send("GET", BASE, admin.cookie);
    expect(list.json().forms).toMatchObject([{ id: form.id, ...dates }]);
  });

  it("🔴 S1b 200 — says which content types open their enquiries with it (#222)", async () => {
    const admin = await editor();
    const asked = await makeForm({ slug: "ask-us", title: "Ask us" });
    const other = await makeForm({ slug: "other", title: "Other" });
    const type = await prisma.contentType.create({
      data: {
        key: "machine",
        name: "Machine",
        kind: "COLLECTION",
        config: { case: { formSlug: "ask-us" } },
      },
    });
    const usedBy = async (id: string) =>
      (await send("GET", `${BASE}${id}`, admin.cookie)).json().form.usedBy;
    expect(await usedBy(asked.id)).toEqual([
      { kind: "content_type_case", id: type.id, key: "machine", name: "Machine" },
    ]);
    expect(await usedBy(other.id)).toEqual([]);

    // The helpdesk's intake names forms by id, one per line.
    const value = `${MISSING}\n${other.id}`;
    await prisma.setting.upsert({
      where: { key: "helpdesk_intake_forms" },
      create: {
        key: "helpdesk_intake_forms",
        group: "helpdesk",
        label: "Intake forms",
        type: "TEXTAREA",
        value,
      },
      update: { value },
    });
    expect(await usedBy(other.id)).toEqual([
      { kind: "helpdesk_intake", id: null, key: "helpdesk_intake_forms", name: null },
    ]);
    expect(await usedBy(asked.id)).toHaveLength(1);
  });

  it("S2 200 — a form with no fields is a form, not an error", async () => {
    const admin = await editor();
    const form = await makeForm({ slug: "empty", title: "Empty" });
    const res = await send("GET", `${BASE}${form.id}`, admin.cookie);
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    expect(res.json().form.fields).toEqual([]);
  });

  it("S3 404 — an id matching nothing is a clean 404, never a 500", async () => {
    const admin = await editor();
    expectError(await send("GET", `${BASE}${MISSING}`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S4 401 — anonymous, and 401 for a garbage token", async () => {
    const form = await makeForm();
    expectError(await send("GET", `${BASE}${form.id}`, asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await send("GET", `${BASE}${form.id}`, "access_token=not.a.jwt"),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S5 403 — an admin without the capability, and no id oracle in the refusal", async () => {
    const other = await outsider();
    const form = await makeForm();
    const existing = await send("GET", `${BASE}${form.id}`, other.cookie);
    const absent = await send("GET", `${BASE}${MISSING}`, other.cookie);
    expectError(existing, 403, "FORBIDDEN");
    expect(existing.statusCode, "an existing id must not answer differently").toBe(
      absent.statusCode,
    );
  });

  it("S6 200 — the detail read carries no credential material", async () => {
    const admin = await editor();
    const form = await makeForm();
    expectNoPii((await send("GET", `${BASE}${form.id}`, admin.cookie)).json());
  });

  it("S7 404 — with the `forms` feature off the form does not exist", async () => {
    const admin = await editor();
    const form = await makeForm();
    await setFeature("forms", false);
    expectError(await send("GET", `${BASE}${form.id}`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S9 404 — another organisation's form is not found (#846, fixed by !162)", async () => {
    // The ruled contract, not a wish: `findFormByIdForOrg(id, organizationId)`,
    // and 404 rather than 403 because a 403 confirms the row exists, which is
    // the fact being withheld.
    const { b, actor, headers } = await twoOrganisations();
    const victim = await prisma.form.create({
      data: { organizationId: b.id, slug: "b-private", title: "B's private form" },
    });
    expectError(
      await send("GET", `${BASE}${victim.id}`, actor.cookie, undefined, headers),
      404,
      "NOT_FOUND",
    );
  });
});

// ---------------------------------------------------------------------------

describe("PATCH /admin/forms/{id} — editing a form and replacing its field set", () => {
  it("S1 200 — a settings edit changes what it names and nothing else", async () => {
    const admin = await editor();
    const form = await makeForm({ title: "Apply", description: "Old", honeypotKey: "trap" });
    const res = await send("PATCH", `${BASE}${form.id}`, admin.cookie, { title: "Apply now" });
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    await expectPersisted(
      "form",
      { id: form.id },
      {
        title: "Apply now",
        description: "Old",
        honeypotKey: "trap",
        slug: form.slug,
      },
    );
  });

  it("S2 200 — publishing a form is a status change the public read then honours", async () => {
    const admin = await editor();
    const { form } = await publishedForm("apply");
    await prisma.form.update({ where: { id: form.id }, data: { status: "DRAFT" } });
    expect(
      (await app.inject({ method: "GET", url: "/forms/apply" })).statusCode,
      "a DRAFT form must be invisible before the scenario starts",
    ).toBe(404);

    expect(
      (await send("PATCH", `${BASE}${form.id}`, admin.cookie, { status: "PUBLISHED" })).statusCode,
    ).toBe(200);
    await expectPersisted("form", { id: form.id }, { status: "PUBLISHED" });
    expect((await app.inject({ method: "GET", url: "/forms/apply" })).statusCode).toBe(200);
  });

  it("S3 200 — replacing the field set removes the assignments it leaves out", async () => {
    const admin = await editor();
    const keep = await makeField({ key: "b_keep" });
    const drop = await makeField({ key: "b_drop" });
    const form = await prisma.form.create({
      data: {
        slug: "apply",
        title: "Apply",
        fields: {
          create: [
            { fieldId: keep.id, sortOrder: 0 },
            { fieldId: drop.id, sortOrder: 1 },
          ],
        },
      },
    });
    const res = await send("PATCH", `${BASE}${form.id}`, admin.cookie, {
      fields: [{ fieldId: keep.id, sortOrder: 0, required: true }],
    });
    expect(res.statusCode, res.body.slice(0, 160)).toBe(200);
    await expectRowCount("formField", { formId: form.id }, 1);
    await expectPersisted("formField", { formId: form.id, fieldId: keep.id }, { required: true });
    await expectGone("formField", { formId: form.id, fieldId: drop.id });
    // The definition is shared and must survive losing an assignment.
    await expectPersisted("formFieldDefinition", { id: drop.id }, { key: "b_drop" });
  });

  it("S4 409 — renaming onto another form's slug is a conflict, and neither row moves", async () => {
    const admin = await editor();
    const taken = await makeForm({ slug: "contact-us", title: "Contact" });
    const form = await makeForm({ slug: "apply", title: "Apply" });
    expectError(
      await send("PATCH", `${BASE}${form.id}`, admin.cookie, { slug: "contact-us" }),
      409,
      "CONFLICT",
    );
    await expectPersisted("form", { id: form.id }, { slug: "apply" });
    await expectPersisted("form", { id: taken.id }, { slug: "contact-us", title: "Contact" });
  });

  it("S5 400 — a malformed notify address is refused and the stored list is untouched", async () => {
    const admin = await editor();
    const form = await makeForm({ notifyEmails: ["ops@example.test"] });
    const res = await send("PATCH", `${BASE}${form.id}`, admin.cookie, {
      notifyEmails: ["not-an-address"],
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(400);
    await expectPersisted("form", { id: form.id }, { notifyEmails: ["ops@example.test"] });
  });

  it("S6 404 — patching an id matching nothing is a clean 404", async () => {
    const admin = await editor();
    expectError(
      await send("PATCH", `${BASE}${MISSING}`, admin.cookie, { title: "X" }),
      404,
      "NOT_FOUND",
    );
  });

  it("S7 401 — anonymous and garbage-token writes leave the row alone", async () => {
    const form = await makeForm({ title: "Apply" });
    const anonymous = await send("PATCH", `${BASE}${form.id}`, asGuest().cookie, { title: "X" });
    expectError(anonymous, 401, "UNAUTHORIZED");
    expect(anonymous.json().error.details).toBeUndefined();
    expectError(
      await send("PATCH", `${BASE}${form.id}`, "access_token=not.a.jwt", { title: "X" }),
      401,
      "UNAUTHORIZED",
    );
    await expectPersisted("form", { id: form.id }, { title: "Apply" });
  });

  it("S8 403 — the refused write leaves every column as it was", async () => {
    const other = await outsider();
    const form = await makeForm({ title: "Apply", status: "DRAFT" });
    expectError(
      await send("PATCH", `${BASE}${form.id}`, other.cookie, {
        title: "Owned",
        status: "PUBLISHED",
      }),
      403,
      "FORBIDDEN",
    );
    await expectPersisted("form", { id: form.id }, { title: "Apply", status: "DRAFT" });
  });

  it("S9 404 — with the `forms` feature off nothing can be edited", async () => {
    const admin = await editor();
    const form = await makeForm({ title: "Apply" });
    await setFeature("forms", false);
    expectError(
      await send("PATCH", `${BASE}${form.id}`, admin.cookie, { title: "X" }),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("form", { id: form.id }, { title: "Apply" });
  });

  it("S10 200 — AC4: changing the field set does not touch a stored submission", async () => {
    const admin = await editor();
    const note = await makeField({ key: "note", label: "Note" });
    const { email, form } = await publishedForm("apply", [note]);
    expect(
      (await submit("apply", { email: "jane@example.test", note: "keep me" })).statusCode,
    ).toBe(201);
    const before = await prisma.formSubmission.findFirstOrThrow();

    expect(
      (
        await send("PATCH", `${BASE}${form.id}`, admin.cookie, {
          fields: [
            { fieldId: email.id, sortOrder: 0, required: true, labelOverride: "Contact address" },
          ],
        })
      ).statusCode,
    ).toBe(200);

    const after = await prisma.formSubmission.findFirstOrThrow({ where: { id: before.id } });
    // Byte-for-byte, including the label and type each answer was captured
    // under — the snapshot's whole purpose.
    expect(after.valuesJson).toEqual(before.valuesJson);
    expect(JSON.stringify(after.valuesJson)).toContain("keep me");
  });

  it("S12 404 — another organisation's form cannot be edited (#846, fixed by !162)", async () => {
    const { b, actor, headers } = await twoOrganisations();
    const victim = await prisma.form.create({
      data: { organizationId: b.id, slug: "b-private", title: "B's private form" },
    });
    expectError(
      await send("PATCH", `${BASE}${victim.id}`, actor.cookie, { title: "Owned by A" }, headers),
      404,
      "NOT_FOUND",
    );
    await expectPersisted("form", { id: victim.id }, { title: "B's private form" });
  });
});

// ---------------------------------------------------------------------------

describe("DELETE /admin/forms/{id} — removing a form", () => {
  it("S1 204 — a form with no submissions is removed, and its assignments go with it", async () => {
    const admin = await editor();
    const field = await makeField();
    const form = await prisma.form.create({
      data: { slug: "apply", title: "Apply", fields: { create: [{ fieldId: field.id }] } },
    });
    expect((await send("DELETE", `${BASE}${form.id}`, admin.cookie)).statusCode).toBe(204);
    await expectGone("form", { id: form.id });
    await expectGone("formField", { formId: form.id });
    // The shared definition is not the form's to delete.
    await expectPersisted("formFieldDefinition", { id: field.id }, {});
  });

  it("S2 404 — an id matching nothing, and a repeat of a successful delete", async () => {
    const admin = await editor();
    const form = await makeForm();
    expectError(await send("DELETE", `${BASE}${MISSING}`, admin.cookie), 404, "NOT_FOUND");
    expect((await send("DELETE", `${BASE}${form.id}`, admin.cookie)).statusCode).toBe(204);
    expectError(await send("DELETE", `${BASE}${form.id}`, admin.cookie), 404, "NOT_FOUND");
  });

  it("S3 401 — anonymous and garbage-token deletes leave the form standing", async () => {
    const form = await makeForm();
    expectError(await send("DELETE", `${BASE}${form.id}`, asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await send("DELETE", `${BASE}${form.id}`, "access_token=not.a.jwt"),
      401,
      "UNAUTHORIZED",
    );
    await expectRowCount("form", { id: form.id }, 1);
  });

  it("S4 403 — a refused delete leaves the form standing", async () => {
    const other = await outsider();
    const form = await makeForm();
    expectError(await send("DELETE", `${BASE}${form.id}`, other.cookie), 403, "FORBIDDEN");
    await expectRowCount("form", { id: form.id }, 1);
  });

  it("S5 404 — with the `forms` feature off nothing can be deleted", async () => {
    const admin = await editor();
    const form = await makeForm();
    await setFeature("forms", false);
    expectError(await send("DELETE", `${BASE}${form.id}`, admin.cookie), 404, "NOT_FOUND");
    await expectRowCount("form", { id: form.id }, 1);
  });

  it("S7 409 — a form with submissions is not deleted out from under them (#847, fixed by !162)", async () => {
    // The ruling: 409, not a soft delete and not a confirmation parameter. A
    // soft delete would mean a column, a migration and a new obligation on
    // every read in this surface; a confirmation parameter still destroys the
    // data. 409 is additive and matches `removeField` one function above it.
    // The retire path already exists — `FormStatus.DISABLED`, which
    // `form-submission.service.ts` already refuses submissions for.
    const admin = await editor();
    const { form } = await publishedForm("apply");
    expect((await submit("apply", { email: "jane@example.test" })).statusCode).toBe(201);

    expectError(await send("DELETE", `${BASE}${form.id}`, admin.cookie), 409, "CONFLICT");
    await expectRowCount("formSubmission", { formId: form.id }, 1);
    await expectPersisted("form", { id: form.id }, {});
  });
});

// ---------------------------------------------------------------------------

describe("GET /admin/forms/{id}/submissions/export — the submissions file", () => {
  /** The tier that can actually take the file, contact columns included. */
  const exporter = () => exactly("forms:manage", "submissions:manage", "personal_data:export");

  async function seeded(slug = "apply", extra: { id: string }[] = []) {
    const made = await publishedForm(slug, extra);
    return made;
  }

  const exportUrl = (formId: string) => `${BASE}${formId}/submissions/export`;

  it(
    "S1 200 — the file is served as a CSV attachment with a UTF-8 BOM",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      const admin = await exporter();
      const { form } = await seeded();
      expect((await submit("apply", { email: "jane@example.test" })).statusCode).toBe(201);

      const res = await send("GET", exportUrl(form.id), admin.cookie);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      expect(res.headers["content-type"]).toBe("text/csv; charset=utf-8");
      expect(String(res.headers["content-disposition"])).toMatch(
        /^attachment; filename="submissions.*\.csv"$/,
      );
      // The BOM is a deliberate deviation from the pre-migration file: without
      // it Excel on Windows reads every non-ASCII name in the system code page.
      expect(res.body.charCodeAt(0)).toBe(0xfeff);
    },
  );

  it(
    "S2 200 — the file holds the contact columns and the form's fields, and no internal ids",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // AC 2's second half. `id`, `formId`, `userId`, `organizationId` and the
      // asset ids are all in the row and none may be in the file.
      const admin = await exporter();
      const note = await makeField({ key: "note", label: "Note" });
      const { form } = await seeded("apply", [note]);
      expect(
        (await submit("apply", { email: "jane@example.test", note: "hello" })).statusCode,
      ).toBe(201);
      const stored = await prisma.formSubmission.findFirstOrThrow();

      const res = await send("GET", exportUrl(form.id), admin.cookie);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      const [header, first] = res.body.replace(/^\uFEFF/, "").split("\r\n");
      expect(header).toBe("Submitted at,Status,Name,Email,Phone,Email,Note");
      expect(first).toContain("jane@example.test");
      expect(first).toContain("hello");

      for (const secret of [stored.id, stored.formId, stored.organizationId]) {
        expect(res.body, `the file must not carry ${secret}`).not.toContain(secret);
      }
    },
  );

  it(
    "S3 403 — an admin holding only `forms:manage` cannot export (#848)",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // Still a 403, and now for a reason the caller can act on: the route
      // DECLARES `submissions.export`, which is what the exporter has always
      // enforced. It used to declare `forms.view` — so the route guard passed
      // and a second, undeclared guard refused, and the inventory named the
      // wrong permission to every QA bundle that read it.
      const admin = await exactly("forms:manage");
      const { form } = await seeded();
      expect((await submit("apply", { email: "jane@example.test" })).statusCode).toBe(201);
      expectError(await send("GET", exportUrl(form.id), admin.cookie), 403, "FORBIDDEN");
    },
  );

  it("S3b the route now declares the permission that decides (#848)", async () => {
    // Read off the OpenAPI document, which is what `docs/endpoints/INVENTORY.md`
    // is generated from. The declaration being right is the half a request
    // cannot show: a 403 looks the same whichever guard produced it.
    const spec = app.swagger() as {
      paths: Record<string, Record<string, { "x-permission"?: string }>>;
    };
    expect(spec.paths["/admin/forms/{id}/submissions/export"]?.get?.["x-permission"]).toBe(
      "submissions.export",
    );
  });

  it(
    "S4 200 — the tier without `personal_data:export` gets the IMPERSONAL file (#848, #1074)",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // The controller's own comment promises "the impersonal set rather than a
      // refusal", and what arrived was a 400 about a reason the caller never
      // supplied and cannot control — less actionable than the 403 it set out
      // to avoid. #1074 is the same 400 reached as an `editor`.
      //
      // Two mechanisms, each right alone: the endpoint supplied a reason
      // unconditionally, and the engine refuses a reason for an export carrying
      // no personal columns — deliberately, so a field is never
      // sometimes-recorded-sometimes-dropped. The endpoint is the one that
      // yields, because the engine's rule is about what a REQUESTER states and
      // here the requester is a URL.
      const admin = await exactly("forms:manage", "submissions:manage");
      const { form } = await seeded();
      expect((await submit("apply", { email: "jane@example.test" })).statusCode).toBe(201);

      const res = await send("GET", exportUrl(form.id), admin.cookie);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      const header = res.body.replace(/^\uFEFF/, "").split("\r\n")[0]!;
      expect(header, "the contact columns must not be in the impersonal file").not.toContain(
        "Phone",
      );
      expect(res.body).not.toContain("jane@example.test");
    },
  );

  it(
    "S5 200 — and the personal tier still gets the contact columns (#848)",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // Without this, S4 would be satisfied by an endpoint that had simply
      // stopped exporting personal columns to anybody.
      const admin = await exporter();
      const { form } = await seeded();
      expect((await submit("apply", { email: "jane@example.test" })).statusCode).toBe(201);

      const res = await send("GET", exportUrl(form.id), admin.cookie);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      expect(res.body).toContain("jane@example.test");
    },
  );

  it(
    "S6 200 — removing a field keeps its answers in the file (#849)",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // AC 4's other half, rewritten by W8.28. This scenario used to record the
      // opposite — "TODAY removing a field erases its answers from the file" —
      // because the export read the stored snapshot through the CURRENT form.
      // The columns are now the union of what was ANSWERED, so detaching a
      // field relabels its column but never empties it.
      const admin = await exporter();
      const note = await makeField({ key: "note", label: "Note" });
      const { email, form } = await seeded("apply", [note]);
      expect(
        (await submit("apply", { email: "jane@example.test", note: "keep me" })).statusCode,
      ).toBe(201);

      const before = await send("GET", exportUrl(form.id), admin.cookie);
      expect(before.body).toContain("keep me");

      expect(
        (
          await send("PATCH", `${BASE}${form.id}`, admin.cookie, {
            fields: [
              { fieldId: email.id, sortOrder: 0, required: true, labelOverride: "Contact address" },
            ],
          })
        ).statusCode,
      ).toBe(200);

      const after = await send("GET", exportUrl(form.id), admin.cookie);
      expect(after.statusCode, after.body.slice(0, 200)).toBe(200);
      expect(after.body, "the answer is in the row and must stay in the file").toContain("keep me");

      const header = after.body.replace(/^\uFEFF/, "").split("\r\n")[0] ?? "";
      // The field that is still attached keeps its per-form override…
      expect(header).toContain("Contact address");
      // …and the detached one comes back under the field's OWN label, because
      // the override lived on the join row and died with it.
      expect(header).toContain("Note");

      // And the row it was read from is untouched, which is what the file is
      // supposed to be a view of.
      expect(JSON.stringify((await prisma.formSubmission.findFirstOrThrow()).valuesJson)).toContain(
        "keep me",
      );
    },
  );

  it.skip("S7 200 — a removed field's stored answers still export — blocked on #849", async () => {
    const admin = await exporter();
    const note = await makeField({ key: "note", label: "Note" });
    const { email, form } = await seeded("apply", [note]);
    await submit("apply", { email: "jane@example.test", note: "keep me" });
    await send("PATCH", `${BASE}${form.id}`, admin.cookie, {
      fields: [{ fieldId: email.id, sortOrder: 0, required: true }],
    });
    const after = await send("GET", exportUrl(form.id), admin.cookie);
    expect(after.body).toContain("keep me");
  });

  it(
    "S8 200 — an empty form exports a header and no rows",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      const admin = await exporter();
      const { form } = await seeded();
      const res = await send("GET", exportUrl(form.id), admin.cookie);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      const lines = res.body
        .replace(/^\uFEFF/, "")
        .trimEnd()
        .split("\r\n");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("Submitted at");
    },
  );

  it(
    "S9 404 — a form id matching nothing is a clean 404 for a caller who may export",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      const admin = await exporter();
      expectError(await send("GET", exportUrl(MISSING), admin.cookie), 404, "NOT_FOUND");
    },
  );

  it("S10 401 — anonymous, and 401 for a garbage token", async () => {
    const { form } = await seeded();
    expectError(await send("GET", exportUrl(form.id), asGuest().cookie), 401, "UNAUTHORIZED");
    expectError(
      await send("GET", exportUrl(form.id), "access_token=not.a.jwt"),
      401,
      "UNAUTHORIZED",
    );
  });

  it("S11 403 — an admin with no forms capability at all is refused", async () => {
    const other = await outsider();
    const { form } = await seeded();
    expectError(await send("GET", exportUrl(form.id), other.cookie), 403, "FORBIDDEN");
  });

  it(
    "S12 403 — the refusal for a missing form and for an unprivileged caller do not swap",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // A caller who may not export must not learn which form ids exist.
      const other = await outsider();
      const { form } = await seeded();
      const existing = await send("GET", exportUrl(form.id), other.cookie);
      const absent = await send("GET", exportUrl(MISSING), other.cookie);
      expect(existing.statusCode).toBe(403);
      expect(existing.statusCode, "an existing form must not answer differently").toBe(
        absent.statusCode,
      );
    },
  );

  it(
    "S14 404 — another organisation's form has no file, and that is the contrast (#846)",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // The export narrows by the acting organisation where the three admin
      // CRUD services do not — `formFieldColumns` resolves the form with
      // `{ id, ...scope.where }`, and its own comment explains that even
      // resolving the column set would otherwise disclose another tenant's
      // field LABELS.
      //
      // That contrast is the argument on #846: not that scoping is hard on this
      // model, but that three admin callers of `findFormById` never applied it.
      // The CRUD half of the comparison is deliberately NOT asserted here — it
      // is a 200 today and a 404 once the fix lands, so pinning it would pin
      // the defect. GET-by-id S9 carries it, skipped, against the new contract.
      const { b, actor, headers } = await twoOrganisations([
        "forms:manage",
        "submissions:manage",
        "personal_data:export",
      ]);
      const email = await makeField({ key: "email", label: "Email", type: "EMAIL" });
      const victim = await prisma.form.create({
        data: {
          organizationId: b.id,
          slug: "b-apply",
          title: "B's form",
          status: "PUBLISHED",
          fields: { create: [{ fieldId: email.id, sortOrder: 0, required: true }] },
        },
      });
      expect((await submit("b-apply", { email: "lead@b.example" })).statusCode).toBe(201);

      const res = await send("GET", exportUrl(victim.id), actor.cookie, undefined, headers);
      expectError(res, 404, "NOT_FOUND");
      expect(res.body, "not one of B's leads may appear").not.toContain("lead@b.example");
    },
  );

  it("S13 404 — with the `forms` feature off there is no file", async () => {
    const admin = await exporter();
    const { form } = await seeded();
    await setFeature("forms", false);
    expectError(await send("GET", exportUrl(form.id), admin.cookie), 404, "NOT_FOUND");
  });

  // --- #1143: what the URL answers when the job produced no file -------------

  /** The export queue, played by a worker that reaches the job before the inline run does. */
  const workerTakes = (status: "RUNNING" | "CANCELLED") =>
    (mockQueues.transferRunQueue as { add: ReturnType<typeof vi.fn> }).add.mockImplementationOnce(
      async (_name: string, data: { jobId: string }) => {
        await prisma.transferJob.updateMany({
          where: { id: data.jobId },
          data: { status, startedAt: new Date() },
        });
      },
    );

  it(
    "S15 202 — a job still running when the wait ends is the declared 202, with its handle (#1143)",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // A worker claimed it first, so the inline run cannot, and the wait ends
      // with the job still RUNNING. The one 2xx that is not a file, and the
      // route did not declare it: a generated client had no type for it.
      const admin = await exporter();
      const { form } = await seeded();
      workerTakes("RUNNING");

      const res = await send("GET", exportUrl(form.id), admin.cookie);
      expect(res.statusCode, res.body.slice(0, 200)).toBe(202);
      const job = await prisma.transferJob.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
      expect(res.json()).toEqual({ job: { id: job.id, status: "RUNNING", progress: 0 } });

      const spec = app.swagger() as {
        paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>;
      };
      expect(
        Object.keys(spec.paths["/admin/forms/{id}/submissions/export"]?.get?.responses ?? {}),
      ).toContain("202");
    },
  );

  it(
    "🔴 S16 500 — an export that FAILED is not a 202: it names the job (#1143)",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      // A real failure, not a mocked one. The answers are stored as an array of
      // `{ key, value }`; one stored as an object is a row the exporter cannot
      // read, and the job fails on it. #1134's benchmark met exactly this and
      // got 202 twenty times out of twenty.
      const admin = await exporter();
      const { form } = await seeded();
      // Written directly, not through the public submit: that route is rate
      // limited per address, and the file's other scenarios spend it.
      await prisma.formSubmission.create({
        data: {
          formId: form.id,
          organizationId: form.organizationId,
          contactEmail: "jane@example.test",
          valuesJson: { email: "unreadable" },
        },
      });

      const res = await send("GET", exportUrl(form.id), admin.cookie);
      const job = await prisma.transferJob.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
      expect(job.status, "the fixture must make the export fail").toBe("FAILED");
      const envelope = expectError(res, 500, "INTERNAL_SERVER_ERROR");
      expect(res.json().error.details).toEqual({ jobId: job.id });
      expect(envelope.message).toContain(job.id);
    },
  );

  it(
    "S17 409 — an export cancelled before it ran leaves no file, and says so (#1143)",
    { timeout: EXPORT_TIMEOUT },
    async () => {
      const admin = await exporter();
      const { form } = await seeded();
      workerTakes("CANCELLED");

      const res = await send("GET", exportUrl(form.id), admin.cookie);
      const job = await prisma.transferJob.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
      const envelope = expectError(res, 409, "CONFLICT");
      expect(envelope.message).toContain(job.id);
    },
  );
});
