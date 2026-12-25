import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { applyRecipe, removeRecipe } from "../../src/recipes/engine.js";
import type { Recipe } from "../../src/recipes/types.js";
import { validateRecipe } from "../../src/recipes/validate.js";
import { bustLocaleConfig } from "../../src/services/i18n/locale-settings.js";
import { loadFirstPartyRecipe } from "../../src/recipes/first-party.js";
import { composeFirstParty } from "../helpers/composition.js";
import { useLocalMedia } from "../helpers/local-media.js";
import {
  FACTS_STATED,
  expectIdempotent,
  expectRemovedWithoutTrace,
} from "../helpers/recipe-parity.js";
import { prisma, resetDatabase } from "../helpers/db.js";

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

await composeFirstParty();
// The first-party recipes name placeholder images, which are stored (#192).
useLocalMedia();

/**
 * A recipe's own words in the instance's language (#305).
 *
 * Where a kind's schema says `$defs/text`, a recipe may give
 * `{ "en": ..., "fa": ... }`. The row is written in the default language, or
 * English where the recipe has none, and a shipping method's title is written
 * in every other enabled language as a translation. A plain string is the same
 * in every language, as before.
 */

const STANDARD = { en: "Standard delivery", fa: "ارسال عادی" };

function recipe(id: string, steps: Recipe["steps"]): Recipe {
  return {
    schemaVersion: 1,
    id,
    version: "1.0.0",
    title: `Localized text: ${id}`,
    steps,
  } as Recipe;
}

const method = (title: unknown, key = "loc_standard") => ({
  key: "method",
  kind: "shippingMethod",
  data: { key, title, deliveryType: "HOME_DELIVERY" },
});

async function languages(enabled: string[], fallback: string): Promise<void> {
  for (const [key, value] of [
    ["i18n_active_locales", JSON.stringify(enabled)],
    ["i18n_default_locale", fallback],
  ] as const) {
    await prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, group: "locales", label: key, type: "TEXT", value },
    });
  }
  await bustLocaleConfig();
}

const titleTranslations = async (key: string) => {
  const row = await prisma.shippingMethod.findUniqueOrThrow({ where: { key } });
  const rows = await prisma.translation.findMany({
    where: { entityType: "shippingMethod", entityId: row.id, field: "title" },
    select: { locale: true, value: true },
  });
  return {
    title: row.title,
    translations: Object.fromEntries(rows.map((r) => [r.locale, r.value])),
  };
};

beforeAll(async () => {
  await resetDatabase();
  const installed = await bootstrapInstance(
    prisma,
    { owner: { email: "owner@install.example.test" } },
    { modules: "all" },
  );
  if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
}, 120_000);

beforeEach(async () => {
  for (const id of [
    "loc-plain",
    "loc-two",
    "loc-fallback",
    "loc-again",
    "loc-config",
    "loc-unkeyed",
    "shop",
    "corporate-site",
  ]) {
    const applied = await prisma.recipeApplication.findUnique({ where: { recipeId: id } });
    if (applied && applied.status !== "REMOVED") await removeRecipe(id);
  }
  await languages(["fa", "en"], "fa");
});

