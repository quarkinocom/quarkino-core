import { beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { applyRecipe, planRecipe, removeRecipe } from "../../src/recipes/engine.js";
import { loadFirstPartyRecipe } from "../../src/recipes/first-party.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  FACTS_STATED,
  expectIdempotent,
  expectRemovedWithoutTrace,
} from "../helpers/recipe-parity.js";
import { composeFirstParty } from "../helpers/composition.js";
import { useLocalMedia } from "../helpers/local-media.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// The recipes here name placeholder images, which are stored when they are (#192).
useLocalMedia();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * The `corporate-site` recipe (M71 T71.9): a small company site, applied on an
 * installed instance and taken back. It asserts what the site IS, never its
 * words: copy is free to change without touching a test.
 */

const recipe = () => loadFirstPartyRecipe("corporate-site")!;
const CONTACT_STEPS = [
  "form-field-full-name",
  "form-field-email",
  "form-field-phone",
  "form-field-message",
  "form-contact",
];

beforeAll(async () => {
  await resetDatabase();
  const installed = await bootstrapInstance(
    prisma,
    { owner: { email: "owner@install.example.test" } },
    { modules: "all" },
  );
  if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
  expect(installed.sync.ok, JSON.stringify(installed.sync.failed)).toBe(true);
}, 120_000);

describe("the corporate-site recipe (M71 T71.9)", () => {
  it("builds a site: pages of blocks, a blog with its vocabularies, menus and a contact form", async () => {
    await applyRecipe(recipe(), { modules: "all", inputs: { siteName: "Acme Studio" } });
    try {
      const pages = await prisma.entry.findMany({
        where: { contentType: { isRoutable: true }, deletedAt: null },
        select: { slug: true, status: true, contentType: { select: { key: true } } },
        orderBy: [{ contentType: { key: "asc" } }, { slug: "asc" }],
      });
      expect(pages.map((page) => [page.contentType.key, page.slug, page.status])).toEqual([
        ["blog-post", "getting-started", "PUBLISHED"],
        ["landing", "home", "PUBLISHED"],
        ["page", "about", "PUBLISHED"],
        ["page", "contact", "PUBLISHED"],
        ["page", "journal", "PUBLISHED"],
      ]);
      const home = await prisma.entry.findFirstOrThrow({
        where: { slug: "home", contentType: { key: "landing" } },
        include: { blocks: { include: { blockType: true }, orderBy: { sortOrder: "asc" } } },
      });
      expect(home.blocks.map((block) => block.blockType.key)).toEqual([
        "hero",
        "philosophy_section",
        "collection_section",
        "quality_section",
      ]);
      // The input reaches everywhere the site names itself.
      expect((await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } })).value).toBe(
        "Acme Studio",
      );
      expect(
        (await prisma.setting.findUniqueOrThrow({ where: { key: "seo_default_description" } }))
          .value,
      ).toMatch(/^Acme Studio: /);
      const header = await prisma.entry.findFirstOrThrow({
        where: { contentType: { key: "header" } },
      });
      expect((header.data as { brand_name: string }).brand_name).toBe("Acme Studio");

      // The brand is the recipe's (D-003, "The settings split"; T71.10), and the
      // legal identity and the telephone number are not: they are printed on
      // invoices, so an install leaves them for the operator to state.
      const value = async (key: string) =>
        (await prisma.setting.findUniqueOrThrow({ where: { key } })).value;
      for (const key of [
        "tagline",
        "og_image",
        "contact_email",
        "copyright_text",
        "instagram_url",
        "tiktok_url",
        "pinterest_url",
      ]) {
        expect(await value(key), key).toBeTruthy();
      }
      // A stand-in is no logo (#192): until the operator uploads theirs, a client
      // shows its own mark rather than a grey box.
      for (const key of [
        "logo",
        "favicon",
        "legal_name",
        "governing_law",
        "legal_country_code",
        "contact_phone",
      ]) {
        expect(await value(key), key).toBeFalsy();
      }

      const menus = await prisma.menu.findMany({
        include: { _count: { select: { items: true } } },
        orderBy: { slug: "asc" },
      });
      expect(menus.map((menu) => [menu.slug, menu._count.items])).toEqual([
        ["footer", 13],
        ["header", 6],
      ]);
      const terms = await prisma.term.findMany({
        select: {
          slug: true,
          parent: { select: { slug: true } },
          taxonomy: { select: { key: true } },
        },
        orderBy: [{ taxonomy: { key: "asc" } }, { slug: "asc" }],
      });
      expect(
        terms.map((term) => [term.taxonomy.key, term.slug, term.parent?.slug ?? null]),
      ).toEqual([
        ["blog_category", "getting-started", "guides"],
        ["blog_category", "guides", null],
        ["blog_category", "how-we-work", "guides"],
        ["blog_category", "news", null],
        ["blog_tag", "featured", null],
        ["blog_tag", "how-to", null],
      ]);
      const form = await prisma.form.findUniqueOrThrow({
        where: { slug: "contact-us" },
        include: { fields: { include: { field: true }, orderBy: { sortOrder: "asc" } } },
      });
      expect(form.status).toBe("PUBLISHED");
      expect(form.fields.map((assigned) => [assigned.field.type, assigned.required])).toEqual([
        ["TEXT", true],
        ["EMAIL", true],
        ["PHONE", false],
        ["TEXTAREA", true],
      ]);
    } finally {
      expect((await removeRecipe("corporate-site")).complete).toBe(true);
    }
  }, 60_000);

  it("with engagement disabled, skips the contact form as optional and applies the rest (AC4)", async () => {
    const plan = await planRecipe(recipe(), { modules: ["content"] });
    expect(plan.refusals).toEqual([]);
    const skipped = plan.steps.filter((step) => step.outcome !== "create");
    expect(skipped.map((step) => [step.key, step.outcome, step.reason])).toEqual(
      CONTACT_STEPS.map((key) => [key, "skipped", "the engagement module is disabled"]),
    );

    const report = await applyRecipe(recipe(), { modules: ["content"] });
    expect(
      report.steps.filter((step) => step.outcome === "skipped").map((step) => step.key),
    ).toEqual(CONTACT_STEPS);
    expect(await prisma.form.count({ where: { slug: "contact-us" } })).toBe(0);
    expect(await prisma.entry.count({ where: { slug: "home", deletedAt: null } })).toBe(1);
    expect((await removeRecipe("corporate-site")).complete).toBe(true);
  }, 60_000);

  it("changes nothing when applied a second time (AC5)", async () => {
    await expectIdempotent(prisma, recipe(), { modules: "all" });
    expect((await removeRecipe("corporate-site")).complete).toBe(true);
  }, 60_000);

  it("applied then removed, leaves the rows as it found them (AC6)", async () => {
    await expectRemovedWithoutTrace(prisma, recipe(), { modules: "all" }, FACTS_STATED);
  }, 60_000);
});
