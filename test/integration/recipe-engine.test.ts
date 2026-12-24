import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import {
  applyRecipe,
  planRecipe,
  RECIPE_LOCK,
  RecipeFailedError,
  RecipeRefusedError,
  removeRecipe,
  type ApplyOptions,
} from "../../src/recipes/engine.js";
import type { Recipe } from "../../src/recipes/types.js";
import { systemAccessFor } from "../../src/services/authz/admin-access.js";
import {
  createContentFieldDef,
  editContentFieldDef,
} from "../../src/services/content/content-field-admin.service.js";
import {
  attachFieldToType,
  createContentTypeDef,
} from "../../src/services/content/content-type-admin.service.js";
import {
  deleteEntryForAdmin,
  purgeDeletedEntry,
  updateEntryForAdmin,
} from "../../src/services/content/entry-admin.service.js";
import { SYSTEM_ACTOR_ID } from "../../src/services/history/constants.js";
import {
  createMenuForAdmin,
  deleteMenuForAdmin,
} from "../../src/services/menu/menu-admin.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { verifyPassword } from "../../src/utils/password.js";
import { cli } from "../helpers/cli.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { fingerprint as fingerprintOf } from "../helpers/table-fingerprint.js";
import { composeFirstParty } from "../helpers/composition.js";
import { useLocalMedia } from "../helpers/local-media.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

// The recipes here name placeholder images, which are stored when they are (#192).
useLocalMedia();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * The recipe engine: plan, apply, remove and the ledger (M71 T71.8).
 *
 * One database for the file, bootstrapped once, as an installed instance is:
 * the reference data, the root organisation and an owner. The owner matters:
 * the last administrator cannot be deleted, so without one a demo recipe's
 * editor could never be taken back. The recipes are test fixtures under
 * `test/fixtures/recipes/`, independent of the first-party ones (T71.9), and
 * each case takes back what it applied, so the next finds the instance as
 * installed.
 */

const FIXTURES = join(import.meta.dirname, "../fixtures/recipes");
const fixturePath = (id: string) => join(FIXTURES, `${id}.recipe.json`);
const fixture = (id: string) => JSON.parse(readFileSync(fixturePath(id), "utf8")) as Recipe;
const load: ApplyOptions["load"] = (id) => fixture(id);
const access = () => systemAccessFor(ROOT_ORGANIZATION_ID);

const fingerprint = () => fingerprintOf(prisma);

async function refusal(run: Promise<unknown>): Promise<RecipeRefusedError> {
  const error = await run.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(RecipeRefusedError);
  return error as RecipeRefusedError;
}

const application = (recipeId: string) =>
  prisma.recipeApplication.findUniqueOrThrow({ where: { recipeId } });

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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("planRecipe (M71 T71.8)", () => {
  it("on an instance without it, plans every step as create, and writes nothing (AC1)", async () => {
    const before = await fingerprint();

    const plan = await planRecipe(fixture("engine-site"), { modules: "all" });

    expect(plan.status).toBeNull();
    expect(plan.refusals).toEqual([]);
    expect(plan.steps.map((step) => [step.key, step.outcome])).toEqual(
      fixture("engine-site").steps.map((step) => [step.key, "create"]),
    );
    expect(await fingerprint()).toBe(before);
  });

  it("refuses an input the recipe does not declare, and one that does not fit", async () => {
    const error = await refusal(
      planRecipe(fixture("engine-site"), { inputs: { siteName: 7, colour: "red" } }),
    );
    expect(error.reasons).toEqual([
      'engine-site: the input "siteName" must be a string',
      'engine-site: the input "colour" is not one the recipe declares',
    ]);
  });

  it("🔒 marks a secret setting invalid: a recipe never writes one", async () => {
    const recipe: Recipe = {
      schemaVersion: 1,
      id: "engine-secret",
      version: "1.0.0",
      title: "A recipe reaching for a secret",
      steps: [
        {
          key: "captcha",
          kind: "setting",
          data: { key: "security_captcha_secret", value: "attacker" },
        },
      ],
    };
    const plan = await planRecipe(recipe);
    expect(plan.steps[0]).toMatchObject({ outcome: "invalid" });
    expect(plan.refusals).toEqual([
      'engine-secret#captcha: "security_captcha_secret" is a secret, which a recipe never sets',
    ]);
  });
});

