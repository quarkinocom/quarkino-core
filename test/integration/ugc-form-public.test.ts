import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

const UGC_CONFIG = {
  ugc: {
    enabled: true,
    moderation: "manual",
    requireLogin: false,
    allowGuests: true,
    rating: { enabled: true, scale: 5, required: true },
    fields: {
      name: "required",
      email: "required",
      mobile: "optional",
      text: "required",
    },
  },
};

async function ugcType(config: unknown = UGC_CONFIG) {
  const type = await prisma.contentType.create({
    data: {
      key: `product-${Math.random().toString(36).slice(2)}`,
      name: "Product",
      kind: "COLLECTION",
      config: config as object,
    },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A bag",
      slug: `bag-${Math.random().toString(36).slice(2)}`,
      status: "PUBLISHED",
      data: {},
    },
  });
  return { type, entry };
}

describe("public UGC form (T24.2)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("a guest gets the resolved matrix + rating + posting rights, no internal ids", async () => {
    const { type, entry } = await ugcType();
    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/ugc-form`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.type).toBe(type.key);
    expect(body.plan.canPost).toBe(true);
    expect(body.plan.rating).toEqual({ enabled: true, scale: 5, required: true });
    const byKey = Object.fromEntries(body.plan.fields.map((f: { key: string }) => [f.key, f]));
    expect(byKey.email.requirement).toBe("required");
    expect(byKey.name.prefilled).toBe(false);
    // no internal identifiers leak
    expect(JSON.stringify(body)).not.toContain(entry.id);
    expect(JSON.stringify(body)).not.toContain(type.id);
  });

  it("a logged-in viewer's identity fields are marked pre-filled", async () => {
    const { type, entry } = await ugcType();
    const user = await prisma.user.create({
      data: {
        email: "jane@x.com",
        firstName: "Jane",
        lastName: "Roe",
        phone: "+3912345",
        role: "CUSTOMER",
      },
    });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/ugc-form`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const byKey = Object.fromEntries(
      res.json().plan.fields.map((f: { key: string }) => [f.key, f]),
    );
    expect(byKey.name).toMatchObject({ prefilled: true, value: "Jane Roe" });
    expect(byKey.email).toMatchObject({ prefilled: true, value: "jane@x.com" });
  });

  it("serves an ETag and answers 304 to a matching If-None-Match", async () => {
    const { type, entry } = await ugcType();
    const first = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/ugc-form`,
    });
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const second = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/ugc-form`,
      headers: { "if-none-match": etag },
    });
    expect(second.statusCode).toBe(304);
  });

  it("404s when the type is not UGC-enabled", async () => {
    const { type, entry } = await ugcType({ ugc: { enabled: false } });
    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/ugc-form`,
    });
    expect(res.statusCode).toBe(404);
  });

  it("requireLogin blocks a guest with a reason but still returns the form", async () => {
    const { type, entry } = await ugcType({
      ugc: { enabled: true, requireLogin: true, fields: { text: "required" } },
    });
    const res = await app.inject({
      method: "GET",
      url: `/content/${type.key}/${entry.slug}/ugc-form`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().plan.canPost).toBe(false);
    expect(res.json().plan.denyReason).toBe("login_required");
  });
});
