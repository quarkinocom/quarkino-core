import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEPENDS_ON,
  checkCatalogueKeys,
  fileFindings,
  unexplained,
} from "../../scripts/db-check/check.js";
import {
  DISPOSABLE,
  assertDisposable,
  checkDatabaseUrl,
  recreate,
} from "../../scripts/db-check/database.js";
import { CANNOT_EXPRESS } from "../../scripts/db-check/lists.js";
import { planLock } from "../../scripts/db-check/lock.js";
import {
  BASELINE,
  LOCK_FILE,
  parseLock,
  renderLock,
  checkAnalyze,
  checkContractOf,
  checkOnline,
  checkLock,
  checkModuleMigrations,
  checkNaming,
  parseName,
  readMigrations,
  sha256,
  type Migration,
} from "../../scripts/db-check/migrations.js";
import { REFERENCE_EXCEPTIONS } from "../../src/data/models/references.js";
import { MIGRATIONS_DIR } from "../../src/data/schema-state.js";
import { REGISTERED_UNITS } from "../../src/modules/first-party-units.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * `db:check`'s file invariants and its guard (M73 T73.3), over fixture
 * migrations. Invariants 1–3 need a database and are
 * `test/integration/db-check.test.ts`'s; the real folder is the gate's.
 */

const GRAPH = new Map<string, readonly string[]>([
  ["content", []],
  ["commerce", ["content"]],
  ["engagement", ["content"]],
]);

const m = (name: string, sql = "SELECT 1;\n"): Migration => ({ name, sql });
const messages = (findings: { migration?: string; message: string }[]) =>
  findings.map((f) => `${f.migration ?? ""} ${f.message}`.trim());

describe("invariant 4: names, order and the depends-on header", () => {
  it("accepts the kernel's and a module's well-formed names", () => {
    expect(
      checkNaming(
        [
          m("20261001000000_add_thing"),
          m("20261001000100_commerce__add_ledger", "-- depends-on: 20261001000000_add_thing\n"),
        ],
        GRAPH,
      ),
    ).toEqual([]);
  });

  it("refuses case and an unknown module (AC4)", () => {
    expect(messages(checkNaming([m("20261001000000_Commerce__Add")], GRAPH))).toEqual([
      "20261001000000_Commerce__Add is not `YYYYMMDDHHMMSS_<name>` or `YYYYMMDDHHMMSS_<module>__<name>`, lower case",
    ]);
    expect(messages(checkNaming([m("20261001000000_loyalty__add")], GRAPH))).toEqual([
      '20261001000000_loyalty__add names the module "loyalty", which does not exist',
    ]);
  });

  it("refuses a time that is not one, and two migrations sharing a timestamp", () => {
    expect(
      messages(
        checkNaming(
          [m("20260831016000_order_desk_locks"), m("20261001000000_a"), m("20261001000000_b")],
          GRAPH,
        ),
      ),
    ).toEqual([
      "20260831016000_order_desk_locks 20260831016000 is not a real time",
      "20261001000000_b shares its timestamp with 20261001000000_a",
    ]);
  });

  it("requires a module migration's header, naming an earlier one it may depend on (AC13)", () => {
    const base = m("20261001000000_add_thing");
    const engagement = m(
      "20261001000100_engagement__add",
      "-- depends-on: 20261001000000_add_thing\n",
    );
    expect(
      messages(
        checkNaming(
          [
            base,
            engagement,
            m("20261001000200_commerce__no_header"),
            m("20261001000300_commerce__absent", "-- depends-on: 20261001000000_gone\n"),
            m("20261001000400_commerce__later", "-- depends-on: 20261001000500_add_later\n"),
            m("20261001000500_add_later"),
            m(
              "20261001000600_commerce__sideways",
              "-- depends-on: 20261001000100_engagement__add\n",
            ),
          ],
          GRAPH,
        ),
      ),
    ).toEqual([
      "20261001000200_commerce__no_header has no `-- depends-on: <migration>` first line",
      "20261001000300_commerce__absent depends on 20261001000000_gone, which is not in the folder",
      "20261001000400_commerce__later depends on 20261001000500_add_later, which does not sort before it",
      '20261001000600_commerce__sideways depends on 20261001000100_engagement__add, of "engagement", which "commerce" does not depend on',
    ]);
  });

  it("accepts the baseline's name, and only the baseline's (AC15)", () => {
    expect(checkNaming([m(BASELINE)], GRAPH)).toEqual([]);
    expect(checkNaming([m("00000000000000_baseline_two")], GRAPH)).toHaveLength(1);
  });
});

