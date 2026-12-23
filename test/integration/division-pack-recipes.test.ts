import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyRecipe,
  planRecipe,
  RecipeFailedError,
  removeRecipe,
} from "../../src/recipes/engine.js";
import { resolutionProblems } from "../../src/recipes/draft.js";
import { loadFirstPartyRecipe } from "../../src/recipes/first-party.js";
import { recipeVocabulary } from "../../src/recipes/vocabulary.js";
import type { Recipe } from "../../src/recipes/types.js";
import { installDivisionPackNow } from "../../src/services/geo/packs/division-pack.service.js";
import { findDivisionPack } from "../../src/services/geo/packs/registry.js";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { plantIran } from "../helpers/division-packs.js";
import { expectIdempotent } from "../helpers/recipe-parity.js";

// The kinds are the units' (M76 D76.9): this file plans and applies with no app.
await composeFirstParty();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * The `divisionPack` step kind and the two recipes that use it,
 * `divisions-ir` and `divisions-ir-tehran-neighbourhoods`: a recipe installs a
 * pack in its own process, as the command line does, with the API's refusals,
 * and removing the recipe uninstalls what it installed and nothing else.
 */

const ir = findDivisionPack("ir")!;
const tehran = findDivisionPack("ir-tehran-neighbourhoods")!;
const cities = ir.rows.filter((row) => row.level === "CITY").length;
const OPTIONS = { modules: "all" as const };

const recipe = (id: string) => loadFirstPartyRecipe(id)!;
const placesOf = (key: string) => prisma.division.count({ where: { packKey: key } });
const installOf = (key: string) => prisma.divisionPackInstall.findUnique({ where: { key } });

/** A recipe of `divisionPack` steps, one per key, in order. */
const packsRecipe = (id: string, keys: readonly string[]): Recipe => ({
  schemaVersion: 1,
  id,
  version: "1.0.0",
  title: `Packs ${keys.join(", ")}`,
  steps: keys.map((key) => ({ key, kind: "divisionPack", data: { key } })),
});

beforeEach(async () => {
  await resetDatabase();
  await plantIran();
});

describe("divisions-ir", () => {
  it("plans the pack as created, installs it, and is found installed again", async () => {
    const plan = await planRecipe(recipe("divisions-ir"), OPTIONS);
    expect(plan.refusals).toEqual([]);
    expect(plan.steps.map((step) => [step.key, step.module, step.outcome])).toEqual([
      ["ir", "kernel", "create"],
    ]);

    const report = await applyRecipe(recipe("divisions-ir"), OPTIONS);
    expect(report.steps).toEqual([{ key: "ir", outcome: "created" }]);
    expect(await placesOf("ir")).toBe(cities);
    expect(await installOf("ir")).toMatchObject({
      status: "INSTALLED",
      version: ir.version,
      rowCount: cities,
      requestedById: null,
    });
    const ledger = await prisma.recipeRecord.findMany({
      where: { applicationId: report.applicationId },
      select: { stepKey: true, model: true, recordId: true, action: true },
    });
    expect(ledger).toEqual([
      { stepKey: "ir", model: "DivisionPackInstall", recordId: "ir", action: "CREATED" },
    ]);
    // The job is audited as one the panel asked for, by nobody.
    const audited = await prisma.auditLog.findMany({
      where: { targetType: "division_pack", targetId: "ir" },
      select: { action: true, actorId: true },
      orderBy: { createdAt: "asc" },
    });
    expect(audited.map((row) => row.action)).toEqual([
      "division_pack.requested",
      "division_pack.finished",
    ]);
  });

  it("applied twice, writes nothing the second time", async () => {
    await expectIdempotent(prisma, recipe("divisions-ir"), OPTIONS);
    const again = await planRecipe(recipe("divisions-ir"), OPTIONS);
    expect(again.steps.map((step) => step.outcome)).toEqual(["exists"]);
  });

  it("removed, uninstalls the pack and leaves the kernel's provinces", async () => {
    await applyRecipe(recipe("divisions-ir"), OPTIONS);
    const removed = await removeRecipe("divisions-ir");
    expect(removed).toMatchObject({
      complete: true,
      kept: [],
      removed: [{ step: "ir", model: "DivisionPackInstall", id: "ir" }],
    });
    expect(await placesOf("ir")).toBe(0);
    expect(await installOf("ir")).toBeNull();
    expect(
      await prisma.division.count({ where: { level: "PROVINCE", isoCode: { startsWith: "IR-" } } }),
    ).toBe(31);
  });

  it("skips a pack the operator installed first, and leaves it installed when removed", async () => {
    await installDivisionPackNow("ir", null);
    const plan = await planRecipe(recipe("divisions-ir"), OPTIONS);
    expect(plan.refusals).toEqual([]);
    expect(plan.steps[0]).toMatchObject({ outcome: "skipped" });
    expect(plan.steps[0]!.reason).toMatch(/DivisionPackInstall .* this recipe did not create it/);

    const report = await applyRecipe(recipe("divisions-ir"), OPTIONS);
    expect(report.steps).toEqual([expect.objectContaining({ key: "ir", outcome: "skipped" })]);
    await removeRecipe("divisions-ir");
    expect(await installOf("ir")).toMatchObject({ status: "INSTALLED" });
    expect(await placesOf("ir")).toBe(cities);
  });

  it("without the skip, a pack installed by somebody else is a conflict that refuses the recipe", async () => {
    await installDivisionPackNow("ir", null);
    const plan = await planRecipe(packsRecipe("packs-ir", ["ir"]), OPTIONS);
    expect(plan.steps[0]).toMatchObject({ outcome: "conflict" });
    expect(plan.refusals).toHaveLength(1);
  });
});

