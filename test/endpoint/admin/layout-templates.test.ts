import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import {
  asAdmin,
  asAdminWithCapability,
  asAdminWithout,
  asOperatorIn,
  type Actor,
} from "../../helpers/actors.js";
import {
  expectError,
  expectFieldValidationError,
  expectNoPii,
  expectValidationError,
} from "../../helpers/contract.js";
import { expectPersisted } from "../../helpers/round-trip.js";

/**
 * Reusable page structures, endpoint by endpoint (M30 T30.80, #649).
 *
 * The property the bundle exists to pin is that applying a template is a
 * ONE-TIME COPY, and this surface turns out to guarantee it twice: the apply
 * code copies, and there is no route that can change a template's structure
 * afterwards — `updateTemplateBodySchema` accepts `name`, `description` and
 * `contentTypeId` and nothing else. A live-linked implementation would not be a
 * different choice inside `applyTemplateToEntry`, it would need an endpoint that
 * does not exist.
 *
 * `test/integration/layout-templates.test.ts` owns the criteria themselves —
 * applying to an empty entry, the rename/repoint/delete that leaves a built page
 * byte-identical, the three `mode` outcomes and the audit, default data validated
 * at save, the not-applicable refusal, capture's structure-only default and its
 * round trip, and the seeded presets. None of that is restated here. What this
 * file adds is the wire contract: the status classes per endpoint, the envelopes
 * told apart by code, and a read-back after every refusal.
 *
 * Two defects came out of it, both filed and neither repaired:
 *
 *   #976  `POST /capture` with `includeData: true` copies a page's block data
 *         into an instance-wide template, so one tenant's words become readable
 *         by every other tenant — which falsifies the stated reason
 *         `LayoutTemplate` is exempt from organisation scoping.
 *   #977  a duplicate key answered 400 where the sibling content-type create
 *         answers 409, and the route declared no 409 at all. **Closed** — the
 *         pre-check stays and only its class moved.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { createContentField } =
  await import("../../../src/repositories/content/content-field.repository.js");
const { attachField } =
  await import("../../../src/repositories/content/content-type.repository.js");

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
  editor = await asAdmin(app, ["content:manage"]);
  outsider = await asAdminWithout(app, "content:manage");
});

const uid = () => Math.random().toString(36).slice(2, 10);
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";

type Body = Record<string, unknown>;
function call(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  opts: { payload?: Body; cookie?: string | undefined; headers?: Record<string, string> } = {},
): Promise<LightMyRequestResponse> {
  const cookie = "cookie" in opts ? opts.cookie : editor.cookie;
  return app.inject({
    method,
    url,
    headers: { ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) },
    ...(opts.payload ? { payload: opts.payload } : {}),
  });
}

interface Template {
  id: string;
  key: string;
  name: string;
  contentTypeId: string | null;
  rows: {
    shape: string;
    columns: { width: number; blocks: { blockTypeId: string; data?: Record<string, unknown> }[] }[];
  }[];
}
/** Every write here answers `{ template: … }` — read through the envelope. */
const templateOf = (res: LightMyRequestResponse) => (res.json() as { template: Template }).template;

/** A laid-out content type, so a template has something to be applicable to. */
async function laidOutType() {
  return prisma.contentType.create({
    data: {
      key: `t${uid()}`,
      name: "Landing",
      kind: "COLLECTION",
      config: { layout: { enabled: true } },
    },
  });
}

async function entryOf(contentTypeId: string, organizationId?: string) {
  return prisma.entry.create({
    data: {
      contentTypeId,
      ...(organizationId ? { organizationId } : {}),
      title: "Home",
      slug: `s${uid()}`,
      urlEncode: `u${uid()}`,
      status: "PUBLISHED",
      data: {},
    },
  });
}

/** A BLOCK type carrying one TEXT field, so captured data is something to look at. */
async function blockTypeWithField() {
  const type = await prisma.contentType.create({
    data: { key: `b${uid()}`, name: "Hero", kind: "BLOCK" },
  });
  const field = await createContentField({
    key: `headline${uid()}`,
    label: "Headline",
    type: "TEXT",
  });
  await attachField(type.id, {
    fieldId: field.id,
    sortOrder: 0,
    required: false,
    labelOverride: null,
    group: null,
  });
  return { blockTypeId: type.id, fieldKey: field.key };
}

const createTemplate = (payload: Body) => call("POST", "/admin/layout-templates", { payload });
const getTemplate = (id: string) => call("GET", `/admin/layout-templates/${id}`);
const listTemplates = (qs = "") => call("GET", `/admin/layout-templates${qs}`);

