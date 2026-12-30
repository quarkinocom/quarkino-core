import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The spec-form container: CRUD, the attachment it is the target of, and the
 * form-level translation (M30 T30.35, issue #604).
 *
 * The theme the issue names — a form in use by entries cannot be changed
 * carelessly — turns out to be true in three different ways at once, and the
 * mixture is the contract rather than a single rule:
 *
 *   · DEACTIVATING retires the template and keeps every value, so the entry's
 *     fill view goes empty and comes back;
 *   · DELETING cascades groups, keys and values and set-nulls the entry's form
 *     reference, so nothing survives to resolve to a missing key;
 *   · and neither prunes the entry's disable LISTS, which are `String[]`
 *     columns no foreign key can reach — so the spec read afterwards returns a
 *     payload its own write refuses (#885).
 *
 * Two rules already covered elsewhere are referenced rather than repeated: the
 * group/key CRUD and reorder belong to the sibling bundle, and
 * `test/integration/admin-spec-forms.test.ts` owns "attaches a form to a
 * content type via config.specFormKey (active only)".
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted, expectGone, expectRowCount } = await import("../../helpers/round-trip.js");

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

type Headers = Record<string, string | undefined>;

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const post = (headers: Headers, url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: "POST", url, headers, payload });
const patch = (headers: Headers, url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: "PATCH", url, headers, payload });
const put = (headers: Headers, url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: "PUT", url, headers, payload });
const del = (headers: Headers, url: string) => app.inject({ method: "DELETE", url, headers });

/** An admin whose capability set cannot reach spec templates at all. */
async function otherAdmin(): Promise<Headers> {
  const admin = await asAdminWithCapability(app, ["media:manage"]);
  return { cookie: admin.cookie };
}

interface Form {
  id: string;
  key: string;
  H: Headers;
}

async function makeForm(H: Headers, payload: Record<string, unknown> = {}): Promise<Form> {
  const key = (payload.key as string) ?? `f-${unique()}`;
  const res = await post(H, "/admin/spec-forms", { key, name: "Technical data", ...payload });
  expect(res.statusCode, `form create failed: ${res.body.slice(0, 200)}`).toBe(201);
  return { id: res.json().form.id as string, key, H };
}

/** A group with two keys — the smallest template that can hold a value. */
async function fillForm(f: Form) {
  const group = (await post(f.H, `/admin/spec-forms/${f.id}/groups`, { name: "Main" })).json()
    .group;
  const keyUrl = `/admin/spec-forms/${f.id}/groups/${group.id}/keys`;
  const ram = (await post(f.H, keyUrl, { key: "ram", label: "RAM", type: "NUMBER" })).json().key;
  const cpu = (await post(f.H, keyUrl, { key: "cpu", label: "CPU", type: "TEXT" })).json().key;
  return { group, ram, cpu };
}

/** A routable content type resolving `formKey`, plus one published entry of it. */
async function attachedEntry(H: Headers, formKey: string) {
  const typeKey = `ph-${unique()}`;
  const type = (
    await post(H, "/admin/content-types", {
      key: typeKey,
      name: "Phone",
      kind: "COLLECTION",
      isRoutable: true,
    })
  ).json().contentType;
  expect(
    (await patch(H, `/admin/content-types/${type.id}`, { config: { specFormKey: formKey } }))
      .statusCode,
  ).toBe(200);
  const slug = `e-${unique()}`;
  const entry = (
    await post(H, "/admin/entries", {
      contentTypeId: type.id,
      title: "Phone one",
      slug,
      data: {},
    })
  ).json().entry;
  return { typeKey, typeId: type.id as string, entryId: entry.id as string, slug };
}

const publicSheet = (typeKey: string, slug: string, query = "") =>
  app.inject({ method: "GET", url: `/content/${typeKey}/${slug}/specs${query}` });

// ---------------------------------------------------------------------------

