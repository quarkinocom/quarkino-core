import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.4 — the admin sale-rules surface: a self-describing form, a partial
 * write, and a dry-run preview.
 *
 * The two properties every case circles back to: the descriptor and the write
 * path always agree (a rule that is hidden or disabled is also rejected), and a
 * preview never touches a row.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("admin sale rules (M29 T29.4)", () => {
  let app: FastifyInstance;
  let superAdmin: string;
  let fulfillment: string;
  let customer: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();

    const admin = await prisma.user.create({
      data: { email: "root@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const ops = await prisma.user.create({
      data: { email: "ops@x.com", role: "ADMIN" },
    });
    await giveSystemRole(ops.id, "fulfillment");
    const shopper = await prisma.user.create({ data: { email: "buyer@x.com" } });
    superAdmin = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    fulfillment = `access_token=${app.jwt.sign({ userId: ops.id })}`;
    customer = `access_token=${app.jwt.sign({ userId: shopper.id })}`;

    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION", isRoutable: true },
    });
  });

  const get = (cookie: string, key = "product") =>
    app.inject({
      method: "GET",
      url: `/admin/content-types/${key}/sale-rules`,
      headers: { cookie },
    });
  const put = (cookie: string, payload: Record<string, unknown>, key = "product") =>
    app.inject({
      method: "PUT",
      url: `/admin/content-types/${key}/sale-rules`,
      headers: { cookie },
      payload,
    });
  const preview = (cookie: string, payload: Record<string, unknown>, key = "product") =>
    app.inject({
      method: "POST",
      url: `/admin/content-types/${key}/sale-rules/preview`,
      headers: { cookie },
      payload,
    });

  describe("reading the form", () => {
    it("returns the descriptor, the values and where each came from", async () => {
      const res = await get(superAdmin);
      expect(res.statusCode).toBe(200);
      const body = res.json();

      expect(body.typeKey).toBe("product");
      expect(body.enabled).toBe(false);
      expect(body.updatedAt).toEqual(expect.any(String));

      const panel = body.panels.find((p: { key: string }) => p.key === "reservation");
      expect(panel).toMatchObject({ key: "reservation", group: "fulfillment" });
      expect(panel.title).toBe("Reserve the piece"); // resolved, not a raw key
      expect(panel.titleKey).toBe("sale_rules.reservation.title");

      const ttl = panel.fields.find((f: { key: string }) => f.key === "reserve_ttl_hours");
      expect(ttl).toMatchObject({ type: "duration_hours", min: 1, max: 720 });
      expect(ttl.label).toBe("Hold duration (hours)");
      expect(ttl.dependsOn).toEqual({ field: "reserve_enabled", equals: true });

      expect(body.values.reserve_ttl_hours).toBe(48);
      expect(body.source.reserve_ttl_hours).toBe("default");
    });

    it("never lets a proxy cache the form", async () => {
      const res = await get(superAdmin);
      expect(res.headers["cache-control"]).toBe("no-store");
    });

    it("localizes the form for the admin's panel locale", async () => {
      await prisma.setting.create({
        data: {
          key: "i18n_active_locales",
          group: "locales",
          label: "Active locales",
          type: "TEXT",
          value: JSON.stringify(["en", "fa"]),
        },
      });
      const res = await app.inject({
        method: "GET",
        url: "/admin/content-types/product/sale-rules?locale=fa",
        headers: { cookie: superAdmin },
      });
      const panel = res.json().panels.find((p: { key: string }) => p.key === "reservation");
      expect(panel.title).toBe("رزرو کالا");
    });

    it("marks a dependency-gated field disabled once its control is off", async () => {
      await put(superAdmin, { values: { reserve_enabled: false } });
      const panel = (await get(superAdmin))
        .json()
        .panels.find((p: { key: string }) => p.key === "reservation");
      expect(
        panel.fields.find((f: { key: string }) => f.key === "reserve_ttl_hours").disabled,
      ).toBe(true);
    });

    it("hides a panel the reader lacks the capability for", async () => {
      const body = (await get(fulfillment)).json();
      // A fulfillment admin holds `orders:manage` (payment, fulfillment,
      // digital), `order_desk:manage` (order_desk), `shipping:manage`
      // (shipping) and `coupons:manage` (campaigns, discount codes) — and
      // nothing gated on `settings:manage` (general, product_code, inventory,
      // currencies, tax, reservation, customer, invoice). Ordered by (group,
      // sortOrder, key): checkout → fulfillment → money (T29.16 AC10).
      //
      // 🔴 `order_desk` is the newest member and it is here on purpose (#1059):
      // the desk's own limits are gated on the desk's own capability, so a shop
      // can let somebody run the desk without letting them redraw the workflow —
      // and the same role that runs the desk can set what it may type. The
      // reservation panel beside it stays hidden, which is what makes this an
      // assertion about capabilities rather than about the group.
      expect(body.panels.map((p: { key: string }) => p.key)).toEqual([
        "payment",
        "fulfillment",
        "shipping",
        "digital",
        "order_desk",
        "campaigns",
        "coupons",
      ]);
      expect(body.values).toHaveProperty("order_backdate_max_days");
      expect(body.values).not.toHaveProperty("reserve_max_lifetime_hours");
      expect(body.values).not.toHaveProperty("reserve_ttl_hours");
      expect(body.values).not.toHaveProperty("tax_behavior");
      expect(body.values).not.toHaveProperty("invoice_enabled");
      expect(body.values).toHaveProperty("campaigns_enabled");
      expect(body.values).toHaveProperty("coupons_max_per_cart");
      expect(body.values).toHaveProperty("download_limit");
      expect(body.values).toHaveProperty("shipping_active");
      expect(body.values).toHaveProperty("payment_methods");
    });

    it("404s an unknown content type and 401/403s the wrong caller", async () => {
      expect((await get(superAdmin, "ghost")).statusCode).toBe(404);
      expect(
        (await app.inject({ method: "GET", url: "/admin/content-types/product/sale-rules" }))
          .statusCode,
      ).toBe(401);
      expect((await get(customer)).statusCode).toBe(403);
    });
  });

  describe("writing", () => {
    it("saves a rule and reports it as coming from the type", async () => {
      const res = await put(superAdmin, { enabled: true, values: { reserve_ttl_hours: 72 } });
      expect(res.statusCode).toBe(200);
      expect(res.json().enabled).toBe(true);
      expect(res.json().values.reserve_ttl_hours).toBe(72);
      expect(res.json().source.reserve_ttl_hours).toBe("type");

      // And it is what the rest of the system now resolves.
      const stored = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      expect(stored.config).toMatchObject({
        sale: { enabled: true, values: { reserve_ttl_hours: 72 } },
      });
    });

    it("changes only the submitted keys and leaves other config blocks alone", async () => {
      const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      await prisma.contentType.update({
        where: { id: type.id },
        data: {
          config: {
            specFormKey: "bag-specs",
            sale: { enabled: true, values: { reserve_enabled: true, reserve_ttl_hours: 24 } },
          },
        },
      });

      await put(superAdmin, { values: { reserve_ttl_hours: 36 } });

      const after = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      expect(after.config).toMatchObject({
        specFormKey: "bag-specs", // untouched sibling block survives
        sale: { enabled: true, values: { reserve_enabled: true, reserve_ttl_hours: 36 } },
      });
    });

    it("rejects a value outside its range and persists nothing", async () => {
      const res = await put(superAdmin, { values: { reserve_ttl_hours: 5000 } });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.reserve_ttl_hours).toBe(
        "This value is outside the allowed range.",
      );

      const stored = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      expect(stored.config).toBeNull();
    });

    it("rejects an unknown rule key outright", async () => {
      const res = await put(superAdmin, { values: { make_me_rich: true } });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.make_me_rich).toBe("This is not a known rule.");
    });

    it("refuses a rule whose dependency is unmet", async () => {
      await put(superAdmin, { values: { reserve_enabled: false } });
      const res = await put(superAdmin, { values: { reserve_ttl_hours: 12 } });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.reserve_ttl_hours).toContain("depends on");
    });

    it("accepts the control and its dependent in one write", async () => {
      await put(superAdmin, { values: { reserve_enabled: false } });
      const res = await put(superAdmin, {
        values: { reserve_enabled: true, reserve_ttl_hours: 12 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().values.reserve_ttl_hours).toBe(12);
    });

    it("answers 403 — not a field message — when the writer lacks the panel's capability", async () => {
      const res = await put(fulfillment, { values: { reserve_ttl_hours: 12 } });
      expect(res.statusCode).toBe(403);
    });

    it("guards flipping a type into a shop with settings:manage", async () => {
      expect((await put(fulfillment, { enabled: true })).statusCode).toBe(403);
      expect((await put(superAdmin, { enabled: true })).statusCode).toBe(200);
    });

    it("refuses a write built on a stale read", async () => {
      const stale = (await get(superAdmin)).json().updatedAt;
      await put(superAdmin, { values: { reserve_ttl_hours: 60 } });

      const res = await put(superAdmin, { values: { reserve_ttl_hours: 70 }, updatedAt: stale });
      expect(res.statusCode).toBe(409);
      expect((await get(superAdmin)).json().values.reserve_ttl_hours).toBe(60);

      const fresh = (await get(superAdmin)).json().updatedAt;
      expect(
        (await put(superAdmin, { values: { reserve_ttl_hours: 70 }, updatedAt: fresh })).statusCode,
      ).toBe(200);
    });

    it("writes exactly one audit row carrying only the changed keys", async () => {
      await put(superAdmin, { values: { reserve_ttl_hours: 72 } });

      const logs = await prisma.auditLog.findMany({ where: { action: "sale_rules.update" } });
      expect(logs).toHaveLength(1);
      // F-606: the type's id, as its own config audit records it.
      const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      expect(logs[0]).toMatchObject({ targetType: "content_type", targetId: type.id });
      expect(logs[0]?.metadata).toEqual({
        changes: [{ key: "reserve_ttl_hours", panel: "reservation", from: 48, to: 72 }],
      });
    });

    it("takes effect immediately for the rest of the system (cache busted)", async () => {
      const { getReservationConfig } =
        await import("../../src/services/commerce/commerce-settings.js");
      expect((await getReservationConfig("product")).ttlHours).toBe(48);

      await put(superAdmin, { values: { reserve_ttl_hours: 96 } });
      expect((await getReservationConfig("product")).ttlHours).toBe(96);
    });
  });

  describe("F-178 — the automatic short link section", () => {
    const patchConfig = async (config: Record<string, unknown>) => {
      const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      return app.inject({
        method: "PATCH",
        url: `/admin/content-types/${type.id}`,
        headers: { cookie: superAdmin },
        payload: { config },
      });
    };
    const storedConfig = async () =>
      (await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } })).config as Record<
        string,
        unknown
      > | null;

    it("🔴 F-178 — autoShortLink is set through the API, survives both saves, and mints a link", async () => {
      expect((await patchConfig({ autoShortLink: true })).statusCode).toBe(200);
      expect((await storedConfig())?.autoShortLink).toBe(true);

      // The sale-rules save used to rebuild the config from the sections it knew.
      expect((await put(superAdmin, { values: { reserve_ttl_hours: 72 } })).statusCode).toBe(200);
      expect((await storedConfig())?.autoShortLink, "a sale-rules save erased it").toBe(true);

      // A config save that sends it again, and one that sends something else.
      expect(
        (await patchConfig({ autoShortLink: true, layout: { enabled: true } })).statusCode,
      ).toBe(200);
      expect((await storedConfig())?.autoShortLink).toBe(true);

      const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      const entry = await prisma.entry.create({
        data: { contentTypeId: type.id, slug: "p1", urlEncode: "p1-en", title: "P1", data: {} },
      });
      const { mintShortLinkForEntry } =
        await import("../../src/services/seo/short-link.service.js");
      await mintShortLinkForEntry({ id: entry.id, organizationId: entry.organizationId });
      expect(await prisma.shortLink.count({ where: { targetEntryId: entry.id } })).toBe(1);

      const refused = await patchConfig({ autoShortLink: "yes" });
      expect(refused.statusCode).toBe(422);
      expect(refused.body).toContain("config.autoShortLink");
    });
  });

  describe("feature gating", () => {
    it("removes the panel and blocks its keys when the module is off", async () => {
      await prisma.featureFlag.create({ data: { key: "cart", enabled: false } });
      const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
      await bustFeatureStatesCache();

      const body = (await get(superAdmin)).json();
      expect(body.panels.find((p: { key: string }) => p.key === "reservation")).toBeUndefined();

      const res = await put(superAdmin, { values: { reserve_ttl_hours: 12 } });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.reserve_ttl_hours).toBe(
        "This rule belongs to a module that is turned off.",
      );
    });
  });

  describe("preview", () => {
    it("shows the before/after and the changed keys", async () => {
      await put(superAdmin, { values: { reserve_ttl_hours: 24 } });

      const res = await preview(superAdmin, { values: { reserve_ttl_hours: 96 } });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.before.values.reserve_ttl_hours).toBe(24);
      expect(body.after.values.reserve_ttl_hours).toBe(96);
      expect(body.changes).toEqual([
        { key: "reserve_ttl_hours", panel: "reservation", from: 24, to: 96 },
      ]);
    });

    it("writes nothing at all", async () => {
      const before = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      await preview(superAdmin, { values: { reserve_ttl_hours: 96 } });

      const after = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
      expect(after.config).toEqual(before.config);
      expect(after.updatedAt.toISOString()).toBe(before.updatedAt.toISOString());
      expect((await get(superAdmin)).json().values.reserve_ttl_hours).toBe(48);
      expect(await prisma.auditLog.count()).toBe(0);
    });

    it("rejects a candidate the save would reject, with the same reason", async () => {
      const res = await preview(superAdmin, { values: { reserve_ttl_hours: 5000 } });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.details.fields.reserve_ttl_hours).toBe(
        "This value is outside the allowed range.",
      );
    });

    it("reports no changes for a no-op candidate", async () => {
      const res = await preview(superAdmin, { values: { reserve_ttl_hours: 48 } });
      expect(res.json().changes).toEqual([]);
    });
  });
});
