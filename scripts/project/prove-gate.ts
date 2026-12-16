/**
 * The proof that the project gate does what it says, in a fork built for it
 * (#1380).
 *
 *     npm run project:gate:prove            # about half an hour
 *     npm run project:gate:prove -- --keep  # leave the fork in place, and say where
 *
 * `test/unit/project-gate.test.ts` holds the gate's two lists to the core's
 * tree. It cannot hold what the lists are FOR: that a fork with a module runs
 * green, and goes red for the right two reasons. No test in the suite can,
 * because the suite runs in the core, where `src/projects/index.ts` is empty.
 *
 * So this builds the fork, in a git worktree of its own beside the temporary
 * files, from the commit that is checked out (uncommitted work is not in it):
 *
 * 1. The reference module (`test/fixtures/modules/metered-lookup/`) is copied
 *    to `src/projects/trial/lookups/` with its tests, under ids of its own
 *    (`trial_lookup`), registered in `src/projects/index.ts`. Its table goes
 *    where a project's goes, by the guide's step 3: the model in
 *    `prisma/schema/trial_lookup/`, the migration drafted by
 *    `npm run db:migration -- lookups --module trial_lookup`, the lock, the
 *    client, the model declared and the currency check contributed. And
 *    `projects/project.json` (M82 T82.2), naming the commit it was cut from
 *    as its core, so every gate run below reads its base from the file. All
 *    of it committed: a fork one commit old.
 * 2. `npm run project:gate` there must pass, whole.
 * 3. Every test file the gate leaves out (`LEFT_OUT_TESTS`) is run there and
 *    must FAIL. One that passes is an entry that excludes nothing, and a guard
 *    a fork is being denied for no reason. A `team` file is green in a fork
 *    that carries the core team's working files (it reads them), so it is
 *    held to the other half: it is run with them there, and must PASS, then
 *    with `TEAM_PATHS` removed from the fork's tree, and must FAIL (#1460). And the five guards over the data
 *    registries, which the gate runs, pass there and go red when the table is
 *    not declared, or its amount has no currency check: they see the table.
 *    The guards that keep a list of decisions pass with the project's
 *    entries (`test/projects/guard-entries.ts`) and go red without them.
 * 4. The project file names a core outside the branch's history: the gate
 *    must refuse and say to move it. The fork edits a core file:
 *    `project:check` must fail and name it.
 * 5. The project breaks a rule of its own, three times: it imports the
 *    wallet's internals (`deps:check` must fail), it throws a key it has no
 *    message for (`gen:error-keys:check` must fail, and so must
 *    `message-catalog`, which passes with the project's own keys), and its
 *    slot's test stops naming the slot (the suite must fail, in the core's
 *    guard for that).
 * 6. The project's API document (M82 T82.3): `project:openapi:check` fails
 *    when a route is added and the document not regenerated, naming it, and
 *    passes once it is; a branch that removes a response field is refused by
 *    `spec:diff --file docs/projects/openapi.json`, and passes labelled.
 * 7. A project's own npm dependency (M82 T82.5): declared, written by
 *    `project:deps` (lockfile only, since the fork's node_modules is this
 *    checkout's), accepted by `project:check`; then a core release that
 *    adds a dependency of its own, the rebase onto it, and the recipe (take
 *    the core's two files, move `core`, run `project:deps`), after which
 *    `project:check` is green and the lockfile holds both.
 *
 * It uses this checkout's `node_modules`, generated client and databases, so
 * run nothing else on them meanwhile.
 */
import "dotenv/config";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LEFT_OUT_TESTS, TEAM_PATHS } from "./gate.js";
import { PROJECT_DOCUMENT } from "./openapi.js";
import { PROJECT_FILE } from "./project-file.js";

const ROOT = resolve(import.meta.dirname, "../..");
const REFERENCE = "test/fixtures/modules/metered-lookup";
const MODULE = "src/projects/trial/lookups";
const TESTS = "test/projects/trial";
const keep = process.argv.includes("--keep");
// The suite on two databases cloned from the template, as a lane runs it,
// unless the caller chose.
process.env.TEST_WORKERS ??= "2";

interface Ran {
  status: number;
  output: string;
}

