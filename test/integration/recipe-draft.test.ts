import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Every apply is counted: a draft must never reach one.
const applied = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../../src/recipes/engine.js", async (original) => {
  const engine = await original<typeof import("../../src/recipes/engine.js")>();
  return {
    ...engine,
    applyRecipe: (...args: Parameters<typeof engine.applyRecipe>) => {
      applied.calls += 1;
      return engine.applyRecipe(...args);
    },
  };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { composeFirstParty } = await import("../helpers/composition.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { applyRecipe } = await import("../../src/recipes/engine.js");
const {
  DRAFT_ACTION,
  DRAFT_INSTRUCTIONS,
  draftRecipe: draftWith,
  providerAsk,
  RecipeDraftRefusedError,
} = await import("../../src/recipes/draft.js");
const { planForDraft, readRecipeFile, runDraft } = await import("../../src/cli/recipe.js");
const { Reporter } = await import("../../src/cli/reporter.js");
const providers = await import("../../src/services/automation/providers/index.js");
const config = await import("../../src/services/automation/provider-config.service.js");
const { setFeature } = await import("../../src/services/features/feature-flags.service.js");

await composeFirstParty();

/**
 * A recipe drafted by a model (#1270), with no model: every answer here is a
 * canned document handed back by a fake. What is held is what the flow
 * promises whatever a model writes: a document is valid, names only what
 * exists, and plans clean, or it is refused with its problems after a bounded
 * number of rounds; nothing is written and nothing is applied by the draft;
 * the call is metered as every model call is.
 */

/** A draft planned by the engine for the modules given, as the command plans one. */
const draftRecipe = (options: Omit<Parameters<typeof draftWith>[0], "plan">) =>
  draftWith({ ...options, plan: planForDraft(options.modules) });

const ALL = selectModules("all");
const CONTENT_ONLY = selectModules(["content"]);

/** A recipe document, with what a test changes laid over it. */
function recipe(steps: unknown[], extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    id: "drafted-site",
    version: "1.0.0",
    title: "A drafted site",
    steps,
    ...extra,
  });
}

/** What the model was asked to make: a new type with a new field, and an entry of each type. */
const VALID = recipe([
  {
    key: "tagline-field",
    kind: "fieldDefinition",
    data: { key: "tagline", label: "Tagline", type: "TEXT" },
  },
  {
    key: "landing-type",
    kind: "contentType",
    data: { key: "landing", name: "Landing", kind: "COLLECTION", fields: [{ field: "tagline" }] },
  },
  {
    key: "first-article",
    kind: "entry",
    data: { type: "article", slug: "hello", title: "Hello", data: { summary: "The first one." } },
  },
  {
    key: "home",
    kind: "entry",
    data: { type: "landing", slug: "home", title: "Home", data: { tagline: "Welcome" } },
  },
]);

/** A fake model: answers in order, and records every request. */
function model(...answers: string[]) {
  const asked: { instructions: string; input: Readonly<Record<string, string>> }[] = [];
  const ask = (request: (typeof asked)[number]) => {
    asked.push(request);
    return Promise.resolve(answers[Math.min(asked.length - 1, answers.length - 1)]!);
  };
  return { ask, asked };
}

async function rowCounts() {
  return {
    applications: await prisma.recipeApplication.count(),
    types: await prisma.contentType.count(),
    fields: await prisma.contentFieldDefinition.count(),
    entries: await prisma.entry.count(),
  };
}

beforeEach(async () => {
  await resetDatabase();
  applied.calls = 0;
  const type = await createContentType({ key: "article", name: "Article", kind: "COLLECTION" });
  for (const [index, key] of ["summary", "body"].entries()) {
    const field = await createContentField({ key, label: key, type: "TEXT" });
    await attachField(type.id, {
      fieldId: field.id,
      sortOrder: index,
      required: false,
      labelOverride: null,
      group: null,
    });
  }
});
afterAll(resetDatabase);