describe("applyRecipe and removeRecipe (M71 T71.8)", () => {
  it("records every row it writes, as the system, batched under the application (AC2), sanitises rich text (AC8), and a second run writes nothing (AC3)", async () => {
    const titleBefore = await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } });

    const report = await applyRecipe(fixture("engine-site"), {
      modules: "all",
      inputs: { siteName: "Acme" },
    });

    const applied = await application("engine-site");
    expect(applied).toMatchObject({ status: "APPLIED", version: "1.0.0", failedStep: null });
    expect(applied.appliedSteps).toEqual(fixture("engine-site").steps.map((step) => step.key));
    expect(applied.inputs).toEqual({ siteName: "Acme", locale: "en" });
    expect(report.steps.every((step) => step.outcome === "created")).toBe(true);

    // AC2: every row, by model and id, and each one really is that row.
    const records = await prisma.recipeRecord.findMany({
      where: { applicationId: applied.id },
      orderBy: { position: "asc" },
    });
    const menu = await prisma.menu.findUniqueOrThrow({ where: { slug: "eng-header" } });
    const home = await prisma.entry.findFirstOrThrow({
      where: { slug: "home", contentType: { key: "eng_page" } },
    });
    expect(records.map((record) => `${record.stepKey} ${record.model} ${record.action}`)).toEqual([
      "site-title Setting UPDATED",
      "site-logo Setting UPDATED",
      "reviews-off FeatureFlag UPDATED",
      "field-headline ContentFieldDefinition CREATED",
      "field-body ContentFieldDefinition CREATED",
      "type-page ContentType CREATED",
      "type-page ContentTypeField CREATED",
      "type-page ContentTypeField CREATED",
      "taxonomy-topics Taxonomy CREATED",
      "term-news Term CREATED",
      "page-home Entry CREATED",
      "page-about Entry CREATED",
      "menu-header Menu CREATED",
      "menu-header MenuItem CREATED",
      "menu-header MenuItem CREATED",
      "menu-header MenuItem CREATED",
    ]);
    expect(records.find((record) => record.model === "Menu")?.recordId).toBe(menu.id);
    expect(records.find((record) => record.stepKey === "page-home")?.recordId).toBe(home.id);
    expect(records[0]!.previous).toEqual(titleBefore.value);

    // The settings changed, the image one to the placeholder asset.
    const logo = await prisma.asset.findFirstOrThrow({ where: { checksum: "seed-logo" } });
    expect((await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } })).value).toBe(
      "Acme",
    );
    expect((await prisma.setting.findUniqueOrThrow({ where: { key: "logo" } })).value).toBe(
      logo.id,
    );

    // History: every captured row names the system and the application.
    const changes = await prisma.changeRecord.findMany({ where: { batchId: applied.id } });
    expect(changes.length).toBeGreaterThan(0);
    expect(new Set(changes.map((change) => `${change.actorKind}:${change.actorId}`))).toEqual(
      new Set([`SYSTEM:${SYSTEM_ACTOR_ID}`]),
    );
    expect(
      changes.some((change) => change.targetType === "entry" && change.targetId === home.id),
    ).toBe(true);
    const audit = await prisma.auditLog.findMany({
      where: { targetType: "recipe_application", targetId: applied.id },
    });
    expect(audit.map((row) => [row.action, row.actorId])).toEqual([
      ["recipe.applied", SYSTEM_ACTOR_ID],
    ]);

    // AC8: the rich text went through the entry service's sanitiser.
    const body = String((home.data as Record<string, unknown>).eng_body);
    expect(body).toContain("Hello");
    expect(body).not.toMatch(/<script|javascript:|onclick/i);
    expect(home.status).toBe("PUBLISHED");
    expect(
      await prisma.entryTerm.count({ where: { entryId: home.id, term: { slug: "news" } } }),
    ).toBe(1);

    // AC3: the same recipe and inputs again. Every step exists; not one row moves.
    const before = await fingerprint();
    const again = await applyRecipe(fixture("engine-site"), {
      modules: "all",
      inputs: { siteName: "Acme" },
    });
    expect(again.steps.every((step) => step.outcome === "exists")).toBe(true);
    expect(await fingerprint()).toBe(before);

    const plan = await planRecipe(fixture("engine-site"), {
      modules: "all",
      inputs: { siteName: "Acme" },
    });
    expect(new Set(plan.steps.map((step) => step.outcome))).toEqual(new Set(["exists"]));
    // Other inputs are refused, rather than half-applied over the first ones.
    expect((await planRecipe(fixture("engine-site"), { modules: "all" })).refusals).toEqual([
      "engine-site was applied with other inputs; remove it before applying it with these",
    ]);
  });

  it("removes what is as it left it, keeps what an operator edited, and says why (AC5)", async () => {
    const about = await prisma.entry.findFirstOrThrow({
      where: { slug: "about", contentType: { key: "eng_page" } },
    });
    await updateEntryForAdmin(about.id, { title: "About Acme, rewritten" }, null, access());
    const titleBefore = await prisma.recipeRecord.findFirstOrThrow({
      where: { stepKey: "site-title" },
    });

    const report = await removeRecipe("engine-site");

    expect(report.complete).toBe(false);
    const kept = Object.fromEntries(
      report.kept.map((row) => [`${row.step} ${row.model}`, row.reason]),
    );
    expect(kept["page-about Entry"]).toBe("modified");
    // What the kept page stands on stays, so the page still has its type.
    expect(kept["type-page ContentType"]).toBe("in use: has 1 entries");
    expect(kept["type-page ContentTypeField"]).toBe("in use: its type has 1 entries");
    expect(kept["field-headline ContentFieldDefinition"]).toMatch(/^refused: /);
    // Everything else went.
    expect(report.removed.map((row) => `${row.step} ${row.model}`).sort()).toEqual(
      [
        "menu-header MenuItem",
        "menu-header MenuItem",
        "menu-header MenuItem",
        "menu-header Menu",
        "page-home Entry",
        "term-news Term",
        "taxonomy-topics Taxonomy",
        "reviews-off FeatureFlag",
        "site-logo Setting",
        "site-title Setting",
      ].sort(),
    );
    expect(await prisma.menu.count({ where: { slug: "eng-header" } })).toBe(0);
    expect(
      await prisma.entry.count({ where: { slug: "home", contentType: { key: "eng_page" } } }),
    ).toBe(0);
    expect(await prisma.taxonomy.count({ where: { key: "eng_topics" } })).toBe(0);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: about.id } })).title).toBe(
      "About Acme, rewritten",
    );
    // The settings hold what they held before the recipe.
    expect(
      (await prisma.setting.findUniqueOrThrow({ where: { key: "site_title" } })).value,
    ).toEqual(titleBefore.previous);
    // The edited page is the operator's now: it has left the ledger.
    expect(await prisma.recipeRecord.count({ where: { recordId: about.id } })).toBe(0);

    // Once the operator removes their page, removing again finishes the job.
    await deleteEntryForAdmin(about.id, access());
    await purgeDeletedEntry(about.id, access());
    const second = await removeRecipe("engine-site");
    expect(second.kept).toEqual([]);
    expect(second.complete).toBe(true);
    expect(await prisma.contentType.count({ where: { key: "eng_page" } })).toBe(0);
    expect(
      await prisma.contentFieldDefinition.count({ where: { key: { startsWith: "eng_" } } }),
    ).toBe(0);
    expect(await application("engine-site")).toMatchObject({ status: "REMOVED", appliedSteps: [] });
    expect(
      (
        await prisma.auditLog.findMany({
          where: { targetId: second.applicationId, action: "recipe.removed" },
        })
      ).length,
    ).toBe(2);
  });

  it("plans every step blocked when a module it requires is disabled, and refuses to write (AC6)", async () => {
    const before = await fingerprint();
    const plan = await planRecipe(fixture("engine-shop"), { modules: ["content", "engagement"] });
    expect(new Set(plan.steps.map((step) => step.outcome))).toEqual(new Set(["blocked"]));
    expect(plan.steps[0]!.reason).toBe("the recipe requires commerce, which is disabled");

    await refusal(applyRecipe(fixture("engine-shop"), { modules: ["content", "engagement"] }));
    expect(await fingerprint()).toBe(before);
  });

  it("skips an optional step whose module is disabled, and blocks one that is not", async () => {
    const recipe: Recipe = {
      schemaVersion: 1,
      id: "engine-optional",
      version: "1.0.0",
      title: "An optional form field",
      steps: [
        {
          key: "form-topic",
          kind: "formField",
          optional: true,
          data: { key: "eng_topic", label: "Topic", type: "TEXT" },
        },
        {
          key: "content-topic",
          kind: "fieldDefinition",
          data: { pool: "content", key: "eng_topic", label: "Topic", type: "TEXT" },
        },
      ],
    };
    const plan = await planRecipe(recipe, { modules: ["content"] });
    expect(plan.steps.map((step) => [step.key, step.module, step.outcome])).toEqual([
      ["form-topic", "engagement", "skipped"],
      ["content-topic", "content", "create"],
    ]);
    expect(plan.refusals).toEqual([]);
    const strict = await planRecipe(
      { ...recipe, steps: recipe.steps.map((step) => ({ ...step, optional: false })) },
      { modules: ["content"] },
    );
    expect(strict.refusals).toEqual([
      "engine-optional#form-topic: the engagement module is disabled",
    ]);
  });

  it("applies a shop through the commerce services, and takes it back", async () => {
    const report = await applyRecipe(fixture("engine-shop"), {
      modules: "all",
      inputs: { vatRate: 19 },
    });
    expect(report.steps.map((step) => step.outcome)).toEqual([
      "created",
      "created",
      "created",
      "created",
    ]);
    const mug = await prisma.entry.findFirstOrThrow({ where: { slug: "eng-mug" } });
    expect(await prisma.entryPrice.count({ where: { entryId: mug.id, currencyCode: "EUR" } })).toBe(
      1,
    );
    const zone = await prisma.taxZone.findUniqueOrThrow({
      where: { key: "eng_home" },
      include: { rates: true },
    });
    expect(zone.rates.map((rate) => [rate.name, rate.components])).toEqual([
      ["VAT 19%", [{ key: "tax", label: "VAT 19%", percent: 19 }]],
    ]);
    expect(await prisma.shippingRate.count({ where: { method: { key: "eng_courier" } } })).toBe(1);

    const removed = await removeRecipe("engine-shop");
    expect(removed.kept).toEqual([]);
    expect(await prisma.entry.count({ where: { slug: "eng-mug" } })).toBe(0);
    expect(await prisma.taxZone.count({ where: { key: "eng_home" } })).toBe(0);
    expect(await prisma.shippingMethod.count({ where: { key: "eng_courier" } })).toBe(0);
    expect(await prisma.shippingZone.count({ where: { name: "Engine home" } })).toBe(0);
  });

  it("🔒 refuses a demo recipe in production, and with allowDemo makes reserved accounts with passwords returned once (AC7)", async () => {
    const before = await fingerprint();
    const error = await applyRecipe(fixture("engine-demo"), { nodeEnv: "production" }).then(
      () => null,
      (thrown: unknown) => thrown as Error,
    );
    expect(error?.message).toMatch(/Refusing to apply "engine-demo" in production/);
    expect(await fingerprint()).toBe(before);

    const report = await applyRecipe(fixture("engine-demo"), {
      nodeEnv: "production",
      allowDemo: true,
    });

    const users = await prisma.user.findMany({
      where: { email: { endsWith: "@engine.example.test" } },
      include: { roleAssignments: { include: { role: true } } },
      orderBy: { email: "asc" },
    });
    expect(users.map((user) => [user.email, user.role])).toEqual([
      ["customer@engine.example.test", "CUSTOMER"],
      ["editor@engine.example.test", "ADMIN"],
    ]);
    const editor = users[1]!;
    expect(editor.roleAssignments.map((grant) => [grant.role.key, grant.expiresAt])).toEqual([
      ["editor", null],
    ]);
    expect(editor.emailVerifiedAt).not.toBeNull();
    // Only staff sign in with a password; it is generated, and handed back once.
    expect(report.credentials.map((credential) => credential.email)).toEqual([
      "editor@engine.example.test",
    ]);
    expect(await verifyPassword(editor.passwordHash!, report.credentials[0]!.password)).toBe(true);
    expect(users[0]!.passwordHash).toBeNull();
    const ledger = JSON.stringify(await prisma.recipeRecord.findMany());
    expect(ledger).not.toContain(report.credentials[0]!.password);

    const removed = await removeRecipe("engine-demo");
    expect(removed.kept).toEqual([]);
    expect(
      await prisma.user.count({
        where: { email: { endsWith: "@engine.example.test" }, deletedAt: null },
      }),
    ).toBe(0);
  });

  it("🔒 refuses an account a recipe must not make: a deliverable address, or one that can grant roles (AC7)", async () => {
    const demo = fixture("engine-demo");
    const withUser = (data: Record<string, unknown>): Recipe => ({
      ...demo,
      id: "engine-demo-bad",
      steps: [{ key: "account", kind: "user", data: data as never }],
    });
    const deliverable = await planRecipe(withUser({ email: "someone@gmail.com" }));
    expect(deliverable.refusals).toEqual([
      'engine-demo-bad#account: "someone@gmail.com" can receive mail; a recipe\'s account uses a reserved domain such as example.test',
    ]);
    const powerful = await planRecipe(
      withUser({ email: "boss@example.test", roles: ["super_admin"] }),
    );
    expect(powerful.refusals).toEqual([
      'engine-demo-bad#account: "super_admin" can grant roles, which a recipe\'s account may not',
    ]);
    const before = await fingerprint();
    await refusal(applyRecipe(withUser({ email: "someone@gmail.com" })));
    expect(await fingerprint()).toBe(before);
  });

  it("marks the application failed at the step a service refuses, exits non-zero, and resumes there (AC4)", async () => {
    // The operator's type, whose title field allows ten characters.
    const field = await createContentFieldDef(
      {
        key: "eng_operator_title",
        label: "Title",
        type: "TEXT",
        maxLength: 10,
      },
      access(),
    );
    const type = await createContentTypeDef(
      {
        key: "eng_operator_page",
        name: "Operator page",
        kind: "COLLECTION",
      },
      access(),
    );
    await attachFieldToType(type.id, { fieldId: field.id }, access());
    const out = await cli(["recipe", "apply", fixturePath("engine-fail")]);
    expect(out.code).toBe(1);

    const failed = await application("engine-fail");
    expect(failed).toMatchObject({
      status: "FAILED",
      failedStep: "page-long",
      appliedSteps: ["site-title"],
    });
    expect(failed.error).toMatch(/eng_operator_title/);
    expect(out.lines.join("\n")).toContain("✖ engine-fail#page-long:");
    expect(await prisma.recipeRecord.count({ where: { applicationId: failed.id } })).toBe(1);
    expect(await prisma.taxonomy.count({ where: { key: "eng_after" } })).toBe(0);
    expect(
      await prisma.auditLog.count({ where: { targetId: failed.id, action: "recipe.failed" } }),
    ).toBe(1);

    // The operator widens the field; the same command continues from the failed step.
    await editContentFieldDef(field.id, { maxLength: 100 }, access());
    const report = await applyRecipe(fixture("engine-fail"));
    expect(report.steps.map((step) => [step.key, step.outcome])).toEqual([
      ["site-title", "exists"],
      ["page-long", "created"],
      ["taxonomy-after", "created"],
    ]);
    expect(await application("engine-fail")).toMatchObject({
      status: "APPLIED",
      failedStep: null,
      error: null,
    });

    const removed = await removeRecipe("engine-fail");
    expect(removed.complete).toBe(true);
    expect(await prisma.entry.count({ where: { contentTypeId: type.id } })).toBe(0);
  });

  it("takes back what a refused step made before the refusal", async () => {
    const error = await applyRecipe(fixture("engine-partial")).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(RecipeFailedError);
    expect((error as RecipeFailedError).step).toBe("menu-bad");
    // The menu and its first item were made, and taken back with the step.
    expect(await prisma.menu.count({ where: { slug: "eng-partial" } })).toBe(0);
    const failed = await application("engine-partial");
    expect(failed.status).toBe("FAILED");
    expect(await prisma.recipeRecord.count({ where: { applicationId: failed.id } })).toBe(0);

    expect((await removeRecipe("engine-partial")).complete).toBe(true);
  });

  it("stops at a conflict it did not make, unless the step says to skip (AC9)", async () => {
    const theirs = await createMenuForAdmin({ slug: "eng-header", name: "Hand-made" });
    const plan = await planRecipe(fixture("engine-site"), { modules: "all" });
    expect(plan.steps.find((step) => step.key === "menu-header")).toMatchObject({
      outcome: "conflict",
      reason: "a Menu with this step's key exists, and this recipe did not create it",
    });
    const before = await fingerprint();
    await refusal(applyRecipe(fixture("engine-site"), { modules: "all" }));
    expect(await fingerprint()).toBe(before);

    const skipping = fixture("engine-site");
    skipping.steps = skipping.steps.map((step) =>
      step.key === "menu-header" ? { ...step, onConflict: "skip" as const } : step,
    );
    const report = await applyRecipe(skipping, { modules: "all" });
    expect(report.steps.find((step) => step.key === "menu-header")?.outcome).toBe("skipped");
    const menu = await prisma.menu.findUniqueOrThrow({ where: { slug: "eng-header" } });
    expect([menu.id, menu.name]).toEqual([theirs.id, "Hand-made"]);

    expect((await removeRecipe("engine-site")).complete).toBe(true);
    // Theirs is still theirs.
    expect(await prisma.menu.count({ where: { id: theirs.id } })).toBe(1);
    await deleteMenuForAdmin(theirs.id);
  });

  it("applies what a recipe requires first, with its overrides, and will not remove it from under a dependant (AC10)", async () => {
    const report = await applyRecipe(fixture("engine-child"), {
      load,
      inputs: { siteName: "Acme" },
    });

    expect(report.requires.map((required) => required.recipeId)).toEqual(["engine-base"]);
    // The child's step replaced the base's, in the base's application.
    const footer = await prisma.menu.findUniqueOrThrow({ where: { slug: "eng-footer" } });
    expect(footer.name).toBe("Acme footer");
    const base = await application("engine-base");
    expect(base.appliedSteps).toEqual(["menu-footer", "taxonomy-tags"]);
    expect(
      await prisma.recipeRecord.count({ where: { applicationId: base.id, recordId: footer.id } }),
    ).toBe(1);
    expect((await application("engine-child")).requires).toEqual(["engine-base"]);

    const error = await refusal(removeRecipe("engine-base"));
    expect(error.reasons).toEqual(["engine-base is required by engine-child; remove that first"]);
    expect(await prisma.menu.count({ where: { slug: "eng-footer" } })).toBe(1);

    // Applied before the child asks: the override is too late, and says so.
    const plan = await planRecipe(fixture("engine-child"), { load, inputs: { siteName: "Acme" } });
    expect(plan.requires).toEqual([]);
    expect(plan.steps.find((step) => step.key === "footer")).toMatchObject({
      outcome: "skipped",
      reason: "engine-base was applied before this recipe, so its step stands",
    });

    expect((await removeRecipe("engine-child")).complete).toBe(true);
    expect((await removeRecipe("engine-base")).complete).toBe(true);
    expect(await prisma.menu.count({ where: { slug: "eng-footer" } })).toBe(0);
  });

  it("refuses to run while another run holds the instance's recipe lock", async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => (locked = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${RECIPE_LOCK}))`;
        locked();
        await released;
      },
      { timeout: 30_000 },
    );
    await acquired;
    const before = await fingerprint();
    try {
      const busy = [
        "another recipe is being applied or removed on this instance; run this again when it finishes",
      ];
      expect((await refusal(applyRecipe(fixture("engine-base")))).reasons).toEqual(busy);
      expect((await refusal(removeRecipe("engine-base"))).reasons).toEqual(busy);
    } finally {
      release();
      await holder;
    }
    expect(await fingerprint()).toBe(before);
    // And once it is free, the same call runs.
    expect((await applyRecipe(fixture("engine-base"))).steps).toHaveLength(2);
    expect((await removeRecipe("engine-base")).complete).toBe(true);
  });

  it("refuses a required recipe it cannot find, and one that requires it back", async () => {
    expect((await planRecipe(fixture("engine-child"))).refusals).toEqual([
      "engine-child requires engine-base, which is neither applied nor available",
    ]);
    const loop: Recipe = { ...fixture("engine-base"), requires: { recipes: ["engine-child"] } };
    const plan = await planRecipe(fixture("engine-child"), {
      load: (id) => (id === "engine-base" ? loop : fixture(id)),
    });
    expect(plan.refusals).toContain(
      "engine-base requires engine-child, which requires it: engine-child → engine-base → engine-child",
    );
  });
});
