import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The five field-metadata endpoints, as endpoints (M30 T30.72, #641).
 *
 * `field-metadata.test.ts` next door owns the CONTRACT: that a content type
 * created a moment ago has metadata with no deploy, that `readOnly` reports the
 * acting organisation's view and agrees with a refusal that already happens,
 * and that a label is localised with `Content-Language` stamped. None of that is
 * repeated here. What this file owns is the endpoint shape — the status classes,
 * and the gate.
 *
 * 🔴 Every actor here is minted by `asAdminWithCapability`, never `asAdmin`.
 * `asAdmin` resolves a capability list to the least-privileged SYSTEM role that
 * grants it, and that role holds whatever else it holds. Measured on this
 * surface, it collapses all five capabilities into two roles:
 *
 *   asAdmin(["content:manage"])   -> "editor"      holds 6, incl. forms AND specs
 *   asAdmin(["forms:manage"])     -> "editor"      the same 6
 *   asAdmin(["specs:manage"])     -> "editor"      the same 6
 *   asAdmin(["settings:manage"])  -> "super_admin" holds 37
 *   asAdmin(["users:manage"])     -> "super_admin" holds 37
 *
 * So an `asAdmin` content editor is ALSO a form administrator and a spec
 * administrator, and cannot witness three of the five gates at all; and asking
 * for `users:manage` gets a super-admin. That is why the neighbouring file's
 * "refuses the other four" can only check two — with an `asAdmin` actor the
 * other two answer 404, not 403, and a dropped assertion looks like nothing.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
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
const get = (url: string, cookie?: string) =>
  app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });

// ---------------------------------------------------------------------------
// The five actors, each holding EXACTLY one coarse capability.
// ---------------------------------------------------------------------------

const contentAdmin = () => asAdminWithCapability(app, ["content:manage"]);
const formAdmin = () => asAdminWithCapability(app, ["forms:manage"]);
const specAdmin = () => asAdminWithCapability(app, ["specs:manage"]);
const settingAdmin = () => asAdminWithCapability(app, ["settings:manage"]);
const userAdmin = () => asAdminWithCapability(app, ["users:manage"]);

// ---------------------------------------------------------------------------
// Fixtures — one resource per surface, each the smallest that answers 200.
// ---------------------------------------------------------------------------

/**
 * A content type with one field, created through the API — never seeded.
 *
 * `writePermission` is set by default, and not for decoration: it is the only
 * input that makes the emitter's permission-derivation branch run at all. With
 * it null, `readOnly` is a constant `false` and the line that reads a permission
 * never executes — so a test asserting "no permission reaches the document"
 * passes without ever exercising the code that could put one there.
 */
async function contentType(cookie: string, writePermission: string | null = "content_types.edit") {
  const key = `ann-${unique()}`;
  const field = await app.inject({
    method: "POST",
    url: "/admin/content-fields",
    headers: { cookie },
    payload: { key: `f_${unique()}`, label: "Headline", type: "TEXT", maxLength: 120 },
  });
  expect(field.statusCode).toBe(201);
  const type = await app.inject({
    method: "POST",
    url: "/admin/content-types",
    headers: { cookie },
    payload: { key, name: "Announcement", kind: "COLLECTION" },
  });
  expect(type.statusCode).toBe(201);
  const attached = await app.inject({
    method: "POST",
    url: `/admin/content-types/${type.json().contentType.id}/fields`,
    headers: { cookie },
    payload: { fieldId: field.json().field.id, required: true, writePermission },
  });
  expect(attached.statusCode).toBeLessThan(300);
  return key;
}

/** A published form with one field. */
async function form() {
  const slug = `apply-${unique()}`;
  const definition = await prisma.formFieldDefinition.create({
    data: { key: `ff_${unique()}`, label: "Email", type: "EMAIL" },
  });
  await prisma.form.create({
    data: {
      slug,
      title: "Apply",
      status: "PUBLISHED",
      ackSubject: "We have your request",
      ackHeadline: "Thanks",
      ackBody: "Received.",
      fields: { create: [{ fieldId: definition.id, sortOrder: 0, required: true }] },
    },
  });
  return slug;
}