/** A page with one row and one block carrying `text`, built through Prisma. */
async function pageWithContent(text: string, organizationId?: string) {
  const type = await laidOutType();
  const entry = await entryOf(type.id, organizationId);
  const { blockTypeId, fieldKey } = await blockTypeWithField();
  const row = await prisma.entryRow.create({
    data: {
      parentEntryId: entry.id,
      shape: "12",
      sortOrder: 0,
      depth: 0,
      columns: { create: [{ width: 12, sortOrder: 0 }] },
    },
    include: { columns: true },
  });
  await prisma.entryBlock.create({
    data: {
      parentEntryId: entry.id,
      blockTypeId,
      columnId: row.columns[0]!.id,
      sortOrder: 0,
      data: { [fieldKey]: text },
    },
  });
  return { type, entry, blockTypeId, fieldKey };
}

/** An editor of an unrelated organisation — no root standing, no membership anywhere else. */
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

describe("GET /admin/layout-templates/ — the picker's source, instance-wide by classification", () => {
  it("lists every template with its rows and columns", async () => {
    const type = await laidOutType();
    await createTemplate({
      key: `k${uid()}`,
      name: "A",
      contentTypeId: type.id,
      rows: [{ shape: "12" }],
    });
    await createTemplate({ key: `k${uid()}`, name: "B", rows: [{ shape: "6-6" }] });

    const res = await listTemplates();
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      templates: Template[];
      total: number;
      page: number;
      pageSize: number;
    };
    expect(body.total).toBe(2);
    expect(new Set(body.templates.map((t) => t.name))).toEqual(new Set(["A", "B"]));
    // A full pagination envelope, unlike the UGC moderation queue two bundles
    // over, which returns `{ total, items }` and echoes neither.
    expect(body).toMatchObject({ page: 1, pageSize: 20 });
  });

  it("narrows to the templates that apply to one content type", async () => {
    const mine = await laidOutType();
    const other = await laidOutType();
    await createTemplate({
      key: `k${uid()}`,
      name: "Mine",
      contentTypeId: mine.id,
      rows: [{ shape: "12" }],
    });
    await createTemplate({
      key: `k${uid()}`,
      name: "Theirs",
      contentTypeId: other.id,
      rows: [{ shape: "12" }],
    });

    const body = (await listTemplates(`?contentTypeId=${mine.id}`)).json() as {
      templates: Template[];
      total: number;
    };
    expect(body.total).toBe(1);
    expect(body.templates[0]!.name).toBe("Mine");
  });

  it("🔴 keeps the ones for any type, or by origin, and names the type of each (#222)", async () => {
    const type = await laidOutType();
    const make = (name: string, contentTypeId?: string) =>
      createTemplate({
        key: `k${uid()}`,
        name,
        ...(contentTypeId ? { contentTypeId } : {}),
        rows: [{ shape: "12" }],
      });
    await make("Mine", type.id);
    await make("Anywhere");
    const shipped = templateOf(await make("Shipped"));
    await prisma.layoutTemplate.update({ where: { id: shipped.id }, data: { isSeeded: true } });
    const names = async (query: string) => {
      const body = (await listTemplates(query)).json() as { templates: Template[]; total: number };
      expect(body.total).toBe(body.templates.length);
      return body.templates.map((template) => template.name);
    };
    expect(await names("?forAnyType=true")).toEqual(["Anywhere", "Shipped"]);
    expect(await names("?forAnyType=false")).toEqual(["Mine"]);
    expect(await names("?isSeeded=true")).toEqual(["Shipped"]);
    expect(await names("?isSeeded=false")).toEqual(["Anywhere", "Mine"]);
    // Together with the type and the search, each keeps narrowing.
    expect(await names(`?contentTypeId=${type.id}&forAnyType=false`)).toEqual(["Mine"]);
    expect(await names(`?contentTypeId=${type.id}&q=any`)).toEqual(["Anywhere"]);

    const rows = (await listTemplates()).json().templates as {
      name: string;
      contentTypeName: string | null;
    }[];
    expect(rows.map((row) => [row.name, row.contentTypeName])).toEqual([
      ["Anywhere", null],
      ["Mine", "Landing"],
      ["Shipped", null],
    ]);
  });

  it("refuses an out-of-range page and an undeclared filter", async () => {
    expectValidationError(await listTemplates("?page=0"), "page");
    expectValidationError(await listTemplates("?nope=1"), "nope");
  });

  it("answers an empty instance with an empty page, not a 404", async () => {
    const res = await listTemplates();
    expect(res.statusCode).toBe(200);
    expect((res.json() as { templates: unknown[]; total: number }).total).toBe(0);
  });

  it("hides a deleted template while its row survives", async () => {
    // The soft delete is what stops a re-seed resurrecting a preset the owner
    // threw away, so both halves matter: gone from the API, remembered in the
    // table. Asserting only the first would let a hard delete pass here and
    // fail a release later on somebody else's machine.
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "Doomed" }));
    expect((await call("DELETE", `/admin/layout-templates/${created.id}`)).statusCode).toBe(204);

    expect((await listTemplates()).json<{ total: number }>().total).toBe(0);
    const row = await prisma.layoutTemplate.findUnique({ where: { id: created.id } });
    expect(row).not.toBeNull();
    expect(row!.deletedAt).not.toBeNull();
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    expectError(await call("GET", "/admin/layout-templates", { cookie: undefined }), 401);
    expectError(
      await call("GET", "/admin/layout-templates", { cookie: "access_token=garbage" }),
      401,
    );
    // `layout_templates.*` is its own catalogue resource rather than a verb on
    // content types (AC5), and the four verbs are separable there. They are not
    // separately GRANTABLE today — `content:manage` expands to
    // ["content.*", "content_types", "layout_templates", "links", "collections"]
    // — so a four-way verb sweep would be four tests of one grant. This is the
    // one boundary that exists, and it is the opposite failure to #691: reached
    // by exactly one capability rather than by none.
    expectError(
      await call("GET", "/admin/layout-templates", { cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });

  it("leaks no credential material", async () => {
    await createTemplate({ key: `k${uid()}`, name: "A", rows: [{ shape: "12" }] });
    expectNoPii((await listTemplates()).json());
  });
});

