import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { createContentType, attachField, updateContentType } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntry } = await import("../../src/repositories/content/entry.repository.js");
const { addRow: addLayoutRow } =
  await import("../../src/repositories/content/entry-layout.repository.js");
const { addBlock: addEntryBlock } =
  await import("../../src/repositories/content/entry-block.repository.js");

/**
 * Preview of the full composition, and the security around it (M46 T46.3c).
 *
 * This surface SERVES UNPUBLISHED CONTENT, which is the reason the assertions
 * here are weighted the way they are: one test that the composition renders,
 * and six that it does not render for anybody who should not see it. The
 * scenario the milestone names is a preview URL pasted into a chat window —
 * short expiry, per-entry binding and revocation are what make that survivable.
 */
describe("preview of the full composition", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let entryId: string;
  let otherEntryId: string;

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

    await prisma.setting.create({
      data: {
        key: "content_preview_secret",
        group: "frontend",
        label: "preview secret",
        type: "TEXT",
        value: encryptSecret("test-preview-secret"),
      },
    });

    const landing = await createContentType({
      key: "landing",
      name: "Landing",
      kind: "COLLECTION",
      isRoutable: true,
    });
    await updateContentType(landing.id, { config: { layout: { enabled: true } } });

    const hero = await createContentType({ key: "hero", name: "Hero", kind: "BLOCK" });
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    await attachField(hero.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: false,
      labelOverride: null,
      group: null,
    });

    // A DRAFT entry with a real composition: two rows, one of them two-column.
    entryId = (
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landing.id,
        title: "Unreleased",
        slug: "unreleased",
        urlEncode: "unreleased",
        data: {},
      })
    ).id;
    const wide = await addLayoutRow(entryId, "12", [12]);
    await addEntryBlock(entryId, {
      blockTypeId: hero.id,
      data: { headline: "Secret headline" },
      columnId: wide.columns[0]!.id,
    });
    const split = await addLayoutRow(entryId, "6-6", [6, 6]);
    await addEntryBlock(entryId, {
      blockTypeId: hero.id,
      data: { headline: "Left" },
      columnId: split.columns[0]!.id,
    });
    await addEntryBlock(entryId, {
      blockTypeId: hero.id,
      data: { headline: "Right" },
      columnId: split.columns[1]!.id,
    });

    otherEntryId = (
      await createEntry({
        organizationId: ROOT_ORGANIZATION_ID,
        contentTypeId: landing.id,
        title: "Another",
        slug: "another",
        urlEncode: "another",
        data: {},
      })
    ).id;
  });

  const H = () => ({ cookie: adminCookie });
  const mint = (id = entryId) =>
    app.inject({ method: "POST", url: `/admin/entries/${id}/preview-token`, headers: H() });
  const revoke = (id = entryId) =>
    app.inject({ method: "POST", url: `/admin/entries/${id}/preview-token/revoke`, headers: H() });
  const preview = (slug: string, token?: string) =>
    app.inject({
      method: "GET",
      url: `/content/landing/${slug}/preview${token ? `?token=${encodeURIComponent(token)}` : ""}`,
    });

  async function token(id = entryId): Promise<string> {
    const res = await mint(id);
    expect(res.statusCode).toBe(201);
    return res.json().token as string;
  }

  it("AC1: renders the whole composition of a draft, rows and all", async () => {
    const res = await preview("unreleased", await token());
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.layout).toHaveLength(2);
    expect(body.layout[0].shape).toBe("12");
    expect(body.layout[1].shape).toBe("6-6");
    expect(
      body.layout[1].columns.map((c: { blocks: { fields: { headline: string } }[] }) =>
        c.blocks.map((b) => b.fields.headline),
      ),
    ).toEqual([["Left"], ["Right"]]);
  });

  it("AC2: no token, a junk token and an expired one all refuse — per surface", async () => {
    // The composed page, the preview, and the entry read: a draft must not
    // surface on ANY of them, which is why this asserts three rather than one.
    expect((await preview("unreleased")).statusCode).toBe(401);
    expect((await preview("unreleased", "not-a-token")).statusCode).toBe(401);

    const { signPreviewToken } = await import("../../src/lib/preview/preview-token.js");
    const expired = signPreviewToken(
      { entryId, slug: "unreleased", ttlMs: -1_000, version: 0 },
      "test-preview-secret",
    );
    expect((await preview("unreleased", expired)).statusCode).toBe(401);

    expect(
      (await app.inject({ method: "GET", url: "/content/landing/unreleased/page" })).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: "/content/landing/unreleased" })).statusCode,
    ).toBe(404);
  });

  it("AC3: every preview response carries no-store AND noindex", async () => {
    const ok = await preview("unreleased", await token());
    expect(ok.headers["cache-control"]).toMatch(/no-store/);
    // The two stop different things: `no-store` keeps the draft out of caches,
    // `noindex` keeps it out of a search index, which no cache header does.
    expect(String(ok.headers["x-robots-tag"])).toMatch(/noindex/);

    // The public page next door is still cacheable — this is a per-route
    // override, not a blanket one that would quietly cost the storefront its
    // caching.
    await prisma.entry.update({
      where: { id: otherEntryId },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    const published = await app.inject({ method: "GET", url: "/content/landing/another/page" });
    expect(published.headers["cache-control"]).toMatch(/public/);
  });

  it("AC3: a draft never reaches the sitemap", async () => {
    const res = await app.inject({ method: "GET", url: "/seo/sitemap" });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(res.json())).not.toContain("unreleased");
  });

  it("AC4: a token is bound to ONE entry and cannot be altered to reach another", async () => {
    const forEntry = await token();
    // Same signed token, pointed at a different entry's slug.
    expect((await preview("another", forEntry)).statusCode).toBe(401);

    // And editing the body to name the other entry breaks the signature, so it
    // is refused rather than honoured — the binding is inside what is signed.
    const [body, sig] = forEntry.split(".");
    const claims = JSON.parse(Buffer.from(body!, "base64url").toString("utf8")) as {
      e: string;
    };
    claims.e = otherEntryId;
    const forged = `${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${sig}`;
    expect((await preview("another", forged)).statusCode).toBe(401);
  });

  it("AC5: minting is permission-gated and audited, and never records the token", async () => {
    const bare = await prisma.user.create({ data: { email: "bare@example.com", role: "ADMIN" } });
    const bareCookie = `access_token=${app.jwt.sign({ userId: bare.id })}`;
    const refused = await app.inject({
      method: "POST",
      url: `/admin/entries/${entryId}/preview-token`,
      headers: { cookie: bareCookie },
    });
    expect(refused.statusCode).toBe(403);

    const minted = await mint();
    expect(minted.statusCode).toBe(201);
    const audit = await prisma.auditLog.findFirst({
      where: { action: "entry.preview_token_minted", targetId: entryId },
    });
    expect(audit, "a mint delegates draft access and must be recorded").not.toBeNull();
    // The token is a credential. An audit row carrying it would be a second
    // place it lives, readable by a wider circle than the people who may mint.
    expect(JSON.stringify(audit!.metadata)).not.toContain(minted.json().token);
  });

  it("AC5: revocation stops an outstanding link immediately, and only for that entry", async () => {
    const live = await token();
    const otherLive = await token(otherEntryId);
    expect((await preview("unreleased", live)).statusCode).toBe(200);

    const revoked = await revoke();
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().generation).toBe(1);

    // Immediately — on the next request, not when it expires. That is the
    // difference between revocation and waiting.
    expect((await preview("unreleased", live)).statusCode).toBe(401);
    // Another entry's links are untouched: rotating the shared secret would
    // have revoked every link in the instance to take back one.
    expect((await preview("another", otherLive)).statusCode).toBe(200);

    // A freshly minted link works again, at the new generation.
    expect((await preview("unreleased", await token())).statusCode).toBe(200);

    const audit = await prisma.auditLog.findFirst({
      where: { action: "entry.preview_tokens_revoked", targetId: entryId },
    });
    expect(audit).not.toBeNull();
  });

  it("AC5: revoking twice moves the generation twice, so concurrent revokes cannot cancel out", async () => {
    expect((await revoke()).json().generation).toBe(1);
    expect((await revoke()).json().generation).toBe(2);
  });
});