function run(cwd: string, command: string, args: readonly string[]): Ran {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    env: process.env,
  });
  return { status: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

function must(cwd: string, command: string, args: readonly string[]): string {
  const ran = run(cwd, command, args);
  if (ran.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed in ${cwd}:\n${ran.output.slice(-4000)}`);
  }
  return ran.output;
}

const failures: string[] = [];
function claim(what: string, holds: boolean, evidence = ""): void {
  console.log(`${holds ? "✓" : "✗"} ${what}`);
  if (!holds) failures.push(`${what}${evidence ? `\n${evidence.slice(-3000)}` : ""}`);
}

/** Every file under `folder`, relative to it. */
function filesUnder(folder: string, prefix = ""): string[] {
  return readdirSync(join(folder, prefix), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(folder, join(prefix, entry.name)) : [join(prefix, entry.name)],
  );
}

/**
 * What makes the copy a module of its own. The fixture stays in the tree, and
 * the core's tests compose it by name: two modules with one id, one route
 * prefix or one capability are refused, which a real project never meets.
 */
const RENAMES: ReadonlyArray<readonly [string, string]> = [
  ["metered_lookup", "trial_lookup"],
  ["metered-lookup", "trial-lookup"],
  ["MeteredLookup", "TrialLookup"],
  ['"/lookups', '"/trial-lookups'],
  ["`/lookups", "`/trial-lookups"],
  ["/me/lookups", "/me/trial-lookups"],
  ["/admin/lookups", "/admin/trial-lookups"],
  ["/people/lookups", "/people/trial-lookups"],
  ['"lookups:manage"', '"trial_lookups:manage"'],
  ["people.lookups", "people.trial_lookups"],
  ['"lookup_fee"', '"trial_lookup_fee"'],
  ['"LOOKUP_FEE"', '"TRIAL_LOOKUP_FEE"'],
  ['"lookup-pricing"', '"trial-lookup-pricing"'],
  ['"purge-old-lookups"', '"purge-old-trial-lookups"'],
];

/**
 * The reference module as a project's: the same files, three folders nearer
 * `src/`, so each import of the core is one `../` shorter than the fixture's.
 */
function writeFork(fork: string, base: string): void {
  for (const file of filesUnder(join(ROOT, REFERENCE))) {
    const isTest = file.endsWith(".test.ts");
    // Each test file keeps a name of its own: two copied to one path left the
    // last one standing (#1452), and the slot's contract test was the one lost.
    const target = isTest
      ? join(fork, TESTS, file === "metered-lookup.test.ts" ? "lookups.test.ts" : file)
      : join(fork, MODULE, file);
    mkdirSync(dirname(target), { recursive: true });
    let text = readFileSync(join(ROOT, REFERENCE, file), "utf8");
    if (isTest) {
      text = text
        .replaceAll("../../../helpers/", "../../helpers/")
        .replaceAll("../../../../src/", "../../../src/")
        .replace(/"\.\/((?:storage\/)?[a-z.-]+\.js)"/g, `"../../../${MODULE}/$1"`);
    } else {
      text = text
        .replaceAll("../../../../../src/", "../../../../")
        .replaceAll("../../../../src/", "../../../")
        .replaceAll(`${REFERENCE}/metered-lookup.test.ts`, `${TESTS}/lookups.test.ts`);
    }
    for (const [from, to] of RENAMES) text = text.replaceAll(from, to);
    writeFileSync(target, text);
  }
  writeFileSync(
    join(fork, "src/projects/index.ts"),
    [
      'import type { ModuleDefinition } from "../modules/types.js";',
      'import { meteredLookupModule } from "./trial/lookups/module.js";',
      "",
      "/** The modules of the trial project the gate's proof builds. */",
      "export const PROJECT_MODULES: readonly ModuleDefinition[] = [meteredLookupModule];",
      "",
    ].join("\n"),
  );
  writeFileSync(join(fork, ENTRIES), GUARD_ENTRIES);
  // What the project is, read by every project command (M82 T82.2): the
  // commit it was cut from stands for the core release, which a commit has
  // not been tagged with.
  mkdirSync(join(fork, "projects"), { recursive: true });
  writeFileSync(
    join(fork, PROJECT_FILE),
    `${JSON.stringify(
      {
        name: "trial",
        core: base,
        modules: ["wallet", "trial_lookup"],
        foreignKeys: [DECLARED_KEY],
      },
      null,
      2,
    )}\n`,
  );
}

/**
 * The key the trial's table holds to a kernel column (#1455): declared in the
 * project file, and written in the table's migration, as the guide's step 3 says.
 */
const DECLARED_KEY = {
  from: "trial_lookup_lookups.user_id",
  to: "users.id",
  onDelete: "CASCADE",
} as const;
const KEY_SQL =
  `\nALTER TABLE "trial_lookup_lookups" ADD CONSTRAINT "trial_lookup_lookups_user_id_fkey"\n` +
  `    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;\n`;

/** The project's own dependency the proof declares (T82.5): small, MIT, nothing of its own. */
const DECLARED = { slugify: "1.6.6" } as const;
/** What the rehearsed core release adds, so that both sides change the dependency files. */
const CORE_ADDS = "camelcase@8.0.0";

/** Where a second route goes in the copy, to make its document stale (T82.3). */
const PUBLIC_ROUTES = "export function lookupPublicRoutes(fastify: FastifyInstance) {\n";
const ANOTHER_ROUTE = `  fastify.get(
    "/price-again",
    {
      schema: {
        tags: ["metered-lookup"],
        summary: "What one lookup costs, asked again",
        operationId: "getTrialLookupPriceAgain",
        response: { 200: priceResponseSchema },
      },
    },
    async () => readLookupPricing(),
  );
`;

interface OpenApiOperation {
  responses: Record<string, { content: Record<string, { schema: unknown }> } | undefined>;
}

/** The project's entries in the core's listing guards, in the file they read (#1380). */
const ENTRIES = "test/projects/guard-entries.ts";
const GUARD_ENTRIES = `import type { ProjectGuardEntries } from "../helpers/project-entries.js";

/** The trial project's decisions in the core's listing guards. */
export default {
  historyCapturing: {
    "${MODULE}/settings.ts":
      "the module's settings as reference data: what the sync corrects is recorded, as the " +
      "core's own settings sync records it.",
  },
  authoredUrls: {
    "TrialLookup.callbackUrl": {
      trust: "not-authored",
      reason:
        "the proof's column, written by no request: it exists so the guard has a location-named " +
        "column of the project's to hold to a row.",
    },
  },
  notAGrant: {
    "${TESTS}/lookups.test.ts|orphans:manage":
      "not granted to anybody: the capability a sidebar item names that no composed unit " +
      "declares, and the composition is asserted to refuse the item for it.",
  },
} satisfies ProjectGuardEntries;
`;

/** The guards that keep a list of decisions, a project's read from {@link ENTRIES}. */
const URL_GUARD = "test/endpoint/_meta/authored-url-fields.test.ts";
const LISTING_GUARDS = [
  "test/endpoint/_meta/history-writes.test.ts",
  "test/endpoint/_meta/granted-capabilities.test.ts",
  URL_GUARD,
] as const;

/** The guards over the data registries a project's table is held by (#1380). */
const TABLE_GUARDS = [
  "test/contract/model-slots.test.ts",
  "test/unit/scoped-tables.test.ts",
  "test/unit/personal-data.test.ts",
  "test/unit/retention-policy.test.ts",
] as const;
const CURRENCY_GUARD = "test/contract/currency-uses.test.ts";
/** The guard over the message keys `src/` names, which reads every registered catalogue. */
const CATALOGUE_GUARD = "test/unit/message-catalog.test.ts";

/**
 * The copy's table, as a project adds one (the guide's step 3): the model in
 * the project's schema folder, the migration drafted for its module, the lock,
 * the client, and the declarations the registries read. The reference module
 * keeps its table out of the core's schema, for the reason its
 * `storage/schema.prisma` gives; a project does not.
 */
function addTable(fork: string): void {
  const schema = join(fork, "prisma/schema/trial_lookup/lookups.prisma");
  mkdirSync(dirname(schema), { recursive: true });
  let model = readFileSync(join(ROOT, REFERENCE, "storage/schema.prisma"), "utf8");
  for (const [from, to] of RENAMES) model = model.replaceAll(from, to);
  // A column named like a location, which `authored-url-fields` holds to a row (#1461).
  model = model.replace(
    "  answer       String?\n",
    '  answer       String?\n  callbackUrl  String?   @map("callback_url")\n',
  );
  writeFileSync(schema, model);
  rmSync(join(fork, MODULE, "storage/schema.prisma"));
  must(fork, "npm", ["run", "db:migration", "--", "lookups", "--module", "trial_lookup"]);
  // The key Prisma cannot declare without a back-relation on `model User`: the
  // project's own SQL, after the draft.
  const migrations = join(fork, "prisma/migrations");
  const drafted = readdirSync(migrations)
    .filter((name) => name.endsWith("trial_lookup__lookups"))
    .sort()
    .at(-1)!;
  appendFileSync(join(migrations, drafted, "migration.sql"), KEY_SQL);
  must(fork, "npm", ["run", "db:lock"]);
  must(fork, "npm", ["run", "prisma:generate"]);

  writeFileSync(
    join(fork, MODULE, "models.ts"),
    [
      'import { global_, retained } from "../../../data/models/classify.js";',
      'import { defineModel, type ModelDeclaration } from "../../../data/models/define.js";',
      "",
      "/** The trial module's one table. */",
      "export const TRIAL_LOOKUP_MODELS: readonly ModelDeclaration[] = Object.freeze([",
      "  defineModel({",
      '    model: "TrialLookup",',
      '    scope: global_("a lookup belongs to whoever asked, in whichever organisation they act."),',
      "    personalData: {",
      '      holds: "personal",',
      '      link: { by: "column", via: "userId" },',
      '      export: "none",',
      '      erase: "delete",',
      '      reason: "what somebody asked; it goes with them, and their copy does not carry it.",',
      "    },",
      '    retention: retained("kept until its owner is erased; the purge job takes old rows."),',
      '    merge: "moves",',
      "  }),",
      "]);",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(fork, MODULE, "currency-uses.ts"),
    [
      'import { counted, defineCurrencyUse } from "../../../services/currency/uses/define.js";',
      "",
      "/** A lookup's price was charged in a currency: its minor unit stays while one is kept. */",
      "export const trialLookupCurrencyUse = defineCurrencyUse({",
      '  key: "trial_lookup.lookups",',
      '  guards: ["minorUnit"],',
      "  async find({ code }, db) {",
      '    return counted("trialLookups", await db.trialLookup.count({ where: { currencyCode: code } }));',
      "  },",
      "});",
      "",
    ].join("\n"),
  );
  const manifest = join(fork, MODULE, "module.ts");
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8")
      .replace(
        'import { lookupSettings } from "./settings.js";',
        'import { lookupSettings } from "./settings.js";\n' +
          'import { TRIAL_LOOKUP_MODELS } from "./models.js";\n' +
          'import { trialLookupCurrencyUse } from "./currency-uses.js";',
      )
      .replace(
        "  contributes: {\n",
        "  contributes: {\n    models: TRIAL_LOOKUP_MODELS,\n    currencyUses: [trialLookupCurrencyUse],\n",
      ),
  );
}

/** Each file's outcome in one run of the suite on just those files. */
function outcomes(fork: string, files: readonly string[]): Map<string, string> {
  const report = join(fork, "outcomes.json");
  run(fork, "npx", ["vitest", "run", ...files, "--reporter=json", `--outputFile=${report}`]);
  const results = existsSync(report)
    ? (
        JSON.parse(readFileSync(report, "utf8")) as {
          testResults: { name: string; status: string }[];
        }
      ).testResults
    : [];
  rmSync(report, { force: true });
  return new Map(
    files.map((file) => [
      file,
      results.find((result) => result.name.endsWith(file))?.status ?? "not run",
    ]),
  );
}

function commit(fork: string, message: string): void {
  must(fork, "git", ["add", "-A"]);
  must(fork, "git", [
    "-c",
    "user.name=proof",
    "-c",
    "user.email=proof@example.test",
    "commit",
    "--quiet",
    "--no-verify",
    "-m",
    message,
  ]);
}

/** The project gate as a fork runs it: the base from `projects/project.json`, no flag. */
const gate = (fork: string, step?: string): Ran =>
  run(fork, "npx", ["tsx", "scripts/project/run-gate.ts", ...(step ? ["--step", step] : [])]);

function main(): void {
  const base = must(ROOT, "git", ["rev-parse", "HEAD"]).trim();
  const fork = mkdtempSync(join(tmpdir(), "project-gate-proof-"));
  console.log(`A fork of ${base.slice(0, 9)} in ${fork}\n`);
  must(ROOT, "git", ["worktree", "add", "--detach", fork, base]);
  try {
    symlinkSync(join(ROOT, "node_modules"), join(fork, "node_modules"), "dir");
    // Not tracked, and the same schema: the client the checkout generated.
    cpSync(join(ROOT, "src/generated"), join(fork, "src/generated"), { recursive: true });

    writeFork(fork, base);
    addTable(fork);
    // Formatted as a project's files are, the project file with them: the
    // gate's format:check reads it.
    must(fork, "npx", [
      "prettier",
      "--write",
      MODULE,
      TESTS,
      ENTRIES,
      "src/projects/index.ts",
      PROJECT_FILE,
    ]);
    // The project's own API document (T82.3), as a project writes and commits it.
    must(fork, "npm", ["run", "project:openapi"]);
    commit(fork, "a trial project: the reference module, as a fork registers one");

    // 2. Green, whole.
    const green = gate(fork);
    claim("the project gate passes in a fork with a module", green.status === 0, green.output);

    // 2b. The table's foreign key to users.id, declared (#1455). db:check
    // accepts it, the next draft does not drop it, and a declaration that
    // differs from the database is refused.
    const named = readFileSync(join(fork, PROJECT_FILE), "utf8");
    claim(
      "the fork's project file declares a key from the module's table to users.id",
      named.includes('"foreignKeys"') && named.includes(DECLARED_KEY.from),
    );
    const folders = readdirSync(join(fork, "prisma/migrations"));
    const draft = must(fork, "npm", [
      "run",
      "db:migration",
      "--",
      "again",
      "--module",
      "trial_lookup",
    ]);
    const written = readdirSync(join(fork, "prisma/migrations")).filter(
      (name) => !folders.includes(name),
    );
    const drafted =
      written.length === 1
        ? readFileSync(join(fork, "prisma/migrations", written[0]!, "migration.sql"), "utf8")
        : "";
    claim(
      "db:migration does not draft the drop of the declared key",
      written.length === 1 && !drafted.includes("DROP CONSTRAINT"),
      `${draft}\n${drafted}`,
    );
    must(fork, "git", ["clean", "-fdq", "prisma/migrations"]);
    must(fork, "git", ["checkout", "--quiet", "--", "prisma/migrations/RELEASED.lock"]);

    const projectJson = join(fork, PROJECT_FILE);
    const declaredFile = readFileSync(projectJson, "utf8");
    for (const [what, change, says] of [
      [
        "a wrong onDelete",
        { onDelete: "SET NULL" },
        "is ON DELETE CASCADE in the database, not SET NULL",
      ],
      [
        "a column the contract does not publish",
        { to: "users.email" },
        "is not a column docs/data-contract.md publishes",
      ],
    ] as const) {
      writeFileSync(
        projectJson,
        `${JSON.stringify({ ...JSON.parse(declaredFile), foreignKeys: [{ ...DECLARED_KEY, ...change }] }, null, 2)}\n`,
      );
      const refused = gate(fork, "db:check");
      claim(
        `db:check refuses a declared key with ${what}, in invariant 10`,
        refused.status === 1 && refused.output.includes("[10]") && refused.output.includes(says),
        refused.output,
      );
    }
    writeFileSync(projectJson, declaredFile);
    const undeclared = JSON.parse(declaredFile) as Record<string, unknown>;
    delete undeclared.foreignKeys;
    writeFileSync(projectJson, `${JSON.stringify(undeclared, null, 2)}\n`);
    const unexplained = gate(fork, "db:check");
    claim(
      "db:check refuses the key when it is not declared: the drift wants it dropped (invariant 2)",
      unexplained.status === 1 &&
        unexplained.output.includes('DROP CONSTRAINT "trial_lookup_lookups_user_id_fkey"'),
      unexplained.output,
    );
    writeFileSync(projectJson, declaredFile);

    // 3. What is left out is red there.
    for (const [file, status] of outcomes(
      fork,
      LEFT_OUT_TESTS.filter((entry) => entry.kind !== "team").map((entry) => entry.file),
    )) {
      claim(
        `left out, and red in a fork: ${file}`,
        status === "failed",
        `it ${status}: the entry excludes nothing`,
      );
    }

    // ... a `team` file is green where the core team's files are, and red
    // where they are not: a project's checkout is the second (#1460). The
    // paths are removed from the fork's working tree, which is a disposable
    // copy, and restored from its commit after.
    const teamFiles = LEFT_OUT_TESTS.filter((entry) => entry.kind === "team").map(
      (entry) => entry.file,
    );
    for (const [file, status] of outcomes(fork, teamFiles)) {
      claim(`team file, green where the team's files are: ${file}`, status === "passed", status);
    }
    for (const path of TEAM_PATHS) rmSync(join(fork, path), { recursive: true, force: true });
    for (const [file, status] of outcomes(fork, teamFiles)) {
      claim(
        `team file, left out, and red where the team's files are not: ${file}`,
        status === "failed",
        `it ${status}: the entry excludes nothing a project lacks`,
      );
    }
    must(fork, "git", ["checkout", "--quiet", "--", ...TEAM_PATHS]);

    // ... and the guards over the data registries see the project's table.
    for (const [file, status] of outcomes(fork, [...TABLE_GUARDS, CURRENCY_GUARD])) {
      claim(`run, and green in a fork with a table: ${file}`, status === "passed", status);
    }
    const keyed = outcomes(fork, [CATALOGUE_GUARD]).get(CATALOGUE_GUARD);
    claim(
      `run, and green with the project's message keys: ${CATALOGUE_GUARD}`,
      keyed === "passed",
      String(keyed),
    );
    const manifest = join(fork, MODULE, "module.ts");
    const declared = readFileSync(manifest, "utf8");
    writeFileSync(manifest, declared.replace("    models: TRIAL_LOOKUP_MODELS,\n", ""));
    for (const [file, status] of outcomes(fork, TABLE_GUARDS)) {
      claim(`red when the project's table is not declared: ${file}`, status === "failed", status);
    }
    writeFileSync(manifest, declared.replace("    currencyUses: [trialLookupCurrencyUse],\n", ""));
    const unchecked = outcomes(fork, [CURRENCY_GUARD]).get(CURRENCY_GUARD);
    claim(
      `red when the project's amount has no currency check: ${CURRENCY_GUARD}`,
      unchecked === "failed",
      String(unchecked),
    );
    writeFileSync(manifest, declared);

    // ... and the guards with a list take the project's entries from the project.
    for (const [file, status] of outcomes(fork, LISTING_GUARDS)) {
      claim(`run, and green with the project's entries: ${file}`, status === "passed", status);
    }
    rmSync(join(fork, ENTRIES));
    for (const [file, status] of outcomes(fork, LISTING_GUARDS)) {
      claim(`red without the project's entries: ${file}`, status === "failed", status);
    }
    must(fork, "git", ["checkout", "--quiet", "--", ENTRIES]);
    // ... and an entry for a column that is not there excludes nothing: refused (#1461).
    writeFileSync(
      join(fork, ENTRIES),
      GUARD_ENTRIES.replace(
        "  authoredUrls: {\n",
        '  authoredUrls: {\n    "TrialLookup.noSuchUrl": { trust: "not-authored", reason: "' +
          'a column the project does not have, to prove the guard refuses an entry for it." },\n',
      ),
    );
    const unknownColumn = outcomes(fork, [URL_GUARD]).get(URL_GUARD);
    claim(
      `red with an entry for a column that is not there: ${URL_GUARD}`,
      unknownColumn === "failed",
      String(unknownColumn),
    );
    must(fork, "git", ["checkout", "--quiet", "--", ENTRIES]);

    // ... and it reads the base from the project file, which must name a core
    // in the branch's history: a commit outside it (a rebase that did not
    // move `core`) is refused, naming the fix.
    const file = join(fork, PROJECT_FILE);
    const project = readFileSync(file, "utf8");
    const elsewhere = must(fork, "git", [
      "-c",
      "user.name=proof",
      "-c",
      "user.email=proof@example.test",
      "commit-tree",
      "HEAD^{tree}",
      "-m",
      "not this history",
    ]);
    writeFileSync(file, project.replace(base, elsewhere.trim()));
    const moved = gate(fork, "project:check");
    claim(
      "the project gate refuses a core that is not an ancestor of HEAD, and says to move it",
      moved.status === 2 && moved.output.includes("move `core` to the release you rebased onto"),
      moved.output,
    );
    writeFileSync(file, project);

    // 4. A core file edited.
    appendFileSync(join(fork, "src/app.ts"), "\n// edited by a fork\n");
    commit(fork, "a fork edits a core file");
    const edited = gate(fork, "project:check");
    claim(
      "project:check fails when a core file is edited, and names it",
      edited.status === 1 && edited.output.includes("src/app.ts: a core file"),
      edited.output,
    );
    must(fork, "git", ["reset", "--quiet", "--hard", "HEAD~1"]);

    // 5. The project breaks a rule of its own.
    writeFileSync(
      join(fork, MODULE, "reach.ts"),
      'import { getWalletSummary } from "../../../repositories/wallet/wallet.repository.js";\n\n' +
        "export const reach = getWalletSummary;\n",
    );
    const reached = gate(fork, "deps:check");
    claim(
      "deps:check fails when the project imports another module's internals",
      reached.status === 1 && reached.output.includes(`${MODULE}/reach.ts`),
      reached.output,
    );
    rmSync(join(fork, MODULE, "reach.ts"));

    const service = join(fork, MODULE, "lookup.service.ts");
    writeFileSync(
      service,
      readFileSync(service, "utf8").replace(
        '"trial_lookup.provider_failed"',
        '"trial_lookup.provider_gone"',
      ),
    );
    const unkeyed = gate(fork, "gen:error-keys:check");
    claim(
      "gen:error-keys:check fails when the project throws a key it has no message for",
      unkeyed.status === 1 &&
        unkeyed.output.includes('"trial_lookup.provider_gone" has no message'),
      unkeyed.output,
    );
    const unregistered = outcomes(fork, [CATALOGUE_GUARD]).get(CATALOGUE_GUARD);
    claim(
      `red when the project names a key no catalogue has: ${CATALOGUE_GUARD}`,
      unregistered === "failed",
      String(unregistered),
    );
    must(fork, "git", ["checkout", "--quiet", "--", MODULE]);

    const tests = join(fork, TESTS, "lookups.test.ts");
    writeFileSync(
      tests,
      readFileSync(tests, "utf8").replace(
        'toBe("trial_lookup.lookup.provider")',
        'toBeTypeOf("string")',
      ),
    );
    const unnamed = gate(fork, "test");
    claim(
      "the suite fails, in the core's guard, when the project's slot is held by a test that does not name it",
      unnamed.status === 1 &&
        unnamed.output.includes("extension-point-catalogue.test.ts") &&
        unnamed.output.includes("never mentions") &&
        unnamed.output.includes("trial_lookup.lookup.provider"),
      unnamed.output,
    );
    must(fork, "git", ["checkout", "--quiet", "--", tests]);

    // 6. The project's API document (T82.3): stale when a route is added and
    // not regenerated, naming it; and a branch that removes a response field
    // is refused by spec:diff on the project's document, unless labelled.
    const routes = join(fork, MODULE, "routes.ts");
    writeFileSync(
      routes,
      readFileSync(routes, "utf8").replace(PUBLIC_ROUTES, `${PUBLIC_ROUTES}${ANOTHER_ROUTE}`),
    );
    const stale = run(fork, "npm", ["run", "project:openapi:check"]);
    claim(
      "project:openapi:check fails when a route is added and the document is not regenerated, naming it",
      stale.status === 1 && stale.output.includes("added: GET /trial-lookups/price-again"),
      stale.output,
    );
    must(fork, "npm", ["run", "project:openapi"]);
    const regenerated = run(fork, "npm", ["run", "project:openapi:check"]);
    claim(
      "project:openapi:check passes once the document is regenerated",
      regenerated.status === 0,
      regenerated.output,
    );
    must(fork, "git", ["checkout", "--quiet", "--", routes, PROJECT_DOCUMENT]);

    const documentFile = join(fork, PROJECT_DOCUMENT);
    const document = JSON.parse(readFileSync(documentFile, "utf8")) as {
      paths: Record<string, Record<string, OpenApiOperation>>;
    };
    const price = document.paths["/trial-lookups/price"]!.get!.responses["200"]!.content[
      "application/json"
    ]!.schema as { required: string[]; properties: Record<string, unknown> };
    delete price.properties.currencyCode;
    price.required = price.required.filter((name) => name !== "currencyCode");
    writeFileSync(documentFile, `${JSON.stringify(document, null, 2)}\n`);
    commit(fork, "a branch that removes a response field");
    const diff = (...extra: string[]) =>
      run(fork, "npm", [
        "run",
        "spec:diff",
        "--",
        "--file",
        PROJECT_DOCUMENT,
        "--base",
        "HEAD~1",
        ...extra,
      ]);
    const broken = diff();
    claim(
      "spec:diff on the project's document refuses a removed response field, naming the operation",
      broken.status !== 0 && broken.output.includes("/trial-lookups/price"),
      broken.output,
    );
    const labelled = diff("--accepted-by=breaking-change");
    claim(
      "spec:diff on the project's document passes it with the breaking-change label",
      labelled.status === 0,
      labelled.output,
    );
    must(fork, "git", ["reset", "--quiet", "--hard", "HEAD~1"]);

    // 7. A project's own npm dependency (T82.5), and the rebase it is for.
    // Lockfile only, throughout: the fork's node_modules is this checkout's.
    const projectPath = join(fork, PROJECT_FILE);
    const projectBefore = readFileSync(projectPath, "utf8");
    const declare = (core: string) =>
      writeFileSync(
        projectPath,
        `${JSON.stringify({ ...JSON.parse(projectBefore), core, dependencies: DECLARED }, null, 2)}\n`,
      );
    declare(base);
    must(fork, "npm", ["run", "project:deps", "--", "--lockfile-only"]);
    must(fork, "npx", ["prettier", "--write", PROJECT_FILE]);
    commit(fork, "a declared dependency, written by project:deps");
    const accepted = gate(fork, "project:check");
    claim(
      "project:check accepts package.json and the lockfile changed by project:deps for a declared dependency",
      accepted.status === 0,
      accepted.output,
    );
    const lockOk = (): Ran =>
      run(fork, "npm", ["ls", "--package-lock-only", ...Object.keys(DECLARED)]);
    const listed = lockOk();
    claim(
      "the lockfile project:deps wrote holds the declared package, and agrees with package.json",
      listed.status === 0 && listed.output.includes(Object.keys(DECLARED)[0]!),
      listed.output,
    );
    const projectCommit = must(fork, "git", ["rev-parse", "HEAD"]).trim();

    // A core release that changed the same two files: a dependency of its own.
    must(fork, "git", ["checkout", "--quiet", "--detach", base]);
    must(fork, "npm", ["install", "--package-lock-only", "--save-exact", CORE_ADDS]);
    commit(fork, "a core release adds a dependency");
    const release = must(fork, "git", ["rev-parse", "HEAD"]).trim();
    must(fork, "git", ["checkout", "--quiet", "--detach", projectCommit]);

    // The rebase, and the recipe: take the core's two files, move `core`, and
    // run project:deps again, as RELEASED.lock is resolved by db:lock.
    const rebased = run(fork, "git", [
      "-c",
      "user.name=proof",
      "-c",
      "user.email=proof@example.test",
      "rebase",
      "--onto",
      release,
      base,
    ]);
    const conflicted = rebased.status !== 0;
    must(fork, "git", ["checkout", release, "--", "package.json", "package-lock.json"]);
    declare(release);
    must(fork, "npm", ["run", "project:deps", "--", "--lockfile-only"]);
    must(fork, "npx", ["prettier", "--write", PROJECT_FILE]);
    if (conflicted) {
      must(fork, "git", ["add", "-A"]);
      // Every later commit of the rebase is resolved by the same recipe; the
      // proof's fork has none after the declaration.
      run(fork, "git", [
        "-c",
        "core.editor=true",
        "-c",
        "user.name=proof",
        "-c",
        "user.email=proof@example.test",
        "rebase",
        "--continue",
      ]);
    } else {
      must(fork, "git", ["add", "-A"]);
      must(fork, "git", [
        "-c",
        "user.name=proof",
        "-c",
        "user.email=proof@example.test",
        "commit",
        "--quiet",
        "--no-verify",
        "--amend",
        "--no-edit",
      ]);
    }
    const afterRebase = gate(fork, "project:check");
    claim(
      `after a core release that changed the dependency files (the rebase ${conflicted ? "conflicted" : "merged"}), taking the core's files and running project:deps leaves project:check green`,
      afterRebase.status === 0 && afterRebase.output.includes(`Base ${release}`),
      afterRebase.output,
    );
    const both = run(fork, "npm", [
      "ls",
      "--package-lock-only",
      Object.keys(DECLARED)[0]!,
      CORE_ADDS.split("@")[0]!,
    ]);
    claim(
      "and the lockfile holds the core's new dependency and the project's",
      both.status === 0,
      both.output,
    );
    must(fork, "git", ["checkout", "--quiet", "--detach", projectCommit]);
    must(fork, "git", ["reset", "--quiet", "--hard", "HEAD~1"]);
  } finally {
    if (keep) console.log(`\nKept: ${fork} (git worktree remove --force ${fork})`);
    else run(ROOT, "git", ["worktree", "remove", "--force", fork]);
  }

  if (failures.length > 0) {
    console.error(`\nThe proof failed — ${failures.length} claim(s) do not hold:\n`);
    for (const failure of failures) console.error(`✗ ${failure}\n`);
    process.exit(1);
  }
  console.log("\nThe proof holds: green in a fork, red for an edited core file and a broken rule.");
}

main();