describe("GET /admin/spec-forms/ — the templates, without their contents", () => {
  it("S1/S2 lists the records and carries no group tree on a row", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const first = await makeForm(H, { name: "Alpha" });
    await makeForm(H, { name: "Beta" });
    await fillForm(first);

    const res = await get(H, "/admin/spec-forms");
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(2);
    const row = res.json().forms.find((f: { id: string }) => f.id === first.id);
    expect(row).toMatchObject({ key: first.key, name: "Alpha", isActive: true });
    expect(row.groups).toBeUndefined();
  });

  it("S3/S4 answers an empty instance and pages a full one", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const empty = await get(H, "/admin/spec-forms");
    expect(empty.json().forms).toEqual([]);
    expect(empty.json().total).toBe(0);

    for (const name of ["a", "b", "c"]) await makeForm(H, { name });
    const page2 = await get(H, "/admin/spec-forms?page=2&pageSize=2");
    expect(page2.json().forms).toHaveLength(1);
    expect(page2.json().total).toBe(3);
  });

  it("S5 sorts by the contract's keys and refuses what it does not declare", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const a = await makeForm(H, { key: `aaa-${unique()}` });
    const z = await makeForm(H, { key: `zzz-${unique()}` });

    const desc = await get(H, "/admin/spec-forms?sort=-key");
    expect(desc.json().forms.map((f: { id: string }) => f.id)).toEqual([z.id, a.id]);
    expectValidationError(await get(H, "/admin/spec-forms?sort=nope"), "sort");
    expectValidationError(await get(H, "/admin/spec-forms?order=asc"), "order");
  });

  it("S6/S7/S8 keeps a retired template listed, and is closed to everyone else", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    expect((await patch(H, `/admin/spec-forms/${f.id}`, { isActive: false })).statusCode).toBe(200);

    // Deactivating is how a template is retired; hiding it from the list would
    // hide the only way to bring it back.
    expect(
      (await get(H, "/admin/spec-forms")).json().forms.map((x: { id: string }) => x.id),
    ).toContain(f.id);

    expectError(await get({}, "/admin/spec-forms"), 401);
    expectError(await get(GARBAGE, "/admin/spec-forms"), 401);
    expectError(await get(await otherAdmin(), "/admin/spec-forms"), 403);
  });
});

describe("POST /admin/spec-forms/ — the key is the join, and it cannot be corrected later", () => {
  it("S1/S2/S6 creates an active and a retired template, both usable and empty", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    const active = await makeForm(H, { description: "Phones" });
    await expectPersisted(
      "specForm",
      { id: active.id },
      {
        key: active.key,
        isActive: true,
        description: "Phones",
      },
    );

    const retired = await makeForm(H, { isActive: false });
    await expectPersisted("specForm", { id: retired.id }, { isActive: false });

    // An empty template is a state every form passes through, and the one a
    // fixture is least likely to produce.
    const detail = await get(H, `/admin/spec-forms/${active.id}`);
    expect(detail.statusCode).toBe(200);
    expect(detail.json().form.groups).toEqual([]);
  });

  it("S3 refuses a duplicate key and leaves one row", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);

    expectError(await post(H, "/admin/spec-forms", { key: f.key, name: "Rival" }), 409, "CONFLICT");
    await expectRowCount("specForm", { key: f.key }, 1);
  });

  it("S4/S5 refuses a malformed key and a body missing either required field", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };

    expectValidationError(
      await post(H, "/admin/spec-forms", { key: "Has Spaces", name: "X" }),
      "key",
    );
    expectValidationError(await post(H, "/admin/spec-forms", { key: `k-${unique()}` }), "name");
    expectValidationError(await post(H, "/admin/spec-forms", { name: "X" }), "key");
    await expectRowCount("specForm", {}, 0);
  });

  it("S7/S8/S9 is closed to anonymous, garbage and wrong-capability callers, and audits a create", async () => {
    const { cookie } = await asAdmin(app);
    const body = { key: `k-${unique()}`, name: "X" };

    expectError(await post({}, "/admin/spec-forms", body), 401);
    expectError(await post(GARBAGE, "/admin/spec-forms", body), 401);
    expectError(await post(await otherAdmin(), "/admin/spec-forms", body), 403);
    await expectRowCount("specForm", {}, 0);

    const f = await makeForm({ cookie });
    await expectPersisted("auditLog", { action: "spec_form.create", targetId: f.id }, {});
  });

  it("S10 cannot attach one form to one type twice — the join is a scalar (AC4)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const world = await attachedEntry(H, f.key);

    // There is no attach endpoint anywhere; a type attaches a form by writing
    // `config.specFormKey`, so a duplicate attachment is not a state the model
    // can hold. The criterion is satisfied by construction, and this asserts it
    // through the endpoint that actually does the attaching.
    const again = await patch(H, `/admin/content-types/${world.typeId}`, {
      config: { specFormKey: f.key },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().contentType.config).toEqual({ specFormKey: f.key });
    await expectPersisted("contentType", { id: world.typeId }, { config: { specFormKey: f.key } });
  });
});

