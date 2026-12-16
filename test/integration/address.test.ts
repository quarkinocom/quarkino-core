import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

const VALID = {
  firstName: "Sofia",
  lastName: "Rossi",
  address1: "Via Roma 8",
  city: "Milano",
  countryCode: "IT",
  zip: "20121",
};

describe("address book", () => {
  let app: FastifyInstance;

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
    // Address validation checks the country against the ISO reference table.
    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "NL", name: "Netherlands", isEu: true },
        { code: "GB", name: "United Kingdom", isEu: false },
      ],
      skipDuplicates: true,
    });
  });

  async function authFor(email: string) {
    const user = await prisma.user.create({ data: { email } });
    return { user, headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}` } };
  }

  it("requires authentication", async () => {
    expect((await app.inject({ method: "GET", url: "/me/addresses" })).statusCode).toBe(401);
  });

  it("makes the first address the default", async () => {
    const { headers } = await authFor("vip@example.com");
    const res = await app.inject({ method: "POST", url: "/me/addresses", headers, payload: VALID });

    expect(res.statusCode).toBe(201);
    expect(res.json().address).toMatchObject({ city: "Milano", isDefault: true });
  });

  it("keeps a single default when a new address is set as default", async () => {
    const { headers } = await authFor("vip@example.com");
    const first = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers,
      payload: VALID,
    });
    await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers,
      payload: { ...VALID, city: "Roma", isDefault: true },
    });

    const list = (await app.inject({ method: "GET", url: "/me/addresses", headers })).json()
      .addresses as { id: string; city: string; isDefault: boolean }[];

    expect(list).toHaveLength(2);
    const defaults = list.filter((a) => a.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0]?.city).toBe("Roma");
    expect(list.find((a) => a.id === first.json().address.id)?.isDefault).toBe(false);
  });

  it("switches the default via the default endpoint", async () => {
    const { headers } = await authFor("vip@example.com");
    const a = await app.inject({ method: "POST", url: "/me/addresses", headers, payload: VALID });
    const b = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers,
      payload: { ...VALID, city: "Roma" },
    });
    const bId = b.json().address.id as string;

    const res = await app.inject({ method: "POST", url: `/me/addresses/${bId}/default`, headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().address.isDefault).toBe(true);

    const reloadedA = await prisma.address.findUnique({ where: { id: a.json().address.id } });
    expect(reloadedA?.isDefault).toBe(false);
  });

  it("promotes another address to default when the default is deleted", async () => {
    const { user, headers } = await authFor("vip@example.com");
    const def = await app.inject({ method: "POST", url: "/me/addresses", headers, payload: VALID });
    await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers,
      payload: { ...VALID, city: "Roma" },
    });

    const del = await app.inject({
      method: "DELETE",
      url: `/me/addresses/${def.json().address.id}`,
      headers,
    });
    expect(del.statusCode).toBe(204);

    const remaining = await prisma.address.findMany({ where: { userId: user.id } });
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.isDefault).toBe(true);
  });

  it("404s when touching another customer's address", async () => {
    const other = await authFor("other@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers: other.headers,
      payload: VALID,
    });
    const otherId = created.json().address.id as string;

    const me = await authFor("me@example.com");
    const res = await app.inject({
      method: "PATCH",
      url: `/me/addresses/${otherId}`,
      headers: me.headers,
      payload: { city: "Hacked" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("validates required fields and formats", async () => {
    const { headers } = await authFor("vip@example.com");

    const missing = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers,
      payload: {
        firstName: "Sofia",
        lastName: "Rossi",
        city: "Milano",
        countryCode: "IT",
        zip: "20121",
      }, // no address1
    });
    expect(missing.statusCode).toBe(400);

    const badCountry = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers,
      payload: { ...VALID, countryCode: "Italy" },
    });
    expect(badCountry.statusCode).toBe(400);
  });
});