describe("POST /admin/layout-templates/ — a shape, authored once", () => {
  it("creates a two-row template and derives its columns", async () => {
    const res = await createTemplate({
      key: `k${uid()}`,
      name: "Marketing",
      rows: [{ shape: "12" }, { shape: "6-6" }],
    });
    expect(res.statusCode).toBe(201);
    const template = templateOf(res);
    expect(template.rows.map((r) => r.shape)).toEqual(["12", "6-6"]);
    expect(template.rows[1]!.columns.map((c) => c.width)).toEqual([6, 6]);
  });

  it("creates a template carrying a block with default data", async () => {
    const type = await laidOutType();
    const { blockTypeId, fieldKey } = await blockTypeWithField();
    const res = await createTemplate({
      key: `k${uid()}`,
      name: "With copy",
      contentTypeId: type.id,
      rows: [
        { shape: "12", columns: [{ blocks: [{ blockTypeId, data: { [fieldKey]: "Hello" } }] }] },
      ],
    });
    expect(res.statusCode).toBe(201);
    expect(templateOf(res).rows[0]!.columns[0]!.blocks[0]!.data).toMatchObject({
      [fieldKey]: "Hello",
    });
  });

  it("persists the whole tree, readable back through GET /{id}", async () => {
    const created = templateOf(
      await createTemplate({ key: `k${uid()}`, name: "Marketing", rows: [{ shape: "8-4" }] }),
    );
    await expectPersisted(
      "layoutTemplate",
      { id: created.id },
      { name: "Marketing", isSeeded: false },
    );
    const read = templateOf(await getTemplate(created.id));
    expect(read.rows[0]!.columns.map((c) => c.width)).toEqual([8, 4]);
  });

  it("refuses a row shape outside the allow-list, naming the position", async () => {
    const res = await createTemplate({ key: `k${uid()}`, name: "X", rows: [{ shape: "5-7" }] });
    expectValidationError(res, "rows.0.shape");
    expect(res.body).toContain("6-6");
  });

  it("refuses a presentational property and a body missing its required fields", async () => {
    expectValidationError(
      await createTemplate({ key: `k${uid()}`, name: "X", background: "red" }),
      "background",
    );
    expectValidationError(await createTemplate({ name: "X" }), "key");
    expectValidationError(await createTemplate({ key: `k${uid()}` }), "name");
  });

  it("#977 — a duplicate key is a 409, the answer the sibling create gives", async () => {
    // `POST /admin/content-types` answers 409 CONFLICT for the same failure, and
    // this route declared 201/400/401/403/422 with no 409 at all — so the
    // generated document said a key collision could not happen here. The
    // pre-check itself is the better of the two strategies and stays: a
    // soft-deleted row holds its key, so checking first gives a message an
    // operator can act on where a raw constraint error would not. Only the class
    // moved.
    const key = `k${uid()}`;
    expect((await createTemplate({ key, name: "First" })).statusCode).toBe(201);
    const envelope = expectError(await createTemplate({ key, name: "Second" }), 409, "CONFLICT");
    expect(envelope.message).toContain(key);
    // Still no `details.fields`, and deliberately: 409 is not a field error.
    // A panel branches on the STATUS here — "that key is taken, suggest
    // another" — which is the whole reason the class matters.
    expect(envelope.details).toBeUndefined();
  });

  it("keeps a deleted template's key taken", async () => {
    // Deliberate, and the comment beside it says why: the key is unique in the
    // DATABASE, so reusing a soft-deleted preset's key would fail on the insert
    // with a constraint error rather than a message anybody can act on.
    const key = `k${uid()}`;
    const created = templateOf(await createTemplate({ key, name: "First" }));
    await call("DELETE", `/admin/layout-templates/${created.id}`);
    expectError(await createTemplate({ key, name: "Second" }), 409, "CONFLICT");
  });

  it("refuses a contentTypeId no content type has, naming the field (#932)", async () => {
    // 🔴 This was a 400 with no `details.fields` until #932. `contentTypeId` is
    // a word in the BODY — the template is what the path addresses — so it is a
    // 422 naming the field, per `docs/api-contract-standards.md` §1. The same
    // message key stays a 404 on the thirteen sites where a path addresses the
    // type itself, which `named-reference-refusals.test.ts` pins as the control.
    const envelope = expectError(
      await createTemplate({ key: `k${uid()}`, name: "X", contentTypeId: MISSING }),
      422,
      "VALIDATION_FAILED",
    );
    expect(envelope.details?.fields).toHaveProperty("contentTypeId");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const p = { payload: { key: `k${uid()}`, name: "X" } };
    expectError(await call("POST", "/admin/layout-templates", { ...p, cookie: undefined }), 401);
    expectError(
      await call("POST", "/admin/layout-templates", { ...p, cookie: "access_token=garbage" }),
      401,
    );
    expectError(
      await call("POST", "/admin/layout-templates", { ...p, cookie: outsider.cookie }),
      403,
      "FORBIDDEN",
    );
  });
});

