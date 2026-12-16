import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";

/**
 * Every column a list contract names is a real column, and its tiebreaker is a
 * unique one (#544 T544.4, extended by #558 T49.2).
 *
 * The contract maps a client-facing alias to a Prisma field, and nothing checked
 * that the field existed. It cost a 500: `Currency`'s primary key is its ISO
 * code and it has no `id`, so the default tiebreaker ordered by a column that
 * is not there and `GET /admin/currencies` answered INTERNAL_SERVER_ERROR.
 *
 * How many models are in that position is **derived here and written down
 * nowhere**. Both this file and `list-query.ts` used to say "nine", which had
 * been wrong since the answer became twelve — three arrived with later
 * milestones and nobody updated the sentence, because nothing failed when they
 * did. A count in a comment is a claim about the schema, and only the schema is
 * entitled to make one.
 *
 * #558 gave the tiebreaker a second job: it is also the column `ids`/`notIds`
 * filter on. A non-unique tiebreaker was already wrong — it makes a page
 * boundary nondeterministic — but it was wrong in a way nobody would notice
 * until real data arrived. Now it would also make `?ids=` return the wrong
 * rows, so the property is asserted rather than assumed.
 *
 * The check is textual, like its siblings here — the contracts are object
 * literals and the schema is a file, and both can be read without a build step.
 */

const REPO_ROOT = join(import.meta.dirname, "../../..");

interface SchemaModel {
  fields: Set<string>;
  /** Fields a single-column constraint makes unique — `@id`, `@unique`, `@@unique([one])`. */
  unique: Set<string>;
}

/** Every model's fields, and which of them are unique on their own. */
function schemaModels(): Map<string, SchemaModel> {
  const schema = readSchemaSources();
  const out = new Map<string, SchemaModel>();
  for (const match of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const body = match[2]!;
    const fields = new Set<string>();
    const unique = new Set<string>();
    for (const line of body.split("\n")) {
      const field = line.match(/^\s{2}(\w+)\s+\w/);
      if (!field) continue;
      fields.add(field[1]!);
      // A comment could carry the word, so the attribute is matched at a
      // boundary and only in the part of the line before `///`.
      const declaration = line.split("///")[0]!;
      if (/@id\b/.test(declaration) || /@unique\b/.test(declaration)) unique.add(field[1]!);
    }
    // A COMPOSITE constraint makes the combination unique and neither column on
    // its own — `@@unique([roleId, capability])` does not make `roleId` unique,
    // and treating it as if it did is the mistake this comment exists to stop.
    for (const block of body.matchAll(/@@(?:unique|id)\(\[([^\]]*)\]/g)) {
      const columns = block[1]!
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      if (columns.length === 1) unique.add(columns[0]!);
    }
    out.set(match[1]!, { fields, unique });
  }
  return out;
}

interface Contract {
  file: string;
  name: string;
  model: string | null;
  columns: string[];
  tiebreaker: string;
  /** Whether the contract opted out of `ids`/`notIds` (#558). */
  idSetOptOut: boolean;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      if (entry !== "generated") walk(p, out);
    } else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/** Every `defineListContract({ … })` in the source, with the columns it names. */
function contracts(): Contract[] {
  const found: Contract[] = [];
  for (const file of walk(join(REPO_ROOT, "src"))) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("defineListContract(")) continue;
    for (const match of source.matchAll(
      /export const (\w+) = defineListContract\(\{([\s\S]*?)\n\}\);/g,
    )) {
      const [, name, body] = match as unknown as [string, string, string];
      const sortable = body.match(/sortable:\s*\{([\s\S]*?)\}/);
      const columns = sortable
        ? [...sortable[1]!.matchAll(/\w+:\s*"(\w+)"/g)].map((m) => m[1]!)
        : [];
      const ranges = body.match(/dateRanges:\s*\[([^\]]*)\]/);
      if (ranges) columns.push(...[...ranges[1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]!));
      const search = body.match(/search:\s*\[([^\]]*)\]/);
      if (search) columns.push(...[...search[1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]!));
      const model = body.match(/model:\s*"(\w+)"/);
      const tiebreaker = body.match(/tiebreaker:\s*"(\w+)"/);
      found.push({
        file: relative(REPO_ROOT, file),
        name,
        model: model ? model[1]! : null,
        columns,
        tiebreaker: tiebreaker ? tiebreaker[1]! : "id",
        idSetOptOut: /idSet:\s*false/.test(body),
      });
    }
  }
  return found;
}

/**
 * Contracts that opt out of the `ids`/`notIds` set filter, each with its reason
 * (#558).
 *
 * Empty, and that is the expected state: the filter is keyed on a column the
 * contract already guarantees is unique, so there is no contract for which it
 * is ill-defined. An entry here is an admission that a list has a primary
 * identifier its callers must not be able to name, which is unusual enough to
 * be worth writing down.
 *
 * Two assertions keep it honest, and the second is the one that matters: an
 * entry naming a contract that does not opt out is DELETED, not left as a
 * comforting excuse. An exemption list without a staleness check rots into a
 * list of reasons nobody re-reads.
 */
const IDSET_EXEMPT: Readonly<Record<string, string>> = {};

