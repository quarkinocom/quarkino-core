import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Round 2 of #13, spec forms, groups and keys. */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { getContentPage } = await import("../../src/services/content/content-page.service.js");
const { getSpecSheetForEntry } = await import("../../src/services/spec/spec-read.service.js");
const cache = await import("../../src/lib/cache/content-page-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  cookie = (await asAdmin(app)).cookie;
});

const unique = () => Math.random().toString(36).slice(2, 10);
const call = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, payload });

async function makeForm(key = `f_${unique()}`) {
  const form = (await call("POST", "/admin/spec-forms", { key, name: key })).json().form;
  const group = (await call("POST", `/admin/spec-forms/${form.id}/groups`, { name: "Main" })).json()
    .group;
  return { form, group, keysUrl: `/admin/spec-forms/${form.id}/groups/${group.id}/keys` };
}
async function makeKey(keysUrl: string, body: Record<string, unknown>) {
  const res = await call("POST", keysUrl, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().key as { id: string; fieldSetKey?: string | null; config: unknown };
}
/** A routable type naming the form, with one published entry whose page is cached. */
async function cachedPage(formKey: string) {
  const type = await prisma.contentType.create({
    data: {
      key: `phone_${unique()}`,
      name: "Phone",
      kind: "COLLECTION",
      isRoutable: true,
      config: { specFormKey: formKey },
    },
  });
  const entry = await prisma.entry.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      contentTypeId: type.id,
      title: "P",
      slug: "p",
      urlEncode: "p",
      data: {},
      status: "PUBLISHED",
      publishedAt: new Date(),
    },
  });
  await getContentPage(type.key, "p", {});
  const cached = () => cache.getCachedPage(type.key, "p", "en");
  expect(await cached(), "cached before the write").not.toBeNull();
  const gone = async () => {
    const page = await cached();
    return page === null || page.stale === true;
  };
  return { type, entry, gone };
}

describe("PATCH /admin/spec-forms/{id}/groups/{groupId}/keys/{keyId} — F-351, F-609: the set of a key", () => {
  it("🔴 F-351/F-609: a key answers its fieldSetKey, takes a set on update, and leaves it with null", async () => {
    const set = await call("POST", "/admin/field-sets", {
      key: "address",
      name: "Address",
      members: [{ key: "street", label: "Street", type: "TEXT" }],
    });
    expect(set.statusCode, set.body).toBe(201);
    const { form, keysUrl } = await makeForm();
    const key = await makeKey(keysUrl, {
      key: "billing",
      label: "Billing",
      type: "GROUP",
      config: { subFields: [{ key: "other", label: "Other", type: "TEXT" }] },
    });
    expect(key.fieldSetKey, "create answer").toBeNull();

    const taken = await call("PATCH", `${keysUrl}/${key.id}`, { fieldSetKey: "address" });
    expect(taken.statusCode, taken.body).toBe(200);
    expect(taken.json().key.fieldSetKey).toBe("address");
    expect(taken.json().key.config.subFields.map((m: { key: string }) => m.key)).toEqual([
      "street",
    ]);

    const detail = await call("GET", `/admin/spec-forms/${form.id}`);
    expect(detail.json().form.groups[0].keys[0].fieldSetKey, "the read answer").toBe("address");

    const left = await call("PATCH", `${keysUrl}/${key.id}`, { fieldSetKey: null });
    expect(left.statusCode, left.body).toBe(200);
    expect(left.json().key.fieldSetKey).toBeNull();
    expect(left.json().key.config.subFields, "leaving the set keeps its members").toHaveLength(1);
    const stored = await prisma.specKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(stored.fieldSetKey).toBeNull();
  });
});