describe("GET /admin/layout-templates/{id} — the whole tree, including captured words", () => {
  it("returns the rows, columns and widths", async () => {
    const created = templateOf(
      await createTemplate({
        key: `k${uid()}`,
        name: "Marketing",
        rows: [{ shape: "12" }, { shape: "9-3" }],
      }),
    );
    const res = await getTemplate(created.id);
    expect(res.statusCode).toBe(200);
    const template = templateOf(res);
    expect(template.rows.map((r) => r.shape)).toEqual(["12", "9-3"]);
    expect(template.rows[1]!.columns.map((c) => c.width)).toEqual([9, 3]);
  });

  it("returns a block's default data", async () => {
    const { blockTypeId, fieldKey } = await blockTypeWithField();
    const created = templateOf(
      await createTemplate({
        key: `k${uid()}`,
        name: "With copy",
        rows: [
          { shape: "12", columns: [{ blocks: [{ blockTypeId, data: { [fieldKey]: "Hello" } }] }] },
        ],
      }),
    );
    expect(
      templateOf(await getTemplate(created.id)).rows[0]!.columns[0]!.blocks[0]!.data,
    ).toMatchObject({ [fieldKey]: "Hello" });
  });

  it("answers 404 for an unknown id and for a deleted template", async () => {
    expectError(await getTemplate(MISSING), 404, "NOT_FOUND");
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "Doomed" }));
    await call("DELETE", `/admin/layout-templates/${created.id}`);
    expectError(await getTemplate(created.id), 404, "NOT_FOUND");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "A" }));
    const at = `/admin/layout-templates/${created.id}`;
    expectError(await call("GET", at, { cookie: undefined }), 401);
    expectError(await call("GET", at, { cookie: "access_token=garbage" }), 401);
    expectError(await call("GET", at, { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });

  it("leaks no credential material", async () => {
    const created = templateOf(
      await createTemplate({ key: `k${uid()}`, name: "A", rows: [{ shape: "12" }] }),
    );
    expectNoPii((await getTemplate(created.id)).json());
  });
});

