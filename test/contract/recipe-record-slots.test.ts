import { beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { modelsDeclaredBy } from "../../src/data/models/known.js";
import { Prisma } from "../../src/generated/prisma/client.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { FIRST_PARTY_UNITS, firstPartyComposition } from "../../src/modules/first-party-units.js";
import { selectModules } from "../../src/modules/selection.js";
import { assertRecipeRecords } from "../../src/recipes/compose.js";
import type { RecordSpec } from "../../src/recipes/define.js";
import { RecipeRefusedError, removeRecipe } from "../../src/recipes/engine.js";
import { contentHash } from "../../src/recipes/records.js";
import { recipeVocabulary } from "../../src/recipes/vocabulary.js";
import { SAMPLE_MODELS } from "../fixtures/modules/sample/models.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { fingerprint } from "../helpers/table-fingerprint.js";

// The record specs are the units' (M76 D76.9): this file removes with no app.
await composeFirstParty();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * `recipeRecords` (M76 T76.2, D76.9): how a row a recipe wrote is read back and
 * taken back, contributed by the unit that declares its model.
 *
 * Proved from outside the core as `models` is (`model-slots.test.ts`): a record
 * spec is for a table its unit declares, and only a first-party module has
 * tables until M77. The sample's `SampleProbe` is added to the schema's model
 * list, and its spec held to R1 there; composed for real, it is refused, as
 * the schema has no such table. The ledger is keyed by model, so a removal is
 * read against the specs of every unit the process knows, and refuses whole,
 * touching nothing, when one of its rows is of a model none of them declares
 * (Terraform's "re-add the provider", hashicorp/terraform#25908).
 */

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;

/** A spec that reads nothing back: R1 is about whose model it is, not what it does. */
const specFor = (model: string): RecordSpec => ({
  model,
  snapshot: () => Promise.resolve(null),
  remove: () => Promise.resolve(),
});

const sampleProbeSpec = specFor("SampleProbe");

/** The schema's model list, with the sample's one model added. */
const withSampleProbe = (model: string) =>
  model === "SampleProbe" || Object.hasOwn(Prisma.ModelName, model);

const sampleUnit = (declares: boolean) => ({
  id: "sample",
  dependsOn: [],
  contributes: {
    ...(declares ? { models: SAMPLE_MODELS } : {}),
    recipeRecords: [sampleProbeSpec],
  },
});

const probe = (records: readonly RecordSpec[]) =>
  defineModule({
    id: "probe_records",
    label: "Probe records",
    description: "Contributes record specs, to be refused.",
    contributes: { recipeRecords: records },
  });

function refusal(records: readonly RecordSpec[]): string | null {
  try {
    composeUnits(selectModules([...FIRST_PARTY, probe(records)]).units);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

describe("a record spec is its model's unit's (R1)", () => {
  it("holds the sample's spec for the model it declares, against the schema with that model added", () => {
    const sample = sampleUnit(true);
    const known = [...FIRST_PARTY_UNITS, sample];
    expect(() => assertRecipeRecords([sample], known, withSampleProbe)).not.toThrow();
  });

  it("refuses the sample's spec for a model it does not declare", () => {
    const sample = sampleUnit(false);
    expect(() =>
      assertRecipeRecords([sample], [...FIRST_PARTY_UNITS, sample], withSampleProbe),
    ).toThrow(
      "\"sample\" takes back rows of SampleProbe, which is the kernel's. A model's rows are read " +
        "back and taken back by the unit that declares it.",
    );
  });

  it("refuses it composed for real: the schema has no such table", () => {
    const sample = sampleUnit(true);
    expect(() => assertRecipeRecords([sample], [...FIRST_PARTY_UNITS, sample])).toThrow(
      '"sample" takes back rows of SampleProbe, a model the schema does not have.',
    );
  });

  it("refuses a spec for another module's model, naming the module", () => {
    expect(refusal([specFor("Redirect")])).toContain(
      'recipeRecords, as composed, is refused: "probe_records" takes back rows of Redirect, ' +
        'which "content" declares.',
    );
  });

  it("refuses a second spec for a model, naming both units", () => {
    expect(refusal([specFor("Menu")])).toContain(
      '"Menu" is contributed to recipeRecords twice: by "content" and by "probe_records".',
    );
  });

  it("refuses a module's spec for one of the kernel's models", () => {
    expect(refusal([specFor("Role")])).toContain(
      '"probe_records" takes back rows of Role, which is the kernel\'s.',
    );
  });

  it("refuses a spec with no snapshot, or a part that is not a function", () => {
    expect(refusal([{ model: "Role" } as RecordSpec])).toContain(
      "The record spec of Role has no snapshot to read a row back with.",
    );
    expect(refusal([{ ...specFor("Role"), restore: "put it back" as never }])).toContain(
      "The restore of the record spec of Role is not a function.",
    );
  });

  it("reads each first-party model's rows back through the unit that declares it", () => {
    const declared = new Map(
      modelsDeclaredBy(FIRST_PARTY_UNITS).map(({ owner, declaration }) => [
        declaration.model,
        owner,
      ]),
    );
    const vocabulary = recipeVocabulary(firstPartyComposition());
    for (const [model, owned] of vocabulary.records) {
      expect(owned.owner, model).toBe(declared.get(model) ?? "kernel");
    }
  });
});

describe("removal, read against every known unit's specs (M76 D76.9)", () => {
  beforeAll(async () => {
    await resetDatabase();
    const installed = await bootstrapInstance(
      prisma,
      { owner: { email: "owner@install.example.test" } },
      { modules: "all" },
    );
    if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
  }, 120_000);

  const settingSpec = () => recipeVocabulary().records.get("Setting")!.entry;

  /** An applied recipe whose ledger holds `records`, written by hand. */
  async function applied(
    recipeId: string,
    records: ReadonlyArray<
      Pick<Prisma.RecipeRecordCreateManyInput, "model" | "recordId" | "action" | "contentHash"> & {
        previous?: Prisma.InputJsonValue;
      }
    >,
  ) {
    const application = await prisma.recipeApplication.create({
      data: {
        recipeId,
        version: "1.0.0",
        inputs: {},
        requires: [],
        appliedSteps: ["step"],
        status: "APPLIED",
      },
    });
    await prisma.recipeRecord.createMany({
      data: records.map((record, position) => ({
        applicationId: application.id,
        stepKey: "step",
        position: position + 1,
        ...record,
      })),
    });
    return application;
  }

  it("refuses a removal naming an unknown model, touching nothing", async () => {
    const title = await settingSpec().snapshot("site_title");
    // The unknown row is the older one: removal walks newest first, so a
    // check made row by row would put the setting back before it got there.
    const application = await applied("ghost-recipe", [
      { model: "SampleProbe", recordId: "probe-1", action: "CREATED", contentHash: "unknown" },
      {
        model: "Setting",
        recordId: "site_title",
        action: "UPDATED",
        previous: "Before the recipe",
        contentHash: contentHash(title!),
      },
    ]);
    const before = await fingerprint(prisma);

    const error = await removeRecipe("ghost-recipe").then(
      () => null,
      (thrown: unknown) => thrown,
    );

    // Not even the setting the recipe changed is put back.
    expect(await fingerprint(prisma)).toBe(before);
    expect(error).toBeInstanceOf(RecipeRefusedError);
    expect((error as RecipeRefusedError).reasons).toEqual([
      "ghost-recipe wrote rows (1 of SampleProbe) of a model no unit this instance knows " +
        "declares, so nothing was removed. Add back the module that declared it, remove the " +
        "recipe, then the module.",
    ]);
    await prisma.recipeApplication.delete({ where: { id: application.id } });
  });

  it("take-back refuses, rather than reports, a row its spec cannot remove", async () => {
    // A ledger that says the recipe created a setting: the kernel's spec
    // restores a setting and never removes one, so the row is kept, and said
    // why, not reported gone.
    const title = await settingSpec().snapshot("site_title");
    const application = await applied("setting-created", [
      {
        model: "Setting",
        recordId: "site_title",
        action: "CREATED",
        contentHash: contentHash(title!),
      },
    ]);

    const report = await removeRecipe("setting-created");

    expect(report.removed).toEqual([]);
    expect(report.kept).toEqual([
      {
        step: "step",
        model: "Setting",
        id: "site_title",
        reason: "refused: The record spec of Setting cannot remove a row.",
      },
    ]);
    expect(report.complete).toBe(false);
    expect(await settingSpec().snapshot("site_title")).toEqual(title);
    await prisma.recipeApplication.delete({ where: { id: application.id } });
  });
});