describe("invariant 5: the released lock", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const folder = (lock?: string) => {
    const tmp = join(MIGRATIONS_DIR, "../../test/tmp");
    mkdirSync(tmp, { recursive: true });
    dir = mkdtempSync(join(tmp, "db-check-"));
    for (const name of ["20261001000000_one", "20261001000100_two"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "migration.sql"), `-- ${name}\nSELECT 1;\n`);
    }
    writeFileSync(join(dir, "migration_lock.toml"), 'provider = "postgresql"\n');
    if (lock !== undefined) writeFileSync(join(dir, LOCK_FILE), lock);
    return readMigrations(dir);
  };

  const ONE = "20261001000000_one";
  const TWO = "20261001000100_two";
  const sqlOf = (name: string) => `-- ${name}\nSELECT 1;\n`;
  const line = (name: string, sql = sqlOf(name)) => `${name} ${sha256(sql)}\n`;

  it("is inactive with no lock file, and the lock file is not taken for a migration (AC9)", () => {
    const migrations = folder();
    expect(checkLock(dir, migrations)).toEqual({ active: false, findings: [] });
    writeFileSync(join(dir, LOCK_FILE), "");
    expect(readMigrations(dir).map((x) => x.name)).toEqual([ONE, TWO]);
  });

  it("passes a folder whose every migration has its line, and renders that file", () => {
    const migrations = folder(line(ONE) + line(TWO));
    expect(checkLock(dir, migrations)).toEqual({ active: true, findings: [] });
    expect(renderLock(migrations)).toBe(line(ONE) + line(TWO));
    expect(parseLock(`${line(ONE)}\nnot a line\n`)).toEqual(new Map([[ONE, sha256(sqlOf(ONE))]]));
  });

  it("names a migration with no line, a line with no folder, and a file changed since it was locked (#1355)", () => {
    const migrations = folder(line(ONE, "something else") + line("20261001000200_three"));
    expect(messages(checkLock(dir, migrations).findings)).toEqual([
      `${ONE} changed since it was locked: run \`npm run db:lock\` once its SQL is final`,
      "20261001000200_three is locked and its folder is gone",
      `${TWO} has no line in RELEASED.lock: run \`npm run db:lock\``,
    ]);
  });

  describe("a migration that has reached main (#1355)", () => {
    const base = new Map([[ONE, sha256(sqlOf(ONE))]]);

    it("passes while it and its line are as the merge base has them, whatever the branch adds", () => {
      const migrations = folder(line(ONE) + line(TWO));
      expect(checkLock(dir, migrations, base).findings).toEqual([]);
    });

    it("fails an edit, and says a new migration is the way", () => {
      const migrations = folder(line(ONE) + line(TWO));
      writeFileSync(join(dir, ONE, "migration.sql"), "-- edited\nSELECT 2;\n");
      expect(messages(checkLock(dir, readMigrations(dir), base).findings)).toEqual([
        `${ONE} is on main and its migration.sql changed: write a new migration instead`,
      ]);
      expect(migrations).toHaveLength(2);
    });

    it("🔒 fails an edit that was re-locked: the first two rules pass it, the base's line does not", () => {
      folder();
      writeFileSync(join(dir, ONE, "migration.sql"), "-- edited\nSELECT 2;\n");
      const edited = readMigrations(dir);
      writeFileSync(join(dir, LOCK_FILE), renderLock(edited));
      expect(checkLock(dir, edited).findings).toEqual([]);
      expect(messages(checkLock(dir, edited, base).findings)).toEqual([
        `${ONE} is on main and its lock line changed: a merged migration is never re-locked`,
      ]);
    });

    it("fails a line taken out, with or without its folder", () => {
      const migrations = folder(line(TWO));
      expect(messages(checkLock(dir, migrations, base).findings)).toEqual([
        `${ONE} has no line in RELEASED.lock: run \`npm run db:lock\``,
        `${ONE} is on main and its lock line is gone`,
      ]);
    });
  });

  describe("npm run db:lock", () => {
    const base = new Map([[ONE, sha256(sqlOf(ONE))]]);
    const m2 = (name: string, sql = sqlOf(name)): Migration => ({ name, sql });

    it("locks what the branch added or changed, and leaves main's lines as they are", () => {
      const plan = planLock([m2(ONE), m2(TWO)], base, base);
      expect(plan).toEqual({
        refused: [],
        next: line(ONE) + line(TWO),
        changed: [TWO],
        dropped: [],
      });
      const again = planLock([m2(ONE), m2(TWO, "final\n")], parseLock(plan.next), base);
      expect(again.changed).toEqual([TWO]);
      expect(planLock([m2(ONE)], parseLock(plan.next), base).dropped).toEqual([TWO]);
    });

    it("refuses to re-lock a migration main already holds, edited or removed", () => {
      expect(planLock([m2(ONE, "edited\n"), m2(TWO)], base, base).refused).toEqual([
        `${ONE} is on main and its migration.sql changed`,
      ]);
      expect(planLock([m2(TWO)], base, base).refused).toEqual([
        `${ONE} is on main and its folder is gone`,
      ]);
    });
  });
});