/** A spec form with one group and one key, created through the API. */
async function specForm(cookie: string) {
  const key = `sf-${unique()}`;
  const created = await app.inject({
    method: "POST",
    url: "/admin/spec-forms",
    headers: { cookie },
    payload: { key, name: "Technical data" },
  });
  expect(created.statusCode, created.body.slice(0, 200)).toBe(201);
  const id = created.json().form.id as string;
  const group = await app.inject({
    method: "POST",
    url: `/admin/spec-forms/${id}/groups`,
    headers: { cookie },
    payload: { name: "Main" },
  });
  expect(group.statusCode).toBeLessThan(300);
  const added = await app.inject({
    method: "POST",
    url: `/admin/spec-forms/${id}/groups/${group.json().group.id}/keys`,
    headers: { cookie },
    payload: { key: "ram", label: "RAM", type: "NUMBER" },
  });
  expect(added.statusCode).toBeLessThan(300);
  return key;
}

/** A settings group with one key. */
async function settingGroup() {
  const group = `g${unique()}`;
  await prisma.setting.create({
    data: { key: `s_${unique()}`, group, label: "Site name", type: "TEXT" },
  });
  return group;
}

/** One active profile field, so `/profile` has something to describe. */
async function profileField(cookie: string) {
  const created = await app.inject({
    method: "POST",
    url: "/admin/profile-fields",
    headers: { cookie },
    payload: { key: `nid_${unique()}`, type: "text", label: "National ID" },
  });
  expect(created.statusCode).toBe(201);
}

/** The shape every field in every document must have — the response schema's list. */
const FIELD_KEYS = [
  "capabilities",
  "computedFrom",
  "config",
  "control",
  "fieldSet",
  "group",
  "help",
  "key",
  "kind",
  "label",
  "readOnly",
  "required",
  "type",
  // M72 T72.3: the type is not installed here, because its module is off.
  "unavailable",
  "unique",
  "valueSchema",
  "visibleWhen",
];

function expectMetadataDocument(body: Record<string, unknown>, surface: string, resource: string) {
  expect(Object.keys(body).sort()).toEqual(["fields", "groups", "resource", "surface"]);
  expect(body.surface).toBe(surface);
  expect(body.resource).toBe(resource);
  expect(Array.isArray(body.fields)).toBe(true);
  expect((body.fields as unknown[]).length).toBeGreaterThan(0);
}

// ===========================================================================

describe("GET /admin/field-metadata/content/{key} — the fields of a content type", () => {
  it("S1 200 — the document, and every field carries the whole signature", async () => {
    const admin = await contentAdmin();
    const key = await contentType(admin.cookie);

    const response = await get(`/admin/field-metadata/content/${key}`, admin.cookie);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expectMetadataDocument(body, "content", key);
    expect(Object.keys(body.fields[0]).sort()).toEqual(FIELD_KEYS);
    expect(body.fields[0]).toMatchObject({ label: "Headline", kind: "string", required: true });
  });

  it("S2 404 — a key that is not a content type, with no empty document invented", async () => {
    const admin = await contentAdmin();
    const response = await get("/admin/field-metadata/content/nope", admin.cookie);
    expect(response.statusCode).toBe(404);
    await expectError(response, 404);
  });

  it("S3 403 — a form administrator, who may read forms and not content types", async () => {
    const admin = await formAdmin();
    const key = await contentType((await contentAdmin()).cookie);
    expect((await get(`/admin/field-metadata/content/${key}`, admin.cookie)).statusCode).toBe(403);
  });

  it("S4 401 — no cookie", async () => {
    expect((await get("/admin/field-metadata/content/anything")).statusCode).toBe(401);
  });
});