describe("GET /admin/spec-forms/{id} — two assemblies of one template, told apart by one boolean", () => {
  it("S1/S2 assembles groups and keys in sortOrder, and answers an empty template", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const { group } = await fillForm(f);
    const second = (await post(H, `/admin/spec-forms/${f.id}/groups`, { name: "Extra" })).json()
      .group;

    const res = await get(H, `/admin/spec-forms/${f.id}`);
    expect(res.statusCode).toBe(200);
    // A spec sheet is read top to bottom, so order is part of the answer.
    expect(res.json().form.groups.map((g: { id: string }) => g.id)).toEqual([group.id, second.id]);
    expect(res.json().form.groups[0].keys.map((k: { key: string }) => k.key)).toEqual([
      "ram",
      "cpu",
    ]);

    const bare = await makeForm(H);
    expect((await get(H, `/admin/spec-forms/${bare.id}`)).json().form.groups).toEqual([]);
  });

  it("S3 shows a deactivated key that the public sheet omits", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const { group, ram, cpu } = await fillForm(f);
    const world = await attachedEntry(H, f.key);
    await put(H, `/admin/entries/${world.entryId}/specs`, {
      values: { [ram.id]: 16, [cpu.id]: "M4" },
    });
    await post(H, `/admin/entries/${world.entryId}/publish`);

    expect(
      (
        await patch(H, `/admin/spec-forms/${f.id}/groups/${group.id}/keys/${cpu.id}`, {
          isActive: false,
        })
      ).statusCode,
    ).toBe(200);

    // Same assembler, opposite `activeOnly` — each assertion alone is
    // consistent with the wrong rule.
    const admin = await get(H, `/admin/spec-forms/${f.id}`);
    expect(admin.json().form.groups[0].keys.map((k: { key: string }) => k.key)).toEqual([
      "ram",
      "cpu",
    ]);
    const sheet = await publicSheet(world.typeKey, world.slug);
    expect(sheet.json().groups[0].keys.map((k: { key: string }) => k.key)).toEqual(["ram"]);
  });

  it("S4/S5/S6 404s an unknown id and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);

    expectError(await get(H, `/admin/spec-forms/${MISSING}`), 404, "NOT_FOUND");
    expectError(await get({}, `/admin/spec-forms/${f.id}`), 401);
    expectError(await get(GARBAGE, `/admin/spec-forms/${f.id}`), 401);
    expectError(await get(await otherAdmin(), `/admin/spec-forms/${f.id}`), 403);
  });
});

