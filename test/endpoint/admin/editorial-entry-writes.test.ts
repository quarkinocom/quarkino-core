import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * What an entry write leaves behind or breaks (issue #14: F-180, F-183, F-184, F-185).
 *
 * Each claim is made where the reader is: a term is proved by the row that
 * survives the save, a shared code by what a translation shows and whether a
 * second product may take it, a schedule by the sweep that would publish, a
 * deleted page by the public page itself.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

/** A read that lands between the page bust and the soft delete (F-185). */
const hooks = vi.hoisted(() => ({ beforeSoftDelete: null as null | (() => Promise<void>) }));
vi.mock("../../../src/repositories/content/entry.repository.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../../src/repositories/content/entry.repository.js")>();
  return {
    ...real,
    softDeleteEntry: async (...args: Parameters<typeof real.softDeleteEntry>) => {
      await hooks.beforeSoftDelete?.();
      return real.softDeleteEntry(...args);
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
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
  hooks.beforeSoftDelete = null;
});

const unique = () => Math.random().toString(36).slice(2, 10);
type Headers = Record<string, string | undefined>;
const call = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  headers: Headers,
  url: string,
  payload?: Record<string, unknown>,
) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

/** A routable article type with a shared, unique `sku` and a plain `body_text`. */
async function world(H: Headers) {
  const typeKey = `art-${unique()}`;
  const typeId = (
    await call("POST", H, "/admin/content-types", {
      key: typeKey,
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
    })
  ).json().contentType.id as string;
  const sku = await prisma.contentFieldDefinition.create({
    data: { key: `sku`, label: "SKU", type: "TEXT", config: { shared: true, unique: true } },
  });
  const body = await prisma.contentFieldDefinition.create({
    data: { key: "body_text", label: "Body", type: "TEXT" },
  });
  for (const fieldId of [sku.id, body.id]) {
    expect(
      (await call("POST", H, `/admin/content-types/${typeId}/fields`, { fieldId })).statusCode,
    ).toBe(200);
  }
  return { typeKey, typeId };
}

async function makeEntry(H: Headers, typeId: string, data: Record<string, unknown> = {}) {
  const res = await call("POST", H, "/admin/entries", {
    contentTypeId: typeId,
    title: "Hello",
    slug: `p-${unique()}`,
    data,
  });
  expect(res.statusCode, res.body.slice(0, 240)).toBe(201);
  return res.json().entry as { id: string; slug: string };
}

const versionsOf = async (H: Headers, id: string) =>
  (await call("GET", H, `/admin/entries/${id}/versions`)).json().versions as {
    id: string;
    event: string;
  }[];

describe("PATCH /admin/entries/{id} — F-180: saving an entry keeps the terms no field names", () => {
  it("🔴 F-180: a term set directly survives an update of the entry", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await world(H);
    const entry = await makeEntry(H, w.typeId, { body_text: "one" });
    const tax = (
      await call("POST", H, "/admin/taxonomies", { key: `cat-${unique()}`, name: "Cat" })
    ).json().taxonomy;
    const term = (
      await call("POST", H, `/admin/taxonomies/${tax.id}/terms`, {
        name: "one",
        slug: `one-${unique()}`,
      })
    ).json().term;
    expect(
      (await call("PUT", H, `/admin/entries/${entry.id}/terms`, { termIds: [term.id] })).statusCode,
    ).toBe(200);

    expect(
      (await call("PATCH", H, `/admin/entries/${entry.id}`, { data: { body_text: "two" } }))
        .statusCode,
    ).toBe(200);

    expect(await prisma.entryTerm.count({ where: { entryId: entry.id, termId: term.id } })).toBe(1);
  });
});

