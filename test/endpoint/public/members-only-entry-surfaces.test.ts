import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

// The album download streams real bytes, so storage has to answer.
vi.mock("@aws-sdk/client-s3", () => {
  const store = new Map<string, { body: Buffer; contentType?: string }>();
  class S3Client {
    async send(command: { __type: string; input: Record<string, unknown> }) {
      const key = command.input.Key as string;
      if (command.__type === "put") {
        store.set(key, {
          body: command.input.Body as Buffer,
          contentType: command.input.ContentType as string | undefined,
        });
        return {};
      }
      if (command.__type === "get") {
        const object = store.get(key);
        if (!object) {
          const error = new Error("NoSuchKey");
          error.name = "NoSuchKey";
          throw error;
        }
        const { Readable } = await import("node:stream");
        return { Body: Readable.from(object.body), ContentType: object.contentType };
      }
      return {};
    }
  }
  const cmd = (type: string) =>
    class {
      __type = type;
      constructor(public input: Record<string, unknown>) {}
    };
  return {
    S3Client,
    PutObjectCommand: cmd("put"),
    GetObjectCommand: cmd("get"),
    DeleteObjectCommand: cmd("delete"),
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { createPlan, createPlanCategory } =
  await import("../../../src/services/membership/plan.service.js");
const { activate } = await import("../../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { generateStorefrontKey } =
  await import("../../../src/services/organization/storefront-key.service.js");

/**
 * Every public surface of ONE entry reads it through the reader's gate (F-054).
 *
 * The detail read refused a members-only entry to a reader without the
 * entitlement, and refused an entry that sat in another storefront's
 * organisation. The album download, the comments and reviews, the reaction, the
 * spec sheet, the comparison, the breadcrumb and the reverse list asked less:
 * a published entry was enough, so a members-only slug opened all of them, on
 * any storefront.
 *
 * For each surface the file proves four things, because each answer means
 * little without the others: a guest is refused, a signed-in non-member is
 * refused, a member is served (so the gate did not lock everybody out), and the
 * same entry made public is refused on ANOTHER organisation's storefront.
 *
 * The refusal is a 404 everywhere — never a 403 that confirms the entry exists.
 */

const MEMBERS_ONLY = "content.read";

let app: FastifyInstance;
let addresses = 0;
let memberCookie: string;
let outsiderCookie: string;
let otherStorefront: string;

const uid = () => Math.random().toString(36).slice(2, 10);

const get = (url: string, opts: { cookie?: string; storefront?: string } = {}) =>
  app.inject({
    method: "GET",
    url,
    remoteAddress: `10.54.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`,
    headers: {
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.storefront ? { "x-storefront-key": opts.storefront } : {}),
    },
  });

const react = (url: string, cookie: string, storefront?: string) =>
  app.inject({
    method: "POST",
    url,
    remoteAddress: `10.54.${Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`,
    headers: { cookie, ...(storefront ? { "x-storefront-key": storefront } : {}) },
    payload: { value: 1 },
  });

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await bustEntitlements();

  const admin = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };
  const categoryId = (await createPlanCategory(admin, { key: "tier", name: "Tier" })).category.id;
  const planId = (
    await createPlan(admin, {
      key: "gold",
      name: "Gold",
      categoryId,
      volumeType: "TIME",
      termUnit: "MONTH",
      termCount: 12,
      entitlements: [MEMBERS_ONLY],
    })
  ).plan.id;

  const member = await asUser(app);
  const outsider = await asUser(app);
  await activate({ userId: member.id, planId, source: "PURCHASED" });
  await bustEntitlements();
  memberCookie = member.cookie;
  outsiderCookie = outsider.cookie;

  // Another organisation with its own storefront key.
  const beta = await prisma.organization.create({ data: { key: `beta-${uid()}`, name: "Beta" } });
  const key = await prisma.storefrontKey.create({
    data: { organizationId: beta.id, key: generateStorefrontKey(), label: "beta" },
  });
  otherStorefront = key.key;
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const GATED: Prisma.InputJsonObject = { requires_entitlement: MEMBERS_ONLY };

async function makeType(key: string, config: Prisma.InputJsonObject = {}) {
  return prisma.contentType.create({
    data: { key, name: key, kind: "COLLECTION", isRoutable: true, config },
  });
}

async function makeEntry(contentTypeId: string, slug: string, data: Prisma.InputJsonObject = {}) {
  return prisma.entry.create({
    data: {
      contentTypeId,
      title: slug,
      slug,
      urlEncode: slug,
      locale: "en",
      data,
      status: "PUBLISHED",
      publishedAt: new Date(),
    },
  });
}

/** One type with a members-only entry `secret` and a public entry `open`. */
async function twoEntries(key: string, config: Prisma.InputJsonObject = {}) {
  const type = await makeType(key, config);
  const secret = await makeEntry(type.id, "secret", GATED);
  const open = await makeEntry(type.id, "open");
  return { type, secret, open };
}

function multipart(filename: string, contentType: string, buffer: Buffer) {
  const boundary = "----f054" + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  return {
    payload: Buffer.concat([head, buffer, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

const NOT_FOUND = 404;

// ---------------------------------------------------------------------------

describe("F-054 album download", () => {
  async function seed() {
    const admin = await asAdmin(app);
    const file = multipart("manual.pdf", "application/pdf", Buffer.from("%PDF-1.4 manual"));
    const upload = await app.inject({
      method: "POST",
      url: "/admin/media",
      headers: { cookie: admin.cookie, ...file.headers },
      payload: file.payload,
    });
    expect(upload.statusCode, `media upload failed: ${upload.body.slice(0, 200)}`).toBe(201);
    const assetId = upload.json().asset.id as string;
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key: "docs",
        label: "Docs",
        type: "ALBUM",
        config: { assetKind: "RAW", access: "public" },
      },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "guide",
        name: "Guide",
        kind: "COLLECTION",
        isRoutable: true,
        fields: { create: [{ fieldId: field.id, sortOrder: 0 }] },
      },
    });
    const albums = { docs: [{ assetId, title: "Docs" }] };
    await makeEntry(type.id, "secret", { ...albums, ...GATED });
    await makeEntry(type.id, "open", albums);
  }
  const url = (slug: string) => `/content/guide/${slug}/albums/docs/0/download`;

  it("🔒 F-054 album: a guest gets 404 for a members-only entry", async () => {
    await seed();
    expect((await get(url("secret"))).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 album: a signed-in non-member gets 404", async () => {
    await seed();
    expect((await get(url("secret"), { cookie: outsiderCookie })).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 album: a member downloads it", async () => {
    await seed();
    const res = await get(url("secret"), { cookie: memberCookie });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("%PDF-1.4 manual");
  });
  it("🔒 F-054 album: a public entry read on another organisation's storefront gets 404", async () => {
    await seed();
    expect((await get(url("open"))).statusCode, "control: the open entry downloads").toBe(200);
    expect((await get(url("open"), { storefront: otherStorefront })).statusCode).toBe(NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------

describe.each(["comments", "reviews"] as const)("F-054 %s", (surface) => {
  const ugc = {
    ugc: { enabled: true, moderation: "auto", displayActive: true, allowGuests: true },
  } as Prisma.InputJsonObject;
  const url = (slug: string) => `/content/product/${slug}/${surface}`;

  it(`🔒 F-054 ${surface}: a guest gets 404 for a members-only entry`, async () => {
    await twoEntries("product", ugc);
    expect((await get(url("secret"))).statusCode).toBe(NOT_FOUND);
  });
  it(`🔒 F-054 ${surface}: a signed-in non-member gets 404`, async () => {
    await twoEntries("product", ugc);
    expect((await get(url("secret"), { cookie: outsiderCookie })).statusCode).toBe(NOT_FOUND);
  });
  it(`🔒 F-054 ${surface}: a member reads them`, async () => {
    await twoEntries("product", ugc);
    expect((await get(url("secret"), { cookie: memberCookie })).statusCode).toBe(200);
  });
  it(`🔒 F-054 ${surface}: a public entry read on another organisation's storefront gets 404`, async () => {
    await twoEntries("product", ugc);
    expect((await get(url("open"))).statusCode, "control: the open entry answers").toBe(200);
    expect((await get(url("open"), { storefront: otherStorefront })).statusCode).toBe(NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------

describe.each([
  [
    "ugc-form",
    {
      ugc: { enabled: true, moderation: "auto", displayActive: true, allowGuests: true },
    } as Prisma.InputJsonObject,
  ],
  [
    "case-form",
    {
      case: {
        enabled: true,
        label: "Apply",
        statuses: ["NEW", "DONE"],
        initialStatus: "NEW",
      },
    } as Prisma.InputJsonObject,
  ],
] as const)("F-054 %s", (surface, config) => {
  // The form a reader is shown before writing about the entry, or opening a
  // case on it: as much a page of the entry as its comments.
  const url = (slug: string) => `/content/program/${slug}/${surface}`;

  it(`🔒 F-054 ${surface}: a guest gets 404 for a members-only entry`, async () => {
    await twoEntries("program", config);
    expect((await get(url("secret"))).statusCode).toBe(NOT_FOUND);
  });
  it(`🔒 F-054 ${surface}: a signed-in non-member gets 404`, async () => {
    await twoEntries("program", config);
    expect((await get(url("secret"), { cookie: outsiderCookie })).statusCode).toBe(NOT_FOUND);
  });
  it(`🔒 F-054 ${surface}: a member reads the form`, async () => {
    await twoEntries("program", config);
    expect((await get(url("secret"), { cookie: memberCookie })).statusCode).toBe(200);
  });
  it(`🔒 F-054 ${surface}: a public entry read on another organisation's storefront gets 404`, async () => {
    await twoEntries("program", config);
    expect((await get(url("open"))).statusCode, "control: the open entry answers").toBe(200);
    expect((await get(url("open"), { storefront: otherStorefront })).statusCode).toBe(NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------

describe("F-054 react", () => {
  const config = {
    engagement: { reactions: true, negativeReactions: false, favourites: false, pinning: false },
  } as Prisma.InputJsonObject;
  const url = (slug: string) => `/content/post/${slug}/react`;

  it("🔒 F-054 react: a signed-in non-member gets 404 for a members-only entry", async () => {
    const { secret } = await twoEntries("post", config);
    expect((await react(url("secret"), outsiderCookie)).statusCode).toBe(NOT_FOUND);
    expect(await prisma.ugcReaction.count({ where: { entryId: secret.id } })).toBe(0);
  });
  it("🔒 F-054 react: a member reacts", async () => {
    await twoEntries("post", config);
    expect((await react(url("secret"), memberCookie)).statusCode).toBe(200);
  });
  it("🔒 F-054 react: a public entry reacted to on another organisation's storefront gets 404", async () => {
    const { open } = await twoEntries("post", config);
    expect((await react(url("open"), outsiderCookie, otherStorefront)).statusCode).toBe(NOT_FOUND);
    expect(await prisma.ugcReaction.count({ where: { entryId: open.id } })).toBe(0);
    expect((await react(url("open"), outsiderCookie)).statusCode, "control").toBe(200);
  });
});

// ---------------------------------------------------------------------------

describe("F-054 specs", () => {
  async function seed() {
    const form = await prisma.specForm.create({ data: { key: `phone-${uid()}`, name: "Phone" } });
    const group = await prisma.specGroup.create({
      data: { formId: form.id, name: "Memory", sortOrder: 0 },
    });
    const key = await prisma.specKey.create({
      data: {
        groupId: group.id,
        formId: form.id,
        key: "ram",
        label: "RAM",
        type: "NUMBER",
        unit: "GB",
        sortOrder: 0,
      },
    });
    const { secret, open } = await twoEntries("phone", { specFormKey: form.key });
    await prisma.specValue.createMany({
      data: [
        { entryId: secret.id, specKeyId: key.id, value: 8 },
        { entryId: open.id, specKeyId: key.id, value: 16 },
      ],
    });
  }
  const url = (slug: string) => `/content/phone/${slug}/specs`;

  it("🔒 F-054 specs: a guest gets 404 for a members-only entry", async () => {
    await seed();
    expect((await get(url("secret"))).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 specs: a signed-in non-member gets 404", async () => {
    await seed();
    expect((await get(url("secret"), { cookie: outsiderCookie })).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 specs: a member reads the sheet", async () => {
    await seed();
    const res = await get(url("secret"), { cookie: memberCookie });
    expect(res.statusCode).toBe(200);
    expect(res.json().groups[0].keys[0].value).toBe(8);
  });
  it("🔒 F-054 specs: a public entry read on another organisation's storefront gets 404", async () => {
    await seed();
    expect((await get(url("open"))).statusCode, "control").toBe(200);
    expect((await get(url("open"), { storefront: otherStorefront })).statusCode).toBe(NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------

describe("F-054 specs compare", () => {
  async function seed() {
    await Promise.resolve();
    const form = await prisma.specForm.create({ data: { key: `phone-${uid()}`, name: "Phone" } });
    const group = await prisma.specGroup.create({
      data: { formId: form.id, name: "Memory", sortOrder: 0 },
    });
    const key = await prisma.specKey.create({
      data: {
        groupId: group.id,
        formId: form.id,
        key: "ram",
        label: "RAM",
        type: "NUMBER",
        unit: "GB",
        sortOrder: 0,
      },
    });
    const { secret, open } = await twoEntries("phone", { specFormKey: form.key });
    const other = await makeEntry(open.contentTypeId, "open-two");
    await prisma.specValue.createMany({
      data: [
        { entryId: secret.id, specKeyId: key.id, value: 8 },
        { entryId: open.id, specKeyId: key.id, value: 16 },
        { entryId: other.id, specKeyId: key.id, value: 32 },
      ],
    });
  }
  const slugsOf = (res: { json(): { entries: { slug: string }[] } }) =>
    res.json().entries.map((e) => e.slug);

  it("🔒 F-054 compare: a guest gets 404 when the only slug is members-only", async () => {
    await seed();
    expect((await get("/content/phone/specs/compare?slugs=secret")).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 compare: a signed-in non-member gets 404 when the only slug is members-only", async () => {
    await seed();
    const res = await get("/content/phone/specs/compare?slugs=secret", { cookie: outsiderCookie });
    expect(res.statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 compare: a members-only slug is omitted for a guest and a non-member, kept for a member", async () => {
    await seed();
    const query = "/content/phone/specs/compare?slugs=secret,open,open-two";
    const guest = await get(query);
    expect(guest.statusCode).toBe(200);
    expect(slugsOf(guest)).not.toContain("secret");
    expect(guest.body).not.toContain('"secret"');
    const outsider = await get(query, { cookie: outsiderCookie });
    expect(slugsOf(outsider)).not.toContain("secret");
    const member = await get(query, { cookie: memberCookie });
    expect(member.statusCode).toBe(200);
    expect(slugsOf(member)).toContain("secret");
  });
  it("🔒 F-054 compare: public entries compared on another organisation's storefront get 404", async () => {
    await seed();
    const query = "/content/phone/specs/compare?slugs=open,open-two";
    expect((await get(query)).statusCode, "control").toBe(200);
    expect((await get(query, { storefront: otherStorefront })).statusCode).toBe(NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------

describe("F-054 breadcrumb", () => {
  const url = (slug: string) => `/content/landing/${slug}/breadcrumb`;

  it("🔒 F-054 breadcrumb: a guest gets 404 for a members-only entry", async () => {
    await twoEntries("landing");
    expect((await get(url("secret"))).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 breadcrumb: a signed-in non-member gets 404", async () => {
    await twoEntries("landing");
    expect((await get(url("secret"), { cookie: outsiderCookie })).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 breadcrumb: a member reads the trail", async () => {
    await twoEntries("landing");
    expect((await get(url("secret"), { cookie: memberCookie })).statusCode).toBe(200);
  });
  it("🔒 F-054 breadcrumb: a public entry read on another organisation's storefront gets 404", async () => {
    await twoEntries("landing");
    expect((await get(url("open"))).statusCode, "control").toBe(200);
    expect((await get(url("open"), { storefront: otherStorefront })).statusCode).toBe(NOT_FOUND);
  });
});

// ---------------------------------------------------------------------------

describe("F-054 reverse relations", () => {
  async function seed() {
    const authorType = await makeType("author", {
      reverseRelations: [{ key: "articles", fromTypeKey: "blog-post", fromFieldKey: "author" }],
    });
    const postType = await makeType("blog-post");
    const secret = await makeEntry(authorType.id, "secret", GATED);
    const open = await makeEntry(authorType.id, "open");
    for (const [slug, to] of [
      ["by-secret", secret.id],
      ["by-open", open.id],
    ] as const) {
      const post = await makeEntry(postType.id, slug, { author: to });
      await prisma.entryReference.create({
        data: { fromEntryId: post.id, toEntryId: to, fieldKey: "author", sortOrder: 0 },
      });
    }
  }
  const url = (slug: string) => `/content/author/${slug}/reverse/articles`;

  it("🔒 F-054 reverse: a guest gets 404 for a members-only entry", async () => {
    await seed();
    expect((await get(url("secret"))).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 reverse: a signed-in non-member gets 404", async () => {
    await seed();
    expect((await get(url("secret"), { cookie: outsiderCookie })).statusCode).toBe(NOT_FOUND);
  });
  it("🔒 F-054 reverse: a member lists the referrers", async () => {
    await seed();
    const res = await get(url("secret"), { cookie: memberCookie });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
  });
  it("🔒 F-054 reverse: a public entry read on another organisation's storefront gets 404", async () => {
    await seed();
    expect((await get(url("open"))).statusCode, "control").toBe(200);
    expect((await get(url("open"), { storefront: otherStorefront })).statusCode).toBe(NOT_FOUND);
  });
});