describe("invariant 6: the contract header", () => {
  const drop = m("20261001000000_drop_old", 'ALTER TABLE "x" DROP COLUMN "y";\n');

  it("warns before 1.0 and fails after it (AC6)", () => {
    expect(checkContractOf([drop], false).map((f) => f.severity)).toEqual(["warn"]);
    expect(checkContractOf([drop], true).map((f) => f.severity)).toEqual(["fail"]);
  });

  it("is satisfied by the header, and not fooled by a comment", () => {
    expect(
      checkContractOf([m("20261001000000_drop_old", `-- contract-of: 1.2.0\n${drop.sql}`)], true),
    ).toEqual([]);
    expect(
      checkContractOf(
        [m("20261001000000_note", "-- we will DROP COLUMN later\nSELECT 1;\n")],
        true,
      ),
    ).toEqual([]);
  });

  it("skips the baseline's raw section (AC15)", () => {
    expect(checkContractOf([{ ...drop, name: BASELINE }], true)).toEqual([]);
  });
});

describe("invariant 7: ANALYZE after a rewrite", () => {
  it("names the table a type change rewrites without ANALYZE (AC5)", () => {
    const sql = 'ALTER TABLE "orders" ALTER COLUMN "total" TYPE BIGINT;\n';
    expect(messages(checkAnalyze([m("20261001000000_widen", sql)]))).toEqual([
      '20261001000000_widen rewrites "orders" and does not end with `ANALYZE "orders"`',
    ]);
    expect(checkAnalyze([m("20261001000000_widen", `${sql}ANALYZE "orders";\n`)])).toEqual([]);
  });

  it("counts a stored generated column and a volatile default as rewrites", () => {
    const stored =
      'ALTER TABLE "entries" ADD COLUMN "k" TEXT GENERATED ALWAYS AS (data ->> \'k\') STORED;\n';
    const volatile =
      'ALTER TABLE "carts" ADD COLUMN "token" UUID NOT NULL DEFAULT gen_random_uuid();\n';
    expect(
      checkAnalyze([m("20261001000000_a", stored), m("20261001000100_b", volatile)]),
    ).toHaveLength(2);
    expect(
      checkAnalyze([
        m("20261001000000_c", 'ALTER TABLE "carts" ADD COLUMN "n" INTEGER DEFAULT 0;\n'),
      ]),
    ).toEqual([]);
  });

  it("skips the baseline's raw section (AC15)", () => {
    expect(
      checkAnalyze([m(BASELINE, 'ALTER TABLE "entries" ALTER COLUMN "x" TYPE TEXT;\n')]),
    ).toEqual([]);
  });
});

