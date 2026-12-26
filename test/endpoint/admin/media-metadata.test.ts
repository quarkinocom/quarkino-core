import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { expectError, expectValidationError, expectFieldValidationError, expectNoPii } =
  await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { toAssetDto } = await import("../../../src/models/media/media-view.js");

/**
 * The words an operator writes about a file (#1470 D3): `PATCH /admin/media/{id}`
 * for alt text, title, caption and folder, `GET /admin/media/` narrowed by `q`,
 * folder and MIME family, and `GET /admin/media/folders`.
 *
 * Rows are written directly: the question is what the metadata does, not what
 * the upload pipeline makes of bytes, and a test about WHOSE an asset is cannot
 * upload into an organisation it does not act in.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

type Headers = Record<string, string | undefined>;
const GARBAGE = { cookie: "access_token=not-a-real-token" };
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const ROOT = "org_root";

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const patch = (headers: Headers, id: string, payload: unknown) =>
  app.inject({ method: "PATCH", url: `/admin/media/${id}`, headers, payload: payload as object });

async function operator(): Promise<Headers> {
  return { cookie: (await asAdmin(app)).cookie };
}
const asset = (id: string) => prisma.asset.findUniqueOrThrow({ where: { id } });

describe("PATCH /admin/media/{id} — what a person writes about a file", () => {
  it("S1/S2 writes alt text per locale, a title and a folder, and reads them back on both the write and the library", async () => {
    const H = await operator();
    const id = await anAssetIn(ROOT);

    const res = await patch(H, id, {
      altText: { en: "A red door", fa: "یک در قرمز" },
      title: { en: "Front door" },
      caption: { en: "  Photographed in spring  " },
      folder: "Brand/Doors",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().asset).toMatchObject({
      id,
      altText: { en: "A red door", fa: "یک در قرمز" },
      title: { en: "Front door" },
      caption: { en: "Photographed in spring" },
      folder: "Brand/Doors",
    });
    await expectPersisted(
      "asset",
      { id },
      {
        altText: { en: "A red door", fa: "یک در قرمز" },
        title: { en: "Front door" },
        folder: "Brand/Doors",
      },
    );
    const read = await get(H, `/admin/media/${id}`);
    expect(read.json().asset.altText).toEqual({ en: "A red door", fa: "یک در قرمز" });

    // A second, different write: one field only, the rest untouched.
    const again = await patch(H, id, { title: { fa: "درِ ورودی" } });
    expect(again.statusCode).toBe(200);
    expect(again.json().asset).toMatchObject({
      altText: { en: "A red door", fa: "یک در قرمز" },
      title: { fa: "درِ ورودی" },
      folder: "Brand/Doors",
    });
  });

  it("🔴 #349: an operator reads what the scanner said of a file, and the public does not", async () => {
    const H = await operator();
    const id = await anAssetIn(ROOT);
    await prisma.asset.update({
      where: { id },
      data: {
        scanStatus: "INFECTED",
        scannedAt: new Date("2026-05-01T10:00:00Z"),
        scanDetail: "Eicar-Test-Signature",
      },
    });
    const scan = {
      status: "INFECTED",
      scannedAt: "2026-05-01T10:00:00.000Z",
      detail: "Eicar-Test-Signature",
    };
    const list = await get(H, "/admin/media");
    expect(list.json().assets.find((row: { id: string }) => row.id === id)).toMatchObject({ scan });
    expect(toAssetDto({ ...(await asset(id)), poster: null }, "")).not.toHaveProperty("scan");
  });

  it("S3 a map replaces the stored one, a blank text removes its locale, and a blank or null folder returns to the root", async () => {
    const H = await operator();
    const id = await anAssetIn(ROOT);
    await patch(H, id, { altText: { en: "One", fa: "یک" }, folder: "A" });

    const res = await patch(H, id, { altText: { en: "Two", fa: "   " }, folder: null });
    expect(res.json().asset).toMatchObject({ altText: { en: "Two" }, folder: null });
    expect((await asset(id)).altText).toEqual({ en: "Two" });

    await patch(H, id, { folder: "B" });
    await patch(H, id, { folder: "  " });
    expect((await asset(id)).folder).toBeNull();
  });

  it("S4 refuses a locale the instance has not enabled, naming it, and stores nothing", async () => {
    const H = await operator();
    const id = await anAssetIn(ROOT);

    const res = await patch(H, id, { altText: { en: "ok", xx: "nope" }, folder: "Moved" });
    expectFieldValidationError(res, "altText.xx");
    const row = await asset(id);
    expect(row.altText).toEqual({});
    expect(row.folder).toBeNull();
  });

  it("S5 refuses an empty body, an unknown property, an over-long text and a malformed locale code, naming the field", async () => {
    const H = await operator();
    const id = await anAssetIn(ROOT);

    expectValidationError(await patch(H, id, {}));
    expectValidationError(await patch(H, id, { checksum: "x" }));
    expectValidationError(await patch(H, id, { altText: { en: "x".repeat(501) } }), "altText.en");
    expectValidationError(await patch(H, id, { folder: "f".repeat(121) }), "folder");
    expectValidationError(await patch(H, id, { altText: { "EN us": "x" } }));
    expect(await asset(id)).toMatchObject({ altText: {}, folder: null });
  });

  it("S6 an id that names nothing is a 404 in the envelope", async () => {
    expectError(await patch(await operator(), MISSING, { folder: "x" }), 404);
  });

  it("S7 records who changed which FIELDS, never the texts, and records nothing for a write that changed nothing", async () => {
    const admin = await asAdmin(app);
    const H = { cookie: admin.cookie };
    const id = await anAssetIn(ROOT);

    await patch(H, id, { altText: { en: "A private caption about somebody" }, folder: "F" });
    await patch(H, id, { altText: { en: "A private caption about somebody" }, folder: "F" });

    const rows = await prisma.auditLog.findMany({ where: { action: "media.metadata_update" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: admin.id, targetType: "asset", targetId: id });
    // Exactly: neither the file's name (#331) nor the texts.
    expect(rows[0]!.metadata).toEqual({ fields: ["altText", "folder"] });
    expect(JSON.stringify(rows[0]!.metadata)).not.toContain("private caption");
  });

  it("S8 the answer carries no storage detail", async () => {
    const H = await operator();
    const id = await anAssetIn(ROOT);
    const body = (await patch(H, id, { folder: "F" })).json();
    expectNoPii(body);
    for (const needle of ["storageKey", "storage_key", "checksum", "uploadPolicyId"]) {
      expect(JSON.stringify(body)).not.toContain(needle);
    }
  });

  it("S9 is closed to the anonymous, to a bad token and to an operator who cannot edit media — and the row stays as it was", async () => {
    const id = await anAssetIn(ROOT);
    const payload = { folder: "Taken" };

    expectError(await patch({}, id, payload), 401);
    expectError(await patch(GARBAGE, id, payload), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await patch({ cookie: other.cookie }, id, payload), 403);
    // Reading the library is not editing it: the guard is `media.edit`, and a
    // route held to `media.list` would let this operator through.
    const reader = await asAdminWithCapability(app, ["media:read"]);
    expect((await get({ cookie: reader.cookie }, "/admin/media")).statusCode).toBe(200);
    expectError(await patch({ cookie: reader.cookie }, id, payload), 403);
    expect((await asset(id)).folder).toBeNull();
  });

  it("S10 🔴 another organisation's asset is the 404 an unknown id is, and its row does not move", async () => {
    const tag = Math.random().toString(36).slice(2, 8);
    const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
    const H = (await asOperatorIn(app, a, ["media:manage"])).headers;
    const ours = await anAssetIn(a.id);
    const theirs = await anAssetIn(b.id);
    const before = await asset(theirs);

    expectError(await patch(H, theirs, { folder: "Mine now", altText: { en: "x" } }), 404);
    expect(await asset(theirs)).toEqual(before);

    expect((await patch(H, ours, { folder: "Ours" })).statusCode).toBe(200);
  });
});

describe("GET /admin/media/ — found by words, folder and type", () => {
  async function library() {
    const H = await operator();
    const logo = await anAssetIn(ROOT);
    const brochure = await anAssetIn(ROOT, "RAW");
    const photo = await anAssetIn(ROOT);
    await prisma.asset.update({
      where: { id: logo },
      data: { originalName: "Company-Logo.png", folder: "Brand" },
    });
    await prisma.asset.update({
      where: { id: brochure },
      data: { originalName: "brochure.pdf", folder: "Brand/Print" },
    });
    await prisma.asset.update({
      where: { id: photo },
      data: {
        originalName: "IMG_0042.png",
        altText: { en: "A lighthouse at dusk", fa: "فانوس دریایی" },
      },
    });
    return { H, logo, brochure, photo };
  }
  const ids = (res: { json: () => { assets: { id: string }[] } }) =>
    res
      .json()
      .assets.map((a) => a.id)
      .sort();

  it("S11 q finds a file name or folder in any case, and an alt text under an enabled locale", async () => {
    const { H, logo, brochure, photo } = await library();
    expect(ids(await get(H, "/admin/media?q=logo"))).toEqual([logo]);
    expect(ids(await get(H, "/admin/media?q=print"))).toEqual([brochure]);
    expect(ids(await get(H, "/admin/media?q=lighthouse"))).toEqual([photo]);
    expect(ids(await get(H, `/admin/media?q=${encodeURIComponent("فانوس")}`))).toEqual([photo]);
    expect(ids(await get(H, "/admin/media?q=brand"))).toEqual([logo, brochure].sort());
    const none = await get(H, "/admin/media?q=nothing-matches");
    expect(none.json()).toMatchObject({ assets: [], total: 0 });
  });

  it("S12 a wildcard in q is text, not a pattern", async () => {
    const { H } = await library();
    expect((await get(H, "/admin/media?q=%25")).json().total).toBe(0);
    expect((await get(H, "/admin/media?q=I_G")).json().total).toBe(0);
    // …in the alt text as well, where the match is a JSON one.
    const id = await anAssetIn(ROOT);
    await prisma.asset.update({ where: { id }, data: { altText: { en: "Save 50% today" } } });
    expect((await get(H, "/admin/media?q=50%25")).json().total).toBe(1);
    expect((await get(H, "/admin/media?q=%25")).json().total).toBe(1);
    expect((await get(H, "/admin/media?q=5_%25")).json().total).toBe(0);
  });

  it("S13 filters by folder, by no folder, and by MIME family, each with the filtered total", async () => {
    const { H, logo, brochure, photo } = await library();
    expect(ids(await get(H, "/admin/media?folder=Brand"))).toEqual([logo]);
    const unfiled = await get(H, "/admin/media?unfiled=true");
    expect(ids(unfiled)).toEqual([photo]);
    expect(unfiled.json().total).toBe(1);
    expect(ids(await get(H, "/admin/media?mimeFamily=application"))).toEqual([brochure]);
    expect(ids(await get(H, "/admin/media?mimeFamily=image"))).toEqual([logo, photo].sort());
    expect((await get(H, "/admin/media?mimeFamily=video")).json().total).toBe(0);
    // They compose: the image that is in the Brand folder.
    expect(ids(await get(H, "/admin/media?mimeFamily=image&folder=Brand"))).toEqual([logo]);
  });

  it("S14 refuses a folder together with unfiled, an unknown family and an empty q", async () => {
    const { H } = await library();
    expectError(await get(H, "/admin/media?folder=Brand&unfiled=true"), 400);
    expectValidationError(await get(H, "/admin/media?mimeFamily=archive"), "mimeFamily");
    expectValidationError(await get(H, "/admin/media?q="), "q");
  });

  it("S15 🔴 never finds another organisation's asset, by any of the three", async () => {
    const tag = Math.random().toString(36).slice(2, 8);
    const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
    const H = (await asOperatorIn(app, a, ["media:manage"])).headers;
    const theirs = await anAssetIn(b.id);
    await prisma.asset.update({
      where: { id: theirs },
      data: { originalName: "secret-plans.png", folder: "Vault", altText: { en: "secret" } },
    });

    for (const query of ["q=secret", "folder=Vault", "q=vault", "mimeFamily=image"]) {
      expect((await get(H, `/admin/media?${query}`)).json().total, query).toBe(0);
    }
  });
});

describe("GET /admin/media/folders — the folders in use", () => {
  it("S16 lists each folder once with its count, paged, and an empty library answers an empty list", async () => {
    const H = await operator();
    expect((await get(H, "/admin/media/folders")).json()).toMatchObject({ folders: [], total: 0 });

    for (const folder of ["Brand", "Brand", "Print", null]) {
      const id = await anAssetIn(ROOT);
      await prisma.asset.update({ where: { id }, data: { folder } });
    }
    const res = await get(H, "/admin/media/folders");
    expect(res.json()).toMatchObject({
      folders: [
        { name: "Brand", count: 2 },
        { name: "Print", count: 1 },
      ],
      total: 2,
    });
    const page2 = await get(H, "/admin/media/folders?pageSize=1&page=2");
    expect(page2.json()).toMatchObject({ folders: [{ name: "Print", count: 1 }], total: 2 });
    expectValidationError(await get(H, "/admin/media/folders?pageSize=500"), "pageSize");
  });

  it("S17 🔴 counts only the acting organisation's assets", async () => {
    const tag = Math.random().toString(36).slice(2, 8);
    const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
    const H = (await asOperatorIn(app, a, ["media:manage"])).headers;
    const mine = await anAssetIn(a.id);
    const theirs = await anAssetIn(b.id);
    await prisma.asset.update({ where: { id: mine }, data: { folder: "Shared name" } });
    await prisma.asset.update({ where: { id: theirs }, data: { folder: "Shared name" } });
    await prisma.asset.update({ where: { id: await anAssetIn(b.id) }, data: { folder: "Only B" } });

    expect((await get(H, "/admin/media/folders")).json().folders).toEqual([
      { name: "Shared name", count: 1 },
    ]);
  });

  it("S18 is closed to the anonymous and to an operator who cannot list media", async () => {
    expectError(await get({}, "/admin/media/folders"), 401);
    expectError(await get(GARBAGE, "/admin/media/folders"), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get({ cookie: other.cookie }, "/admin/media/folders"), 403);
  });
});
