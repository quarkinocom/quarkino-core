import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T15.4 — entry spec authoring: term-first form resolution, values, per-entry
// disable, membership + type validation, transactional replace.

describe("entry spec authoring (T15.4)", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const put = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url, headers: H(), payload });
  const get = (url: string) => app.inject({ method: "GET", url, headers: H() });

  /** A spec form with one group holding two keys (a NUMBER + a BOOLEAN). */
  async function makeForm(key: string) {
    const form = (await post("/admin/spec-forms", { key, name: key })).json().form;
    const group = (await post(`/admin/spec-forms/${form.id}/groups`, { name: "Main" })).json()
      .group;
    const ram = (
      await post(`/admin/spec-forms/${form.id}/groups/${group.id}/keys`, {
        key: "ram",
        label: "RAM",
        type: "NUMBER",
        unit: "GB",
        config: { min: 1, max: 64 },
      })
    ).json().key;
    const fiveG = (
      await post(`/admin/spec-forms/${form.id}/groups/${group.id}/keys`, {
        key: "five_g",
        label: "5G",
        type: "BOOLEAN",
      })
    ).json().key;
    return { form, group, ram, fiveG };
  }

  async function makePhoneType(specFormKey?: string) {
    const type = (
      await post("/admin/content-types", { key: "phone", name: "Phone", kind: "COLLECTION" })
    ).json().contentType;
    if (specFormKey) {
      await app.inject({
        method: "PATCH",
        url: `/admin/content-types/${type.id}`,
        headers: H(),
        payload: { config: { specFormKey } },
      });
    }
    return type;
  }

  const createEntry = (contentTypeId: string, slug: string) =>
    post("/admin/entries", { contentTypeId, title: slug, slug, data: {} }).then(
      (r) => r.json().entry,
    );

  it("resolves the term's form first, then the type default", async () => {
    const typeForm = await makeForm("type-form");
    const termForm = await makeForm("term-form");
    const type = await makePhoneType("type-form");

    const tax = (await post("/admin/taxonomies", { key: "cat", name: "Cat" })).json().taxonomy;
    const term = (
      await post(`/admin/taxonomies/${tax.id}/terms`, {
        name: "Phones",
        slug: "phones",
        specFormId: termForm.form.id,
      })
    ).json().term;

    // entry WITH the term → term's form wins
    const withTerm = await createEntry(type.id, "a");
    await put(`/admin/entries/${withTerm.id}/terms`, { termIds: [term.id] });
    expect((await get(`/admin/entries/${withTerm.id}/specs`)).json().formKey).toBe("term-form");

    // entry WITHOUT a term → falls back to the type default
    const noTerm = await createEntry(type.id, "b");
    expect((await get(`/admin/entries/${noTerm.id}/specs`)).json().formKey).toBe("type-form");
    void typeForm;
  });

  it("round-trips values and persists per-entry group/key disable", async () => {
    const { form, group, ram, fiveG } = await makeForm("f");
    const type = await makePhoneType("f");
    const entry = await createEntry(type.id, "x");

    // 🔴 This used to send a value for `fiveG` AND disable it, and assert that
    // the stored state held both (#869 AC2). It is a 400 now: the stored state
    // can only hold one of the two, and picking one by precedence is a guess
    // about which half the operator meant.
    const contradiction = await put(`/admin/entries/${entry.id}/specs`, {
      values: { [ram.id]: 8, [fiveG.id]: true },
      disabledGroupIds: [],
      disabledKeyIds: [fiveG.id],
    });
    expect(contradiction.statusCode).toBe(400);
    expect(JSON.stringify(contradiction.json())).toContain(fiveG.id);

    const res = await put(`/admin/entries/${entry.id}/specs`, {
      values: { [ram.id]: 8 },
      disabledGroupIds: [],
      disabledKeyIds: [fiveG.id],
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const view = res.json();
    expect(view.values).toMatchObject({ [ram.id]: 8 });
    expect(view.values[fiveG.id]).toBeUndefined();
    expect(view.disabledKeyIds).toEqual([fiveG.id]);

    // re-GET reflects it; the snapshot form id is stored
    const view2 = (await get(`/admin/entries/${entry.id}/specs`)).json();
    expect(view2.values[ram.id]).toBe(8);
    expect((await prisma.entrySpec.findUnique({ where: { entryId: entry.id } }))?.specFormId).toBe(
      form.id,
    );

    // re-PUT with a smaller set + cleared disable fully replaces
    await put(`/admin/entries/${entry.id}/specs`, { values: { [ram.id]: 12 } });
    const view3 = (await get(`/admin/entries/${entry.id}/specs`)).json();
    expect(view3.values).toEqual({ [ram.id]: 12 });
    expect(view3.disabledKeyIds).toEqual([]);
    void group;
  });

  it("422s a value failing its key type and persists nothing", async () => {
    const { ram } = await makeForm("f");
    const type = await makePhoneType("f");
    const entry = await createEntry(type.id, "x");

    const res = await put(`/admin/entries/${entry.id}/specs`, { values: { [ram.id]: 999 } }); // > max
    expect(res.statusCode).toBe(422);
    expect(await prisma.specValue.count({ where: { entryId: entry.id } })).toBe(0);
  });

  it("400s a value or disable id that isn't in the resolved form", async () => {
    const { ram } = await makeForm("f");
    const type = await makePhoneType("f");
    const entry = await createEntry(type.id, "x");

    expect(
      (await put(`/admin/entries/${entry.id}/specs`, { values: { nope: 1 } })).statusCode,
    ).toBe(400);
    expect(
      (await put(`/admin/entries/${entry.id}/specs`, { values: {}, disabledGroupIds: ["ghost"] }))
        .statusCode,
    ).toBe(400);
    expect(
      (await put(`/admin/entries/${entry.id}/specs`, { values: {}, disabledKeyIds: ["ghost"] }))
        .statusCode,
    ).toBe(400);
    void ram;
  });

  it("400s when no spec form applies to the entry", async () => {
    const type = await makePhoneType(); // no default, no term
    const entry = await createEntry(type.id, "x");
    expect((await put(`/admin/entries/${entry.id}/specs`, { values: {} })).statusCode).toBe(400);
    // GET still works, returning a null form
    expect((await get(`/admin/entries/${entry.id}/specs`)).json().form).toBeNull();
  });

  it("guards the endpoints (401 without a token, 403 for a non-content admin)", async () => {
    const { form } = await makeForm("f");
    const type = await makePhoneType("f");
    const entry = await createEntry(type.id, "x");
    void form;

    expect(
      (await app.inject({ method: "GET", url: `/admin/entries/${entry.id}/specs` })).statusCode,
    ).toBe(401);
    const support = await prisma.user.create({
      data: { email: "sup@x.com", role: "ADMIN" },
    });
    await giveSystemRole(support.id, "support");
    const res = await app.inject({
      method: "GET",
      url: `/admin/entries/${entry.id}/specs`,
      headers: { cookie: `access_token=${app.jwt.sign({ userId: support.id })}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