describe("PATCH /admin/layout-templates/{id} — labels and applicability, never structure", () => {
  it("renames a template", async () => {
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "Before" }));
    const res = await call("PATCH", `/admin/layout-templates/${created.id}`, {
      payload: { name: "After" },
    });
    expect(res.statusCode).toBe(200);
    expect(templateOf(res).name).toBe("After");
    await expectPersisted("layoutTemplate", { id: created.id }, { name: "After" });
  });

  it("unpins a template from its content type", async () => {
    const type = await laidOutType();
    const created = templateOf(
      await createTemplate({ key: `k${uid()}`, name: "Pinned", contentTypeId: type.id }),
    );
    const res = await call("PATCH", `/admin/layout-templates/${created.id}`, {
      payload: { contentTypeId: null },
    });
    expect(res.statusCode).toBe(200);
    expect(templateOf(res).contentTypeId).toBeNull();
  });

  it("🔴 cannot change the structure at all — `rows` is not a field here", async () => {
    // This is the one-time-copy guarantee in its strongest form. AC1 asks that
    // editing a template leave pages built from it byte-identical, and the usual
    // way to satisfy that is for the apply code to copy rather than link. Here
    // there is a second, structural reason: there is no structure edit to
    // propagate, so a live-linked implementation would need an endpoint that
    // does not exist.
    const created = templateOf(
      await createTemplate({ key: `k${uid()}`, name: "Fixed", rows: [{ shape: "12" }] }),
    );
    expectValidationError(
      await call("PATCH", `/admin/layout-templates/${created.id}`, {
        payload: { rows: [{ shape: "6-6" }] },
      }),
      "rows",
    );
    expect(templateOf(await getTemplate(created.id)).rows.map((r) => r.shape)).toEqual(["12"]);
  });

  it("refuses an empty name and a contentTypeId no type has", async () => {
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "A" }));
    expectValidationError(
      await call("PATCH", `/admin/layout-templates/${created.id}`, { payload: { name: "" } }),
      "name",
    );
    // A 400 with no field until #932; `contentTypeId` is a body word, so 422.
    expectFieldValidationError(
      await call("PATCH", `/admin/layout-templates/${created.id}`, {
        payload: { contentTypeId: MISSING },
      }),
      "contentTypeId",
    );
  });

  it("answers 404 for an unknown id and for a deleted template", async () => {
    const p = { payload: { name: "X" } };
    expectError(await call("PATCH", `/admin/layout-templates/${MISSING}`, p), 404, "NOT_FOUND");
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "Doomed" }));
    await call("DELETE", `/admin/layout-templates/${created.id}`);
    expectError(await call("PATCH", `/admin/layout-templates/${created.id}`, p), 404, "NOT_FOUND");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "A" }));
    const at = `/admin/layout-templates/${created.id}`;
    const p = { payload: { name: "X" } };
    expectError(await call("PATCH", at, { ...p, cookie: undefined }), 401);
    expectError(await call("PATCH", at, { ...p, cookie: "access_token=garbage" }), 401);
    expectError(await call("PATCH", at, { ...p, cookie: outsider.cookie }), 403, "FORBIDDEN");
  });
});

describe("DELETE /admin/layout-templates/{id} — soft, and the soft part is the point", () => {
  it("removes a template from the API and leaves the row behind", async () => {
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "Doomed" }));
    expect((await call("DELETE", `/admin/layout-templates/${created.id}`)).statusCode).toBe(204);

    expectError(await getTemplate(created.id), 404, "NOT_FOUND");
    expect((await listTemplates()).json<{ total: number }>().total).toBe(0);
    const row = await prisma.layoutTemplate.findUnique({ where: { id: created.id } });
    expect(row, "the row must survive, or a re-seed resurrects the preset").not.toBeNull();
    expect(row!.deletedAt).not.toBeNull();
  });

  it("answers 404 the second time — gone is gone, not a silent 204", async () => {
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "Doomed" }));
    expect((await call("DELETE", `/admin/layout-templates/${created.id}`)).statusCode).toBe(204);
    expectError(await call("DELETE", `/admin/layout-templates/${created.id}`), 404, "NOT_FOUND");
  });

  it("answers 404 for an id no template has", async () => {
    expectError(await call("DELETE", `/admin/layout-templates/${MISSING}`), 404, "NOT_FOUND");
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const created = templateOf(await createTemplate({ key: `k${uid()}`, name: "A" }));
    const at = `/admin/layout-templates/${created.id}`;
    expectError(await call("DELETE", at, { cookie: undefined }), 401);
    expectError(await call("DELETE", at, { cookie: "access_token=garbage" }), 401);
    expectError(await call("DELETE", at, { cookie: outsider.cookie }), 403, "FORBIDDEN");
  });
});