describe("a draft (#1270)", () => {
  it("is a valid recipe that names what exists, planned, written nowhere and applied by nobody", async () => {
    const before = await rowCounts();
    const fake = model(VALID);
    const draft = await draftRecipe({
      request: "a landing page and a first article",
      ask: fake.ask,
      modules: ALL,
    });

    expect(draft.recipe.id).toBe("drafted-site");
    expect(draft.rounds).toEqual([{ problems: [] }]);
    expect(draft.plan.refusals).toEqual([]);
    expect(draft.plan.steps.map((step) => [step.key, step.outcome])).toEqual([
      ["tagline-field", "create"],
      ["landing-type", "create"],
      ["first-article", "create"],
      ["home", "create"],
    ]);
    expect(await rowCounts()).toEqual(before);
    expect(applied.calls).toBe(0);
  });

  it("tells the model this instance: its schema, its kinds, and the types and fields it holds", async () => {
    const fake = model(VALID);
    await draftRecipe({
      request: "a landing page",
      ask: fake.ask,
      modules: CONTENT_ONLY,
    });
    const [first] = fake.asked;
    expect(first!.instructions).toBe(DRAFT_INSTRUCTIONS);
    expect(first!.input.request).toBe("a landing page");
    expect(Object.keys(first!.input).sort()).toEqual(["context", "request", "schema"]);
    const context = JSON.parse(first!.input.context!) as {
      modules: { enabled: string[] };
      kinds: { kind: string; enabled: boolean }[];
      spaces: Record<string, string>;
      existing: Record<string, string[]>;
    };
    expect(Object.keys(context.spaces).sort()).toEqual([
      "contentType",
      "contentType.field:<type>",
      "divisionPack",
      "field",
    ]);
    expect(context.existing).toMatchObject({
      contentType: ["article"],
      field: ["body", "summary"],
      "contentType.field:article": ["body", "summary"],
    });
    expect(context.modules.enabled).toEqual(["content", "kernel"]);
    // Commerce is off here: its kinds are listed, and said to be off.
    expect(context.kinds.find((kind) => kind.kind === "product")).toMatchObject({ enabled: false });
    expect(context.kinds.find((kind) => kind.kind === "entry")).toMatchObject({ enabled: true });
    expect((JSON.parse(first!.input.schema!) as { title: string }).title).toMatch(/recipe/i);
  });

  it("asks again with the problems and the refused document, and takes a corrected one", async () => {
    const invalid = recipe([], { title: undefined, steps: "none" });
    const fake = model(invalid, VALID);
    const draft = await draftRecipe({
      request: "a site",
      ask: fake.ask,
      modules: ALL,
    });

    expect(draft.rounds).toHaveLength(2);
    expect(draft.rounds[0]!.problems.length).toBeGreaterThan(0);
    expect(draft.rounds[1]).toEqual({ problems: [] });
    expect(fake.asked[1]!.input.previous).toBe(invalid);
    expect(fake.asked[1]!.input.problems).toBe(draft.rounds[0]!.problems.join("\n"));
  });

  it("is refused, with the last problems, when no round gives a document; and nothing is written", async () => {
    const before = await rowCounts();
    const fake = model("Here is your recipe: it sets up a blog.");
    const refused = draftRecipe({
      request: "a blog",
      ask: fake.ask,
      modules: ALL,
      repairRounds: 2,
    });
    await expect(refused).rejects.toThrow(RecipeDraftRefusedError);
    const error = (await refused.catch((e: unknown) => e)) as InstanceType<
      typeof RecipeDraftRefusedError
    >;
    expect(fake.asked).toHaveLength(3);
    expect(error.rounds).toEqual([
      { problems: ["the answer is not JSON"] },
      { problems: ["the answer is not JSON"] },
      { problems: ["the answer is not JSON"] },
    ]);
    expect(error.reasons[0]).toMatch(/in 3 round\(s\)/);
    expect(await rowCounts()).toEqual(before);
  });

  it("refuses a field the type does not hold, and a type nobody made, by name", async () => {
    const inventedField = recipe([
      {
        key: "first-article",
        kind: "entry",
        data: { type: "article", slug: "hello", title: "Hello", data: { subtitle: "Invented" } },
      },
    ]);
    const error = (await draftRecipe({
      request: "an article",
      ask: model(inventedField).ask,
      modules: ALL,
      repairRounds: 0,
    }).catch((e: unknown) => e)) as InstanceType<typeof RecipeDraftRefusedError>;
    expect(error).toBeInstanceOf(RecipeDraftRefusedError);
    expect(error.rounds[0]!.problems).toEqual([
      '#first-article: the field "subtitle" of the content type "article" does not exist here, and no earlier step makes it',
    ]);

    const inventedType = recipe([
      {
        key: "landing-type",
        kind: "contentType",
        data: { key: "landing", name: "Landing", kind: "COLLECTION", fields: [{ field: "hero" }] },
      },
      { key: "ghost", kind: "entry", data: { type: "ghost", slug: "a", title: "A", data: {} } },
    ]);
    const problems = (
      (await draftRecipe({
        request: "x",
        ask: model(inventedType).ask,
        modules: ALL,
        repairRounds: 0,
      }).catch((e: unknown) => e)) as InstanceType<typeof RecipeDraftRefusedError>
    ).rounds[0]!.problems;
    expect(problems).toEqual([
      '#landing-type: the field "hero" does not exist here, and no earlier step makes it',
      '#ghost: the content type "ghost" does not exist here, and no earlier step makes it',
    ]);
  });

  it("refuses a kind this instance does not run, a demo, and what the plan refuses", async () => {
    const refusal = async (text: string, modules = ALL) =>
      (
        (await draftRecipe({ request: "x", ask: model(text).ask, modules, repairRounds: 0 }).catch(
          (e: unknown) => e,
        )) as InstanceType<typeof RecipeDraftRefusedError>
      ).rounds[0]!.problems;

    const zone = recipe([{ key: "eu", kind: "shippingZone", data: { name: "Europe" } }]);
    expect(await refusal(zone, CONTENT_ONLY)).toEqual([
      '#eu: the kind "shippingZone" is the commerce module\'s, which is not enabled here',
    ]);
    expect(await refusal(recipe(JSON.parse(VALID).steps, { demo: true }))).toEqual([
      "a drafted recipe is never a demo: demo kinds create accounts",
    ]);
    // The type exists, and the draft did not make it: the plan's conflict.
    const existing = recipe([
      {
        key: "article-type",
        kind: "contentType",
        data: { key: "article", name: "Article", kind: "COLLECTION" },
      },
    ]);
    expect((await refusal(existing))[0]).toMatch(
      /drafted-site#article-type: a ContentType .* exists/,
    );
  });

  it("refuses an empty or overlong request, and a round count past the bound, before asking", async () => {
    const fake = model(VALID);
    for (const [request, repairRounds] of [
      ["  ", 1],
      ["x".repeat(4001), 1],
      ["a site", 6],
    ] as const) {
      await expect(
        draftRecipe({
          request,
          ask: fake.ask,
          modules: ALL,
          repairRounds,
        }),
      ).rejects.toThrow(RecipeDraftRefusedError);
    }
    expect(fake.asked).toHaveLength(0);
  });
});

