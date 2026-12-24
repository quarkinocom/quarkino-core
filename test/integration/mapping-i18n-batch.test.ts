import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M28 T28.8 — mapping i18n across the five remaining author-managed models:
 * ContentType, Form, Coupon, Shipping, Setting. Each read path hydrates its
 * registered fields for the requested locale (fallback default→base, never
 * blank); the form ack email resolves its copy in the submission locale; and
 * security exclusions hold (D3 — a setting VALUE is never translated; a coupon
 * CODE and all money/rate math are untouched).
 *
 * Admin translate ENDPOINTS for these models arrive with the unified UX (T28.9);
 * here translations are written straight through the validated write seam.
 */

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { writeTranslation } = await import("../../src/services/i18n/translate.service.js");
const { resolveShippingOffers } = await import("../../src/services/shipping/shipping.service.js");
const { getPublishedForm } = await import("../../src/services/form/form-public.service.js");
const { submitForm } = await import("../../src/services/form/form-submission.service.js");
const { listSettingsForAdmin } = await import("../../src/services/settings/settings.service.js");
const { listContentTypeDefs } =
  await import("../../src/services/content/content-type-admin.service.js");
const { buildCartView } = await import("../../src/services/cart/cart.service.js");
const { createCoupon } = await import("../../src/repositories/coupon/coupon.repository.js");
const { createGuestCart, addCartLine, findCartByToken } =
  await import("../../src/repositories/cart/cart.repository.js");

const rules = (r: unknown[]) =>
  r as import("../../src/generated/prisma/client.js").Prisma.InputJsonValue;

