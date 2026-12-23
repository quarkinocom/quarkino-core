import { beforeAll, describe, expect, it, vi } from "vitest";
import { bootstrapInstance } from "../../src/data/bootstrap/bootstrap.js";
import { applyRecipe, planRecipe, removeRecipe } from "../../src/recipes/engine.js";
import { loadFirstPartyRecipe } from "../../src/recipes/first-party.js";
import { verifyPassword } from "../../src/utils/password.js";
import { cli } from "../helpers/cli.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  ERASED_ACCOUNTS,
  expectIdempotent,
  expectRemovedWithoutTrace,
  liveAccounts,
} from "../helpers/recipe-parity.js";
import { fingerprint } from "../helpers/table-fingerprint.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/**
 * The `demo-users` recipe (M71 T71.9): demonstration accounts, which exist
 * for a demo and never in production by accident.
 */

const demoUsers = () => loadFirstPartyRecipe("demo-users")!;
const ACCOUNTS = "@example.test";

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

describe("the demo-users recipe (M71 T71.9)", () => {
  it("🔒 is refused in production unless the operator allows it, and writes nothing (AC7)", async () => {
    const before = await fingerprint(prisma);
    const refused = await applyRecipe(demoUsers(), { nodeEnv: "production" }).then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(refused?.message).toMatch(/Refusing to apply "demo-users" in production/);
    expect(await fingerprint(prisma)).toBe(before);
  });

  it("🔒 makes staff who sign in with a password shown once, and customers with none", async () => {
    const report = await applyRecipe(demoUsers(), { nodeEnv: "production", allowDemo: true });
    try {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: ACCOUNTS }, deletedAt: null },
        include: { roleAssignments: { include: { role: true } } },
        orderBy: { email: "asc" },
      });
      expect(
        users.map((user) => [
          user.email,
          user.role,
          user.roleAssignments.map((grant) => grant.role.key),
          user.emailVerifiedAt !== null,
        ]),
      ).toEqual([
        ["customer.one@example.test", "CUSTOMER", [], true],
        ["customer.two@example.test", "CUSTOMER", [], true],
        ["editor@example.test", "ADMIN", ["editor"], true],
        ["support@example.test", "ADMIN", ["support"], true],
      ]);
      expect(report.credentials.map((credential) => credential.email)).toEqual([
        "editor@example.test",
        "support@example.test",
      ]);
      for (const { email, password } of report.credentials) {
        const user = users.find((candidate) => candidate.email === email)!;
        expect(await verifyPassword(user.passwordHash!, password)).toBe(true);
      }
      expect(
        users.filter((user) => user.role === "CUSTOMER").map((user) => user.passwordHash),
      ).toEqual([null, null]);
      // Handed back once: nowhere in the ledger.
      const ledger = JSON.stringify(await prisma.recipeRecord.findMany());
      for (const { password } of report.credentials) expect(ledger).not.toContain(password);
    } finally {
      expect((await removeRecipe("demo-users")).complete).toBe(true);
    }
  }, 60_000);

  it("needs no module: accounts are the kernel's, so it plans on the smallest composition", async () => {
    const plan = await planRecipe(demoUsers(), { modules: ["content"] });
    expect(plan.refusals).toEqual([]);
    expect(new Set(plan.steps.map((step) => step.outcome))).toEqual(new Set(["create"]));
  });

  it("is named by its id on the command line, and an unknown id lists the ones there are", async () => {
    const planned = await cli(["recipe", "plan", "demo-users"]);
    expect(planned.code).toBe(0);
    // The case before this one applied and removed it, and the plan says so.
    expect(planned.lines).toEqual([
      "demo-users 1.0.0 (removed)",
      "  create   editor",
      "  create   support",
      "  create   customer-one",
      "  create   customer-two",
    ]);

    const misnamed = await cli(["recipe", "plan", "demo-user"]);
    expect(misnamed.code).toBe(1);
    expect(misnamed.lines).toEqual([
      '✖ no recipe "demo-user": name a file, or one of demo-users, divisions-ir, divisions-ir-tehran-neighbourhoods, corporate-site, showcase, shop',
    ]);
  });

  it("changes nothing when applied a second time (AC5)", async () => {
    await expectIdempotent(prisma, demoUsers());
    expect((await removeRecipe("demo-users")).complete).toBe(true);
  }, 60_000);

  it("applied then removed, leaves the rows as it found them, its accounts erased (AC6)", async () => {
    const accounts = await liveAccounts(prisma);
    await expectRemovedWithoutTrace(prisma, demoUsers(), {}, ERASED_ACCOUNTS);
    expect(await liveAccounts(prisma)).toEqual(accounts);
  }, 60_000);
});