describe("invariant 9: a statement that blocks writes (#1211)", () => {
  const index = m(
    "20261001000000_index",
    'CREATE INDEX "orders_status_idx" ON "orders"("status");\n',
  );

  it("warns before 1.0 and fails after it, naming the table and the online form", () => {
    expect(checkOnline([index], false).map((f) => f.severity)).toEqual(["warn"]);
    expect(checkOnline([index], true)).toEqual([
      {
        invariant: 9,
        migration: index.name,
        message:
          'builds an index on "orders" under a lock that blocks writes (CREATE INDEX CONCURRENTLY, alone in its migration), and has no `-- lock-ok: <reason>`',
        severity: "fail",
      },
    ]);
  });

  it("names each blocking statement, and none of the online forms", () => {
    const blocking = [
      'CREATE UNIQUE INDEX "a_key" ON "orders"("a");',
      'ALTER TABLE "orders" ADD CONSTRAINT "orders_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id");',
      'ALTER TABLE "orders" ADD CONSTRAINT "orders_total_check" CHECK ("total" >= 0);',
      'ALTER TABLE "orders" ADD CONSTRAINT "orders_code_key" UNIQUE ("code");',
      'ALTER TABLE "orders" ALTER COLUMN "code" SET NOT NULL;',
      'ALTER TABLE "orders" ALTER COLUMN "code" SET DATA TYPE VARCHAR(64);',
    ];
    expect(
      blocking.map(
        (sql, i) => messages(checkOnline([m(`2026100100000${i}_x`, `${sql}\n`)], true)).length,
      ),
    ).toEqual(blocking.map(() => 1));
    const online = [
      'CREATE INDEX CONCURRENTLY "orders_status_idx" ON "orders"("status");',
      'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "a_key" ON "orders"("a");',
      'ALTER TABLE "orders" ADD CONSTRAINT "orders_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") NOT VALID;',
      'ALTER TABLE "orders" ADD CONSTRAINT "orders_total_check" CHECK ("total" >= 0) NOT VALID;',
      'ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_total_check";',
      'ALTER TABLE "orders" ADD CONSTRAINT "orders_code_key" UNIQUE USING INDEX "orders_code_key";',
      'ALTER TABLE "orders" ADD COLUMN "note" TEXT;',
      'DROP INDEX "orders_status_idx";',
    ];
    expect(checkOnline([m("20261001000000_online", `${online.join("\n")}\n`)], true)).toEqual([]);
  });

  it("leaves a table the migration itself creates, and only that one", () => {
    const sql =
      'CREATE TABLE "widgets" ("id" TEXT NOT NULL, "order_id" TEXT);\n' +
      'CREATE INDEX "widgets_order_id_idx" ON "widgets"("order_id");\n' +
      'ALTER TABLE "widgets" ADD CONSTRAINT "widgets_order_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id");\n';
    expect(checkOnline([m("20261001000000_widgets", sql)], true)).toEqual([]);
    expect(
      messages(
        checkOnline(
          [m("20261001000000_widgets", `${sql}CREATE INDEX "o_idx" ON "orders"("x");\n`)],
          true,
        ),
      ),
    ).toHaveLength(1);
  });

  it("is waived by `-- lock-ok:` above the statement, for that statement alone", () => {
    const waived =
      '-- lock-ok: orders_code_present is validated\nALTER TABLE "orders" ALTER COLUMN "code" SET NOT NULL;\n';
    expect(checkOnline([m("20261001000000_waived", waived)], true)).toEqual([]);
    const second = `${waived}\nCREATE INDEX "orders_code_idx" ON "orders"("code");\n`;
    expect(messages(checkOnline([m("20261001000000_second", second)], true))).toEqual([
      expect.stringContaining("builds an index"),
    ]);
    // A reason is owed, and a sentence about an index is not a statement.
    expect(
      checkOnline(
        [
          m("20261001000000_bare", `-- lock-ok:\n${index.sql}`),
          m("20261001000100_note", '-- we CREATE INDEX "a" ON "b" later\nSELECT 1;\n'),
        ],
        true,
      ).map((f) => f.migration),
    ).toEqual(["20261001000000_bare"]);
  });

  it("skips the baseline's raw section, and no other migration", () => {
    expect(checkOnline([{ ...index, name: BASELINE }], true)).toEqual([]);
    const later = m("20261002000000_later", index.sql);
    expect(checkOnline([index, later], true).map((f) => f.migration)).toEqual([
      index.name,
      later.name,
    ]);
  });
});

