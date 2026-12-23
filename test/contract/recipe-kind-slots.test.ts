import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { MODULES } from "../../src/modules/index.js";
import { buildModuleRegistry } from "../../src/modules/registry.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import { composedSchema } from "../../src/recipes/compose.js";
import {
  schemaFields,
  shapeProblems,
  type RecipeSchemaDef,
  type StepContext,
  type StepKind,
} from "../../src/recipes/define.js";
import {
  applyRecipe,
  planRecipe,
  RecipeFailedError,
  removeRecipe,
} from "../../src/recipes/engine.js";
import { settingKind } from "../../src/recipes/handlers/kernel.js";
import { EVERY_CAPABILITY } from "../../src/recipes/records.js";
import type { Recipe } from "../../src/recipes/types.js";
import { recipeVocabulary } from "../../src/recipes/vocabulary.js";
import { updateSettingForAdmin } from "../../src/services/settings/settings.service.js";
import { createUserForAdmin } from "../../src/services/user/admin-user.service.js";
import { sampleGreeting } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  BOOKKEEPING,
  ERASED_ACCOUNTS,
  FACTS_STATED,
  LEFT_BEHIND,
  liveAccounts,
} from "../helpers/recipe-parity.js";
import { changedTables, tableDigests } from "../helpers/table-fingerprint.js";

// The kinds are the units' (M76 D76.9): this file plans and applies with no app.
await composeFirstParty();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * The recipe vocabulary's slots, `recipeSchemaDefs` and `recipeStepKinds`
 * (M76 T76.2, D76.9): every kind a unit contributes is held to the kernel's
 * rules where it is composed, and run through plan, apply, a second plan and
 * removal, as CloudFormation admits a resource type only through its handler
 * contract tests.
 *
 * The corpus is named, never counted: a kind or a record spec that goes
 * missing, or one nobody listed, fails here by its id. `recipeRecords` has its
 * own file (`recipe-record-slots.test.ts`), as `models` does: a record spec
 * is for a table its unit declares.
 */

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;
const COMPOSITION = firstPartyComposition();
const VOCABULARY = recipeVocabulary(COMPOSITION);
const DEFS = COMPOSITION.slot<RecipeSchemaDef>("recipeSchemaDefs").entries;

const FIXTURE = join(import.meta.dirname, "../fixtures/recipes/kind-round-trip.recipe.json");
const roundTrip = () => JSON.parse(readFileSync(FIXTURE, "utf8")) as Recipe;

/** Every kind a first-party recipe may name, by the unit it blocks with where that unit is off. */
const KINDS_BY_UNIT: Readonly<Record<string, readonly string[]>> = {
  kernel: ["divisionPack", "feature", "setting", "user"],
  content: ["contentType", "entry", "fieldDefinition", "menu", "specForm", "taxonomy", "term"],
  commerce: ["product", "productType", "shippingMethod", "shippingZone", "taxPreset"],
  engagement: ["form", "formField", "ugcPost"],
};
const KINDS = Object.values(KINDS_BY_UNIT).flat().sort();

/** Every model a first-party kind writes, by the unit that declares it and takes its rows back. */
const RECORDS_BY_UNIT: Readonly<Record<string, readonly string[]>> = {
  kernel: ["DivisionPackInstall", "FeatureFlag", "Setting", "User"],
  content: [
    "ContentFieldDefinition",
    "ContentType",
    "ContentTypeField",
    "Entry",
    "Menu",
    "MenuItem",
    "SpecForm",
    "Taxonomy",
    "Term",
  ],
  commerce: ["EntryPrice", "ShippingMethod", "ShippingRate", "ShippingZone", "TaxRate", "TaxZone"],
  engagement: ["Form", "FormFieldDefinition", "UgcPost"],
};

/**
 * The files the first-party kinds are written in. Each kind's id is written
 * in exactly one of them (below), so a kind in a file this list does not
 * name fails, rather than escaping the tripwires.
 */
