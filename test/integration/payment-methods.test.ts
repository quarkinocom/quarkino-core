import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.25 — payment methods / "paths": the admin surface over the provider
 * seam. Proves credentials are write-only (never returned), an unknown provider
 * is refused, methods soft-delete to a trash tab, and checkout only ever offers
 * enabled methods whose provider is registered and whose currency matches.
 */

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("payment methods / paths (T29.25)", () => {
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
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
  });

  async function admin(adminRole: "SUPER_ADMIN" | "EDITOR") {
    const u = await prisma.user.create({
      data: {
        email: `${adminRole}-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  it("creates a Stripe-backed method with write-only credentials", async () => {
    const cookie = await admin("SUPER_ADMIN");
    const res = await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: {
        key: "stripe-eur",
        title: "Card (Stripe)",
        providerKey: "stripe",
        currencyCodes: ["EUR"],
        credentials: { secretKey: "sk_live_hidden" },
      },
    });
    expect(res.statusCode).toBe(201);
    const method = res.json().method;
    expect(method).toMatchObject({ key: "stripe-eur", providerKey: "stripe", enabled: true });
    // The value is never echoed; only the field NAME is.
    expect(method.credentialFields).toEqual(["secretKey"]);
    expect(JSON.stringify(method)).not.toContain("sk_live_hidden");
    // Stored encrypted, not in plaintext.
    const row = await prisma.paymentMethod.findFirstOrThrow({ where: { key: "stripe-eur" } });
    expect(JSON.stringify(row.credentials)).not.toContain("sk_live_hidden");
  });

  it("refuses an unknown provider and a duplicate key", async () => {
    const cookie = await admin("SUPER_ADMIN");
    const unknown = await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: { key: "ghost", title: "Ghost", providerKey: "does-not-exist" },
    });
    expect(unknown.statusCode).toBe(422);

    const first = { key: "dup", title: "One", providerKey: "stripe" };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/admin/payments/methods",
          headers: { cookie },
          payload: first,
        })
      ).statusCode,
    ).toBe(201);
    const second = await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: { ...first, title: "Two" },
    });
    expect(second.statusCode).toBe(409);
  });

  it("lists by online/offline, moves to trash, and restores", async () => {
    const cookie = await admin("SUPER_ADMIN");
    const online = await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: { key: "card", title: "Card", providerKey: "stripe" },
    });
    await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: { key: "bank", title: "Bank transfer", providerKey: "offline", isOffline: true },
    });
    const id = online.json().method.id;

    const onlineList = await app.inject({
      method: "GET",
      url: "/admin/payments/methods?offline=false",
      headers: { cookie },
    });
    expect(onlineList.json().methods.map((m: { key: string }) => m.key)).toEqual(["card"]);
    // The registered providers travel with the list (the create dropdown).
    expect(onlineList.json().providers.map((p: { key: string }) => p.key)).toContain("stripe");

    // Soft-delete → gone from live, present in trash, restorable.
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/admin/payments/methods/${id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(200);
    const trash = await app.inject({
      method: "GET",
      url: "/admin/payments/methods?trashed=true",
      headers: { cookie },
    });
    expect(trash.json().methods.map((m: { key: string }) => m.key)).toEqual(["card"]);
    // The trash is split by kind as the live list is (#93).
    for (const [offline, keys] of [
      ["true", []],
      ["false", ["card"]],
    ] as const) {
      const split = await app.inject({
        method: "GET",
        url: `/admin/payments/methods?trashed=true&offline=${offline}`,
        headers: { cookie },
      });
      expect(split.json().methods.map((m: { key: string }) => m.key)).toEqual(keys);
    }
    await app.inject({
      method: "POST",
      url: `/admin/payments/methods/${id}/restore`,
      headers: { cookie },
    });
    const live = await app.inject({
      method: "GET",
      url: "/admin/payments/methods",
      headers: { cookie },
    });
    expect(
      live
        .json()
        .methods.map((m: { key: string }) => m.key)
        .sort(),
    ).toEqual(["bank", "card"]);
  });

  it("denies an admin without settings:manage (403)", async () => {
    const editor = await admin("EDITOR");
    const res = await app.inject({
      method: "GET",
      url: "/admin/payments/methods",
      headers: { cookie: editor },
    });
    expect(res.statusCode).toBe(403);
  });

  it("checkout offers only enabled, currency-matching methods", async () => {
    const cookie = await admin("SUPER_ADMIN");
    // Enabled EUR method, an enabled USD-only one, and a disabled EUR one.
    await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: {
        key: "eur-card",
        title: "EUR card",
        providerKey: "stripe",
        currencyCodes: ["EUR"],
      },
    });
    await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: {
        key: "usd-card",
        title: "USD card",
        providerKey: "stripe",
        currencyCodes: ["USD"],
      },
    });
    await app.inject({
      method: "POST",
      url: "/admin/payments/methods",
      headers: { cookie },
      payload: {
        key: "off",
        title: "Off",
        providerKey: "stripe",
        currencyCodes: ["EUR"],
        enabled: false,
      },
    });

    const res = await app.inject({ method: "GET", url: "/checkout/payment-methods?currency=EUR" });
    expect(res.statusCode).toBe(200);
    expect(res.json().methods.map((m: { key: string }) => m.key)).toEqual(["eur-card"]);
  });
});