describe("invariant 8: what a module's migration may do", () => {
  const owner = (table: string) => ({ assets: "kernel", commerce_ledger: "commerce" })[table];

  it("refuses an ALTER of a kernel table, and an unprefixed table (AC12)", () => {
    const sql = [
      "-- depends-on: 20261001000000_add_thing",
      'ALTER TABLE "assets" ADD COLUMN "commerce_flag" BOOLEAN;',
      'CREATE TABLE "ledger" ("id" TEXT PRIMARY KEY);',
      'CREATE TABLE "commerce_ledger" ("id" TEXT PRIMARY KEY);',
      'ALTER TABLE "commerce_ledger" ADD COLUMN "note" TEXT;',
    ].join("\n");
    expect(
      messages(checkModuleMigrations([m("20261001000100_commerce__ledger", sql)], owner)),
    ).toEqual([
      '20261001000100_commerce__ledger alters the kernel\'s table "assets"; extend it with a table of its own',
      '20261001000100_commerce__ledger creates "ledger", which is not prefixed "commerce_"',
    ]);
  });

  describe("a module references only the data contract (T73.4 AC4)", () => {
    const owners = (table: string) =>
      ({ assets: "kernel", users: "kernel", entries: "content", commerce_ledger: "commerce" })[
        table
      ];
    const contract = new Map([
      ["assets", new Set(["id", "organization_id"])],
      ["users", new Set(["id"])],
    ]);
    const sql = [
      "-- depends-on: 20261001000000_add_thing",
      'CREATE TABLE "commerce_ledger" ("id" TEXT PRIMARY KEY, "organization_id" TEXT NOT NULL,',
      '  "asset_id" TEXT, "entry_id" TEXT, "user_id" TEXT, "user_email" TEXT,',
      '  FOREIGN KEY ("organization_id", "asset_id") REFERENCES "assets" ("organization_id", "id"),',
      '  FOREIGN KEY ("entry_id") REFERENCES "entries" ("id"));',
      'ALTER TABLE "commerce_ledger" ADD CONSTRAINT "commerce_ledger_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id");',
      'ALTER TABLE "commerce_ledger" ADD CONSTRAINT "commerce_ledger_user_email_fkey" FOREIGN KEY ("user_email") REFERENCES "users"("email");',
    ].join("\n");
    const migration = m("20261001000100_commerce__ledger", sql);
    const offence =
      '20261001000100_commerce__ledger references "users"("email"), which is not in the data contract (docs/data-contract.md)';

    it("warns before 1.0, naming the table and column; the contract and a module's table pass", () => {
      const findings = checkModuleMigrations([migration], owners, contract);
      expect(messages(findings)).toEqual([offence]);
      expect(findings.map((finding) => finding.severity)).toEqual(["warn"]);
    });

    it("fails once the release lock exists", () => {
      const findings = checkModuleMigrations([migration], owners, contract, true);
      expect(findings.map((finding) => [finding.severity, finding.message])).toEqual([
        ["fail", offence.replace("20261001000100_commerce__ledger ", "")],
      ]);
    });

    it("leaves a kernel migration's references to the kernel", () => {
      expect(
        checkModuleMigrations([m("20261001000100_add_ledger", sql)], owners, contract, true),
      ).toEqual([]);
    });
  });

  it("leaves the kernel's migrations to the kernel", () => {
    expect(
      checkModuleMigrations(
        [m("20261001000000_add", 'ALTER TABLE "assets" ADD COLUMN "x" TEXT;')],
        owner,
      ),
    ).toEqual([]);
  });

  const key = (table: string, columns: string[], target: string, constraint = `${table}_fkey`) => ({
    constraint,
    table,
    columns,
    target,
    targetColumns: ["id"],
    onDelete: "NO ACTION",
  });
  const excused = [
    key("pending_erasures", ["legal_document_id"], "legal_documents"),
    key("download_grants", ["order_id"], "orders"),
    key("download_grants", ["order_line_id"], "order_lines"),
  ];

  it("passes today's excused keys, and fails a new kernel → module one naming it", () => {
    expect(checkCatalogueKeys(excused)).toEqual([]);
    expect(
      messages(
        checkCatalogueKeys([
          ...excused,
          key("assets", ["entry_id"], "entries", "assets_entry_id_fkey"),
        ]),
      ),
    ).toEqual(["assets_entry_id_fkey on assets(entry_id) → entries is kernel-to-module"]);
  });

  it("fails a module → module key against the graph, and allows one along it", () => {
    expect(
      messages(
        checkCatalogueKeys([
          ...excused,
          key("entries", ["order_id"], "orders", "entries_order_id_fkey"),
        ]),
      ),
    ).toEqual(["entries_order_id_fkey on entries(order_id) → orders is against-dependency"]);
    expect(
      checkCatalogueKeys([...excused, key("cart_lines", ["product_entry_id"], "entries")]),
    ).toEqual([]);
  });

  it("turns a key red when its exception leaves the list, and an exception red when its key goes (AC12)", () => {
    const withoutOne = excused.slice(1);
    expect(messages(checkCatalogueKeys(withoutOne))).toEqual([
      "the exception for PendingErasure.legalDocument → LegalDocument names a key the database no longer has; remove it",
    ]);
    expect(REFERENCE_EXCEPTIONS.map((e) => `${e.model}.${e.field}`)).toContain(
      "PendingErasure.legalDocument",
    );
  });

  it("holds a translation job's key to an entry as content's own, excused by nothing (M76 T76.2)", () => {
    // Kernel → content until machine translation of entries became content's
    // (#1288): the job and the entry now have one owner, so the key needs no
    // exception, and the list no longer carries one.
    const job = key("translation_jobs", ["entry_id"], "entries");
    expect(checkCatalogueKeys([...excused, job])).toEqual([]);
    expect(REFERENCE_EXCEPTIONS.map((e) => `${e.model}.${e.field}`)).not.toContain(
      "TranslationJob.entry",
    );
  });
});

