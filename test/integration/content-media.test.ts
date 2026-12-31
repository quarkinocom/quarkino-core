import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

// T3.4 — asset-backed media fields (IMAGE/VIDEO/GALLERY): write-time validation
// and public-read resolution to proxied URLs.

async function seedAssets() {
  const image = await prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey: "media/img.png",
      mimeType: "image/png",
      sizeBytes: 100,
      originalName: "img.png",
      checksum: "img-checksum",
      width: 800,
      height: 600,
      variants: {
        webp: { key: "media/img/webp.webp", url: "raw", width: 800, height: 600 },
        card: { key: "media/img/card.webp", url: "raw", width: 600, height: 450 },
      },
    },
  });
  const image2 = await prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey: "media/img2.png",
      mimeType: "image/png",
      sizeBytes: 100,
      originalName: "img2.png",
      checksum: "img2-checksum",
      variants: { webp: { key: "media/img2/webp.webp", url: "raw", width: 400, height: 400 } },
    },
  });
  const video = await prisma.asset.create({
    data: {
      kind: "VIDEO",
      storageKey: "media/clip.mp4",
      mimeType: "video/mp4",
      sizeBytes: 200,
      originalName: "clip.mp4",
      checksum: "vid-checksum",
      durationSec: 12,
      variants: {},
    },
  });
  return { image, image2, video };
}

async function seedLookbookType() {
  const featured = await prisma.contentFieldDefinition.create({
    data: { key: "featured_image", label: "Featured", type: "IMAGE" },
  });
  const album = await prisma.contentFieldDefinition.create({
    data: { key: "album", label: "Album", type: "GALLERY", config: { assetKind: "IMAGE" } },
  });
  const clip = await prisma.contentFieldDefinition.create({
    data: { key: "clip", label: "Clip", type: "VIDEO" },
  });
  return prisma.contentType.create({
    data: {
      key: "lookbook",
      name: "Lookbook",
      kind: "COLLECTION",
      isRoutable: true,
      fields: {
        create: [
          { fieldId: featured.id, sortOrder: 0 },
          { fieldId: album.id, sortOrder: 1 },
          { fieldId: clip.id, sortOrder: 2 },
        ],
      },
    },
  });
}

describe("asset-backed media fields (T3.4)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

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
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const createEntry = (body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: { cookie: adminCookie },
      payload: body,
    });

  it("AC1/AC5 rejects a missing asset id and a wrong-kind asset (422)", async () => {
    const { video } = await seedAssets();
    const type = await seedLookbookType();

    const missing = await createEntry({
      contentTypeId: type.id,
      title: "L",
      slug: "l1",
      data: { featured_image: { assetId: "does-not-exist" } },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.details.fields.featured_image).toMatch(/exist/i);

    const wrongKind = await createEntry({
      contentTypeId: type.id,
      title: "L",
      slug: "l2",
      data: { featured_image: { assetId: video.id } },
    });
    expect(wrongKind.statusCode).toBe(422);
    expect(wrongKind.json().error.details.fields.featured_image).toMatch(/image/i);
  });

  it("AC2 rejects a video in an image gallery, preserves order otherwise", async () => {
    const { image, image2, video } = await seedAssets();
    const type = await seedLookbookType();

    const bad = await createEntry({
      contentTypeId: type.id,
      title: "L",
      slug: "l3",
      data: { album: [{ assetId: image.id }, { assetId: video.id }] },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.details.fields["album[1]"]).toMatch(/image/i);

    const ok = await createEntry({
      contentTypeId: type.id,
      title: "L",
      slug: "l4",
      data: { album: [{ assetId: image2.id }, { assetId: image.id }] },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().entry.data.album).toEqual([{ assetId: image2.id }, { assetId: image.id }]);
  });

  it("AC3/AC4 public read resolves media fields to proxied URLs + alt/duration", async () => {
    const { image, image2, video } = await seedAssets();
    const type = await seedLookbookType();

    const created = await createEntry({
      contentTypeId: type.id,
      title: "Spring",
      slug: "spring",
      data: {
        featured_image: { assetId: image.id, alt: "Hero shot" },
        album: [{ assetId: image2.id }],
        clip: { assetId: video.id },
      },
    });
    expect(created.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: `/admin/entries/${created.json().entry.id}/publish`,
      headers: { cookie: adminCookie },
    });

    const res = await app.inject({ method: "GET", url: "/content/lookbook/spring" });
    expect(res.statusCode).toBe(200);
    const fields = res.json().fields;

    // AC3: featured image resolved to proxied webp url + alt override + variants
    expect(fields.featured_image).toMatchObject({
      id: image.id,
      kind: "IMAGE",
      url: expect.stringContaining(`http://localhost:4000/media/${image.id}/webp/`),
      alt: "Hero shot",
    });
    expect(fields.featured_image.variants.card.url).toContain(
      `http://localhost:4000/media/${image.id}/card/`,
    );

    // gallery resolves in order
    expect(fields.album).toHaveLength(1);
    expect(fields.album[0].id).toBe(image2.id);

    // AC4: video resolves to its proxied url + duration
    expect(fields.clip).toMatchObject({
      id: video.id,
      kind: "VIDEO",
      url: `http://localhost:4000/media/${video.id}`,
      durationSec: 12,
    });
  });

  it("T8.2 resolves the SEO ogImage asset id to an absolute ogImageUrl", async () => {
    const { image } = await seedAssets();
    const type = await seedLookbookType();
    const created = await createEntry({
      contentTypeId: type.id,
      title: "OG Page",
      slug: "og",
      data: { featured_image: { assetId: image.id } },
      seo: { ogImage: image.id, metaTitle: "OG Page" },
    });
    await app.inject({
      method: "POST",
      url: `/admin/entries/${created.json().entry.id}/publish`,
      headers: { cookie: adminCookie },
    });

    const seo = (await app.inject({ method: "GET", url: "/content/lookbook/og" })).json().seo;
    expect(seo.ogImage).toBe(image.id);
    expect(seo.ogImageUrl).toContain(`http://localhost:4000/media/${image.id}/webp/`);
  });

  it("T8.2 falls back to the site default OG image when the entry has none", async () => {
    const { image2 } = await seedAssets();
    const type = await seedLookbookType();
    await prisma.setting.create({
      data: {
        key: "seo_default_og_image",
        group: "seo",
        label: "Default OG",
        type: "IMAGE",
        value: image2.id,
      },
    });
    const created = await createEntry({
      contentTypeId: type.id,
      title: "No OG",
      slug: "no-og",
      data: {},
    });
    expect(created.statusCode).toBe(201);
    await app.inject({
      method: "POST",
      url: `/admin/entries/${created.json().entry.id}/publish`,
      headers: { cookie: adminCookie },
    });

    const seo = (await app.inject({ method: "GET", url: "/content/lookbook/no-og" })).json().seo;
    expect(seo.ogImage).toBe(image2.id);
    expect(seo.ogImageUrl).toContain(`http://localhost:4000/media/${image2.id}/webp/`);
  });
});