describe("GET /admin/field-metadata/form/{key} — the fields of a form", () => {
  it("S1 200 — the document, in the same shape as every other surface", async () => {
    const admin = await formAdmin();
    const slug = await form();

    const response = await get(`/admin/field-metadata/form/${slug}`, admin.cookie);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expectMetadataDocument(body, "form", slug);
    expect(Object.keys(body.fields[0]).sort()).toEqual(FIELD_KEYS);
  });

  it("S2 404 — a slug that is not a form", async () => {
    const admin = await formAdmin();
    expect((await get("/admin/field-metadata/form/nope", admin.cookie)).statusCode).toBe(404);
  });

  it("S3 403 — a content editor, who may read content types and not forms", async () => {
    const admin = await contentAdmin();
    const slug = await form();
    expect((await get(`/admin/field-metadata/form/${slug}`, admin.cookie)).statusCode).toBe(403);
  });

  it("S4 401 — no cookie", async () => {
    expect((await get("/admin/field-metadata/form/anything")).statusCode).toBe(401);
  });

  it("S5 🔴 404 — another organisation's form, draft or not, as an unknown slug is (#1117)", async () => {
    // The `"admin"` audience decided whether a DRAFT was visible and never
    // whose: an operator in A was described B's unpublished form while the
    // same form by id answered 404. A's own draft is the control — the panel
    // must still describe the form it is editing.
    const tag = unique();
    const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
    const draftIn = async (organizationId: string) => {
      const slug = `draft-${unique()}`;
      await prisma.form.create({ data: { slug, title: "Unpublished", organizationId } });
      return slug;
    };
    const ours = await draftIn(a.id);
    const theirs = await draftIn(b.id);
    const operator = await asOperatorIn(app, a, ["forms:manage"]);
    const read = (slug: string) =>
      app.inject({
        method: "GET",
        url: `/admin/field-metadata/form/${slug}`,
        headers: operator.headers,
      });

    const refused = await read(theirs);
    expect(refused.statusCode).toBe(404);
    expect(refused.body).not.toContain(theirs);
    expect((await read(ours)).statusCode).toBe(200);
  });
});

describe("GET /admin/field-metadata/spec/{key} — the fields of a spec form", () => {
  it("S1 200 — the document, in the same shape as every other surface", async () => {
    const admin = await specAdmin();
    const key = await specForm(admin.cookie);

    const response = await get(`/admin/field-metadata/spec/${key}`, admin.cookie);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expectMetadataDocument(body, "spec", key);
    expect(Object.keys(body.fields[0]).sort()).toEqual(FIELD_KEYS);
  });

  it("S2 404 — a key that is not a spec form", async () => {
    const admin = await specAdmin();
    expect((await get("/admin/field-metadata/spec/nope", admin.cookie)).statusCode).toBe(404);
  });

  it("S3 403 — a form administrator; forms and spec forms are different resources", async () => {
    const admin = await formAdmin();
    const key = await specForm((await specAdmin()).cookie);
    expect((await get(`/admin/field-metadata/spec/${key}`, admin.cookie)).statusCode).toBe(403);
  });

  it("S4 401 — no cookie", async () => {
    expect((await get("/admin/field-metadata/spec/anything")).statusCode).toBe(401);
  });
});

describe("GET /admin/field-metadata/setting/{key} — the fields of a settings group", () => {
  it("S1 200 — the document, in the same shape as every other surface", async () => {
    const admin = await settingAdmin();
    const group = await settingGroup();

    const response = await get(`/admin/field-metadata/setting/${group}`, admin.cookie);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expectMetadataDocument(body, "setting", group);
    expect(Object.keys(body.fields[0]).sort()).toEqual(FIELD_KEYS);
  });

  it("S2 404 — a group with no settings in it", async () => {
    const admin = await settingAdmin();
    expect((await get("/admin/field-metadata/setting/nope", admin.cookie)).statusCode).toBe(404);
  });

  it("S3 403 — a content editor, who may read content types and not settings", async () => {
    const admin = await contentAdmin();
    const group = await settingGroup();
    expect((await get(`/admin/field-metadata/setting/${group}`, admin.cookie)).statusCode).toBe(
      403,
    );
  });

  it("S4 401 — no cookie", async () => {
    expect((await get("/admin/field-metadata/setting/anything")).statusCode).toBe(401);
  });
});