describe("POST /admin/layout-templates/capture — a shape, and only ever a shape (#976)", () => {
  it("captures the structure and none of the words by default", async () => {
    const page = await pageWithContent("SOURCE COPY");
    const res = await call("POST", "/admin/layout-templates/capture", {
      payload: { entryId: page.entry.id, key: `k${uid()}`, name: "Shape only" },
    });
    expect(res.statusCode).toBe(201);
    const template = templateOf(res);
    expect(template.rows.map((r) => r.shape)).toEqual(["12"]);
    expect(template.rows[0]!.columns[0]!.blocks[0]!.blockTypeId).toBe(page.blockTypeId);
    expect(res.body).not.toContain("SOURCE COPY");
  });

  it("refuses `includeData`, and carries no words when one is sent anyway (#976)", async () => {
    // The flag is gone from the schema, which is `additionalProperties: false`,
    // so sending it is a 400 rather than a silently ignored field — an editor
    // who used it learns that it stopped existing instead of getting a template
    // that quietly lost the content they asked for.
    const page = await pageWithContent("SOURCE COPY");
    expectValidationError(
      await call("POST", "/admin/layout-templates/capture", {
        payload: { entryId: page.entry.id, key: `k${uid()}`, name: "With copy", includeData: true },
      }),
      "includeData",
    );
    // And the shape a capture DOES produce carries no data at all.
    const res = await call("POST", "/admin/layout-templates/capture", {
      payload: { entryId: page.entry.id, key: `k${uid()}`, name: "Shape" },
    });
    expect(res.statusCode).toBe(201);
    expect(templateOf(res).rows[0]!.columns[0]!.blocks[0]!.data).toBeNull();
    expect(res.body).not.toContain("SOURCE COPY");
  });

  it("round-trips: capture, apply to a fresh entry, source unchanged", async () => {
    const page = await pageWithContent("SOURCE COPY");
    const captured = templateOf(
      await call("POST", "/admin/layout-templates/capture", {
        payload: { entryId: page.entry.id, key: `k${uid()}`, name: "Shape only" },
      }),
    );
    const fresh = await entryOf(page.type.id);

    const applied = await call("POST", `/admin/entries/${fresh.id}/layout/apply`, {
      payload: { templateId: captured.id },
    });
    expect(applied.statusCode).toBe(200);

    const freshRows = (await call("GET", `/admin/entries/${fresh.id}/rows`)).json() as {
      rows: { shape: string; columns: { width: number }[] }[];
    };
    const sourceRows = (await call("GET", `/admin/entries/${page.entry.id}/rows`)).json() as {
      rows: { shape: string; columns: { width: number }[] }[];
    };
    expect(freshRows.rows.map((r) => r.shape)).toEqual(sourceRows.rows.map((r) => r.shape));
    expect(await prisma.entryBlock.count({ where: { parentEntryId: page.entry.id } })).toBe(1);
  });

  it("#976 — a capture reaching an unrelated organisation carries no words to leak", async () => {
    // `LayoutTemplate` is `global_` on the stated reason that "the template
    // holds no organisation's data". That was false while a capture could copy
    // one; it is true by construction now, and this is the case that says so.
    // The template is still instance-wide and still readable by a stranger —
    // that is the DESIGN, and asserting the read succeeds is what keeps this
    // from silently becoming a test of something else.
    const page = await pageWithContent("BETA-CONFIDENTIAL-PRICING");
    const captured = templateOf(
      await call("POST", "/admin/layout-templates/capture", {
        payload: { entryId: page.entry.id, key: `k${uid()}`, name: "Shape only" },
      }),
    );

    const stranger = await editorOfAnotherTenant();
    const read = await call("GET", `/admin/layout-templates/${captured.id}`, {
      cookie: undefined,
      headers: stranger.headers,
    });
    expect(read.statusCode).toBe(200);
    expect(read.body).not.toContain("BETA-CONFIDENTIAL-PRICING");
  });

  it("refuses to capture another organisation's page", async () => {
    const stranger = await editorOfAnotherTenant();
    const beta = await prisma.organization.create({ data: { key: `beta${uid()}`, name: "Beta" } });
    const page = await pageWithContent("BETA-CONFIDENTIAL-PRICING", beta.id);
    // A template is the instance's, so a tenant's operator is refused before the
    // page is read at all (F-041): the answer says nothing about the page. This
    // used to be a 404 from the page's own organisation reach, which a tenant
    // can no longer get to.
    const refused = await call("POST", "/admin/layout-templates/capture", {
      payload: { entryId: page.entry.id, key: `k${uid()}`, name: "Stolen" },
      cookie: undefined,
      headers: stranger.headers,
    });
    expect(expectError(refused, 403, "FORBIDDEN").key).toBe("layout.templates_are_the_instances");
    expect(refused.body).not.toContain("BETA-CONFIDENTIAL-PRICING");
    expect(await prisma.layoutTemplate.count()).toBe(0);
  });

  it("404s capturing a page restricted to a role the instance's operator lacks", async () => {
    // The instance guard passes here, so the page's own reach is what answers:
    // a template must not copy what its author could not open.
    const page = await pageWithContent("RESTRICTED-PAGE-TEXT");
    const pinned = await prisma.role.create({
      data: { key: `vis_${uid()}`, name: "Editors", level: 40 },
    });
    await prisma.entry.update({
      where: { id: page.entry.id },
      data: { visibleToRoleIds: [pinned.id] },
    });
    const operator = await asAdminWithCapability(app, ["content:manage"]);

    const refused = await call("POST", "/admin/layout-templates/capture", {
      payload: { entryId: page.entry.id, key: `k${uid()}`, name: "Copied" },
      cookie: operator.cookie,
    });

    expectError(refused, 404, "NOT_FOUND");
    expect(refused.body).not.toContain("RESTRICTED-PAGE-TEXT");
    expect(await prisma.layoutTemplate.count()).toBe(0);
  });

  it("captures an empty page as an empty shape", async () => {
    const type = await laidOutType();
    const entry = await entryOf(type.id);
    const res = await call("POST", "/admin/layout-templates/capture", {
      payload: { entryId: entry.id, key: `k${uid()}`, name: "Empty" },
    });
    expect(res.statusCode).toBe(201);
    expect(templateOf(res).rows).toEqual([]);
  });

  it("refuses a missing entry, a flat content type and a taken key", async () => {
    const page = await pageWithContent("x");
    expectError(
      await call("POST", "/admin/layout-templates/capture", {
        payload: { entryId: MISSING, key: `k${uid()}`, name: "X" },
      }),
      404,
      "NOT_FOUND",
    );

    const flatType = await prisma.contentType.create({
      data: { key: `f${uid()}`, name: "Article", kind: "COLLECTION" },
    });
    const flat = await entryOf(flatType.id);
    expectError(
      await call("POST", "/admin/layout-templates/capture", {
        payload: { entryId: flat.id, key: `k${uid()}`, name: "X" },
      }),
      400,
      "BAD_REQUEST",
    );

    // 🔴 The second door on the same check (#977). `captureTemplateFromEntry`
    // calls `createLayoutTemplate`, so it loses at the same pre-check — and a
    // repair that lands on one of two callers because the issue named one is
    // wave 4's recurring finding. The route declared no 409 either.
    const key = `k${uid()}`;
    await createTemplate({ key, name: "Taken" });
    expectError(
      await call("POST", "/admin/layout-templates/capture", {
        payload: { entryId: page.entry.id, key, name: "X" },
      }),
      409,
      "CONFLICT",
    );
    expect(await prisma.layoutTemplate.count({ where: { key } })).toBe(1);
  });

  it("refuses a body missing its required fields", async () => {
    const page = await pageWithContent("x");
    expectValidationError(
      await call("POST", "/admin/layout-templates/capture", {
        payload: { entryId: page.entry.id, name: "X" },
      }),
      "key",
    );
  });

  it("answers 401 unauthenticated, 401 with a garbage token and 403 without the capability", async () => {
    const page = await pageWithContent("x");
    const at = "/admin/layout-templates/capture";
    const p = { payload: { entryId: page.entry.id, key: `k${uid()}`, name: "X" } };
    expectError(await call("POST", at, { ...p, cookie: undefined }), 401);
    expectError(await call("POST", at, { ...p, cookie: "access_token=garbage" }), 401);
    expectError(await call("POST", at, { ...p, cookie: outsider.cookie }), 403, "FORBIDDEN");
  });
});