const KIND_FILES = [
  "src/recipes/handlers/kernel.ts",
  "src/services/commerce/recipe-kinds.ts",
  "src/services/content/recipe-kinds.ts",
  "src/services/form/recipe-kinds.ts",
  "src/services/geo/packs/recipe-kind.ts",
  "src/services/ugc/recipe-kinds.ts",
];

/** A flag put back to its value truthfully says it was written since, as a setting does. */
const WRITTEN_SINCE: Readonly<Record<string, readonly string[]>> = {
  ...BOOKKEEPING,
  feature_flags: ["updated_at"],
};

/**
 * What taking back a division pack leaves, by design (#227): the provinces a
 * pack binds are the kernel's rows, and an uninstall leaves them as they are,
 * with the names in other languages the pack gave them.
 */
const PACK_LEFT_BEHIND: Readonly<Record<string, string>> = {
  translations: "the Persian names the ir pack gave the kernel's 31 provinces stay with them",
  divisions: "the provinces' search text, which reads those names, stays with them",
};

/** Kinds whose rows have no natural key: the ledger's step key is what finds them again. */
const KEYLESS: Readonly<Record<string, string>> = {
  shippingZone: "a zone is named, not keyed, and two may share a name",
  ugcPost: "a post is somebody's words, with nothing to find it by",
};

describe("the corpus (M76 D76.9)", () => {
  it("names every kind, with the unit each blocks with", () => {
    expect([...VOCABULARY.kinds.keys()].sort()).toEqual(KINDS);
    for (const [unit, ids] of Object.entries(KINDS_BY_UNIT)) {
      for (const id of ids) expect(VOCABULARY.kinds.get(id)!.owner, id).toBe(unit);
    }
  });

  it("names every model a kind writes, with the unit that takes its rows back", () => {
    const owners = [...VOCABULARY.records].map(([model, owned]) => [model, owned.owner]).sort();
    expect(owners).toEqual(
      Object.entries(RECORDS_BY_UNIT)
        .flatMap(([unit, models]) => models.map((model) => [model, unit]))
        .sort(),
    );
    // Every model a kind writes is one of them, and every one is written by a kind.
    const written = new Set(
      [...VOCABULARY.kinds.values()].flatMap(({ entry }) => [...entry.creates, ...entry.changes]),
    );
    expect([...written].sort()).toEqual([...VOCABULARY.records.keys()].sort());
  });

  it.each(KINDS)(
    "%s holds to K3–K5: closed and bounded, its fields its schema's, and compiling alone",
    (id) => {
      const kind = VOCABULARY.kinds.get(id)!.entry;
      expect(shapeProblems(kind.schema)).toEqual([]);
      expect(schemaFields(kind.schema)).toEqual([...kind.fields].sort());
      expect(() => composedSchema(DEFS, [kind])).not.toThrow();
    },
  );
});

// --- what the composition refuses ---------------------------------------------

/** A kind that composes: one closed, bounded field, and a model the kernel restores. */
const BASE: StepKind = {
  kind: "probe_recipes.note",
  schema: {
    type: "object",
    required: ["note"],
    additionalProperties: false,
    properties: { note: { type: "string", maxLength: 40 } },
  },
  fields: ["note"],
  creates: [],
  changes: ["Setting"],
  find: () => Promise.resolve(null),
  apply: () => Promise.resolve(),
};

/** `BASE` with some parts replaced, written as a literal: the slot's rules, not an import, refuse it. */
const kindWith = (patch: Partial<StepKind>): StepKind => ({ ...BASE, ...patch });

/** `BASE` with one more property, and it in its fields. */
const withProperty = (name: string, schema: Record<string, unknown>): StepKind =>
  kindWith({
    schema: {
      ...BASE.schema,
      properties: { ...(BASE.schema.properties as object), [name]: schema },
    },
    fields: [...BASE.fields, name],
  });

const probe = (contributes: Contributions, dependsOn: readonly string[] = []) =>
  defineModule({
    id: "probe_recipes",
    label: "Probe recipes",
    description: "Contributes to a recipe's vocabulary, to be refused.",
    dependsOn: [...dependsOn],
    contributes,
  });