describe("GET /admin/field-metadata/profile — the fields of a person's record", () => {
  it("S1 200 — the document, and it needs no key because there is one profile", async () => {
    const admin = await settingAdmin();
    await profileField(admin.cookie);

    const response = await get("/admin/field-metadata/profile", admin.cookie);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expectMetadataDocument(body, "profile", "profile");
    expect(Object.keys(body.fields[0]).sort()).toEqual(FIELD_KEYS);
  });

  it("S2 403 — a content editor", async () => {
    const admin = await contentAdmin();
    expect((await get("/admin/field-metadata/profile", admin.cookie)).statusCode).toBe(403);
  });

  it("S3 200 — 🔴 TWO capabilities open this one, and that is deliberate", async () => {
    // The bundle's AC 3 says an admin holding one surface's rights is refused
    // "the other four". That is literally false here, and correctly so:
    // `profile_fields` is reachable from `users:manage` (read-only, so an
    // operator editing a customer can render the editor) AND from
    // `settings:manage` (deciding what the instance asks is configuration).
    // Asserting the AC as written would redden on a deliberate design decision.
    const operator = await userAdmin();
    const configurator = await settingAdmin();
    await profileField(configurator.cookie);

    expect((await get("/admin/field-metadata/profile", operator.cookie)).statusCode).toBe(200);
    expect((await get("/admin/field-metadata/profile", configurator.cookie)).statusCode).toBe(200);
  });

  it("S4 401 — no cookie", async () => {
    expect((await get("/admin/field-metadata/profile")).statusCode).toBe(401);
  });

  it("S5 200 — a presentation key already stored stays off the wire (#1015)", async () => {
    // Written directly, because the front door can no longer produce this row —
    // `profile-field-endpoints.test.ts` S6 is where that refusal is owned. This
    // is the case the strip exists for: the definitions written before the
    // refusal landed, which are still in every instance's database.
    const admin = await settingAdmin();
    await prisma.profileFieldDefinition.create({
      data: {
        key: `nid_${unique()}`,
        type: "text",
        label: "National ID",
        config: { width: "half", icon: "star", cssClass: "danger", minLength: 3 },
      },
    });

    const response = await get("/admin/field-metadata/profile", admin.cookie);
    expect(response.statusCode).toBe(200);
    for (const forbidden of ["width", "icon", "cssClass"]) {
      expect(response.body, forbidden).not.toContain(`"${forbidden}"`);
    }
    // 🔴 And the control: a config that survives nothing proves nothing. The
    // setting the field actually has must still be served.
    expect(response.body).toContain('"minLength"');
  });
});

// ===========================================================================

