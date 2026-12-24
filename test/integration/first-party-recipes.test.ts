import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { scan } from "../../scripts/neutrality/lib.js";
import { DENYLIST } from "../../scripts/neutrality/policy.js";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { applyRecipe } from "../../src/recipes/engine.js";
import { loadFirstPartyRecipe } from "../../src/recipes/first-party.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { seedStructure } from "../helpers/seed-structure.js";
import { catalogFacetFields } from "../../src/services/catalog/facet-fields.js";
import { composeFirstParty } from "../helpers/composition.js";
import { useLocalMedia } from "../helpers/local-media.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// The recipes here name placeholder images, which are stored when they are (#192).
useLocalMedia();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * The four first-party recipes install what the seed installed (M71 T71.9 AC1).
 *
 * `corporate-site`, `shop`, `showcase` and `demo-users`, applied in order on a
 * bootstrapped instance, are read back with `seedStructure` (M69 T69.2) and
 * compared with the pin the seed produced, `test/fixtures/seed-structure.json`.
 * Every difference is declared below with its reason, and the comparison runs
 * both ways: an undeclared difference fails, and so does a declared one that
 * no longer happens.
 */

const RECIPES = ["corporate-site", "shop", "showcase", "demo-users"] as const;
const REPO = join(import.meta.dirname, "../..");
const FILES = [
  "src/modules/content/recipes/corporate-site.recipe.json",
  "src/modules/commerce/recipes/shop.recipe.json",
  "src/modules/content/recipes/showcase.recipe.json",
  "src/recipes/demo-users.recipe.json",
];

/** Where the recipes' structure departs from the seed's, and why. */
const DIFFERENCES: Readonly<Record<string, string>> = {
  "contentTypes.page.entries.en":
    "about and contact pages: the header and footer menus always linked to them, and they did not exist",
  "contentTypes.page.entries.fa": "the two new pages' Persian sisters",
  "contentTypes.product.entries.en":
    "six sample products, four physical and two digital, where the seed had three",
  "productKinds.PHYSICAL":
    "four physical products, where the seed had three (and their three Persian copies)",
  "productKinds.DIGITAL": "two digital products: the seed demonstrated no file sale at all",
  "contentTypes.product.entries.fa":
    "no Persian catalogue: the shop recipe is language-neutral, and the showcase demonstrates translation on the site's own pages",
  "contentTypes.brand.entries.fa": "the same: the catalogue's Persian copies are not the shop's",
  "contentTypes.collection.entries.fa": "the same",
  "contentTypes.product.fields":
    "the client's product fields are gone (a bag-specific kind, leather details, authentication, provenance, presentation, secure delivery, handle dimensions); product_kind and downloads are added so a digital product can be sold",
  "contentTypes.faq.fields":
    "a body field: the seed wrote an answer into a type that declared none, which the entry service refuses",
  "contentTypes.dashboard_announcement.fields": "the same, for an announcement's text",
  "forms.case_intake":
    "renamed case-intake: GET /forms/:slug refuses an underscore, so the seed's intake form could never be fetched",
  "forms.case-intake": "the same form, under a slug the API accepts",
};

type Tree = Record<string, unknown>;
const isTree = (value: unknown): value is Tree =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Every path where two structures differ; an array or a scalar is compared whole. */
function differences(pinned: unknown, actual: unknown, path = ""): string[] {
  if (isTree(pinned) && isTree(actual)) {
    const keys = [...new Set([...Object.keys(pinned), ...Object.keys(actual)])].sort();
    return keys.flatMap((key) =>
      differences(pinned[key], actual[key], path ? `${path}.${key}` : key),
    );
  }
  return JSON.stringify(pinned) === JSON.stringify(actual) ? [] : [path];
}

beforeAll(async () => {
  await resetDatabase();
  const installed = await bootstrapInstance(
    prisma,
    { owner: { email: "owner@install.example.test" } },
    { modules: "all" },
  );
  if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
  expect(installed.sync.ok, JSON.stringify(installed.sync.failed)).toBe(true);
  for (const id of RECIPES) await applyRecipe(loadFirstPartyRecipe(id)!, { modules: "all" });
}, 180_000);

describe("the first-party recipes (M71 T71.9)", () => {
  it("install the seed's structure, but for the differences declared with their reasons (AC1)", async () => {
    const pinned = JSON.parse(
      readFileSync(join(REPO, "test/fixtures/seed-structure.json"), "utf8"),
    ) as unknown;
    const actual = await seedStructure(prisma);
    expect(differences(pinned, actual).sort()).toEqual(Object.keys(DIFFERENCES).sort());

    // Reach: the comparison is over a real population, not two empty trees.
    expect(Object.keys(actual.contentTypes).length).toBeGreaterThan(20);
    expect(Object.keys(actual.references).length).toBeGreaterThan(0);
    expect(Object.keys(actual.specForms)).toEqual(["demo-course-requirements"]);
  });

  it("filter the shop's catalogue on the fields it declares, and on nothing else (#1286)", async () => {
    // The shop recipe marks its three choices `facet: true`. Nothing in the
    // catalogue names them, so these are its filters because it says so, and a
    // shop whose recipe declared others would have those instead.
    const facets = await catalogFacetFields();
    expect(facets.map((field) => field.key)).toEqual(["color", "material", "condition"]);
    expect(facets.find((field) => field.key === "condition")?.options).toEqual([
      { value: "new", label: "new" },
      { value: "refurbished", label: "refurbished" },
      { value: "used", label: "used" },
    ]);
  });

  it("carry no client's identity (AC8)", () => {
    const found = scan(FILES, (path) => readFileSync(join(REPO, path)), DENYLIST, []);
    expect(found.filesRead).toBe(FILES.length);
    expect(found.hits).toEqual([]);
  });
});