describe("PATCH /admin/spec-forms/{id} — retirement, not detachment", () => {
  it("S1/S8 edits the name and description, leaves the key, and audits it", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);

    const res = await patch(H, `/admin/spec-forms/${f.id}`, {
      name: "Renamed",
      description: "Now with a description",
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "specForm",
      { id: f.id },
      {
        name: "Renamed",
        description: "Now with a description",
        key: f.key,
      },
    );
    await expectPersisted("auditLog", { action: "spec_form.update", targetId: f.id }, {});
  });

  it("S2 refuses a key change and leaves the row identical in every field", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H, { name: "Before" });
    const before = await prisma.specForm.findUniqueOrThrow({ where: { id: f.id } });

    // The schema lists three properties and closes the object, with the reason
    // written above it — the rule and its enforcement in one place.
    expectValidationError(
      await patch(H, `/admin/spec-forms/${f.id}`, { key: "renamed", name: "After" }),
      "key",
    );

    const after = await prisma.specForm.findUniqueOrThrow({ where: { id: f.id } });
    expect({ ...after, updatedAt: null }).toEqual({ ...before, updatedAt: null });
  });

  it("S3/S4 retires a template and brings it back with every value intact", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const { ram, cpu } = await fillForm(f);
    const world = await attachedEntry(H, f.key);
    expect(
      (
        await put(H, `/admin/entries/${world.entryId}/specs`, {
          values: { [ram.id]: 16, [cpu.id]: "M4" },
        })
      ).statusCode,
    ).toBe(200);
    await expectRowCount("specValue", { entryId: world.entryId }, 2);

    expect((await patch(H, `/admin/spec-forms/${f.id}`, { isActive: false })).statusCode).toBe(200);

    // The type still points at it; the resolver stops finding it.
    const retired = await get(H, `/admin/entries/${world.entryId}/specs`);
    expect(retired.json()).toMatchObject({ formKey: null, form: null });
    expectError(
      await put(H, `/admin/entries/${world.entryId}/specs`, { values: {} }),
      400,
      "BAD_REQUEST",
    );
    // The values were never touched — that is what makes this retirement.
    await expectRowCount("specValue", { entryId: world.entryId }, 2);

    expect((await patch(H, `/admin/spec-forms/${f.id}`, { isActive: true })).statusCode).toBe(200);
    const back = await get(H, `/admin/entries/${world.entryId}/specs`);
    expect(back.json().formKey).toBe(f.key);
    expect(back.json().values).toEqual({ [ram.id]: 16, [cpu.id]: "M4" });
  });

  it("S5/S6/S7 404s an unknown id and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H, { name: "Before" });

    expectError(await patch(H, `/admin/spec-forms/${MISSING}`, { name: "X" }), 404, "NOT_FOUND");
    expectError(await patch({}, `/admin/spec-forms/${f.id}`, { name: "X" }), 401);
    expectError(await patch(GARBAGE, `/admin/spec-forms/${f.id}`, { name: "X" }), 401);
    expectError(await patch(await otherAdmin(), `/admin/spec-forms/${f.id}`, { name: "X" }), 403);
    await expectPersisted("specForm", { id: f.id }, { name: "Before" });
  });
});

