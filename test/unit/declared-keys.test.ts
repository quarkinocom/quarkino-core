import { describe, expect, it } from "vitest";
import {
  checkDeclaredKeys,
  constraintName,
  isDeclaredKeyDrop,
  type DeclaredKeysInput,
  type HeldKey,
} from "../../scripts/db-check/declared-keys.js";
import type { ProjectForeignKey } from "../../scripts/project/project-file.js";

/**
 * Invariant 10 (#1455): a project's declared foreign keys, decided over plain
 * data. The database-reading half is a query the integration run uses; what
 * this holds is every refusal and the accepted case.
 */

const KEY: ProjectForeignKey = { from: "trial_notes.user_id", to: "users.id", onDelete: "CASCADE" };
const HELD: HeldKey = {
  constraint: "trial_notes_user_id_fkey",
  table: "trial_notes",
  columns: ["user_id"],
  target: "users",
  targetColumns: ["id"],
  onDelete: "CASCADE",
};
const input = (over: Partial<DeclaredKeysInput> = {}): DeclaredKeysInput => ({
  declared: [KEY],
  contract: new Map([["users", new Set(["id"])]]),
  ownerOfTable: new Map<string, string | undefined>([
    ["trial_notes", "trial_note"],
    ["users", "kernel"],
    ["wallet_accounts", "wallet"],
    ["orphans", undefined],
  ]),
  projectOwners: new Set(["trial_note"]),
  held: [HELD],
  ...over,
});
const messages = (over?: Partial<DeclaredKeysInput>) =>
  checkDeclaredKeys(input(over)).map((f) => f.message);

describe("the constraint a declaration names", () => {
  it("is Prisma's: <table>_<column>_fkey", () => {
    expect(constraintName(KEY)).toBe("trial_notes_user_id_fkey");
  });

  it("recognises the drop of exactly that constraint", () => {
    const drop = 'ALTER TABLE "trial_notes" DROP CONSTRAINT "trial_notes_user_id_fkey"';
    expect(isDeclaredKeyDrop(drop, [KEY])).toBe(true);
    expect(isDeclaredKeyDrop(`-- DropForeignKey\n${drop}`, [KEY])).toBe(true);
    expect(isDeclaredKeyDrop(drop, [])).toBe(false);
    expect(isDeclaredKeyDrop(`-- DropIndex\n${drop}`, [KEY])).toBe(false);
    expect(isDeclaredKeyDrop(drop.replace("trial_notes_user", "trial_notes_x"), [KEY])).toBe(false);
  });
});

describe("invariant 10: a declared key", () => {
  it("is accepted when the database holds it as declared, and no declaration is accepted", () => {
    expect(checkDeclaredKeys(input())).toEqual([]);
    expect(checkDeclaredKeys(input({ declared: [], held: [] }))).toEqual([]);
  });

  it("is refused when it points at a column the contract does not publish", () => {
    expect(messages({ declared: [{ ...KEY, to: "users.email" }] })).toEqual([
      expect.stringContaining("users.email is not a column docs/data-contract.md publishes"),
    ]);
    expect(messages({ declared: [{ ...KEY, to: "wallet_accounts.id" }] })[0]).toContain(
      "is not a column docs/data-contract.md publishes",
    );
  });

  it("is refused from a kernel table or a first-party module's: never a key into a project's from the kernel", () => {
    const from = (table: string, column = "user_id") => ({ ...KEY, from: `${table}.${column}` });
    expect(messages({ declared: [from("users", "id")], held: [] })[0]).toContain(
      "users is the kernel's",
    );
    expect(messages({ declared: [from("wallet_accounts")], held: [] })[0]).toContain(
      "first-party module wallet's",
    );
    expect(messages({ declared: [from("orphans")], held: [] })[0]).toContain(
      "the table of no module this build registers",
    );
    // The kernel's table pointing at a project's table is the same rule, from the kernel's side.
    expect(
      messages({
        declared: [{ from: "users.id", to: "trial_notes.id", onDelete: "CASCADE" }],
        held: [],
        contract: new Map([["trial_notes", new Set(["id"])]]),
      }).join("\n"),
    ).toContain("users is the kernel's");
  });

  it("is refused when the database has no such constraint, saying what to write", () => {
    const [message] = messages({ held: [] });
    expect(message).toContain('the database has no constraint "trial_notes_user_id_fkey"');
    expect(message).toContain(
      'ADD CONSTRAINT "trial_notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;',
    );
    // A constraint of another name on the column is not the declared one.
    expect(messages({ held: [{ ...HELD, constraint: "trial_notes_user_fkey" }] })[0]).toContain(
      "has no constraint",
    );
  });

  it("is refused when its target or its ON DELETE differs", () => {
    expect(messages({ held: [{ ...HELD, onDelete: "SET NULL" }] })).toEqual([
      'trial_notes.user_id → users.id: "trial_notes_user_id_fkey" is ON DELETE SET NULL in the database, not CASCADE',
    ]);
    expect(messages({ held: [{ ...HELD, target: "organizations" }] })[0]).toContain(
      "→ organizations(id) in the database",
    );
    expect(messages({ held: [{ ...HELD, targetColumns: ["email"] }] })[0]).toContain(
      "users(email) in the database",
    );
    expect(messages({ held: [{ ...HELD, columns: ["owner_id"] }] })[0]).toContain(
      "trial_notes(owner_id)",
    );
  });

  it("reports every declaration that fails, each as a failure of invariant 10", () => {
    const findings = checkDeclaredKeys(
      input({
        declared: [KEY, { from: "trial_notes.editor_id", to: "users.id", onDelete: "SET NULL" }],
        held: [],
      }),
    );
    expect(findings).toHaveLength(2);
    expect(findings.every((f) => f.invariant === 10 && f.severity === "fail")).toBe(true);
  });
});