describe("a migration's module is any registered one (#1380)", () => {
  /**
   * `db:migration --module` and the naming rule knew the first-party modules,
   * so a project's module had no name to give its migration. In the core the
   * two lists are the same four, and no assertion on their members can tell
   * them apart: what is held is where the list comes from, by name.
   */
  const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

  it("reads the modules from the registered units, which end with the project's", () => {
    expect([...DEPENDS_ON.keys()]).toEqual(
      REGISTERED_UNITS.filter((unit) => unit.id !== "kernel").map((unit) => unit.id),
    );
    expect(DEPENDS_ON.size).toBeGreaterThanOrEqual(4);
    const check = source("scripts/db-check/check.ts");
    expect(check).not.toContain("FIRST_PARTY_MODULES");
    expect(check).not.toContain("firstPartyComposition");
    expect(check).toContain("installProcessComposition(registeredComposition())");
    expect(source("src/modules/first-party-units.ts")).toMatch(
      /REGISTERED_UNITS[^;]*\.\.\.FIRST_PARTY_UNITS,\s*\.\.\.PROJECT_MODULES,/,
    );
  });

  it("reads a module's id with underscores out of a migration's name", () => {
    // A module's id is snake_case, and a project's is often two words.
    expect(parseName("20270101000000_metered_lookup__requests")).toEqual({
      timestamp: "20270101000000",
      module: "metered_lookup",
    });
    expect(parseName("20270101000000_wallet__ledger_entry_code")?.module).toBe("wallet");
    // One underscore at a time on the kernel's side: no module, as before.
    expect(parseName("20270101000000_users_email_optional")).toEqual({
      timestamp: "20270101000000",
    });
    expect(parseName("20270101000000_a___b")).toBeNull();
    expect(parseName("20270101000000__b")).toBeNull();
  });
});

