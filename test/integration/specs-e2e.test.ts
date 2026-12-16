import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/queue/connection.js", () => ({ createRedisConnection: () => null }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T15.7 — full M15 flow through HTTP: build a form → attach to a type → author
// two entries' values → disable a group + a key → public sheet → compare (diff).
// One describe with a single reset so the request count stays under the limit.

describe("specs e2e (T15.7)", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    await resetDatabase();
    app = await buildApp();
    await app.ready();
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });
  afterAll(async () => {
    await app.close();
  });

  const H = () => ({ cookie });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url, headers: H(), payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: H(), payload });
  const put = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url, headers: H(), payload });
  const pub = (url: string) => app.inject({ method: "GET", url });

  it("runs the whole authoring → public read → compare flow", async () => {
    // 1) build the form: two groups, typed keys (a NUMBER, a BOOLEAN, a SELECT).
    const form = (
      await post("/admin/spec-forms", { key: "laptop-specs", name: "Laptop specs" })
    ).json().form;
    const perf = (await post(`/admin/spec-forms/${form.id}/groups`, { name: "Performance" })).json()
      .group;
    const extra = (await post(`/admin/spec-forms/${form.id}/groups`, { name: "Extras" })).json()
      .group;
    const ram = (
      await post(`/admin/spec-forms/${form.id}/groups/${perf.id}/keys`, {
        key: "ram",
        label: "RAM",
        type: "NUMBER",
        unit: "GB",
        config: { min: 4, max: 128 },
      })
    ).json().key;
    const os = (
      await post(`/admin/spec-forms/${form.id}/groups/${perf.id}/keys`, {
        key: "os",
        label: "OS",
        type: "SELECT",
        options: ["Windows", "macOS", "Linux"],
      })
    ).json().key;
    const backlit = (
      await post(`/admin/spec-forms/${form.id}/groups/${extra.id}/keys`, {
        key: "backlit",
        label: "Backlit keyboard",
        type: "BOOLEAN",
      })
    ).json().key;

    // 2) a content type that defaults to the form.
    const type = (
      await post("/admin/content-types", {
        key: "laptop",
        name: "Laptop",
        kind: "COLLECTION",
        isRoutable: true,
      })
    ).json().contentType;
    const attach = await patch(`/admin/content-types/${type.id}`, {
      config: { specFormKey: "laptop-specs" },
    });
    expect(attach.statusCode).toBe(200);

    // 3) author two entries; A disables the Extras group, B disables the OS key.
    const author = async (
      slug: string,
      values: Record<string, unknown>,
      disabledGroupIds: string[],
      disabledKeyIds: string[],
    ) => {
      const entry = (
        await post("/admin/entries", { contentTypeId: type.id, title: slug, slug, data: {} })
      ).json().entry;
      const res = await put(`/admin/entries/${entry.id}/specs`, {
        values,
        disabledGroupIds,
        disabledKeyIds,
      });
      expect(res.statusCode).toBe(200);
      await post(`/admin/entries/${entry.id}/publish`, {});
      return entry;
    };
    // Each entry answers only the keys it leaves ON: since #869 a request that both answers a key
    // and turns it off is refused naming the key. `backlit` lives in Extras, which pro-14 disables;
    // air-13 disables `os`. Answering them anyway is the contradiction, not the feature.
    await author("pro-14", { [ram.id]: 16, [os.id]: "macOS" }, [extra.id], []);
    await author("air-13", { [ram.id]: 8, [backlit.id]: false }, [], [os.id]);

    // 4) a rejected write: a value out of range → 422 (nothing persisted for it).
    const bad = (
      await post("/admin/entries", { contentTypeId: type.id, title: "bad", slug: "bad", data: {} })
    ).json().entry;
    expect(
      (await put(`/admin/entries/${bad.id}/specs`, { values: { [ram.id]: 999 } })).statusCode,
    ).toBe(422);

    // 5) public sheet for A: Extras group is disabled → only Performance shows.
    const sheetA = (await pub("/content/laptop/pro-14/specs")).json();
    expect(sheetA.formKey).toBe("laptop-specs");
    expect(sheetA.groups.map((g: { name: string }) => g.name)).toEqual(["Performance"]);
    expect(sheetA.groups[0].keys.map((k: { key: string }) => k.key)).toEqual(["ram", "os"]);

    // 6) compare A vs B with diff: RAM differs; OS is null for B (disabled) → differs.
    const cmp = (await pub("/content/laptop/specs/compare?slugs=pro-14,air-13&diff=true")).json();
    expect(cmp.entries.map((e: { slug: string }) => e.slug)).toEqual(["pro-14", "air-13"]);
    const perfRows = cmp.groups.find((g: { name: string }) => g.name === "Performance").keys;
    const ramRow = perfRows.find((r: { key: string }) => r.key === "ram");
    const osRow = perfRows.find((r: { key: string }) => r.key === "os");
    expect(ramRow.values).toEqual([16, 8]);
    expect(ramRow.differs).toBe(true);
    expect(osRow.values).toEqual(["macOS", null]); // OS disabled for air-13
    expect(osRow.differs).toBe(true);
  });
});