describe("POST /admin/layout-templates/ — a layout template is the instance's to create, change and delete (F-041)", () => {
  // A template has no organisation: one row serves every organisation of the
  // instance, and a capture creates one. Acting in the root organisation, or
  // holding the permission with `:all_orgs`.
  async function tenant(scope: "" | "@all_orgs" = "") {
    const organization = await prisma.organization.create({
      data: { key: `org${uid()}`, name: "Tenant" },
    });
    return asOperatorIn(app, organization, [`content:manage${scope}` as "content:manage"]);
  }

  async function seeded() {
    const template = templateOf(await createTemplate({ key: `k${uid()}`, name: "Mine" }));
    const page = await pageWithContent("SOURCE COPY");
    return { template, page };
  }

  type Seed = Awaited<ReturnType<typeof seeded>>;
  const ROUTES: ReadonlyArray<
    readonly [string, (headers: Record<string, string>, s: Seed) => Promise<LightMyRequestResponse>]
  > = [
    [
      "POST /admin/layout-templates",
      (headers) =>
        app.inject({
          method: "POST",
          url: "/admin/layout-templates",
          headers,
          payload: { key: `k${uid()}`, name: "Theirs" },
        }),
    ],
    [
      "PATCH /admin/layout-templates/{id}",
      (headers, s) =>
        app.inject({
          method: "PATCH",
          url: `/admin/layout-templates/${s.template.id}`,
          headers,
          payload: { name: "Renamed" },
        }),
    ],
    [
      "DELETE /admin/layout-templates/{id}",
      (headers, s) =>
        app.inject({
          method: "DELETE",
          url: `/admin/layout-templates/${s.template.id}`,
          headers,
        }),
    ],
    [
      "POST /admin/layout-templates/capture",
      (headers, s) =>
        app.inject({
          method: "POST",
          url: "/admin/layout-templates/capture",
          headers,
          payload: { entryId: s.page.entry.id, key: `k${uid()}`, name: "Captured" },
        }),
    ],
  ];
  const rows = () => prisma.layoutTemplate.findMany({ orderBy: { key: "asc" } });

  it.each(ROUTES)(
    "refuses a tenant's operator on %s with 403, and changes nothing",
    async (_route, call) => {
      const s = await seeded();
      const before = await rows();
      const operator = await tenant();
      const res = await call(operator.headers, s);
      expect(expectError(res, 403, "FORBIDDEN").key).toBe("layout.templates_are_the_instances");
      expect(await rows()).toEqual(before);
    },
  );

  it.each(ROUTES)(
    "lets the instance's operator on %s: acting in the root",
    async (_route, call) => {
      const s = await seeded();
      const res = await call({ cookie: editor.cookie }, s);
      expect(res.statusCode, res.body.slice(0, 240)).toBeLessThan(300);
    },
  );

  it("lets a tenant's operator holding the permission `:all_orgs` rename one", async () => {
    const s = await seeded();
    const supervisor = await tenant("@all_orgs");
    const res = await ROUTES[1]![1](supervisor.headers, s);
    expect(res.statusCode, res.body.slice(0, 240)).toBe(200);
    await expectPersisted("layoutTemplate", { id: s.template.id }, { name: "Renamed" });
  });
});