describe("GET /admin/entries/{id}/specs — F-358: a round trip", () => {
  it("🔴 F-358: the sheet leaves out the values of retired keys, and sending it back answers 200", async () => {
    const { keysUrl, form } = await makeForm();
    const ram = await makeKey(keysUrl, { key: "ram", label: "RAM", type: "NUMBER" });
    const old = await makeKey(keysUrl, { key: "old", label: "Old", type: "NUMBER" });
    const { entry } = await cachedPage(form.key);
    const put = await call("PUT", `/admin/entries/${entry.id}/specs`, {
      values: { [ram.id]: 8, [old.id]: 1 },
    });
    expect(put.statusCode, put.body).toBe(200);
    expect((await call("PATCH", `${keysUrl}/${old.id}`, { isActive: false })).statusCode).toBe(200);

    const read = await call("GET", `/admin/entries/${entry.id}/specs`);
    expect(read.json().values).toEqual({ [ram.id]: 8 });
    const back = await call("PUT", `/admin/entries/${entry.id}/specs`, {
      values: read.json().values,
      version: read.json().version,
    });
    expect(back.statusCode, back.body).toBe(200);
    // …retained, not deleted: bringing the key back brings the answer back.
    expect(await prisma.specValue.count({ where: { specKeyId: old.id } })).toBe(1);
  });
});

describe("spec writes — F-359: a composed page shows the sheet's structure", () => {
  it("🔴 F-359: a key, group, form and translation write each refresh a cached page", async () => {
    const { keysUrl, form, group } = await makeForm();
    const ram = await makeKey(keysUrl, { key: "ram", label: "RAM", type: "NUMBER" });
    const { gone, type } = await cachedPage(form.key);
    const writes: [string, () => Promise<{ statusCode: number; body: string }>][] = [
      ["key label", () => call("PATCH", `${keysUrl}/${ram.id}`, { label: "Memory" })],
      ["key create", () => call("POST", keysUrl, { key: "cpu", label: "CPU", type: "TEXT" })],
      [
        "group rename",
        () => call("PATCH", `/admin/spec-forms/${form.id}/groups/${group.id}`, { name: "Core" }),
      ],
      ["form rename", () => call("PATCH", `/admin/spec-forms/${form.id}`, { name: "Phones" })],
      [
        "key translation",
        () => call("PUT", `${keysUrl}/${ram.id}/translations/fa`, { label: "حافظه" }),
      ],
      [
        "group translation",
        () =>
          call("PUT", `/admin/spec-forms/${form.id}/groups/${group.id}/translations/fa`, {
            name: "اصلی",
          }),
      ],
      [
        "form translation",
        () => call("PUT", `/admin/spec-forms/${form.id}/translations/fa`, { name: "گوشی" }),
      ],
    ];
    for (const [name, write] of writes) {
      await cache.bustPages([cache.pageKey(type.key, "p", "en")]);
      await getContentPage(type.key, "p", {});
      expect(await gone(), `${name}: not re-cached`).toBe(false);
      const res = await write();
      expect(res.statusCode, `${name}: ${res.body}`).toBeLessThan(300);
      expect(await gone(), `${name}: the cached page still shows the old sheet`).toBe(true);
    }
  });
});

describe("DELETE /admin/spec-forms/{id} — F-360: types that name the sheet", () => {
  it("🔴 F-360: deleting a sheet clears specFormKey on the types naming it, and their config saves", async () => {
    const { form } = await makeForm();
    const type = await prisma.contentType.create({
      data: {
        key: `t_${unique()}`,
        name: "T",
        kind: "COLLECTION",
        config: { specFormKey: form.key, layout: { enabled: true } },
      },
    });
    expect((await call("DELETE", `/admin/spec-forms/${form.id}`)).statusCode).toBe(204);
    const stored = (await prisma.contentType.findUniqueOrThrow({ where: { id: type.id } }))
      .config as Record<string, unknown>;
    expect(stored.specFormKey, "the type still names the deleted sheet").toBeUndefined();
    expect(stored.layout, "the rest of the config stays").toEqual({ enabled: true });
    const saved = await call("PATCH", `/admin/content-types/${type.id}`, {
      config: { layout: { enabled: false } },
    });
    expect(saved.statusCode, saved.body).toBe(200);
  });
});

