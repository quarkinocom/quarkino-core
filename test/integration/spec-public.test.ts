import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

// In-memory Redis stand-in (the spec cache uses get/set/del by exact key).
const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
// Named through the constant, never spelled out: the prefix is a version and
// versions move. Spelled out, this suite asserted `spec:v2:` for a whole wave
// after the cache went to v3 (#886).
const { SPEC_CACHE_PREFIX } = await import("../../src/lib/cache/spec-cache.js");

// T15.5 — public spec sheet: assembly, disabled filtering, cache + ETag/304,
// bust on form edit, page composition inclusion, published-only 404.

describe("public spec sheet (T15.5)", () => {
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
    fakeRedis.store.clear();
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const put = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url, headers: H(), payload });

  /**
   * A published "phone" entry with a "phone-specs" form (Main: ram, five_g;
   * Extra: note), values filled, and the Extra group + the five_g key disabled.
   */
  async function scaffold(status: "PUBLISHED" | "DRAFT" = "PUBLISHED") {
    const form = (
      await post("/admin/spec-forms", { key: "phone-specs", name: "Phone specs" })
    ).json().form;
    const main = (await post(`/admin/spec-forms/${form.id}/groups`, { name: "Main" })).json().group;
    const extra = (await post(`/admin/spec-forms/${form.id}/groups`, { name: "Extra" })).json()
      .group;
    const ram = (
      await post(`/admin/spec-forms/${form.id}/groups/${main.id}/keys`, {
        key: "ram",
        label: "RAM",
        type: "NUMBER",
        unit: "GB",
      })
    ).json().key;
    const fiveG = (
      await post(`/admin/spec-forms/${form.id}/groups/${main.id}/keys`, {
        key: "five_g",
        label: "5G",
        type: "BOOLEAN",
      })
    ).json().key;
    const note = (
      await post(`/admin/spec-forms/${form.id}/groups/${extra.id}/keys`, {
        key: "note",
        label: "Note",
        type: "TEXT",
      })
    ).json().key;

    const type = (
      await post("/admin/content-types", {
        key: "phone",
        name: "Phone",
        kind: "COLLECTION",
        isRoutable: true,
      })
    ).json().contentType;
    await patch(`/admin/content-types/${type.id}`, { config: { specFormKey: "phone-specs" } });

    const entry = (
      await post("/admin/entries", {
        contentTypeId: type.id,
        title: "X100",
        slug: "x100",
        data: {},
      })
    ).json().entry;
    // Only `ram` is answered: since #869 a request that both answers a key and turns it off is
    // refused naming the key, rather than resolved by a precedence that silently drops half of
    // what was sent. `five_g` is disabled and `note` is in the disabled group, so neither may
    // carry a value here — and this fixture used to send all three and never check the status.
    const stored = await put(`/admin/entries/${entry.id}/specs`, {
      values: { [ram.id]: 8 },
      disabledGroupIds: [extra.id],
      disabledKeyIds: [fiveG.id],
    });
    expect(stored.statusCode).toBe(200);
    if (status === "PUBLISHED") await post(`/admin/entries/${entry.id}/publish`, {});
    return { form, main, extra, ram, fiveG, note, type, entry };
  }

  it("returns groups/keys minus disabled, with values", async () => {
    await scaffold();
    const res = await app.inject({ method: "GET", url: "/content/phone/x100/specs" });
    expect(res.statusCode).toBe(200);
    const sheet = res.json();
    expect(sheet.formKey).toBe("phone-specs");
    // Extra group is disabled → absent; five_g key is disabled → absent; only ram remains.
    expect(sheet.groups).toHaveLength(1);
    expect(sheet.groups[0].name).toBe("Main");
    expect(sheet.groups[0].keys.map((k: { key: string }) => k.key)).toEqual(["ram"]);
    expect(sheet.groups[0].keys[0]).toMatchObject({ unit: "GB", value: 8 });
  });

  it("serves a strong ETag and 304 on revalidate", async () => {
    await scaffold();
    const first = await app.inject({ method: "GET", url: "/content/phone/x100/specs" });
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const revalidate = await app.inject({
      method: "GET",
      url: "/content/phone/x100/specs",
      headers: { "if-none-match": etag },
    });
    expect(revalidate.statusCode).toBe(304);
  });

  it("caches the form structure and busts it when the form is edited", async () => {
    const { form, main, ram } = await scaffold();
    await app.inject({ method: "GET", url: "/content/phone/x100/specs" });
    expect(fakeRedis.store.has(`${SPEC_CACHE_PREFIX}phone-specs`)).toBe(true);

    // rename the RAM key → the structure cache is busted, next read reflects it
    const relabel = await patch(`/admin/spec-forms/${form.id}/groups/${main.id}/keys/${ram.id}`, {
      label: "Memory",
    });
    expect(relabel.statusCode).toBe(200);
    expect(fakeRedis.store.has(`${SPEC_CACHE_PREFIX}phone-specs`)).toBe(false); // busted

    const sheet = (await app.inject({ method: "GET", url: "/content/phone/x100/specs" })).json();
    expect(sheet.groups[0].keys[0].label).toBe("Memory");
  });

  it("includes a specs section in the composed page", async () => {
    await scaffold();
    const page = (await app.inject({ method: "GET", url: "/content/phone/x100/page" })).json();
    expect(page.specs).toBeDefined();
    expect(page.specs.formKey).toBe("phone-specs");
    expect(page.specs.groups[0].keys.map((k: { key: string }) => k.key)).toEqual(["ram"]);
  });

  it("404s a draft entry's spec sheet (no draft values leak)", async () => {
    await scaffold("DRAFT");
    const res = await app.inject({ method: "GET", url: "/content/phone/x100/specs" });
    expect(res.statusCode).toBe(404);
  });
});
