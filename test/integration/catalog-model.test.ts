import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { catalogFixture } = await import("../fixtures/catalog.js");

// T2.1 — the catalog content model + jsonb indexes.

describe("catalog content model", () => {
  let app: FastifyInstance;
  let cookie: string;
  let productTypeId: string;
  let brandId: string;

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
    await catalogFixture();
    const admin = await prisma.user.create({ data: { email: "admin@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const productType = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    productTypeId = productType.id;
    const brandType = await prisma.contentType.findUniqueOrThrow({ where: { key: "brand" } });
    const brand = await prisma.entry.create({
      data: {
        contentTypeId: brandType.id,
        title: "Example Works",
        slug: "example-works",
        locale: "en",
        data: {},
      },
    });
    brandId = brand.id;
  });

  const createProduct = (data: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/admin/entries",
      headers: { cookie },
      payload: { contentTypeId: productTypeId, title: "Birch 30", slug: "birch-30", data },
    });

  it("defines brand/collection/product types with their fields", async () => {
    const product = await prisma.contentType.findUniqueOrThrow({
      where: { key: "product" },
      include: { fields: { include: { field: true } } },
    });
    const keys = product.fields.map((f) => f.field.key);
    expect(keys).toEqual(expect.arrayContaining(["price_cents", "brand", "availability", "color"]));
    expect(await prisma.contentType.findUnique({ where: { key: "brand" } })).not.toBeNull();
    expect(await prisma.contentType.findUnique({ where: { key: "collection" } })).not.toBeNull();
  });

  it("accepts a valid product payload (price, brand ref, facets)", async () => {
    const res = await createProduct({
      price_cents: 1500000,
      compare_at_cents: 1800000,
      availability: "in_stock",
      quantity: 1,
      brand: brandId,
      color: "black",
      material: "leather",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().entry.data).toMatchObject({ price_cents: 1500000, brand: brandId });
  });

  it("rejects an out-of-range SELECT value (422)", async () => {
    const res = await createProduct({
      price_cents: 1000,
      availability: "in_stock",
      color: "purple",
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields.color).toBeTruthy();
  });

  it("rejects a brand reference of the wrong type (422)", async () => {
    // brandId is a brand; pointing `brand` at a product-typed id must fail.
    const other = await prisma.entry.create({
      data: { contentTypeId: productTypeId, title: "X", slug: "x", locale: "en", data: {} },
    });
    const res = await createProduct({ price_cents: 1000, brand: other.id });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields.brand).toMatch(/type/i);
  });

  it("has the jsonb price/brand indexes", async () => {
    const rows = await prisma.$queryRawUnsafe<{ indexname: string }[]>(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'entries' AND indexname LIKE 'entries_%_idx'",
    );
    const names = rows.map((r) => r.indexname);
    expect(names).toEqual(
      expect.arrayContaining([
        "entries_data_gin_idx",
        "entries_price_cents_idx",
        "entries_brand_idx",
        "entries_availability_idx",
      ]),
    );
  });
});