describe("divisions-ir-tehran-neighbourhoods", () => {
  it("applies divisions-ir first when it is not yet, then the neighbourhoods", async () => {
    const plan = await planRecipe(recipe("divisions-ir-tehran-neighbourhoods"), OPTIONS);
    expect(plan.refusals).toEqual([]);
    expect(plan.requires.map((required) => required.recipeId)).toEqual(["divisions-ir"]);

    const report = await applyRecipe(recipe("divisions-ir-tehran-neighbourhoods"), OPTIONS);
    expect(report.requires.map((required) => required.recipeId)).toEqual(["divisions-ir"]);
    expect(await placesOf("ir")).toBe(cities);
    expect(await placesOf("ir-tehran-neighbourhoods")).toBe(tehran.rows.length);
  });

  it("is removed before divisions-ir, which it requires, and each takes back its own pack", async () => {
    await applyRecipe(recipe("divisions-ir-tehran-neighbourhoods"), OPTIONS);
    await expect(removeRecipe("divisions-ir")).rejects.toThrow(
      /divisions-ir is required by divisions-ir-tehran-neighbourhoods/,
    );
    await removeRecipe("divisions-ir-tehran-neighbourhoods");
    expect(await placesOf("ir-tehran-neighbourhoods")).toBe(0);
    expect(await placesOf("ir")).toBe(cities);
    await removeRecipe("divisions-ir");
    expect(await prisma.divisionPackInstall.count()).toBe(0);
  });
});

describe("a divisionPack step's refusals", () => {
  it("a pack that requires another fails, saying which, unless an earlier step installs it", async () => {
    await expect(
      applyRecipe(packsRecipe("packs-tehran", ["ir-tehran-neighbourhoods"]), OPTIONS),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof RecipeFailedError &&
        error.step === "ir-tehran-neighbourhoods" &&
        error.reason === "Install ir first: this pack's places sit under theirs.",
    );
    // Refused before the job was claimed: no row says the pack is installing or failed.
    expect(await installOf("ir-tehran-neighbourhoods")).toBeNull();

    // In order, the earlier step installs what the later one needs.
    const report = await applyRecipe(
      packsRecipe("packs-both", ["ir", "ir-tehran-neighbourhoods"]),
      OPTIONS,
    );
    expect(report.steps.map((step) => step.outcome)).toEqual(["created", "created"]);
    expect(await placesOf("ir-tehran-neighbourhoods")).toBe(tehran.rows.length);
  });

  it("taking back a pack another installed pack requires keeps it, in use, saying which", async () => {
    await applyRecipe(recipe("divisions-ir"), OPTIONS);
    await installDivisionPackNow("ir-tehran-neighbourhoods", null);
    const removed = await removeRecipe("divisions-ir");
    expect(removed.complete).toBe(false);
    expect(removed.kept).toEqual([
      expect.objectContaining({
        id: "ir",
        reason:
          "in use: Uninstall ir-tehran-neighbourhoods first: their places sit under this pack's.",
      }),
    ]);
    expect(await placesOf("ir")).toBe(cities);
  });

  it("plans a pack the image does not carry as invalid, naming those it does", async () => {
    const plan = await planRecipe(packsRecipe("packs-none", ["atlantis"]), OPTIONS);
    expect(plan.steps[0]).toMatchObject({
      outcome: "invalid",
      reason: 'No division pack "atlantis". This image carries ir, ir-tehran-neighbourhoods.',
    });
  });

  it("plans a pack whose job is running as invalid, until it finishes", async () => {
    await prisma.divisionPackInstall.create({ data: { key: "ir", status: "INSTALLING" } });
    const plan = await planRecipe(recipe("divisions-ir"), OPTIONS);
    expect(plan.steps[0]).toMatchObject({
      outcome: "invalid",
      reason: "This pack is already being installed or uninstalled. Wait for it to finish.",
    });
  });

  it("an install that fails is marked failed with why, and the recipe resumes at it", async () => {
    // No Iran in the tree: the pack's provinces have nothing to hang from.
    await resetDatabase();
    const failed: unknown = await applyRecipe(recipe("divisions-ir"), OPTIONS).catch(
      (error: unknown) => error,
    );
    expect(failed).toBeInstanceOf(RecipeFailedError);
    expect(await installOf("ir")).toMatchObject({ status: "FAILED", version: null });
    expect((await installOf("ir"))!.error).toBeTruthy();
    expect(await placesOf("ir")).toBe(0);

    // Not left busy: once the tree has Iran, the same recipe continues from the step.
    await plantIran();
    const report = await applyRecipe(recipe("divisions-ir"), OPTIONS);
    expect(report.steps).toEqual([{ key: "ir", outcome: "created" }]);
    expect(await installOf("ir")).toMatchObject({ status: "INSTALLED", error: null });
  });

  it("holds a drafted recipe to its requires before any plan: an earlier step, or a pack installed", async () => {
    const vocabulary = recipeVocabulary();
    const kind = vocabulary.kinds.get("divisionPack")!.entry;
    const problems = async (keys: string[]) =>
      resolutionProblems(
        packsRecipe("packs-drafted", keys),
        vocabulary,
        new Set(["kernel"]),
        await kind.names!.existing(),
      );
    expect(await problems(["ir-tehran-neighbourhoods"])).toEqual([
      '#ir-tehran-neighbourhoods: "ir" (divisionPack) does not exist here, and no earlier step makes it',
    ]);
    expect(await problems(["ir", "ir-tehran-neighbourhoods"])).toEqual([]);
    await installDivisionPackNow("ir", null);
    expect(await problems(["ir-tehran-neighbourhoods"])).toEqual([]);
  });
});