describe("mapping i18n — 5 models (M28 T28.8)", () => {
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
    fakeRedis.store.clear();
  });

  // --- Form (AC1) ----------------------------------------------------------

  it("localizes a public form's title/description; falls back to base otherwise (AC1/AC5)", async () => {
    const form = await prisma.form.create({
      data: { slug: "contact", title: "Contact us", description: "Reach out", status: "PUBLISHED" },
    });
    await writeTranslation({
      entityType: "form",
      entityId: form.id,
      field: "title",
      locale: "fa",
      value: "تماس با ما",
    });
    await writeTranslation({
      entityType: "form",
      entityId: form.id,
      field: "description",
      locale: "fa",
      value: "با ما در ارتباط باشید",
    });

    const fa = await getPublishedForm("contact", "fa");
    expect(fa).toMatchObject({ title: "تماس با ما", description: "با ما در ارتباط باشید" });

    // A locale with no translation falls back to the base copy (never blank).
    const de = await getPublishedForm("contact", "de");
    expect(de).toMatchObject({ title: "Contact us", description: "Reach out" });
  });

  it("resolves the ack email copy in the submission locale (AC1 — send-locale)", async () => {
    const form = await prisma.form.create({
      data: { slug: "lead", title: "Lead", status: "PUBLISHED" },
    });
    for (const [field, value] of [
      ["ackSubject", "موضوع فارسی"],
      ["ackHeadline", "سرتیتر فارسی"],
      ["ackBody", "متن فارسی"],
    ] as const) {
      await writeTranslation({ entityType: "form", entityId: form.id, field, locale: "fa", value });
    }
    const user = await prisma.user.create({
      data: { email: "buyer@x.com", emailVerifiedAt: new Date(), firstName: "Sara" },
    });

    await submitForm({ slug: "lead", values: {}, userId: user.id, locale: "fa" });

    const ackCall = notifyMock.notify.mock.calls.find((c) => c[0] === "form.submission_ack");
    expect(ackCall).toBeTruthy();
    expect(ackCall![1]).toMatchObject({
      ackSubject: "موضوع فارسی",
      heading: "سرتیتر فارسی",
      message: "متن فارسی",
    });
    expect(ackCall![2]).toMatchObject({ locale: "fa" });
  });

  // --- Shipping (AC3) ------------------------------------------------------

  it("localizes shipping offer titles; rate math unchanged (AC3)", async () => {
    const method = await prisma.shippingMethod.create({
      data: { key: "express", title: "Express", deliveryType: "HOME_DELIVERY", enabled: true },
    });
    // A union zone with a flat-0 rate = "EU ships free" as data (T29.21).
    const zone = await prisma.shippingZone.create({
      data: { name: "EU", matchesUnion: true, countryCodes: [] },
    });
    await prisma.shippingRate.create({
      data: { methodId: method.id, zoneId: zone.id, amountMinor: 0 },
    });
    await writeTranslation({
      entityType: "shippingMethod",
      entityId: method.id,
      field: "title",
      locale: "fa",
      value: "سریع",
    });

    // An EU country → free home delivery; the title localizes, price stays 0.
    await prisma.country.create({ data: { code: "IT", name: "Italy", isEu: true } });
    const fa = await resolveShippingOffers({ countryCode: "IT", locale: "fa" });
    expect(fa.offers[0]).toMatchObject({ title: "سریع", amountMinor: 0 });

    const en = await resolveShippingOffers({ countryCode: "IT", locale: "en" });
    expect(en.offers[0]).toMatchObject({ title: "Express", amountMinor: 0 });
  });

  // --- Coupon (AC2) --------------------------------------------------------

  it("localizes the coupon description on the cart; code + money unchanged (AC2)", async () => {
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const product = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Bag",
        slug: "bag",
        status: "PUBLISHED",
        data: { price_cents: 100000, availability: "in_stock" },
      },
    });
    const cart = await createGuestCart("cc1", ROOT_ORGANIZATION_ID);
    await addCartLine(cart.id, product.id, 100000);
    const coupon = await createCoupon({
      organizationId: "org_root",
      code: "SAVE10",
      description: "10% off everything",
      rules: rules([{ type: "PERCENTAGE", config: { percent: 10 } }]),
    });
    await writeTranslation({
      entityType: "coupon",
      entityId: coupon.id,
      field: "description",
      locale: "fa",
      value: "۱۰٪ تخفیف روی همه‌چیز",
    });
    await prisma.cartCoupon.create({ data: { cartId: cart.id, couponId: coupon.id } });

    const view = await buildCartView((await findCartByToken("cc1", ROOT_ORGANIZATION_ID))!, "fa");
    expect(view.coupons).toMatchObject([
      {
        code: "SAVE10", // code never translated
        description: "۱۰٪ تخفیف روی همه‌چیز",
        discountMinor: 10000, // money unchanged by translation
      },
    ]);
  });

  // --- Setting (AC4 + D3) --------------------------------------------------

  it("localizes an admin setting's label + SELECT option labels; value never translated (AC4/D3)", async () => {
    await prisma.setting.create({
      data: {
        key: "site_title",
        group: "general",
        label: "Site title",
        type: "TEXT",
        value: "Demo Site",
      },
    });
    await prisma.setting.create({
      data: {
        key: "theme",
        group: "general",
        label: "Theme",
        type: "SELECT",
        value: "light",
        config: {
          options: [
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ],
        },
      },
    });
    await writeTranslation({
      entityType: "setting",
      entityId: "site_title",
      field: "label",
      locale: "fa",
      value: "عنوان سایت",
    });
    await writeTranslation({
      entityType: "setting",
      entityId: "theme",
      field: "label",
      locale: "fa",
      value: "پوسته",
    });
    await writeTranslation({
      entityType: "setting",
      entityId: "theme",
      field: "options",
      locale: "fa",
      value: { light: "روشن", dark: "تیره" },
    });

    const { settings } = await listSettingsForAdmin(
      new Set(capabilitiesOfSystemRole("developer")),
      "general",
      "fa",
    );
    const byKey = new Map(settings.map((s) => [s.key, s]));
    // Label localized; the stored VALUE is untouched (D3).
    expect(byKey.get("site_title")).toMatchObject({ label: "عنوان سایت", value: "Demo Site" });
    const theme = byKey.get("theme")!;
    expect(theme.label).toBe("پوسته");
    expect(theme.value).toBe("light"); // canonical value, never translated
    expect(theme.config?.options).toEqual([
      { value: "light", label: "روشن" },
      { value: "dark", label: "تیره" },
    ]);
  });

  it("a setting label with no translation falls back to base (AC5)", async () => {
    // An operator's own setting: the code has no word for it, so the stored
    // label is the base. A code setting answers the code's message (#20 D14).
    await prisma.setting.create({
      data: { key: "shop_motto", group: "general", label: "Shop motto", type: "TEXT", value: "x" },
    });
    const { settings } = await listSettingsForAdmin(
      new Set(capabilitiesOfSystemRole("developer")),
      "general",
      "fa",
    );
    expect(settings.find((s) => s.key === "shop_motto")?.label).toBe("Shop motto");
  });

  // --- ContentType (name) --------------------------------------------------

  it("localizes a content type's display name in the admin list; key unchanged", async () => {
    const type = await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    await writeTranslation({
      entityType: "contentType",
      entityId: type.id,
      field: "name",
      locale: "fa",
      value: "محصول",
    });

    const fa = await listContentTypeDefs(undefined, "fa");
    const row = fa.contentTypes.find((t) => t.key === "product")!;
    expect(row).toMatchObject({ key: "product", name: "محصول" });

    const en = await listContentTypeDefs(undefined, "en");
    expect(en.contentTypes.find((t) => t.key === "product")?.name).toBe("Product");
  });
});