describe("no presentation reaches the wire, on any of the five surfaces (#1015)", () => {
  /**
   * 🔴 The issue measured three surfaces and probed four. Reported: `profile`,
   * `content` and `setting` leak; `form` does not; `spec` was not probed at
   * all. `form` is clean only because its emitter builds config explicitly from
   * the DTO rather than spreading the stored row — a property of how one
   * emitter happens to be written, which is exactly the kind of fact that stops
   * being true without anybody deciding it should. So all five are asserted
   * here, including the two that pass today.
   */
  const POISON = { width: "half", icon: "star", cssClass: "danger", minLength: 3, maxLength: 9 };
  const FORBIDDEN = ["width", "icon", "cssClass"] as const;

  /**
   * Put the presentation into every stored config this instance has.
   *
   * The form definition also gets `minLength` as a COLUMN, because its emitter
   * builds config from the DTO's columns and reads the stored `config` not at
   * all — which is the whole of why that surface does not leak. Without the
   * column the control below would be asserting a document that carries no
   * config to strip, and reporting it as a pass.
   */
  async function poisonEveryStoredConfig() {
    await prisma.contentFieldDefinition.updateMany({ data: { config: POISON } });
    await prisma.formFieldDefinition.updateMany({ data: { config: POISON, minLength: 3 } });
    await prisma.specKey.updateMany({ data: { config: POISON } });
    await prisma.setting.updateMany({ data: { config: POISON } });
    await prisma.profileFieldDefinition.updateMany({ data: { config: POISON } });
  }

  it("🔴 all five surfaces, each with a poisoned config behind it", async () => {
    const content = await contentAdmin();
    const forms = await formAdmin();
    const specs = await specAdmin();
    const settings = await settingAdmin();
    await profileField(settings.cookie);

    /**
     * Each surface with the ONE config member it is known to serve.
     *
     * Not one control key for all five, and the difference is the finding: each
     * emitter decides for itself what of a stored config reaches the wire, by a
     * different mechanism. `content` and `setting` spread the row; `form` builds
     * config from the DTO's own columns and reads the stored one not at all;
     * `spec` runs it through `readSpecKeyConfig`, a whitelist that happens to
     * take `maxLength` and not `minLength`. Three mechanisms, one rule, and two
     * of the three were never anybody's decision — which is why the rule now
     * lives once, in `toFieldMetadata`.
     */
    const SURFACES = [
      {
        url: `/admin/field-metadata/content/${await contentType(content.cookie)}`,
        cookie: content.cookie,
        control: "minLength",
      },
      {
        url: `/admin/field-metadata/form/${await form()}`,
        cookie: forms.cookie,
        control: "minLength",
      },
      {
        url: `/admin/field-metadata/spec/${await specForm(specs.cookie)}`,
        cookie: specs.cookie,
        control: "maxLength",
      },
      {
        url: `/admin/field-metadata/setting/${await settingGroup()}`,
        cookie: settings.cookie,
        control: "minLength",
      },
      { url: "/admin/field-metadata/profile", cookie: settings.cookie, control: "minLength" },
    ] as const;

    // After the fixtures, so nothing the writers do can wash it back out.
    await poisonEveryStoredConfig();

    for (const surface of SURFACES) {
      const response = await get(surface.url, surface.cookie);
      expect(response.statusCode, surface.url).toBe(200);
      for (const forbidden of FORBIDDEN) {
        expect(response.body, `${surface.url} -> ${forbidden}`).not.toContain(`"${forbidden}"`);
      }
      // The control: a document with an empty config everywhere would pass the
      // assertions above and describe nothing. The real setting went in beside
      // the presentation and has to come out without it.
      expect(response.body, `${surface.url} kept its real config`).toContain(
        `"${surface.control}"`,
      );
    }
  });
});