describe("a list contract names only real columns (#544 T544.4)", () => {
  const all = contracts();
  const models = schemaModels();
  const fields = new Map([...models].map(([name, m]) => [name, m.fields]));

  it("finds the contracts at all — the matcher must not rot", () => {
    // A floor, not a pin: contracts are only ever added, and a regex that stops
    // matching would otherwise report a clean zero — the failure mode M33
    // T33.5b's scoped-read rule shipped with for weeks.
    expect(all.length).toBeGreaterThan(45);
    expect(all.map((c) => c.name)).toContain("orderListContract");
    expect(all.map((c) => c.name)).toContain("currencyListContract");
  });

  /**
   * The two baseline contracts are generic by design — they are applied to many
   * models, so no single one describes them. They name `createdAt` and the `id`
   * tiebreaker, which means a list may only take the baseline if its model has
   * BOTH. The models with a natural primary key instead — `Setting`, `Currency`
   * and `NotificationEvent` are the ones with list endpoints — each need their
   * own contract naming that key. How many such models exist is not stated here
   * on purpose; the test below derives it.
   */
  const GENERIC = new Set(["defaultListContract", "defaultAscendingListContract"]);

  it("every contract names the model its columns belong to", () => {
    // Without a model there is nothing to check the columns against, and the
    // contract silently opts out of the rule below.
    const anonymous = all
      .filter((c) => !c.model && !GENERIC.has(c.name))
      .map((c) => `${c.file} → ${c.name}`);
    expect(
      anonymous,
      `these declare columns with no \`model\`, so nothing verifies the columns exist:\n  ` +
        anonymous.join("\n  "),
    ).toEqual([]);
  });

  it("every sortable column, date range and tiebreaker exists on that model", () => {
    const offenders: string[] = [];
    for (const contract of all) {
      if (!contract.model) continue;
      const known = fields.get(contract.model);
      if (!known) {
        offenders.push(`${contract.file} → ${contract.name}: no model "${contract.model}"`);
        continue;
      }
      for (const column of [...contract.columns, contract.tiebreaker]) {
        if (!known.has(column)) {
          offenders.push(
            `${contract.file} → ${contract.name}: ${contract.model} has no "${column}"`,
          );
        }
      }
    }
    expect(
      offenders,
      `a contract names a column its model does not have. Every read through it answers 500 — ` +
        `which is how Currency was found, whose key is \`code\` and which has no \`id\` for the ` +
        `default tiebreaker to use:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("every tiebreaker is UNIQUE on its model (#558)", () => {
    // The tiebreaker has two jobs and both need uniqueness. It makes a sort
    // total, so page 2 cannot repeat or skip what page 1 showed; and since #558
    // it is the column `?ids=` filters on, so a non-unique one would return
    // rows the caller did not name. The first failure needs real data to show
    // up at all, which is exactly why it is asserted here instead.
    const offenders: string[] = [];
    for (const contract of all) {
      if (!contract.model) continue;
      const model = models.get(contract.model);
      if (!model?.fields.has(contract.tiebreaker)) continue; // named by the test above
      if (!model.unique.has(contract.tiebreaker)) {
        offenders.push(
          `${contract.file} → ${contract.name}: ${contract.model}.${contract.tiebreaker} ` +
            `carries no single-column @id/@unique`,
        );
      }
    }
    expect(
      offenders,
      `a tiebreaker that is not unique makes a page boundary nondeterministic AND makes ` +
        `\`?ids=\` answer with rows the caller did not name. Note that a COMPOSITE ` +
        `@@unique([a, b]) makes neither column unique on its own:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("every contract on a model with no `id` names its natural key", () => {
    // Derived, never listed. This is the assertion that replaces the sentence
    // in `list-query.ts` which said "nine models" long after the answer was
    // twelve: a model that loses or gains its `id` changes what this test
    // checks, with nothing to keep in step by hand.
    const withoutId = [...models]
      .filter(([, model]) => !model.fields.has("id"))
      .map(([name]) => name);
    expect(
      withoutId.length,
      "the schema parser found no id-less model — it has rotted",
    ).toBeGreaterThan(0);

    const offenders = all
      .filter((c) => c.model && withoutId.includes(c.model) && c.tiebreaker === "id")
      .map((c) => `${c.file} → ${c.name}: ${c.model!} has no \`id\` and declares no tiebreaker`);
    expect(
      offenders,
      `every read through such a contract orders by a column that does not exist and answers ` +
        `500 — the ${withoutId.length} models currently in that position are ` +
        `${withoutId.join(", ")}:\n  ` +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("an id-set opt-out is declared with a reason, and the list cannot rot (#558)", () => {
    const optedOut = all.filter((c) => c.idSetOptOut).map((c) => c.name);

    const unexplained = optedOut.filter((name) => !IDSET_EXEMPT[name]?.trim());
    expect(
      unexplained,
      `these set \`idSet: false\` with no entry in IDSET_EXEMPT. A list whose callers must not ` +
        `be able to name a row by its identifier is unusual enough to write the reason down:\n  ` +
        unexplained.join("\n  "),
    ).toEqual([]);

    // The staleness half. An entry naming a contract that does not opt out — or
    // does not exist at all — is a lie that outlives whatever made it true, and
    // it is deleted rather than kept as an excuse.
    const stale = Object.keys(IDSET_EXEMPT).filter((name) => !optedOut.includes(name));
    expect(
      stale,
      `these IDSET_EXEMPT entries name a contract that no longer opts out (or no longer ` +
        `exists). Delete them:\n  ` +
        stale.join("\n  "),
    ).toEqual([]);
  });
});