describe("PUT .../keys/{keyId}/translations/{locale} — F-361, F-362", () => {
  it("🔴 F-361: a bad option label leaves the label and unit as they were", async () => {
    const { keysUrl } = await makeForm();
    const key = await makeKey(keysUrl, {
      key: "size",
      label: "Size",
      type: "SELECT",
      options: ["s", "m"],
    });
    const res = await call("PUT", `${keysUrl}/${key.id}/translations/fa`, {
      label: "اندازه",
      options: { zzz: "نامعلوم" },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(
      await prisma.translation.count({ where: { entityType: "specKey", entityId: key.id } }),
      "the label was written before the options were judged",
    ).toBe(0);
  });

  it("🔴 F-362: a translated unit shows on the sheet when the base unit is empty", async () => {
    const { keysUrl, form } = await makeForm();
    const key = await makeKey(keysUrl, { key: "weight", label: "Weight", type: "NUMBER" });
    const res = await call("PUT", `${keysUrl}/${key.id}/translations/fa`, { unit: "کیلوگرم" });
    expect(res.statusCode, res.body).toBe(200);
    const { entry, type } = await cachedPage(form.key);
    const sheet = await getSpecSheetForEntry(entry.id, type.id, "fa");
    expect(sheet.groups[0]?.keys[0]?.unit).toBe("کیلوگرم");
  });
});

describe("POST/PATCH .../keys — F-363: a GROUP needs members", () => {
  it("🔴 F-363: a GROUP key without members answers 400, on create and on update", async () => {
    const { keysUrl } = await makeForm();
    const bare = await call("POST", keysUrl, { key: "addr", label: "Addr", type: "GROUP" });
    expect(bare.statusCode, bare.body).toBe(400);
    expect(bare.json().error.key).toBe("spec.group_requires_subfield");
    const noMembers = await call("POST", keysUrl, {
      key: "addr",
      label: "Addr",
      type: "GROUP",
      config: { help: "no members" },
    });
    expect(noMembers.statusCode, noMembers.body).toBe(400);

    const ok = await makeKey(keysUrl, {
      key: "addr",
      label: "Addr",
      type: "GROUP",
      config: { subFields: [{ key: "street", label: "Street", type: "TEXT" }] },
    });
    const upd = await call("PATCH", `${keysUrl}/${ok.id}`, { config: { help: "x" } });
    expect(upd.statusCode, upd.body).toBe(400);
    expect(upd.json().error.key).toBe("spec.group_requires_subfield");
  });
});

describe("PUT /admin/spec-forms/{id}/groups/{groupId}/translations/{locale} — F-608", () => {
  it("🔴 F-608: translating a section answers the keys it holds", async () => {
    const { form, group, keysUrl } = await makeForm();
    await makeKey(keysUrl, { key: "ram", label: "RAM", type: "NUMBER" });
    const res = await call(
      "PUT",
      `/admin/spec-forms/${form.id}/groups/${group.id}/translations/fa`,
      {
        name: "اصلی",
      },
    );
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().group.keys.map((k: { key: string }) => k.key)).toEqual(["ram"]);
  });
});

describe("PATCH /admin/field-sets/{id} — F-347: a spec key that follows the set", () => {
  it("🔴 F-347: a set edit refreshes the cached page of a sheet whose key applies the set", async () => {
    const members = [{ key: "street", label: "Street", type: "TEXT" }];
    const set = await call("POST", "/admin/field-sets", { key: "address", name: "A", members });
    expect(set.statusCode, set.body).toBe(201);
    const { form, keysUrl } = await makeForm();
    await makeKey(keysUrl, { key: "billing", label: "B", type: "GROUP", fieldSetKey: "address" });
    const { gone } = await cachedPage(form.key);
    const res = await call("PATCH", `/admin/field-sets/${set.json().fieldSet.id}`, {
      members: [...members, { key: "city", label: "City", type: "TEXT" }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await gone(), "the page still shows the sheet as it was").toBe(true);
  });
});