describe("POST /admin/entries/{id}/versions/{versionId}/rollback — F-183, F-184: a rollback behaves like a save of the same data", () => {
  async function twoLocales() {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await world(H);
    const en = await makeEntry(H, w.typeId, { sku: `A-${unique()}`, body_text: "first" });
    const fa = (
      await call("POST", H, `/admin/entries/${en.id}/translations`, { locale: "fa" })
    ).json().entry as { id: string };
    return { H, w, en, fa };
  }

  it("🔴 F-183: rolling back a shared code claims it again and mirrors it onto the translation", async () => {
    const { H, w, en, fa } = await twoLocales();
    const original = (await prisma.entry.findUniqueOrThrow({ where: { id: en.id } })).data as {
      sku: string;
    };
    const oldest = (await versionsOf(H, en.id)).at(-1)!;

    const changed = `B-${unique()}`;
    expect(
      (
        await call("PATCH", H, `/admin/entries/${en.id}`, {
          data: { sku: changed, body_text: "first" },
        })
      ).statusCode,
    ).toBe(200);
    // The save released the old code, so a second product can take it now.
    const rival = await makeEntry(H, w.typeId, { sku: `R-${unique()}` });

    expect(
      (await call("POST", H, `/admin/entries/${en.id}/versions/${oldest.id}/rollback`)).statusCode,
    ).toBe(200);

    expect(
      ((await prisma.entry.findUniqueOrThrow({ where: { id: en.id } })).data as { sku: string })
        .sku,
    ).toBe(original.sku);
    // The translation shows the same code again, and the claim moved with it.
    expect(
      ((await prisma.entry.findUniqueOrThrow({ where: { id: fa.id } })).data as { sku: string })
        .sku,
    ).toBe(original.sku);
    const claims = await prisma.entryFieldClaim.findMany({
      where: {
        translationGroupId: (await prisma.entry.findUniqueOrThrow({ where: { id: en.id } }))
          .translationGroupId,
      },
    });
    expect(claims.map((c) => c.value)).toEqual([original.sku]);
    // …so nobody else may take it, and a later save of the entry is not refused by its own code.
    const taken = await call("PATCH", H, `/admin/entries/${rival.id}`, {
      data: { sku: original.sku },
    });
    expect(taken.statusCode).toBe(409);
    expect(
      (
        await call("PATCH", H, `/admin/entries/${en.id}`, {
          data: { sku: original.sku, body_text: "again" },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("F-183: a rollback to a code another product has since taken is refused and changes nothing", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await world(H);
    const a = await makeEntry(H, w.typeId, { sku: `A-${unique()}` });
    const aCode = (
      (await prisma.entry.findUniqueOrThrow({ where: { id: a.id } })).data as { sku: string }
    ).sku;
    const oldest = (await versionsOf(H, a.id)).at(-1)!;
    expect(
      (await call("PATCH", H, `/admin/entries/${a.id}`, { data: { sku: `Z-${unique()}` } }))
        .statusCode,
    ).toBe(200);
    await makeEntry(H, w.typeId, { sku: aCode });

    const res = await call("POST", H, `/admin/entries/${a.id}/versions/${oldest.id}/rollback`);
    expect(res.statusCode).toBe(409);
    expect(
      ((await prisma.entry.findUniqueOrThrow({ where: { id: a.id } })).data as { sku: string }).sku,
    ).not.toBe(aCode);
  });

  it("🔴 F-184: the sweep does not publish a draft that was rolled back after it was scheduled", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await world(H);
    const entry = await makeEntry(H, w.typeId, { body_text: "one" });
    await call("PATCH", H, `/admin/entries/${entry.id}`, { data: { body_text: "two" } });
    const oldest = (await versionsOf(H, entry.id)).at(-1)!;
    const soon = new Date(Date.now() + 3_600_000);
    expect(
      (
        await call("PATCH", H, `/admin/entries/${entry.id}/schedule`, {
          publishAt: soon.toISOString(),
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (await call("POST", H, `/admin/entries/${entry.id}/versions/${oldest.id}/rollback`))
        .statusCode,
    ).toBe(200);

    const row = await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(row.scheduledPublishAt).toBeNull();
    await runDueContentSchedules(new Date(soon.getTime() + 60_000));
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).status).toBe(
      "DRAFT",
    );
  });
});

describe("DELETE /admin/entries/{id} — F-185: a deleted page is not served from the cache", () => {
  it("🔴 F-185: a page read between the bust and the delete does not outlive the delete", async () => {
    const { cookie } = await asAdmin(app);
    const H = { cookie };
    const w = await world(H);
    const entry = await makeEntry(H, w.typeId, { body_text: "live" });
    expect((await call("POST", H, `/admin/entries/${entry.id}/publish`)).statusCode).toBe(200);
    const url = `/content/${w.typeKey}/${entry.slug}/page`;
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(200);

    // The race, made certain: a reader arrives after the first bust and fills the cache again.
    hooks.beforeSoftDelete = async () => {
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(200);
    };
    expect((await call("DELETE", H, `/admin/entries/${entry.id}`)).statusCode).toBe(204);
    hooks.beforeSoftDelete = null;

    expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
  });
});