describe("quarkino recipe draft", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "recipe-draft-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function cli() {
    const out: string[] = [];
    const err: string[] = [];
    const reporter = new Reporter(
      { stdout: (t) => out.push(t), stderr: (t) => err.push(t) },
      false,
    );
    return { context: { cwd: dir, env: process.env, reporter }, out, err };
  }

  it("writes the document, shows its plan, says how to apply it, and applies nothing", async () => {
    const { context, out } = cli();
    const result = await runDraft(
      { prompt: "a landing page", out: "site.recipe.json" },
      context as never,
      ALL,
      model(VALID).ask,
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "site.recipe.json"), "utf8"))).toEqual(
      JSON.parse(VALID),
    );
    const said = out.join("");
    expect(said).toMatch(/Nothing is applied/);
    expect(said).toMatch(/create\s+home/);
    expect(said).toMatch(/quarkino recipe apply site\.recipe\.json/);
    expect(applied.calls).toBe(0);

    // The second step is the person's, through the path every recipe takes.
    const report = await applyRecipe(await readRecipeFile(join(dir, "site.recipe.json")), {
      modules: ALL,
    });
    expect(applied.calls).toBe(1);
    expect(report.steps.map((step) => step.outcome)).toEqual([
      "created",
      "created",
      "created",
      "created",
    ]);
    expect(await prisma.contentType.findUnique({ where: { key: "landing" } })).not.toBeNull();
  });

  it("never overwrites a file, and writes none when the draft is refused", async () => {
    writeFileSync(join(dir, "taken.recipe.json"), "{}");
    const taken = cli();
    expect(
      (
        await runDraft(
          { prompt: "x", out: "taken.recipe.json" },
          taken.context as never,
          ALL,
          model(VALID).ask,
        )
      ).exitCode,
    ).toBe(1);
    expect(readFileSync(join(dir, "taken.recipe.json"), "utf8")).toBe("{}");
    expect(taken.err.join("")).toMatch(/never overwrites/);

    const refused = cli();
    const result = await runDraft(
      { prompt: "x", out: "refused.recipe.json", repairRounds: "0" },
      refused.context as never,
      ALL,
      model("no").ask,
    );
    expect(result.exitCode).toBe(1);
    expect(existsSync(join(dir, "refused.recipe.json"))).toBe(false);
    expect(refused.err.join("")).toMatch(/the answer is not JSON/);
  });

  it("takes exactly one of --prompt and --prompt-file, and needs --out", async () => {
    const { context } = cli();
    for (const options of [
      { out: "a.json" },
      { prompt: "x", promptFile: "p.txt", out: "a.json" },
      { prompt: "x" },
    ]) {
      await expect(runDraft(options, context as never, ALL, model(VALID).ask)).rejects.toThrow(
        /usage/,
      );
    }
  });
});