describe("the lists", () => {
  it("gives every permanent entry a reason", () => {
    expect(CANNOT_EXPRESS.length).toBeGreaterThan(0);
    expect(CANNOT_EXPRESS.filter((e) => e.reason.length < 20)).toEqual([]);
  });

  it("sets aside only the statement a permanent entry describes (invariant 2)", () => {
    const diff = [
      "-- AlterTable",
      'ALTER TABLE "entries" ALTER COLUMN "requires_entitlement" DROP DEFAULT;',
      "-- DropIndex",
      'DROP INDEX "assets_storage_target_idx";',
    ].join("\n");
    expect(unexplained(diff)).toEqual(['-- DropIndex\nDROP INDEX "assets_storage_target_idx"']);
    expect(unexplained("")).toEqual([]);
    // Prisma writes one table's columns as one statement; a third column in it is not excused.
    const both =
      'ALTER TABLE "entries" ALTER COLUMN "requires_entitlement" DROP DEFAULT,\n' +
      'ALTER COLUMN "early_access_until" DROP DEFAULT';
    expect(unexplained(`${both};`)).toEqual([]);
    // The one the schema leaves out is dropped whole, in the same statement (#297).
    expect(unexplained(`${both},\nDROP COLUMN "search_text";`)).toEqual([]);
    const other = `${both},\nDROP COLUMN "search_vector"`;
    expect(unexplained(`${other};`)).toEqual([other]);
    const more = `${both},\nALTER COLUMN "title" DROP DEFAULT`;
    expect(unexplained(`${more};`)).toEqual([more]);
  });

  describe("a project's declared keys (#1455)", () => {
    const declared = [
      { from: "trial_notes.user_id", to: "users.id", onDelete: "CASCADE" },
    ] as const;
    const drop = (table: string, constraint: string) =>
      `ALTER TABLE "${table}" DROP CONSTRAINT "${constraint}"`;
    const diff = (...statements: string[]) => `${statements.join(";\n\n")};\n`;

    it("explains the drop of a declared key, with or without Prisma's comment line", () => {
      const plain = drop("trial_notes", "trial_notes_user_id_fkey");
      expect(unexplained(diff(plain), CANNOT_EXPRESS, declared)).toEqual([]);
      expect(unexplained(diff(`-- DropForeignKey\n${plain}`), CANNOT_EXPRESS, declared)).toEqual(
        [],
      );
      // Without the declaration it is drift, as before.
      expect(unexplained(diff(`-- DropForeignKey\n${plain}`))).toEqual([
        `-- DropForeignKey\n${plain}`,
      ]);
    });

    it("explains nothing else: another name, another table, another statement", () => {
      const other = drop("trial_notes", "trial_notes_user_id_other_fkey");
      const elsewhere = `-- DropForeignKey\n${drop("trial_things", "trial_things_user_id_fkey")}`;
      const undeclared = `-- DropForeignKey\n${drop("trial_notes", "trial_notes_org_id_fkey")}`;
      const dropColumn = 'ALTER TABLE "trial_notes" DROP COLUMN "user_id"';
      const both = `${drop("trial_notes", "trial_notes_user_id_fkey")}, ADD COLUMN "x" TEXT`;
      expect(
        unexplained(diff(other, elsewhere, undeclared, dropColumn, both), CANNOT_EXPRESS, declared),
      ).toEqual([other, elsewhere, undeclared, dropColumn, both]);
    });

    it("still sets the permanent list aside beside it", () => {
      const generated = 'ALTER TABLE "entries" ALTER COLUMN "requires_entitlement" DROP DEFAULT';
      expect(
        unexplained(
          diff(generated, drop("trial_notes", "trial_notes_user_id_fkey")),
          CANNOT_EXPRESS,
          declared,
        ),
      ).toEqual([]);
    });
  });

  it("reads the real folder with no failing file finding, and nothing excused (AC1, T73.6 AC4)", () => {
    const migrations = readMigrations(MIGRATIONS_DIR);
    expect(migrations.length).toBeGreaterThan(0);
    const findings = fileFindings(MIGRATIONS_DIR, migrations).findings;
    expect(findings.filter((f) => f.severity === "fail")).toEqual([]);
  });
});

describe("🔒 the database it will touch (AC10)", () => {
  const url = (name: string) => `postgresql://u:p@127.0.0.1:1/${name}`;

  it("accepts only a `_dbcheck` name that is not DATABASE_URL's", () => {
    expect(() => assertDisposable(url("quarkino_core_test_dbcheck"), {})).not.toThrow();
    expect(() => assertDisposable(url("quarkino_core"), {})).toThrow(/refusing "quarkino_core"/);
    expect(() => assertDisposable(url("quarkino_core_test"), {})).toThrow(/ends in `_dbcheck`/);
    expect(() => assertDisposable(url("x_dbcheck"), { DATABASE_URL: url("x_dbcheck") })).toThrow(
      /DATABASE_URL's database/,
    );
    expect(DISPOSABLE.test("quarkino_core_test_w3_dbcheck")).toBe(true);
  });

  it("refuses before it connects", async () => {
    // Port 1 on loopback: a connection attempt would fail with ECONNREFUSED, not
    // with the refusal, so this passes only if nothing was attempted.
    await expect(recreate(url("quarkino_core"))).rejects.toThrow(/refusing "quarkino_core"/);
  });

  it("derives its own database from the test or the development one", () => {
    expect(checkDatabaseUrl({ TEST_DATABASE_URL: url("quarkino_core_test") })).toBe(
      url("quarkino_core_test_dbcheck"),
    );
    expect(checkDatabaseUrl({ DATABASE_URL: url("qc_wt2") })).toBe(url("qc_wt2_dbcheck"));
    expect(() => checkDatabaseUrl({})).toThrow(/never skips/);
  });
});