describe("DELETE /admin/spec-forms/{id} — three rules at once, and the one that is missing", () => {
  it("S1/S2/S3 cascades groups, keys and values, set-nulls the reference, and leaves the entry", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const { group, ram, cpu } = await fillForm(f);
    const world = await attachedEntry(H, f.key);
    await put(H, `/admin/entries/${world.entryId}/specs`, {
      values: { [ram.id]: 16, [cpu.id]: "M4" },
    });
    await post(H, `/admin/entries/${world.entryId}/publish`);
    await expectRowCount("specValue", { entryId: world.entryId }, 2);
    // Warm the public structure cache before the delete.
    expect((await publicSheet(world.typeKey, world.slug)).json().formKey).toBe(f.key);

    expect((await del(H, `/admin/spec-forms/${f.id}`)).statusCode).toBe(204);

    // AC1's words: no value survives to resolve to a missing key.
    await expectGone("specForm", { id: f.id });
    await expectGone("specGroup", { id: group.id });
    await expectRowCount("specKey", { id: { in: [ram.id, cpu.id] } }, 0);
    await expectRowCount("specValue", { entryId: world.entryId }, 0);
    await expectPersisted("entrySpec", { entryId: world.entryId }, { specFormId: null });
    await expectPersisted("entry", { id: world.entryId }, {});

    // The withdrawn template degrades to nulls rather than to a 500 …
    const view = await get(H, `/admin/entries/${world.entryId}/specs`);
    expect(view.statusCode).toBe(200);
    expect(view.json()).toMatchObject({ formKey: null, form: null, values: {} });
    // … on the public side too, immediately.
    const sheet = await publicSheet(world.typeKey, world.slug);
    expect(sheet.statusCode).toBe(200);
    expect(sheet.json()).toMatchObject({ formKey: null, groups: [] });
  });

  it("S4/S5/S6/S7 404s a ghost and a repeat, and is closed to anonymous and wrong-capability callers", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const { ram } = await fillForm(f);

    expectError(await del(H, `/admin/spec-forms/${MISSING}`), 404, "NOT_FOUND");
    expectError(await del({}, `/admin/spec-forms/${f.id}`), 401);
    expectError(await del(GARBAGE, `/admin/spec-forms/${f.id}`), 401);
    expectError(await del(await otherAdmin(), `/admin/spec-forms/${f.id}`), 403);
    await expectPersisted("specKey", { id: ram.id }, {});

    expect((await del(H, `/admin/spec-forms/${f.id}`)).statusCode).toBe(204);
    expectError(await del(H, `/admin/spec-forms/${f.id}`), 404, "NOT_FOUND");
  });

  it("S8 prunes the entry's disable lists so the spec read stays writable (#885)", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const { ram, cpu } = await fillForm(f);
    const world = await attachedEntry(H, f.key);
    // 🔴 A SECOND group, because `fillForm`'s only group holds `ram`. Disabling
    // it while answering `ram` is the contradiction #869 refuses, and this
    // scenario is about pruning — not about that.
    const other = (await post(H, `/admin/spec-forms/${f.id}/groups`, { name: "Other" })).json()
      .group;
    await post(H, `/admin/spec-forms/${f.id}/groups/${other.id}/keys`, {
      key: "gpu",
      label: "GPU",
      type: "TEXT",
    });
    const filled = await put(H, `/admin/entries/${world.entryId}/specs`, {
      values: { [ram.id]: 16 },
      disabledKeyIds: [cpu.id],
      disabledGroupIds: [other.id],
    });
    expect(filled.statusCode, filled.body.slice(0, 300)).toBe(200);

    expect((await del(H, `/admin/spec-forms/${f.id}`)).statusCode).toBe(204);

    // Both lists used to still name the deleted rows, the read returned them,
    // and a PUT of that exact payload was a 400 the operator could not act on.
    // The form delete reads its groups and their keys BEFORE deleting — the
    // cascade removes the rows the query would have found, so reading after
    // would prune nothing and look exactly like working.
    await expectPersisted(
      "entrySpec",
      { entryId: world.entryId },
      {
        disabledKeyIds: [],
        disabledGroupIds: [],
      },
    );
    // 🔴 The round trip after a FORM delete is a different claim from the one
    // after a group or key delete, and conflating them is how this scenario
    // nearly changed a deliberate contract. There is no form any more, so the
    // read says `formKey: null` and the write refuses — but it refuses for the
    // FORM reason, which the read stated in the same breath, and no longer for a
    // stale id the read handed over and the write would not take.
    const view = await get(H, `/admin/entries/${world.entryId}/specs`);
    expect(view.json().formKey).toBeNull();
    expect(view.json().disabledGroupIds).toEqual([]);
    expect(view.json().disabledKeyIds).toEqual([]);

    const back = await put(H, `/admin/entries/${world.entryId}/specs`, {
      values: view.json().values,
      disabledGroupIds: view.json().disabledGroupIds,
      disabledKeyIds: view.json().disabledKeyIds,
    });
    expectError(back, 400, "BAD_REQUEST");
    expect(
      back.json().error.key,
      "the refusal must be about the missing form, not a stale id",
    ).not.toMatch(/^spec\.disabled_(group|key)_unknown$/);
  });
});

