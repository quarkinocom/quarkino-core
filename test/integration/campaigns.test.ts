import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.11 — scheduled sales, end to end.
 *
 * The unit suite (`campaign.test.ts`) owns the arithmetic and the precedence
 * matrix; this file proves the parts that only exist once a database and an
 * HTTP surface are involved: the badge on the card, the window opening and
 * closing on its own, tax computed on the sale price, and the write guards.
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

// Wrapped, not replaced: the real loader runs, and #1118's no-N+1 criterion
// counts how many times a response asks it for campaigns.
vi.mock("../../src/services/i18n/translation-store.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/services/i18n/translation-store.js")>();
  return { ...actual, loadEntityTranslations: vi.fn(actual.loadEntityTranslations) };
});

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { buildPriceContext, resolvePricesFor } =
  await import("../../src/services/catalog/price.service.js");
const { resolveTaxContext } =
  await import("../../src/services/commerce/tax/tax-context.service.js");
const { computeTax } = await import("../../src/services/commerce/tax/compute.js");
const campaignRepo = await import("../../src/repositories/catalog/campaign.repository.js");
const translations = await import("../../src/services/i18n/translation-store.js");

describe("campaigns (M29 T29.11)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let editorCookie: string;
  let productTypeId: string;
  let entryId: string;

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
    await bustSaleRules();
    await bustCurrencyCache();

    const admin = await prisma.user.create({
      data: { email: "root@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    const editor = await prisma.user.create({
      data: { email: "editor@x.com", role: "ADMIN" },
    });
    await giveSystemRole(editor.id, "editor");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    editorCookie = `access_token=${app.jwt.sign({ userId: editor.id })}`;

    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", isDefault: true },
    });
    const type = await prisma.contentType.create({
      data: {
        key: "product",
        name: "Products",
        kind: "COLLECTION",
        isRoutable: true,
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    productTypeId = type.id;
    entryId = (
      await prisma.entry.create({
        data: {
          contentTypeId: productTypeId,
          title: "Bag One",
          slug: "bag-one",
          urlEncode: "bag-one",
          locale: "en",
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: { price_cents: 120000, availability: "in_stock" },
        },
      })
    ).id;
    await bustSaleRules();
  });

  afterEach(async () => {
    await bustSaleRules();
    await bustCurrencyCache();
  });

  async function makeCampaign(over: Record<string, unknown> = {}) {
    return prisma.campaign.create({
      data: {
        key: "summer",
        name: "Summer sale",
        discountKind: "PERCENT",
        value: 1000,
        badgeLabel: "-10%",
        ...over,
      },
    });
  }

  const listProducts = () => app.inject({ method: "GET", url: "/catalog/products" });

  describe("AC1 — the storefront", () => {
    it("shows the campaign price, the original, and the badge", async () => {
      const endsAt = new Date(Date.now() + 86_400_000);
      await makeCampaign({ endsAt });

      const card = (await listProducts()).json().products[0];
      expect(card.price).toMatchObject({ amountMinor: 108000, compareAtMinor: 120000 });
      expect(card.onSale).toBe(true);
      expect(card.price.campaign).toMatchObject({
        key: "summer",
        badgeLabel: "-10%",
        originalMinor: 120000,
        endsAt: endsAt.toISOString(),
      });
    });

    it("🔴 #268: sales that stack take off no more than the shop's ceiling, on the card, the page, the basket and the price history", async () => {
      await prisma.contentType.update({
        where: { id: productTypeId },
        data: {
          config: { sale: { enabled: true, values: { campaigns_max_discount_percent: 70 } } },
        },
      });
      await bustSaleRules();
      for (const key of ["first", "second"]) {
        await makeCampaign({ key, name: key, value: 6000, stackable: true });
      }

      const card = (await listProducts()).json().products[0];
      expect(card.price).toMatchObject({ amountMinor: 36000, compareAtMinor: 120000 });
      const page = await app.inject({ method: "GET", url: "/catalog/products/bag-one" });
      expect(page.json().price.amountMinor).toBe(36000);
      const user = await prisma.user.create({ data: { email: "buyer@x.com" } });
      const added = await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie: `access_token=${app.jwt.sign({ userId: user.id })}` },
        payload: { productId: entryId },
      });
      expect(added.statusCode, added.body.slice(0, 300)).toBeLessThan(300);
      const line = await prisma.cartLine.findFirstOrThrow({ where: { productEntryId: entryId } });
      expect(line.unitPriceCents).toBe(36000);

      await prisma.entryPrice.create({
        data: { entryId, currencyCode: "EUR", amountMinor: 120000 },
      });
      const { samplePricesForDay } =
        await import("../../src/services/catalog/price-history.service.js");
      await samplePricesForDay();
      const bar = await prisma.entryPriceHistory.findFirstOrThrow({ where: { entryId } });
      expect(bar.effectiveCloseMinor).toBe(36000);
    });

    it("shows it on the product page too — one resolver, no divergence", async () => {
      await makeCampaign();
      const page = (await app.inject({ method: "GET", url: "/catalog/products/bag-one" })).json();
      expect(page.price).toMatchObject({ amountMinor: 108000, campaign: { key: "summer" } });
    });

    it("the original price returns by itself once the window closes", async () => {
      await makeCampaign({ endsAt: new Date(Date.now() - 1000) });
      const card = (await listProducts()).json().products[0];
      expect(card.price.amountMinor).toBe(120000);
      expect(card.price.campaign).toBeUndefined();
      expect(card.onSale).toBe(false);
    });

    it("a future campaign changes nothing yet", async () => {
      await makeCampaign({ startsAt: new Date(Date.now() + 86_400_000) });
      expect((await listProducts()).json().products[0].price.amountMinor).toBe(120000);
    });

    it("an inactive campaign is never read at all", async () => {
      await makeCampaign({ isActive: false });
      expect((await listProducts()).json().products[0].price.amountMinor).toBe(120000);
    });

    it("the shop's own switch turns every campaign off", async () => {
      await makeCampaign();
      await prisma.contentType.update({
        where: { id: productTypeId },
        data: { config: { sale: { enabled: true, values: { campaigns_enabled: false } } } },
      });
      await bustSaleRules();
      expect((await listProducts()).json().products[0].price.amountMinor).toBe(120000);
    });

    it("🔴 F-139: with the codes feature off no campaign discounts anything", async () => {
      await makeCampaign();
      await setFeature("coupons", false);
      try {
        expect((await listProducts()).json().products[0].price.amountMinor).toBe(120000);
      } finally {
        await setFeature("coupons", true);
      }
    });

    it("AC2 — an ENTRY-scoped campaign leaves other products alone", async () => {
      const other = await prisma.entry.create({
        data: {
          contentTypeId: productTypeId,
          title: "Bag Two",
          slug: "bag-two",
          urlEncode: "bag-two",
          locale: "en",
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: { price_cents: 100000, availability: "in_stock" },
        },
      });
      await makeCampaign({ scope: "ENTRY", targets: [entryId] });

      const byId = new Map(
        (await listProducts())
          .json()
          .products.map((p: { id: string; price: { amountMinor: number } }) => [
            p.id,
            p.price.amountMinor,
          ]),
      );
      expect(byId.get(entryId)).toBe(108000);
      expect(byId.get(other.id)).toBe(100000);
    });

    it("AC2 — a TERM-scoped campaign follows the entry's terms", async () => {
      const taxonomy = await prisma.taxonomy.create({
        data: { key: "collections", name: "Collections" },
      });
      const term = await prisma.term.create({
        data: { taxonomyId: taxonomy.id, name: "Icons", slug: "icons" },
      });
      await prisma.entryTerm.create({ data: { entryId, termId: term.id } });
      await makeCampaign({ scope: "TERM", targets: [term.id] });

      expect((await listProducts()).json().products[0].price.amountMinor).toBe(108000);
    });

    it("AC9 — a page of products costs ONE campaign query", async () => {
      await makeCampaign();
      for (let i = 0; i < 10; i += 1) {
        await prisma.entry.create({
          data: {
            contentTypeId: productTypeId,
            title: `Bag ${i}`,
            slug: `bag-${i}`,
            urlEncode: `bag-${i}`,
            locale: "en",
            status: "PUBLISHED",
            publishedAt: new Date(),
            data: { price_cents: 100000, availability: "in_stock" },
          },
        });
      }
      const spy = vi.spyOn(campaignRepo, "findActiveCampaigns");
      try {
        const products = (await listProducts()).json().products;
        expect(products).toHaveLength(11);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe("#1118 — the badge in the reader's language", () => {
    // Two readers, two locales, and every cache warm: a price payload must
    // never carry one language's badge to the other.
    async function bilingual() {
      await prisma.setting.create({
        data: {
          key: "i18n_enabled_locales",
          group: "i18n",
          label: "Enabled locales",
          type: "TEXT",
          value: "en,fa",
        },
      });
      const campaign = await makeCampaign({ badgeLabel: "Summer -10%" });
      await translations.writeEntityTranslation({
        entityType: "campaign",
        entityId: campaign.id,
        field: "badgeLabel",
        locale: "fa",
        value: "تابستان ۱۰٪",
      });
      return campaign;
    }
    const as = (url: string, locale: string) =>
      app.inject({ method: "GET", url, headers: { "accept-language": locale } });
    const badgeOf = (price: { campaign?: { badgeLabel: string | null } }) =>
      price.campaign?.badgeLabel;

    it("the catalogue card and the product page speak the reader's language", async () => {
      await bilingual();
      for (const round of [1, 2]) {
        // `fa` first, then `en`, twice: a warm second round is what would
        // serve a cached badge across languages.
        const faCard = (await as("/catalog/products", "fa")).json().products[0];
        const enCard = (await as("/catalog/products", "en")).json().products[0];
        expect(badgeOf(faCard.price), `round ${round}`).toBe("تابستان ۱۰٪");
        expect(badgeOf(enCard.price), `round ${round}`).toBe("Summer -10%");

        const faPage = (await as("/catalog/products/bag-one", "fa")).json();
        const enPage = (await as("/catalog/products/bag-one", "en")).json();
        expect(badgeOf(faPage.price), `round ${round}`).toBe("تابستان ۱۰٪");
        expect(badgeOf(enPage.price), `round ${round}`).toBe("Summer -10%");
      }
    });

    it("the content view and its cached page carry the entry's own language", async () => {
      await bilingual();
      const en = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
      await prisma.entry.create({
        data: {
          contentTypeId: productTypeId,
          title: "کیف یک",
          slug: "bag-one",
          urlEncode: "bag-one-fa",
          locale: "fa",
          status: "PUBLISHED",
          publishedAt: new Date(),
          translationGroupId: en.translationGroupId,
          data: { price_cents: 120000, availability: "in_stock" },
        },
      });

      for (const round of [1, 2]) {
        const faView = (await as("/content/product/bag-one?locale=fa", "fa")).json();
        const enView = (await as("/content/product/bag-one?locale=en", "en")).json();
        expect(badgeOf(faView.price), `round ${round}`).toBe("تابستان ۱۰٪");
        expect(badgeOf(enView.price), `round ${round}`).toBe("Summer -10%");

        const faPage = (await as("/content/product/bag-one/page?locale=fa", "fa")).json();
        const enPage = (await as("/content/product/bag-one/page?locale=en", "en")).json();
        expect(badgeOf(faPage.entry.price), `round ${round}`).toBe("تابستان ۱۰٪");
        expect(badgeOf(enPage.entry.price), `round ${round}`).toBe("Summer -10%");
      }
    });

    it("asks for the badges once per response, however many campaigns it shows", async () => {
      await bilingual();
      // A second product under a second campaign, scoped to it alone.
      const other = await prisma.entry.create({
        data: {
          contentTypeId: productTypeId,
          title: "Bag Two",
          slug: "bag-two",
          urlEncode: "bag-two",
          locale: "en",
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: { price_cents: 90000, availability: "in_stock" },
        },
      });
      await prisma.campaign.update({
        where: { key: "summer" },
        data: { scope: "ENTRY", targets: [entryId] },
      });
      await makeCampaign({
        key: "winter",
        scope: "ENTRY",
        targets: [other.id],
        badgeLabel: "Winter",
      });

      vi.mocked(translations.loadEntityTranslations).mockClear();
      const cards = (await as("/catalog/products", "fa")).json().products as {
        price: { campaign?: { badgeLabel: string | null } };
      }[];
      expect(cards.map((card) => badgeOf(card.price)).sort()).toEqual(["Winter", "تابستان ۱۰٪"]);
      const asked = vi
        .mocked(translations.loadEntityTranslations)
        .mock.calls.filter(([type]) => type === "campaign");
      expect(asked).toHaveLength(1);
      expect([...asked[0]![1]].sort()).toHaveLength(2);
    });
  });

  describe("AC6 — tax is computed on the payable amount", () => {
    it("taxes the campaign price, not the original", async () => {
      const taxClass = await prisma.taxClass.create({
        data: { key: "standard", name: "Standard", isDefault: true },
      });
      const zone = await prisma.taxZone.create({
        data: { key: "world", name: "Everywhere", isDefault: true },
      });
      await prisma.taxRate.create({
        data: {
          taxClassId: taxClass.id,
          taxZoneId: zone.id,
          name: "VAT 22%",
          components: [{ key: "vat", percent: 22 }],
          validFrom: new Date("2020-01-01T00:00:00.000Z"),
        },
      });
      await makeCampaign();

      const priceCtx = await buildPriceContext({ typeKey: "product" });
      const prices = await resolvePricesFor(
        [{ id: entryId, data: { price_cents: 120000 }, typeKey: "product" }],
        priceCtx,
      );
      const payable = prices.get(entryId)?.amountMinor;
      expect(payable).toBe(108000);

      const taxCtx = await resolveTaxContext({
        typeKey: "product",
        shipping: { countryCode: "IT" },
      });
      const result = computeTax({
        currency: { code: "EUR", minorUnit: 2 },
        behavior: taxCtx.behavior,
        lines: [{ id: "l1", amountMinor: payable! }],
        rates: taxCtx.rates,
        ...(taxCtx.defaultClassKey ? { defaultClassKey: taxCtx.defaultClassKey } : {}),
      });
      // 108000 inclusive of 22% → the tax follows the SALE price.
      expect(result.taxMinor).toBe(19475);
      expect(result.grossMinor).toBe(108000);
    });
  });

  describe("the admin surface", () => {
    const post = (payload: Record<string, unknown>, cookie = adminCookie) =>
      app.inject({ method: "POST", url: "/admin/campaigns", headers: { cookie }, payload });

    it("creates, lists and reports whether a campaign is live", async () => {
      const created = await post({
        key: "summer-sale",
        name: "Summer sale",
        discountKind: "PERCENT",
        value: 1500,
        badgeLabel: "-15%",
      });
      expect(created.statusCode).toBe(201);
      expect(created.json().campaign).toMatchObject({ percent: 15, active: true });

      const listed = await app.inject({
        method: "GET",
        url: "/admin/campaigns",
        headers: { cookie: adminCookie },
      });
      expect(listed.json().campaigns).toHaveLength(1);
    });

    it("refuses a discount above the shop's ceiling", async () => {
      // The default `campaigns_max_discount_percent` is 90.
      const response = await post({
        key: "too-much",
        name: "Too much",
        discountKind: "PERCENT",
        value: 9500,
      });
      expect(response.statusCode).toBe(422);
      expect(response.json().error.details.fields.value).toBeTruthy();
      expect(await prisma.campaign.count()).toBe(0);
    });

    it("refuses an amount-based sale with no currency, and a targeted one with no targets", async () => {
      expect(
        (await post({ key: "a", name: "A", discountKind: "FIXED", value: 1000 })).statusCode,
      ).toBe(422);
      expect(
        (
          await post({
            key: "b",
            name: "B",
            discountKind: "PERCENT",
            value: 500,
            scope: "ENTRY",
            targets: [],
          })
        ).statusCode,
      ).toBe(422);
    });

    it("refuses an inverted window and a duplicate key", async () => {
      await post({ key: "summer", name: "Summer", discountKind: "PERCENT", value: 500 });
      expect(
        (await post({ key: "summer", name: "Again", discountKind: "PERCENT", value: 500 }))
          .statusCode,
      ).toBe(409);
      const inverted = await post({
        key: "bad",
        name: "Bad",
        discountKind: "PERCENT",
        value: 500,
        startsAt: "2026-06-01T00:00:00.000Z",
        endsAt: "2026-01-01T00:00:00.000Z",
      });
      expect(inverted.statusCode).toBe(422);
    });

    it("AC10 — records before AND after on an update", async () => {
      const created = (
        await post({ key: "summer", name: "Summer", discountKind: "PERCENT", value: 500 })
      ).json().campaign;

      const updated = await app.inject({
        method: "PATCH",
        url: `/admin/campaigns/${created.id}`,
        headers: { cookie: adminCookie },
        payload: { value: 2000 },
      });
      expect(updated.json().campaign.percent).toBe(20);

      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { action: "campaign.write", targetId: created.id },
        orderBy: { createdAt: "desc" },
      });
      const metadata = entry.metadata as { before?: { value: number }; after?: { value: number } };
      expect(metadata.before?.value).toBe(500);
      expect(metadata.after?.value).toBe(2000);
    });

    it("deletes a campaign, and the price returns to normal", async () => {
      const created = (
        await post({ key: "summer", name: "Summer", discountKind: "PERCENT", value: 1000 })
      ).json().campaign;
      expect((await listProducts()).json().products[0].price.amountMinor).toBe(108000);

      const response = await app.inject({
        method: "DELETE",
        url: `/admin/campaigns/${created.id}`,
        headers: { cookie: adminCookie },
      });
      expect(response.statusCode).toBe(204);
      expect((await listProducts()).json().products[0].price.amountMinor).toBe(120000);
    });

    it("AC10 — is closed without `coupons:manage`, and to anonymous callers", async () => {
      expect(
        (await post({ key: "x", name: "X", discountKind: "PERCENT", value: 100 }, editorCookie))
          .statusCode,
      ).toBe(403);
      expect((await app.inject({ method: "GET", url: "/admin/campaigns" })).statusCode).toBe(401);
    });

    it("404s an unknown campaign", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: "/admin/campaigns/nope",
        headers: { cookie: adminCookie },
        payload: { value: 100 },
      });
      expect(response.statusCode).toBe(404);
    });
  });
});
