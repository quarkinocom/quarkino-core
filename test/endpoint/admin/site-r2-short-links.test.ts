import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { rootAccess } = await import("../../helpers/access.js");
const { setEntryParent } = await import("../../../src/services/content/entry-move.service.js");
const resolver = await import("../../../src/services/seo/short-link-resolver.js");
const { STOREFRONT_URL_KEY } = await import("../../../src/services/settings/storefront-url.js");

describe("GET /admin/links/short-links/{id}/qr — F-411, F-424, F-425, F-426 (the QR, and the redirect it points at)", () => {
  let app: FastifyInstance;
  let contentTypeId: string;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    resolver.clearPendingShortLinkClicks();
    contentTypeId = (
      await prisma.contentType.create({
        data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
      })
    ).id;
  });

  const post = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/admin/links/short-links", headers: { cookie }, payload });
  const makeEntry = (slug: string, status: "PUBLISHED" | "DRAFT" = "PUBLISHED") =>
    prisma.entry.create({
      data: {
        contentTypeId,
        title: slug,
        slug,
        locale: "en",
        status,
        data: {},
        ...(status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
      },
    });

  it("🔴 F-411: a link to a Persian slug is a 302 with an encoded Location", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("\u06a9\u062a\u0627\u0628");
    const link = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    expect(link.statusCode).toBe(201);
    const res = await app.inject({ method: "GET", url: `/s/${link.json().key}` });
    expect(res.statusCode).toBe(302);
    expect(String(res.headers.location)).toMatch(/^[\x21-\x7e]+$/);
    expect(String(res.headers.location)).toContain("%DA%A9%D8%AA%D8%A7%D8%A8");
  });

  it("🔴 #264: a link to a page below another goes to the address its canonical names", async () => {
    const admin = await asAdmin(app);
    await prisma.contentType.update({
      where: { id: contentTypeId },
      data: { config: { hierarchy: { enabled: true, maxDepth: 4, composedUrls: true } } },
    });
    const hub = await makeEntry("hub");
    const piece = await makeEntry("piece");
    await setEntryParent(piece.id, hub.id, rootAccess());
    const follow = async (id: string) => {
      const link = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: id });
      return (await app.inject({ method: "GET", url: `/s/${link.json().key}` })).headers.location;
    };
    expect(await follow(piece.id)).toBe("/hub/piece");
    expect(await follow(hub.id)).toBe("/hub");

    // …and a type with a path pattern of its own, the other producer of an address.
    await prisma.contentType.update({
      where: { id: contentTypeId },
      data: { config: { pathPattern: "/read/{slug}" } },
    });
    expect(await follow(piece.id)).toBe("/read/piece");

    // An address the page declares for itself still wins.
    await prisma.entry.update({
      where: { id: piece.id },
      data: { seo: { canonicalPath: "/chosen" } },
    });
    expect(await follow(piece.id)).toBe("/chosen");
  });

  it("🔴 F-424: a trashed page's short link answers 404 and cannot be chosen as a target", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("to-trash");
    const link = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    expect((await app.inject({ method: "GET", url: `/s/${link.json().key}` })).statusCode).toBe(
      302,
    );
    await prisma.entry.update({ where: { id: entry.id }, data: { deletedAt: new Date() } });
    expect((await app.inject({ method: "GET", url: `/s/${link.json().key}` })).statusCode).toBe(
      404,
    );
    const again = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    expect(again.statusCode).toBe(422);
  });

  it("🔴 F-425: an end in the past is a 422, and an unpublished target is not called live", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("soon-draft");
    const past = await post(admin.cookie, {
      targetType: "ENTRY",
      targetEntryId: entry.id,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(past.statusCode).toBe(422);
    expect(past.json().error.details.fields.expiresAt).toBeTruthy();

    const link = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    await prisma.entry.update({ where: { id: entry.id }, data: { status: "DRAFT" } });
    const qr = await app.inject({
      method: "GET",
      url: `/admin/links/short-links/${link.json().id}/qr`,
      headers: { cookie: admin.cookie },
    });
    expect(qr.statusCode).toBe(200);
    expect(qr.headers["x-short-link-live"]).toBe("false");
  });

  it("🔴 F-426: the entity tag changes with the storefront address, and a match is a 304", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("printed");
    const link = await post(admin.cookie, { targetType: "ENTRY", targetEntryId: entry.id });
    const url = `/admin/links/short-links/${link.json().id}/qr`;
    const first = await app.inject({ method: "GET", url, headers: { cookie: admin.cookie } });
    const etag = String(first.headers.etag);
    const same = await app.inject({
      method: "GET",
      url,
      headers: { cookie: admin.cookie, "if-none-match": etag },
    });
    expect(same.statusCode).toBe(304);

    await prisma.setting.create({
      data: {
        key: STOREFRONT_URL_KEY,
        group: "general",
        label: "Storefront URL",
        type: "URL",
        value: "https://moved.example.com",
      },
    });
    const moved = await app.inject({
      method: "GET",
      url,
      headers: { cookie: admin.cookie, "if-none-match": etag },
    });
    expect(moved.statusCode, "the old code is not 'unchanged' after the address moved").toBe(200);
    expect(moved.headers.etag).not.toBe(etag);
  });
});