describe("the model call is metered as every model call is", () => {
  const sent: { actionKey: string; input: Readonly<Record<string, string>> }[] = [];

  beforeEach(async () => {
    sent.length = 0;
    providers.addTestGenerationProvider({
      key: "canned",
      label: "Canned",
      credentialFields: [],
      generate: (input) => {
        sent.push({ actionKey: input.actionKey, input: input.input });
        return Promise.resolve({
          suggestions: [VALID],
          usage: { units: 900, unitKind: "tokens" as const },
        });
      },
    });
    await config.createProviderForAdmin({
      key: "canned",
      name: "Canned",
      providerKey: "canned",
      purpose: "assist",
      enabled: true,
    });
  });
  afterAll(() => providers.removeTestGenerationProvider("canned"));

  it("goes through the assist route, and the ledger records it under the draft's action", async () => {
    await setFeature("content_automation", true, { id: "system" });
    const draft = await draftRecipe({
      request: "a landing page",
      ask: providerAsk(),
      modules: ALL,
    });
    expect(draft.recipe.id).toBe("drafted-site");
    expect(sent.map((call) => call.actionKey)).toEqual([DRAFT_ACTION]);
    const rows = await prisma.modelUsage.findMany();
    expect(rows).toEqual([
      expect.objectContaining({
        purpose: "assist",
        actionKey: DRAFT_ACTION,
        outcome: "OK",
        units: 900,
      }),
    ]);
  });

  it("asks no provider with the kill switch off: refused in words, and the refusal is in the ledger", async () => {
    await setFeature("content_automation", false, { id: "system" });
    const refused = (await draftRecipe({ request: "x", ask: providerAsk(), modules: ALL }).catch(
      (e: unknown) => e,
    )) as InstanceType<typeof RecipeDraftRefusedError>;
    expect(refused).toBeInstanceOf(RecipeDraftRefusedError);
    expect(refused.reasons[0]).not.toBe("automation.disabled");
    expect(sent).toHaveLength(0);
    expect(await prisma.modelUsage.findMany()).toEqual([
      expect.objectContaining({
        outcome: "REFUSED",
        errorClass: "feature_disabled",
        actionKey: DRAFT_ACTION,
      }),
    ]);
  });
});