/** Why composing the first-party modules and `modules` is refused, or null when it is not. */
function refusal(...modules: ModuleDefinition[]): string | null {
  try {
    composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

const kinds = (...entries: StepKind[]) => probe({ recipeStepKinds: entries });

describe("a step kind the composition refuses (K1–K7)", () => {
  it("composes the probe's kind as written, so each refusal below is its one change", () => {
    expect(refusal(kinds(BASE))).toBeNull();
  });

  it("refuses a kind contributed twice, naming both", () => {
    expect(refusal(kinds({ ...settingKind }))).toContain(
      '"setting" is contributed to recipeStepKinds twice: by "kernel" and by "probe_recipes"',
    );
  });

  it("refuses sql: a recipe is data", () => {
    expect(refusal(kinds(kindWith({ kind: "sql" })))).toContain(
      '"sql" is never a step kind: a recipe is data, and runs no code, SQL or request.',
    );
  });

  it("refuses an id that is not a camelCase word, or a unit's id and one", () => {
    expect(refusal(kinds(kindWith({ kind: "probe_recipes.Bad-kind" })))).toContain(
      'A step kind is a camelCase word, or its unit\'s id, a dot and one, in at most 60 characters: "probe_recipes.Bad-kind"',
    );
  });

  it("refuses booking.x from sample: a dotted kind begins with its unit", () => {
    const sample = defineModule({
      ...sampleModule,
      contributes: {
        ...sampleModule.contributes,
        recipeStepKinds: [{ ...sampleGreeting, kind: "booking.greeting" }],
      },
    });
    expect(refusal(sample)).toContain(
      '"sample" contributes the step kind "booking.greeting", which begins with "booking": a ' +
        "dotted kind begins with the id of the unit that contributes it.",
    );
  });

  it("refuses a fragment with an open object", () => {
    expect(refusal(kinds(withProperty("meta", { type: "object" })))).toContain(
      "/properties/meta is an object open to any property; close it, or bound it",
    );
  });

  it("refuses an unbounded string", () => {
    expect(refusal(kinds(withProperty("title", { type: "string" })))).toContain(
      "/properties/title is a string with no maxLength",
    );
  });

  it("refuses an unbounded array", () => {
    const tags = { type: "array", items: { type: "string", maxLength: 20 } };
    expect(refusal(kinds(withProperty("tags", tags)))).toContain(
      "/properties/tags is an array with no maxItems",
    );
  });

  it("refuses a pattern without a maxLength", () => {
    expect(refusal(kinds(withProperty("shape", { pattern: "^(a+)+$" })))).toContain(
      "/properties/shape has a pattern and no maxLength",
    );
  });

  it("refuses a url property", () => {
    expect(refusal(kinds(withProperty("url", { type: "string", maxLength: 200 })))).toContain(
      'has the property "url", which a recipe never carries',
    );
  });

  it("refuses fields missing a property the schema has", () => {
    expect(refusal(kinds(kindWith({ fields: [] })))).toContain(
      'The fields of "probe_recipes.note" and its schema disagree: only the schema has note',
    );
  });

  it("refuses fields naming a property the schema lacks", () => {
    expect(refusal(kinds(kindWith({ fields: ["note", "colour"] })))).toContain(
      'The fields of "probe_recipes.note" and its schema disagree: only the fields have colour',
    );
  });

  it("refuses a kind without find or apply", () => {
    expect(refusal(kinds(kindWith({ find: undefined as never })))).toContain(
      'The step kind "probe_recipes.note" needs find and apply.',
    );
  });

  it("refuses a created model without remove", () => {
    expect(refusal(kinds(kindWith({ creates: ["Setting"], changes: [] })))).toContain(
      '"probe_recipes" contributes the step kind "probe_recipes.note", which creates Setting, ' +
        'and the record spec "kernel" contributes for it has no remove',
    );
  });

  it("refuses a changed model without restore", () => {
    expect(refusal(kinds(kindWith({ changes: ["User"] })))).toContain(
      'which changes User, and the record spec "kernel" contributes for it has no restore',
    );
  });

  it("refuses a created model no unit it reaches takes back", () => {
    expect(refusal(kinds(kindWith({ creates: ["Entry"], changes: [] })))).toContain(
      "which creates Entry, and no unit it reaches takes rows of Entry back",
    );
  });

  it("refuses a $ref against dependsOn, and composes it along", () => {
    const greeting = withProperty("greeting", { $ref: "#/$defs/sample.greetingValue" });
    expect(refusal(sampleModule, kinds(greeting))).toContain(
      'refers at /properties/greeting to "#/$defs/sample.greetingValue", which "sample" ' +
        'defines and "probe_recipes" does not depend on',
    );
    expect(refusal(sampleModule, probe({ recipeStepKinds: [greeting] }, ["sample"]))).toBeNull();
  });

  it("refuses a $ref to a definition no unit defines", () => {
    const greeting = withProperty("greeting", { $ref: "#/$defs/probe_recipes.nothing" });
    expect(refusal(kinds(greeting))).toContain(
      'refers at /properties/greeting to "#/$defs/probe_recipes.nothing", which no unit known here defines',
    );
  });

  it("refuses a fragment that does not compile, naming its kind (K3)", () => {
    const typo = withProperty("typo", { type: "string", maxLength: 5, maxLenght: 4 });
    expect(refusal(kinds(typo))).toContain(
      'The data schema of "probe_recipes.note" does not compile: strict mode: unknown keyword: "maxLenght"',
    );
  });
});

describe("a definition the composition refuses (D1)", () => {
  const defs = (...entries: RecipeSchemaDef[]) => probe({ recipeSchemaDefs: entries });
  const bounded = { type: "string", maxLength: 10 };

  it("composes one named for its unit", () => {
    expect(refusal(defs({ name: "probe_recipes.code", schema: bounded }))).toBeNull();
  });

  it("refuses a definition named without a unit", () => {
    expect(refusal(defs({ name: "greeting", schema: bounded }))).toContain(
      'A recipe schema definition is named <unit>.<name>: "greeting"',
    );
  });

  it("refuses a definition named for another unit", () => {
    expect(refusal(defs({ name: "sample.greeting", schema: bounded }))).toContain(
      '"probe_recipes" defines "sample.greeting", whose name begins with "sample". A ' +
        "definition is named for the unit that contributes it.",
    );
  });

  it("refuses a definition breaking the kernel's rules", () => {
    expect(refusal(defs({ name: "probe_recipes.open", schema: { type: "object" } }))).toContain(
      'The definition "probe_recipes.open" breaks the kernel\'s rules: / is an object open to any property',
    );
  });
});

/** A recipe `probe_recipes` ships, requiring itself as a module's recipe must. */
const shipped = (steps: Recipe["steps"], modules: string[] = []): Recipe => ({
  schemaVersion: 1,
  id: "probe-shipped",
  version: "1.0.0",
  title: "A recipe the probe ships",
  requires: { modules: ["probe_recipes", ...modules] },
  steps,
});

const SETTING_STEP = {
  key: "name",
  kind: "setting",
  data: { key: "site_name", value: "Probe" },
};
const METHOD_STEP = {
  key: "method",
  kind: "shippingMethod",
  data: { key: "probe_courier", title: "Courier", deliveryType: "HOME_DELIVERY" },
};

describe("a shipped recipe the composition refuses (S1, M76 D76.9)", () => {
  const ships = (recipe: object) => probe({ recipes: [recipe] });

  it("composes a recipe of the kernel's kinds, so each refusal below is its one change", () => {
    expect(refusal(ships(shipped([SETTING_STEP])))).toBeNull();
  });

  it("refuses a shipped recipe naming a kind nobody ships, where the units are composed", () => {
    const message = refusal(ships(shipped([{ key: "x", kind: "teleport", data: {} }])));
    expect(message).toMatch(/probe-shipped/);
    expect(message).toMatch(/teleport/);
  });

  it("refuses a required step of a unit the recipe neither requires nor ships from", () => {
    const message = refusal(ships(shipped([METHOD_STEP])));
    expect(message).toMatch(/"method", a "shippingMethod", which is "commerce"'s/);
  });

  it("composes that step once it is optional, or once the recipe requires its unit", () => {
    expect(refusal(ships(shipped([{ ...METHOD_STEP, optional: true }])))).toBeNull();
    expect(refusal(ships(shipped([METHOD_STEP], ["commerce"])))).toBeNull();
  });

  it("composes that step for a unit that depends on its owner", () => {
    expect(refusal(probe({ recipes: [shipped([METHOD_STEP])] }, ["commerce"]))).toBeNull();
  });

  it("refuses a recipe id shipped twice, naming both units", () => {
    const message = refusal(ships({ ...shipped([SETTING_STEP]), id: "shop" }));
    expect(message).toMatch(/commerce/);
    expect(message).toMatch(/probe_recipes/);
  });

  it("refuses a recipe without an id", () => {
    expect(refusal(ships({ schemaVersion: 1 }))).toMatch(/no id/);
  });

  it("leaves out a recipe requiring a module this process does not know, and one requiring it", () => {
    // Content's `showcase` requires engagement and is written in its kinds.
    // Built without engagement, the process composes; the recipe's plan says
    // what it lacks.
    expect(() => composeUnits(selectModules(["content"]).units)).not.toThrow();
    const unknown = { ...shipped([{ key: "x", kind: "teleport", data: {} }], ["nowhere"]) };
    const after = { ...shipped([SETTING_STEP]), id: "probe-after" };
    after.requires = { modules: ["probe_recipes"], recipes: ["probe-shipped"] };
    expect(refusal(probe({ recipes: [unknown, after] }))).toBeNull();
  });

  it("holds a module's recipe where the module is known and off", () => {
    // Known rather than enabled (D76.4): a disabled module's recipe plans, as
    // blocked, so it is validated at the boot that leaves its module off, and
    // against its own kinds, which only the known units have.
    const withProbe = (recipe: object) =>
      buildModuleRegistry(MODULES.kernel, [...MODULES.modules, ships(recipe)]);
    const compose = (recipe: object) => {
      const off = selectModules([...FIRST_PARTY], withProbe(recipe));
      expect(off.units.map((unit) => unit.id)).not.toContain("probe_recipes");
      return () => composeUnits(off.units, off.known);
    };
    expect(compose(shipped([SETTING_STEP]))).not.toThrow();
    expect(compose(shipped([{ key: "x", kind: "teleport", data: {} }]))).toThrow(/teleport/);
  });
});

describe("the kind files' tripwires (direct-import tripwires, not a proof)", () => {
  const source = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

  it("names every file a first-party kind is written in, each kind in one", () => {
    for (const id of KINDS) {
      const holding = KIND_FILES.filter((file) => source(file).includes(`kind: "${id}",`));
      expect(holding, id).toHaveLength(1);
    }
  });

  it.each(KIND_FILES)(
    "%s writes through services, and reaches no file, process or network",
    (file) => {
      const text = source(file);
      expect(
        text.match(
          /\b(?:prisma|tx)\.\w+\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\(/g,
        ),
      ).toBeNull();
      expect(text.match(/\$(?:executeRaw|queryRaw)\w*/g)).toBeNull();
      expect(text.match(/\bfetch\(/g)).toBeNull();
      expect(
        text.match(/from "node:(?:fs|fs\/promises|child_process|http|https|net)"/g),
      ).toBeNull();
    },
  );
});

// --- run through the engine ---------------------------------------------------

const SELECTION = selectModules("all");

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

describe("every kind, through plan, apply, a second plan and removal (M76 D76.9)", () => {
  it("plans create, applies, is found again, plans exists, and is taken back to what was", async () => {
    const recipe = roundTrip();
    // Reach: the fixture holds every kind, so a kind the corpus gains is run here.
    expect([...new Set(recipe.steps.map((step) => step.kind))].sort()).toEqual(KINDS);
    const before = await tableDigests(prisma, { ignore: WRITTEN_SINCE });

    const plan = await planRecipe(recipe, { modules: "all" });
    expect(plan.refusals).toEqual([]);
    expect(plan.steps.map((step) => [step.key, step.outcome])).toEqual(
      recipe.steps.map((step) => [step.key, "create"]),
    );
    // What the kinds that change a row found there before, to compare after removal.
    const changedBefore = new Map<string, unknown>();
    for (const step of recipe.steps) {
      const kind = VOCABULARY.kinds.get(step.kind)!.entry;
      if (!kind.changesExisting) continue;
      const found = (await kind.find(step.data))!;
      changedBefore.set(
        step.key,
        await VOCABULARY.records.get(found.model)!.entry.snapshot(found.id),
      );
    }

    await applyRecipe(recipe, { modules: "all" });

    // `find` answers for what `apply` wrote: a kind whose find always said
    // "nothing here" would plan create forever, and apply twice.
    for (const step of recipe.steps) {
      const kind = VOCABULARY.kinds.get(step.kind)!.entry;
      const found = await kind.find(step.data);
      if (Object.hasOwn(KEYLESS, step.kind)) {
        expect(found, step.key).toBeNull();
        continue;
      }
      expect(found, step.key).not.toBeNull();
      expect([...kind.creates, ...kind.changes], step.key).toContain(found!.model);
    }
    const again = await planRecipe(recipe, { modules: "all" });
    expect(again.steps.map((step) => [step.key, step.outcome])).toEqual(
      recipe.steps.map((step) => [step.key, "exists"]),
    );
    const application = await prisma.recipeApplication.findUniqueOrThrow({
      where: { recipeId: recipe.id },
    });
    const ledger = await prisma.recipeRecord.findMany({
      where: { applicationId: application.id },
    });
    // Each step's rows are of the models its kind declares.
    for (const record of ledger) {
      const step = recipe.steps.find((candidate) => candidate.key === record.stepKey)!;
      const kind = VOCABULARY.kinds.get(step.kind)!.entry;
      const declared = record.action === "CREATED" ? kind.creates : kind.changes;
      expect(declared, `${record.stepKey}: ${record.model}`).toContain(record.model);
    }
    expect(new Set(ledger.map((record) => record.stepKey))).toEqual(
      new Set(recipe.steps.map((step) => step.key)),
    );

    const removed = await removeRecipe(recipe.id);
    expect(removed.kept).toEqual([]);
    expect(removed.complete).toBe(true);
    // A created row reads back as gone, and a changed one as it was.
    for (const record of ledger) {
      const snapshot = await VOCABULARY.records.get(record.model)!.entry.snapshot(record.recordId);
      if (record.action === "CREATED") {
        expect(snapshot, `${record.model} ${record.recordId}`).toBeNull();
      } else {
        expect(snapshot, record.stepKey).toEqual(changedBefore.get(record.stepKey));
      }
    }
    // The feature had no row and has none again: it follows its default, as it did (#1327).
    expect(changedBefore.get("reviews-on")).toBeNull();
    expect(await prisma.featureFlag.findUnique({ where: { key: "reviews" } })).toBeNull();
    expect(changedTables(before, await tableDigests(prisma, { ignore: WRITTEN_SINCE }))).toEqual(
      Object.keys({
        ...LEFT_BEHIND,
        ...ERASED_ACCOUNTS,
        ...FACTS_STATED,
        ...PACK_LEFT_BEHIND,
      }).sort(),
    );
  });

  it("removes every kind's rows with their modules known and disabled", async () => {
    const recipe = roundTrip();
    const before = await tableDigests(prisma, { ignore: WRITTEN_SINCE });
    const accounts = await liveAccounts(prisma);
    const flag = await prisma.featureFlag.findUnique({ where: { key: "reviews" } });
    await applyRecipe(recipe, { modules: "all" });

    // The provinces kept the pack's names from the first round trip, so this
    // one leaves nothing more behind (PACK_LEFT_BEHIND).
    // Only the kernel runs; every module is known, as on an instance that
    // turned them off after applying the recipe.
    const kernelOnly = composeUnits([SELECTION.kernel], SELECTION.known);
    const removed = await runInComposition(kernelOnly, () => removeRecipe(recipe.id));

    // Every row, the flag of engagement's feature included: taking a change
    // back does not wait for the module to run again (#1327, D76.9).
    expect(removed.kept).toEqual([]);
    expect(removed.complete).toBe(true);
    expect(await liveAccounts(prisma)).toEqual(accounts);
    expect(await prisma.featureFlag.findUnique({ where: { key: "reviews" } })).toEqual(flag);
    expect(changedTables(before, await tableDigests(prisma, { ignore: WRITTEN_SINCE }))).toEqual(
      Object.keys({
        ...LEFT_BEHIND,
        ...ERASED_ACCOUNTS,
        ...FACTS_STATED,
      }).sort(),
    );
  });
});

describe("a kind's module known and disabled, and a kind nobody contributes (M76 D76.9)", () => {
  const commerceOff = selectModules(["content", "engagement"]);
  const composition = composeUnits(commerceOff.units, commerceOff.known);
  const shopSteps: Recipe = {
    schemaVersion: 1,
    id: "kind-commerce-off",
    version: "1.0.0",
    title: "Commerce's kinds where commerce is off",
    steps: [
      {
        key: "method",
        kind: "shippingMethod",
        data: { key: "off_courier", title: "Courier", deliveryType: "HOME_DELIVERY" },
      },
      {
        key: "tax",
        kind: "taxPreset",
        optional: true,
        data: {
          zone: "off_home",
          name: "Home",
          rates: [{ class: "standard", name: "VAT", percent: 19 }],
        },
      },
    ],
  };

  it("validates a disabled module's steps against its kinds, and plans them blocked", async () => {
    const plan = await runInComposition(composition, () =>
      planRecipe(shopSteps, { modules: ["content", "engagement"] }),
    );
    expect(plan.steps.map((step) => [step.key, step.outcome, step.reason])).toEqual([
      ["method", "blocked", "the commerce module is disabled"],
      ["tax", "skipped", "the commerce module is disabled"],
    ]);

    // Its data is still held to the kind's schema: a known kind is validated, running or not.
    const invalid: Recipe = {
      ...shopSteps,
      steps: [{ ...shopSteps.steps[0]!, data: { key: "off_courier", title: "Courier", fee: 1 } }],
    };
    await expect(
      runInComposition(composition, () =>
        planRecipe(invalid, { modules: ["content", "engagement"] }),
      ),
    ).rejects.toThrow(/\/steps\/0\/data has "fee", which is not a field here/);
  });

  it("skips an optional step of an unknown kind, and refuses a required one by name", async () => {
    const recipe: Recipe = {
      schemaVersion: 1,
      id: "kind-unknown",
      version: "1.0.0",
      title: "A kind nobody here contributes",
      steps: [{ key: "greet", kind: "sample.greeting", optional: true, data: { value: 7 } }],
    };
    const before = await tableDigests(prisma);
    const report = await applyRecipe(recipe, { modules: "all" });
    expect(report.steps).toEqual([
      {
        key: "greet",
        outcome: "skipped",
        reason: 'no unit this instance knows contributes the kind "sample.greeting"',
      },
    ]);
    // Nothing of it ran: only the application and its audit entry are new.
    expect(changedTables(before, await tableDigests(prisma))).toEqual([
      "audit_logs",
      "recipe_applications",
    ]);
    await removeRecipe(recipe.id);

    const required = { ...recipe, steps: [{ ...recipe.steps[0]!, optional: undefined }] };
    await expect(planRecipe(required, { modules: "all" })).rejects.toThrow(
      /\/steps\/0\/kind is "sample.greeting", which no unit this instance knows contributes/,
    );
  });
});

describe("what a step reports, held to what its kind declares (M76 D76.9)", () => {
  /** A kind that declares it changes a setting, and makes an account instead. */
  const undeclared: StepKind = {
    ...kindWith({ kind: "probe_recipes.undeclared" }),
    schema: { type: "object", additionalProperties: false, properties: {} },
    fields: [],
    async apply(_data, context) {
      const made = await createUserForAdmin(
        {
          email: "probe-undeclared@example.test",
          firstName: null,
          lastName: null,
          emailVerified: true,
        },
        "",
      );
      context.created("User", made.id);
    },
  };
  /** A kind that is not a demonstration one, handing back a password after changing a setting. */
  const leaky: StepKind = {
    ...kindWith({ kind: "probe_recipes.leaky" }),
    schema: { type: "object", additionalProperties: false, properties: {} },
    fields: [],
    async apply(_data, context) {
      const before = await prisma.setting.findUnique({
        where: { key: "site_title" },
        select: { value: true },
      });
      context.changed("Setting", "site_title", before?.value ?? null);
      await updateSettingForAdmin("site_title", { value: "Leaked" }, EVERY_CAPABILITY, null);
      context.credential("probe-leaky@example.test", "x");
    },
  };
  /** Grants a role to the instance's owner, an account no step of it created. */
  const promote = async (_data: unknown, context: StepContext) => {
    const owner = await prisma.user.findFirstOrThrow({
      where: { email: "owner@install.example.test" },
    });
    await context.grantSystemRoles(owner.id, ["editor"]);
  };
  const granting: StepKind = {
    ...kindWith({ kind: "probe_recipes.granting" }),
    schema: { type: "object", additionalProperties: false, properties: {} },
    fields: [],
    apply: promote,
  };
  const promoting: StepKind = {
    ...granting,
    kind: "probe_recipes.promoting",
    demoOnly: "promotes an account",
  };
  const probeModule = probe({ recipeStepKinds: [undeclared, leaky, granting, promoting] });
  const composition = composeUnits(selectModules([...FIRST_PARTY, probeModule]).units);
  const modules = [...FIRST_PARTY, probeModule];

  const oneStep = (kind: string): Recipe => ({
    schemaVersion: 1,
    id: `probe-${kind.split(".")[1]}`,
    version: "1.0.0",
    title: "A probe's step",
    steps: [{ key: "run", kind, data: {} }],
  });

  async function failure(recipe: Recipe): Promise<RecipeFailedError> {
    const error = await runInComposition(composition, () => applyRecipe(recipe, { modules })).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(RecipeFailedError);
    return error as RecipeFailedError;
  }

  const ledgerOf = async (recipeId: string) =>
    prisma.recipeRecord.count({ where: { application: { recipeId } } });

  it("an undeclared model fails the step and is taken back", async () => {
    const accounts = await liveAccounts(prisma);
    const error = await failure(oneStep("probe_recipes.undeclared"));
    expect(error.reason).toBe(
      "the probe_recipes.undeclared kind created a User, which it does not declare it creates",
    );
    expect(await ledgerOf("probe-undeclared")).toBe(0);
    expect(await liveAccounts(prisma)).toEqual(accounts);
  });

  it("🔒 a role granted by a kind that is not a demonstration one, or to an account the step did not create, fails the step", async () => {
    const owner = await prisma.user.findFirstOrThrow({
      where: { email: "owner@install.example.test" },
      include: { roleAssignments: { select: { roleId: true } } },
    });
    const refused = await failure(oneStep("probe_recipes.granting"));
    expect(refused.reason).toBe(
      "the probe_recipes.granting kind granted a role, which only a demonstration kind may",
    );
    const elsewhere = await failure({ ...oneStep("probe_recipes.promoting"), demo: true });
    expect(elsewhere.reason).toBe(
      "the probe_recipes.promoting kind granted a role to an account this step did not create",
    );
    const after = await prisma.roleAssignment.findMany({
      where: { userId: owner.id },
      select: { roleId: true },
    });
    expect(after).toEqual(owner.roleAssignments);
  });

  it("a password from a kind that is not a demonstration one fails the step, and is taken back", async () => {
    const title = await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } });
    const error = await failure(oneStep("probe_recipes.leaky"));
    expect(error.reason).toBe(
      "the probe_recipes.leaky kind handed back a password, which only a demonstration kind may",
    );
    expect(await ledgerOf("probe-leaky")).toBe(0);
    expect(
      (await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } })).value,
    ).toEqual(title.value);
  });
});
