import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdmin, asGuest, asUser } from "../helpers/actors.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

/**
 * The stock vocabulary over the API (M38 T38.3a, bundle T30.79).
 *
 * The distinction the endpoints exist to hold: **kinds are code, reasons are
 * data**. An operator adds "water damage" without a deploy; nobody adds a
 * seventh kind, because an unbounded kind vocabulary makes "how much did we
 * write off this quarter" unanswerable.
 */
describe("admin inventory vocabulary (M38 T38.3a)", () => {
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
  });

  const get = (url: string, cookie?: string) =>
    app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });

  it("lists the six kinds, each with its sign and meaning", async () => {
    const { cookie } = await asAdmin(app);
    const res = await get("/admin/inventory/kinds", cookie);
    expect(res.statusCode).toBe(200);
    const kinds = res.json().kinds as { key: string; sign: string }[];
    expect(kinds.map((k) => k.key)).toEqual([
      "stock_in",
      "sold_out",
      "returned_in",
      "returned_to_supplier",
      "written_off",
      "adjustment",
    ]);
    // `adjustment` is the only kind that may go either way — a count can be
    // wrong in both directions, and nothing else can.
    expect(kinds.filter((k) => k.sign === "either").map((k) => k.key)).toEqual(["adjustment"]);
    // There is no way to add one.
    expect((await app.inject({ method: "POST", url: "/admin/inventory/kinds" })).statusCode).toBe(
      404,
    );
  });

  it("lists the seeded reasons, active ones by default", async () => {
    const { cookie } = await asAdmin(app);
    await prisma.stockReason.update({ where: { key: "stolen" }, data: { isActive: false } });

    const active = (await get("/admin/inventory/reasons", cookie)).json().reasons as {
      key: string;
    }[];
    expect(active.map((r) => r.key)).not.toContain("stolen");
    expect(active.map((r) => r.key)).toContain("damaged");

    const all = (await get("/admin/inventory/reasons?includeInactive=true", cookie)).json()
      .reasons as { key: string }[];
    expect(all.map((r) => r.key)).toContain("stolen");

    const written = (await get("/admin/inventory/reasons?kind=written_off", cookie)).json()
      .reasons as { kind: string }[];
    expect(written.every((r) => r.kind === "written_off")).toBe(true);
  });

  it("adds a reason without a deploy (AC3), and refuses an unknown kind", async () => {
    const { cookie } = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/inventory/reasons",
      headers: { cookie },
      payload: { kind: "written_off", key: "water_damage", name: "Water damage" },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().reason).toMatchObject({
      key: "water_damage",
      kind: "written_off",
      isSystem: false,
    });

    const bogus = await app.inject({
      method: "POST",
      url: "/admin/inventory/reasons",
      headers: { cookie },
      payload: { kind: "teleported", key: "beamed_up", name: "Beamed up" },
    });
    expect(bogus.statusCode).toBe(422);
  });

  it("refuses a duplicate key with a 409", async () => {
    const { cookie } = await asAdmin(app);
    const res = await app.inject({
      method: "POST",
      url: "/admin/inventory/reasons",
      headers: { cookie },
      payload: { kind: "written_off", key: "damaged", name: "Damaged again" },
    });
    expect(res.statusCode).toBe(409);
  });

  it("renames a reason but refuses to re-file or re-key it", async () => {
    const { cookie } = await asAdmin(app);
    const damaged = await prisma.stockReason.findUniqueOrThrow({ where: { key: "damaged" } });

    const renamed = await app.inject({
      method: "PATCH",
      url: `/admin/inventory/reasons/${damaged.id}`,
      headers: { cookie },
      payload: { name: "Damaged in the shop" },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().reason.name).toBe("Damaged in the shop");

    // The body schema does not accept them at all — a caller cannot even try.
    const refiled = await app.inject({
      method: "PATCH",
      url: `/admin/inventory/reasons/${damaged.id}`,
      headers: { cookie },
      payload: { kind: "stock_in" },
    });
    expect(refiled.statusCode).toBe(400);
  });

  it("deletes an unused reason and refuses one the system writes", async () => {
    const { cookie } = await asAdmin(app);
    const created = await app.inject({
      method: "POST",
      url: "/admin/inventory/reasons",
      headers: { cookie },
      payload: { kind: "written_off", key: "chewed", name: "Chewed" },
    });
    const id = created.json().reason.id as string;
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/inventory/reasons/${id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(204);

    const sale = await prisma.stockReason.findUniqueOrThrow({ where: { key: "sale" } });
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/inventory/reasons/${sale.id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(409);
  });

  it("404s an unknown reason rather than confirming the id space", async () => {
    const { cookie } = await asAdmin(app);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/admin/inventory/reasons/nope",
          headers: { cookie },
          payload: { name: "x" },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("401s an anonymous caller and 403s one without the permission", async () => {
    expect((await get("/admin/inventory/reasons", asGuest().cookie)).statusCode).toBe(401);

    const customer = await asUser(app);
    expect((await get("/admin/inventory/reasons", customer.cookie)).statusCode).toBe(403);
  });
});