describe("a recipe's own words in the instance's language (#305)", () => {
  it("a plain string is written as it is, in every language, and no translation is made", async () => {
    await applyRecipe(recipe("loc-plain", [method("Standard delivery", "loc_plain")]), {
      modules: "all",
    });

    expect(await titleTranslations("loc_plain")).toEqual({
      title: "Standard delivery",
      translations: {},
    });
  });

  it("on a Persian instance with English on, the row is Persian and English is its translation; the zone and the menu are Persian", async () => {
    await applyRecipe(
      recipe("loc-two", [
        method(STANDARD),
        {
          key: "zone",
          kind: "shippingZone",
          data: {
            key: "loc_home",
            name: { en: "Home country", fa: "داخل کشور" },
            countryCodes: ["IR"],
            rates: [{ method: "loc_standard", amountMinor: 500 }],
          },
        },
        {
          key: "menu",
          kind: "menu",
          data: {
            slug: "loc-header",
            name: { en: "Header", fa: "سربرگ" },
            items: [
              { label: { en: "Contact", fa: "تماس با ما" }, href: "/contact" },
              {
                label: { en: "Company", fa: "شرکت" },
                linkType: "NONE",
                // A child is a menu item too: the walk follows the data down.
                children: [{ label: { en: "About", fa: "دربارهٔ ما" }, href: "/about" }],
              },
            ],
          },
        },
      ]),
      { modules: "all" },
    );

    expect(await titleTranslations("loc_standard")).toEqual({
      title: "ارسال عادی",
      translations: { en: "Standard delivery" },
    });
    expect((await prisma.shippingZone.findUniqueOrThrow({ where: { key: "loc_home" } })).name).toBe(
      "داخل کشور",
    );
    const menu = await prisma.menu.findFirstOrThrow({
      where: { slug: "loc-header" },
      include: { items: true },
    });
    expect([menu.name, menu.items.map((item) => item.label).sort()]).toEqual([
      "سربرگ",
      ["تماس با ما", "دربارهٔ ما", "شرکت"].sort(),
    ]);
  });

  it("a language the recipe has no words for falls back to English, and a language not enabled is not written", async () => {
    await languages(["fa"], "fa");
    await applyRecipe(
      recipe("loc-fallback", [method({ en: "Courier", de: "Kurier" }, "loc_courier")]),
      { modules: "all" },
    );

    expect(await titleTranslations("loc_courier")).toEqual({ title: "Courier", translations: {} });
  });

  it("applied again, it keeps the title and the translation an operator edited", async () => {
    const twice = recipe("loc-again", [method(STANDARD, "loc_again")]);
    await applyRecipe(twice, { modules: "all" });
    const row = await prisma.shippingMethod.findUniqueOrThrow({ where: { key: "loc_again" } });
    await prisma.shippingMethod.update({ where: { id: row.id }, data: { title: "پست پیشتاز" } });
    await prisma.translation.updateMany({
      where: { entityType: "shippingMethod", entityId: row.id, field: "title", locale: "en" },
      data: { value: "Express post" },
    });

    await applyRecipe(twice, { modules: "all" });

    expect(await titleTranslations("loc_again")).toEqual({
      title: "پست پیشتاز",
      translations: { en: "Express post" },
    });
  });

  it("removed, it takes the translations it wrote with the method", async () => {
    await applyRecipe(recipe("loc-two", [method(STANDARD)]), { modules: "all" });
    const row = await prisma.shippingMethod.findUniqueOrThrow({ where: { key: "loc_standard" } });

    await removeRecipe("loc-two");

    expect(await prisma.shippingMethod.findUnique({ where: { id: row.id } })).toBeNull();
    expect(
      await prisma.translation.count({ where: { entityType: "shippingMethod", entityId: row.id } }),
    ).toBe(0);
  });

  it("a free-form object that looks like a text is the kind's data, not the recipe's words", async () => {
    const config = { en: "left", fa: "راست" };
    await applyRecipe(
      recipe("loc-config", [
        {
          key: "menu",
          kind: "menu",
          data: {
            slug: "loc-config",
            name: "Config",
            items: [{ label: "Home", href: "/", config }],
          },
        },
      ]),
      { modules: "all" },
    );

    const menu = await prisma.menu.findFirstOrThrow({
      where: { slug: "loc-config" },
      include: { items: true },
    });
    expect(menu.items[0]!.config).toEqual(config);
  });

  it("a text without English is refused when the recipe is read", () => {
    const checked = validateRecipe(recipe("loc-no-en", [method({ fa: "ارسال عادی" })]));
    expect(checked.ok).toBe(false);
  });

  it("a zone the recipe gives no key is keyed from its English name, not from the Persian one", async () => {
    await applyRecipe(
      recipe("loc-unkeyed", [
        method(STANDARD, "loc_unkeyed"),
        {
          key: "zone",
          kind: "shippingZone",
          data: {
            name: { en: "Home country", fa: "داخل کشور" },
            countryCodes: ["IR"],
            rates: [{ method: "loc_unkeyed", amountMinor: 500 }],
          },
        },
      ]),
      { modules: "all" },
    );

    const zone = await prisma.shippingZone.findFirstOrThrow({ where: { name: "داخل کشور" } });
    expect(zone.key).toBe("home_country");
  });
});

describe("the first-party shop on a Persian instance (#305)", () => {
  const shop = () => loadFirstPartyRecipe("shop")!;

  it("opens Persian: its shipping method, zones, tax preset and menus, with English as the method's translation", async () => {
    await applyRecipe(shop(), { modules: "all" });

    expect(await titleTranslations("standard_delivery")).toEqual({
      title: "ارسال عادی",
      translations: { en: "Standard delivery" },
    });
    const zones = await prisma.shippingZone.findMany({ select: { key: true, name: true } });
    expect(zones).toContainEqual({ key: "european_union", name: "اتحادیهٔ اروپا" });
    const tax = await prisma.taxZone.findFirstOrThrow({ include: { rates: true } });
    expect(tax.name).toBe("همهٔ مقصدها");
    expect(tax.rates.map((rate) => rate.name)).toEqual(["مالیات بر ارزش افزوده 22%"]);
    const header = await prisma.menu.findUniqueOrThrow({
      where: { slug: "header" },
      include: { items: { orderBy: { sortOrder: "asc" } } },
    });
    // The menu is the instance's one menu, in the language its labels are in.
    expect([header.name, header.locale, header.items[0]!.label]).toEqual(["سربرگ", null, "خانه"]);
  }, 120_000);

  it("applied again after the default language changed, writes nothing", async () => {
    await applyRecipe(shop(), { modules: "all" });
    await languages(["fa", "en"], "en");

    await expectIdempotent(prisma, shop(), { modules: "all" });
  }, 120_000);

  it("removed, leaves the rows as it found them, translations included", async () => {
    // The site it requires stays: only the shop is taken back.
    await applyRecipe(loadFirstPartyRecipe("corporate-site")!, { modules: "all" });
    await expectRemovedWithoutTrace(prisma, shop(), { modules: "all" }, FACTS_STATED);
  }, 120_000);
});