describe("PUT /admin/spec-forms/{id}/translations/{locale} — stored, gated, and now read", () => {
  it("S1/S2/S3 stores both fields, and the public sheet serves them in the locale asked for", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H, { name: "Technical data" });
    const { ram } = await fillForm(f);
    const world = await attachedEntry(H, f.key);
    await put(H, `/admin/entries/${world.entryId}/specs`, { values: { [ram.id]: 16 } });
    await post(H, `/admin/entries/${world.entryId}/publish`);

    const res = await put(H, `/admin/spec-forms/${f.id}/translations/fa`, {
      name: "مشخصات فنی",
      description: "توضیح",
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted(
      "translation",
      { entityId: f.id, field: "name", locale: "fa" },
      {
        value: "مشخصات فنی",
      },
    );
    await expectPersisted(
      "translation",
      { entityId: f.id, field: "description", locale: "fa" },
      {
        value: "توضیح",
      },
    );

    // The admin write still echoes the BASE name — it answers with the form,
    // not with the translation it just stored — and the admin detail read does
    // the same. That half of #886 was never the defect.
    expect(res.json().form.name).toBe("Technical data");
    expect((await get(H, `/admin/spec-forms/${f.id}`)).json().form.name).toBe("Technical data");

    // The half that WAS the defect: the public sheet now carries the form's own
    // name, and in the locale that was asked for (#886). Before the repair it
    // carried no name in any language, so there was not even a base value for
    // the translation to fail to override.
    const base = await publicSheet(world.typeKey, world.slug);
    expect(base.json().formKey).toBe(f.key);
    expect(base.json().name).toBe("Technical data");
    expect(base.json().description).toBe(null);

    // `?locale=fa` needs a Persian sister of the ENTRY: the sheet is reached
    // through the entry and the entry is resolved per locale, so asking for it
    // without one asserts a 404 and calls it coverage.
    const faSlug = `fa-${world.slug}`;
    const sister = await post(H, "/admin/entries", {
      contentTypeId: world.typeId,
      title: "گوشی یک",
      slug: faSlug,
      locale: "fa",
      translationOf: world.entryId,
      data: {},
    });
    expect(sister.statusCode).toBe(201);
    await put(H, `/admin/entries/${sister.json().entry.id}/specs`, { values: { [ram.id]: 16 } });
    await post(H, `/admin/entries/${sister.json().entry.id}/publish`);

    const fa = await publicSheet(world.typeKey, faSlug, "?locale=fa");
    expect(fa.statusCode).toBe(200);
    expect(fa.json().name).toBe("مشخصات فنی");
    expect(fa.json().description).toBe("توضیح");
  });

  it("S3b falls back to the base value for a locale with no translation", async () => {
    // The other half of AC2, and the one a reader-wiring task gets wrong: a
    // locale nobody has translated must answer the BASE name, never an empty
    // string and never the requested locale's absence rendered as `null`.
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H, { name: "Technical data" });
    const { ram } = await fillForm(f);
    const world = await attachedEntry(H, f.key);
    await put(H, `/admin/entries/${world.entryId}/specs`, { values: { [ram.id]: 16 } });
    await post(H, `/admin/entries/${world.entryId}/publish`);
    await put(H, `/admin/spec-forms/${f.id}/translations/fa`, { name: "مشخصات فنی" });

    // English has no row of its own; the base column answers.
    const sheet = await publicSheet(world.typeKey, world.slug, "?locale=en");
    expect(sheet.statusCode).toBe(200);
    expect(sheet.json().name).toBe("Technical data");
  });

  it("S4 writes one field without disturbing the other", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const url = `/admin/spec-forms/${f.id}/translations/fa`;

    await put(H, url, { name: "مشخصات فنی" });
    await put(H, url, { description: "توضیح" });
    await expectPersisted(
      "translation",
      { entityId: f.id, field: "name", locale: "fa" },
      {
        value: "مشخصات فنی",
      },
    );
    await expectRowCount("translation", { entityId: f.id, locale: "fa" }, 2);
  });

  it("S5/S6 refuses a locale the instance does not offer, and no-ops an empty body", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const base = `/admin/spec-forms/${f.id}/translations`;

    const de = await put(H, `${base}/de`, { name: "Technische Daten" });
    expect(expectError(de, 422, "VALIDATION_FAILED").details?.fields).toHaveProperty("locale");
    await expectRowCount("translation", { entityId: f.id }, 0);

    expect((await put(H, `${base}/fa`, {})).statusCode).toBe(200);
    await expectRowCount("translation", { entityId: f.id }, 0);
  });

  it("S7/S8/S9/S10 404s a ghost, is closed to the rest, and leaks nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const f = await makeForm(H);
    const url = `/admin/spec-forms/${f.id}/translations/fa`;
    const body = { name: "مشخصات فنی" };

    expectError(
      await put(H, `/admin/spec-forms/${MISSING}/translations/fa`, body),
      404,
      "NOT_FOUND",
    );
    expectError(await put({}, url, body), 401);
    expectError(await put(GARBAGE, url, body), 401);
    expectError(await put(await otherAdmin(), url, body), 403);
    await expectRowCount("translation", { entityId: f.id }, 0);

    expectNoPii((await put(H, url, body)).json());
  });
});