describe("one shape across five surfaces, and one gate each (#641)", () => {
  /** Every route, and the single capability that is supposed to open it. */
  const SURFACES = [
    { name: "content", url: "/admin/field-metadata/content/nope", grants: ["content:manage"] },
    { name: "form", url: "/admin/field-metadata/form/nope", grants: ["forms:manage"] },
    { name: "spec", url: "/admin/field-metadata/spec/nope", grants: ["specs:manage"] },
    { name: "setting", url: "/admin/field-metadata/setting/nope", grants: ["settings:manage"] },
    {
      name: "profile",
      url: "/admin/field-metadata/profile",
      // The one cell that is not on the diagonal — see S3 above.
      grants: ["users:manage", "settings:manage"],
    },
  ] as const;

  const CAPABILITIES = [
    "content:manage",
    "forms:manage",
    "specs:manage",
    "settings:manage",
    "users:manage",
  ] as const;

  it("🔴 the whole 5x5 matrix: each surface answers to its own capability and no other", async () => {
    for (const capability of CAPABILITIES) {
      const actor = await asAdminWithCapability(app, [capability]);
      for (const surface of SURFACES) {
        const response = await get(surface.url, actor.cookie);
        const opens = (surface.grants as readonly string[]).includes(capability);
        // 404 means the gate was PASSED and the resource is absent — every
        // keyed url here names a resource that does not exist, so the gate is
        // the only thing the status can be about. `/profile` needs no key and
        // answers 200.
        const expected = opens ? (surface.name === "profile" ? 200 : 404) : 403;
        expect(response.statusCode, `${capability} -> ${surface.name}`).toBe(expected);
      }
    }
  });

  it("🔴 403 comes before 404 — a refused caller cannot map what exists", async () => {
    // Otherwise the metadata routes are an enumeration oracle: a caller with no
    // right to a surface could still learn which content types, forms, spec
    // forms and settings groups an instance has by reading 404 against 403.
    const outsider = await formAdmin();
    const insider = await contentAdmin();
    const key = await contentType(insider.cookie);

    const present = await get(`/admin/field-metadata/content/${key}`, outsider.cookie);
    const absent = await get("/admin/field-metadata/content/no-such-type", outsider.cookie);
    expect(present.statusCode).toBe(403);
    expect(absent.statusCode).toBe(403);
    // Not merely the same status — the same body, or the shape of the answer
    // leaks what the status does not.
    expect(present.json().error?.code).toBe(absent.json().error?.code);

    // The positive control, without which the two assertions above are
    // satisfied by any pair of urls that both fail: the SAME two urls DO
    // separate for somebody allowed to ask, so the collapse to 403/403 is the
    // gate refusing to answer and not the urls being alike.
    expect((await get(`/admin/field-metadata/content/${key}`, insider.cookie)).statusCode).toBe(
      200,
    );
    expect(
      (await get("/admin/field-metadata/content/no-such-type", insider.cookie)).statusCode,
    ).toBe(404);
  });

  it("all five surfaces give a field the SAME signature (AC 1)", async () => {
    const configurator = await settingAdmin();
    const editor = await contentAdmin();
    const forms = await formAdmin();
    const specs = await specAdmin();

    const contentKey = await contentType(editor.cookie);
    const formSlug = await form();
    const specKey = await specForm(specs.cookie);
    const group = await settingGroup();
    await profileField(configurator.cookie);

    const documents = [
      await get(`/admin/field-metadata/content/${contentKey}`, editor.cookie),
      await get(`/admin/field-metadata/form/${formSlug}`, forms.cookie),
      await get(`/admin/field-metadata/spec/${specKey}`, specs.cookie),
      await get(`/admin/field-metadata/setting/${group}`, configurator.cookie),
      await get("/admin/field-metadata/profile", configurator.cookie),
    ];

    const signatures = new Set<string>();
    for (const response of documents) {
      expect(response.statusCode).toBe(200);
      expect(Object.keys(response.json()).sort()).toEqual([
        "fields",
        "groups",
        "resource",
        "surface",
      ]);
      for (const field of response.json().fields) {
        signatures.add(Object.keys(field).sort().join(","));
      }
    }
    // Five surfaces, one signature. A surface-specific key is a second screen
    // the panel has to know about, which is the thing this contract removes —
    // and `additionalProperties: false` on the field schema is what stops one
    // reaching a client at all.
    expect([...signatures]).toHaveLength(1);
    expect([...signatures][0]).toBe(FIELD_KEYS.join(","));
  });

  it("🔴 the document never names a permission, on any surface", async () => {
    // A field the reader may not see is ABSENT, identically to one that does
    // not exist. Naming the capability that would grant it turns the metadata
    // into a map of the permission model.
    const configurator = await settingAdmin();
    const editor = await contentAdmin();
    const contentKey = await contentType(editor.cookie);
    const group = await settingGroup();
    await profileField(configurator.cookie);

    // The content field carries a write permission, so the branch that reads
    // one is live — see `contentType`. Without that this assertion is the
    // vacuous kind: clean input staying clean, true of any function at all.
    const bodies = [
      (await get(`/admin/field-metadata/content/${contentKey}`, editor.cookie)).body,
      (await get(`/admin/field-metadata/setting/${group}`, configurator.cookie)).body,
      (await get("/admin/field-metadata/profile", configurator.cookie)).body,
    ];
    // BOTH vocabularies. A capability reads `content:manage` and a permission
    // reads `content_types.view` — a pattern written for one of them silently
    // ignores the other, and it is the PERMISSION the controller promises never
    // to name.
    const CAPABILITY = /\b[a-z_]+:(manage|read|export)\b/;
    const PERMISSION = /\b[a-z_]+\.(view|list|create|edit|destroy|publish)\b/;
    for (const body of bodies) {
      expect(body).not.toMatch(CAPABILITY);
      expect(body).not.toMatch(PERMISSION);
      expect(body).not.toMatch(/"(permission|requiredPermission|grantedBy)"/);
    }
  });
});