describe("a write to a layout template is in the audit log (#341)", () => {
  it("🔴 create, capture, update and delete name the template and who did it; a refusal names nothing", async () => {
    const type = await laidOutType();
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "Home", slug: uid(), data: {} },
    });
    const made = templateOf(
      await call("POST", "/admin/layout-templates/", { payload: { key: "hero", name: "Hero" } }),
    );
    const captured = templateOf(
      await call("POST", "/admin/layout-templates/capture", {
        payload: { entryId: entry.id, key: "home", name: "Home" },
      }),
    );
    await call("PATCH", `/admin/layout-templates/${made.id}`, { payload: { name: "Big hero" } });
    await call("DELETE", `/admin/layout-templates/${made.id}`);
    // Taken, and gone: neither writes a row.
    await call("POST", "/admin/layout-templates/", { payload: { key: "home", name: "Again" } });
    await call("DELETE", `/admin/layout-templates/${made.id}`);

    const rows = await prisma.auditLog.findMany({
      where: { action: "layout_template.write" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((row) => [row.actorId, row.targetType, row.targetId, row.metadata])).toEqual([
      [editor.id, "layout_template", made.id, { operation: "create", key: "hero", name: "Hero" }],
      [
        editor.id,
        "layout_template",
        captured.id,
        { operation: "capture", key: "home", name: "Home", fromEntryId: entry.id },
      ],
      [
        editor.id,
        "layout_template",
        made.id,
        { operation: "update", key: "hero", name: "Big hero", fields: ["name"] },
      ],
      [
        editor.id,
        "layout_template",
        made.id,
        { operation: "delete", key: "hero", name: "Big hero" },
      ],
    ]);
  });
});
