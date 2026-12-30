import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { indexSource, reachedFunctions, type SourceIndex } from "./error-reach.js";
import { matchBrace } from "./schema-index.js";
import { readSchemaSource } from "../../helpers/schema-source.js";
import { layerDirs } from "../../helpers/source-layers.js";

/**
 * A filter a route declares is resolved on that route's handler chain (#1127).
 *
 * `list-filter-contract.test.ts` holds two halves of this: a paginated list
 * DECLARES a contract, and its controller FORWARDS `request.query`. Three lists
 * passed both and applied nothing. `GET /admin/orders/{id}/reopens`,
 * `GET /admin/remarks/{targetType}/{targetId}` and
 * `GET /admin/links/checks/{id}/results` spread a contract's `queryProperties`,
 * so the document advertised `sort`, the date bounds and `ids`; the controllers
 * handed the query on; and the services read `page` and `pageSize` and nothing
 * else. `?sort=-createdAt` answered oldest first, and every bound answered the
 * whole record. The forwarding rule could not see it, because the query DID
 * arrive — at a function that ignored it.
 *
 * The rule that was missing: **if a route's querystring spreads contract `C`,
 * some function its handler reaches calls `C.resolve(`.** Not data flow — a
 * service that resolves and then discards the result passes — but it is the
 * shape all three had: a contract whose `resolve` nothing on the path calls at
 * all.
 *
 * ## How a querystring's contracts are found
 *
 * Textually, through the spreads: `...orderListContract.queryProperties` names
 * a contract directly, and `...listQueryProperties` or `listQuerySchema` names
 * one through a const that spreads it. Every object const under `src/models`
 * and `src/routes` is indexed with what it declares, and a spread of a name is
 * resolved through the importing file's own imports, so two consts sharing a
 * name in two files are never confused. The shared baselines matter most here:
 * `defaultListContract.resolve(` is called in five services, so a name-level
 * check ("is it resolved ANYWHERE") passes for every route that spreads it.
 * Per route is the only granularity that can fail.
 *
 * ## What it inherits
 *
 * The reach walk of `error-reach.ts`, and its blind spots: a dynamic call, a
 * method on a resolved object, and a contract handed to a generic helper as a
 * value are all invisible. A route this cannot judge is reported by name in
 * `UNJUDGED`, never skipped quietly.
 */

const REPO_ROOT = process.cwd();
const SRC = join(REPO_ROOT, "src");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

/** The body of the `{` at `open`, braces excluded — quotes and comments skipped. */
function braceBody(text: string, open: number): string | null {
  const close = matchBrace(text, open);
  return close === -1 ? null : text.slice(open + 1, close);
}

const DEFINES = /(?:export\s+)?const\s+(\w+)\s*=\s*defineListContract\s*\(/g;
const OBJECT_CONST = /^(?:export\s+)?const\s+(\w+)\s*=\s*\{/gm;
const CONTRACT_SPREAD = /\.\.\.\s*(\w+)\.queryProperties\b/g;
const NAME_SPREAD = /\.\.\.\s*(\w+)\b(?!\s*\.)/g;

export interface Declarations {
  /** Every contract identifier `defineListContract` assigns. */
  contracts: Set<string>;
  /** The ones whose definition declares `calendarAwareDates` (#708). */
  calendarAware: Set<string>;
  /** `<absolute file>::<const>` → the contracts its object literal declares. */
  declares: Map<string, Set<string>>;
}

/**
 * What every object const declares, followed through spreads of other consts
 * to a fixed point. Exported for the fixture test below.
 */
export function declarationsOf(
  files: ReadonlyMap<string, string>,
  index: Pick<SourceIndex, "imports">,
): Declarations {
  const contracts = new Set<string>();
  const calendarAware = new Set<string>();
  const bodies = new Map<string, { file: string; body: string }>();
  for (const [file, text] of files) {
    for (const m of text.matchAll(DEFINES)) {
      contracts.add(m[1]!);
      const definition = braceBody(text, text.indexOf("{", m.index + m[0].length - 1)) ?? "";
      if (/\bcalendarAwareDates\s*:/.test(definition)) calendarAware.add(m[1]!);
    }
    for (const m of text.matchAll(OBJECT_CONST)) {
      const body = braceBody(text, m.index + m[0].length - 1);
      if (body !== null) bodies.set(`${file}::${m[1]}`, { file, body });
    }
  }

  const keyOf = (file: string, name: string): string | null => {
    if (bodies.has(`${file}::${name}`)) return `${file}::${name}`;
    const target = index.imports.get(file)?.get(name);
    return target && bodies.has(`${target.file}::${target.name}`)
      ? `${target.file}::${target.name}`
      : null;
  };

  const declares = new Map<string, Set<string>>();
  for (const [key, { body }] of bodies) {
    const direct = new Set<string>();
    for (const m of body.matchAll(CONTRACT_SPREAD)) {
      if (contracts.has(m[1]!)) direct.add(m[1]!);
    }
    declares.set(key, direct);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [key, { file, body }] of bodies) {
      const own = declares.get(key)!;
      for (const m of body.matchAll(NAME_SPREAD)) {
        const other = keyOf(file, m[1]!);
        if (!other || other === key) continue;
        for (const contract of declares.get(other) ?? []) {
          if (!own.has(contract)) {
            own.add(contract);
            changed = true;
          }
        }
      }
    }
  }
  return { contracts, calendarAware, declares };
}

/**
 * Does `body` call `<contract>.resolve(` with a second argument anywhere?
 *
 * The arguments are read to the matching parenthesis, skipping nested
 * brackets, braces and strings, so `resolve({ ...query, sort }, dateContext)`
 * counts and `resolve(fn(a, b))` does not. Exported for the fixture test below.
 */
export function resolvesWithContext(body: string, contract: string): boolean {
  const call = `${contract}.resolve(`;
  for (let at = body.indexOf(call); at !== -1; at = body.indexOf(call, at + 1)) {
    let depth = 0;
    for (let i = at + call.length; i < body.length; i++) {
      const ch = body[i]!;
      if (ch === '"' || ch === "'" || ch === "`") {
        for (i++; i < body.length && body[i] !== ch; i++) if (body[i] === "\\") i++;
      } else if (ch === "(" || ch === "{" || ch === "[") depth++;
      else if (ch === ")" || ch === "}" || ch === "]") {
        if (depth === 0) break;
        depth--;
      } else if (ch === "," && depth === 0) {
        return true;
      }
    }
  }
  return false;
}

interface JudgedRoute {
  key: string;
  contracts: string[];
  /** The contracts no reached function resolves. */
  unresolved: string[];
  /**
   * The calendar-aware contracts this route declares whose chain never hands
   * `resolve` a context, or never builds one with `listDateContext(` (#708).
   */
  uncontexted: string[];
  /** How many calendar-aware contracts it declares — the population the above is judged over. */
  calendarAware: number;
  reached: number;
}

const VERB = /fastify\.(get|post|put|patch|delete)\b/g;

function judgeRoutes(): { judged: JudgedRoute[]; unjudged: string[]; spreadAnywhere: Set<string> } {
  const index = indexSource(REPO_ROOT);
  const files = new Map<string, string>();
  for (const file of walk(SRC)) files.set(file, readSchemaSource(file));
  const { contracts: defined, calendarAware, declares } = declarationsOf(files, index);
  // The independent count the corpus is checked against: every contract whose
  // properties are spread ANYWHERE, by a plain scan that knows nothing about
  // routes. A route this rule failed to read shows up as a contract missing
  // from what it judged.
  const spreadAnywhere = new Set<string>();
  for (const text of files.values()) {
    for (const m of text.matchAll(/\.\.\.\s*\(?\s*(\w+)\.queryProperties\b/g)) {
      if (defined.has(m[1]!)) spreadAnywhere.add(m[1]!);
    }
  }

  const judged: JudgedRoute[] = [];
  const unjudged: string[] = [];
  for (const file of layerDirs(REPO_ROOT, "routes").flatMap((dir) => walk(dir))) {
    const text = files.get(file)!;
    const starts = [...text.matchAll(VERB)].map((m) => ({ verb: m[1]!, index: m.index }));
    for (let i = 0; i < starts.length; i++) {
      const block = text.slice(starts[i]!.index, starts[i + 1]?.index ?? text.length);
      const url = (block.match(/\(\s*\n?\s*"([^"]*)"/) ?? [])[1];
      if (url === undefined) continue;
      const key = `${relative(REPO_ROOT, file)} ${starts[i]!.verb.toUpperCase()} ${url}`;

      // The querystring, named or inline.
      let contracts = new Set<string>();
      const named = block.match(/querystring:\s*(\w+)\b/);
      if (named) {
        const local = declares.get(`${file}::${named[1]}`);
        const target = index.imports.get(file)?.get(named[1]!);
        contracts =
          local ??
          (target ? declares.get(`${target.file}::${target.name}`) : undefined) ??
          contracts;
      } else {
        const at = block.search(/querystring:\s*\{/);
        if (at !== -1) {
          const body = braceBody(block, block.indexOf("{", at)) ?? "";
          // Appended to the route file, so a spread of one of its own consts
          // resolves exactly as it would in a named schema.
          const probe = new Map([[file, `${text}\nconst __probe = {${body}};`]]);
          const scratch = declarationsOf(new Map([...files, ...probe]), index);
          contracts = scratch.declares.get(`${file}::__probe`) ?? contracts;
        }
      }
      if (contracts.size === 0) continue;

      // The chain: a named handler walks from its definition; an inline one
      // walks from every call its own text makes.
      const reached = new Set<string>();
      const handler = (block.match(/,\s*(\w+),?\s*\)\s*;/) ?? [])[1];
      const target = handler ? index.imports.get(file)?.get(handler) : undefined;
      if (target && index.blocks.get(target.file)?.has(target.name)) {
        reachedFunctions(index, target.file, target.name, reached);
      } else if (/\(\s*request\s*(?:,\s*reply\s*)?\)\s*=>/.test(block)) {
        for (const call of block.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
          const callee = index.imports.get(file)?.get(call[1]!);
          if (callee) reachedFunctions(index, callee.file, callee.name, reached);
        }
      } else {
        unjudged.push(`${key}: handler \`${handler ?? "?"}\` did not resolve to a function`);
        continue;
      }
      const bodies = [...reached].map((node) => {
        const [nodeFile, name] = node.split("::");
        return index.blocks.get(nodeFile!)?.get(name!) ?? "";
      });
      const inline = handler ? "" : block;
      const unresolved = [...contracts].filter(
        (contract) =>
          !bodies.some((body) => body.includes(`${contract}.resolve(`)) &&
          !inline.includes(`${contract}.resolve(`),
      );
      const aware = [...contracts].filter((contract) => calendarAware.has(contract));
      const chain = [...bodies, inline];
      const buildsContext = chain.some((body) => /\blistDateContext\(/.test(body));
      const uncontexted = aware.filter(
        (contract) => !buildsContext || !chain.some((body) => resolvesWithContext(body, contract)),
      );
      judged.push({
        key,
        contracts: [...contracts].sort(),
        unresolved,
        uncontexted,
        calendarAware: aware.length,
        reached: reached.size,
      });
    }
  }
  return { judged, unjudged, spreadAnywhere };
}

/**
 * Routes whose chain resolves the contract where the walk cannot see it, each
 * naming the path. The bar is the one `declared-status-reach.test.ts` sets: a
 * dynamic dispatch or a helper handed the contract as a value, named — "it
 * probably does" is not a row.
 */
const RESOLVED_UNSEEN: Readonly<Record<string, string>> = {};

describe("declarationsOf — how a querystring's contracts are found", () => {
  const file = "/fixture/schemas.ts";
  const other = "/fixture/other.ts";
  const files = new Map([
    [
      file,
      [
        "export const orderListContract = defineListContract({ model: 'Order' });",
        "export const baseline = { ...orderListContract.queryProperties, page: {} };",
        "export const direct = { type: 'object', properties: { ...orderListContract.queryProperties } };",
        "export const through = { type: 'object', properties: { ...baseline } };",
        "export const bare = { type: 'object', properties: { ...paginationQueryProperties } };",
        "export const mentioned = { description: 'see orderListContract.queryProperties' };",
      ].join("\n"),
    ],
    [other, "export const imported = { properties: { ...baseline, q: {} } };"],
  ]);
  const imports = new Map([[other, new Map([["baseline", { file, name: "baseline" }]])]]);
  const { declares } = declarationsOf(files, { imports });

  it("reads a contract spread directly, and one through a spread const", () => {
    expect([...declares.get(`${file}::direct`)!]).toEqual(["orderListContract"]);
    expect([...declares.get(`${file}::through`)!]).toEqual(["orderListContract"]);
  });

  it("follows a spread across files through the importing file's imports", () => {
    expect([...declares.get(`${other}::imported`)!]).toEqual(["orderListContract"]);
  });

  it("declares nothing for pagination alone, or for a contract only named in prose", () => {
    expect(declares.get(`${file}::bare`)!.size).toBe(0);
    expect(declares.get(`${file}::mentioned`)!.size).toBe(0);
  });
});

describe("resolvesWithContext — a context handed to resolve", () => {
  it("counts a second argument, however the first is written", () => {
    expect(
      resolvesWithContext(
        "x = orderListContract.resolve(query, dateContext);",
        "orderListContract",
      ),
    ).toBe(true);
    expect(
      resolvesWithContext(
        "x = orderListContract.resolve({ ...query, sort: pick(a, b) }, dateContext);",
        "orderListContract",
      ),
    ).toBe(true);
  });

  it("does not count a comma inside the first argument, or another contract's call", () => {
    expect(
      resolvesWithContext("x = orderListContract.resolve(merge(a, b));", "orderListContract"),
    ).toBe(false);
    expect(
      resolvesWithContext('x = orderListContract.resolve({ q: "a, b" });', "orderListContract"),
    ).toBe(false);
    expect(
      resolvesWithContext("x = userListContract.resolve(query, ctx);", "orderListContract"),
    ).toBe(false);
  });
});

describe("a route resolves every list contract its querystring declares (#1127)", () => {
  const { judged, unjudged, spreadAnywhere } = judgeRoutes();

  it("judges a real population — a matcher that stopped would pass everything", () => {
    // Measured 2026-09-22 after #1127's repairs: 80 routes declare a contract,
    // through 63 distinct contracts — every one `defineListContract` assigns —
    // and the two shared baselines reach 7 routes each. The floors sit about
    // ten per cent under.
    const distinct = new Set(judged.flatMap((route) => route.contracts));
    expect(judged.length, "the route corpus has collapsed").toBeGreaterThan(72);
    expect(distinct.size, "the contract corpus has collapsed").toBeGreaterThan(56);
    expect(
      judged.filter((route) => route.contracts.includes("defaultListContract")).length,
      "the baseline is no longer followed through `listQuerySchema`",
    ).toBeGreaterThan(4);
  });

  it("reaches every contract a querystring spreads anywhere — the corpus, cross-checked", () => {
    // A floor says the corpus is big; this says it is COMPLETE. The first run
    // of this rule lost the subscriber export here: its schema's comment held
    // an apostrophe, a brace matcher that skipped quotes but not comments read
    // it as a string, and the route dropped out of the corpus without a sound.
    const distinct = new Set(judged.flatMap((route) => route.contracts));
    const missed = [...spreadAnywhere].filter((contract) => !distinct.has(contract)).sort();
    expect(
      missed,
      "contracts whose properties are spread somewhere and that no judged route declares — " +
        `a route this rule failed to read:\n  ${missed.join("\n  ")}`,
    ).toEqual([]);
    expect(spreadAnywhere.size).toBeGreaterThan(56);
  });

  it("judges every route that declares one — a route it could not walk is named", () => {
    expect(unjudged, `routes this rule could not walk:\n  ${unjudged.join("\n  ")}`).toEqual([]);
  });

  it("finds `C.resolve(` on the chain of every route that declares `C`", () => {
    const findings = judged
      .filter((route) => route.unresolved.length > 0 && !(route.key in RESOLVED_UNSEEN))
      .map(
        (route) =>
          `  ${route.key} — declares ${route.unresolved.join(", ")}; its chain reaches ` +
          `${route.reached} function(s) and none calls \`.resolve(\` on it`,
      )
      .sort();
    expect(
      findings,
      "These routes advertise a list contract's sort, date bounds and id set and never " +
        "resolve it, so every one of those parameters is accepted and ignored. Resolve the " +
        "contract in the service and apply its `where` and `orderBy` — or, when the chain " +
        `resolves it where the walk cannot see, name that path in RESOLVED_UNSEEN:\n${findings.join("\n")}`,
    ).toEqual([]);
  });

  it("hands every calendar-aware contract a context the chain builds (#708)", () => {
    // A contract declaring `calendarAwareDates` THROWS when a request names a
    // calendar and `resolve` got no context — loud, but at runtime, on the first
    // Persian request anybody makes. This finds it before then, on routes the
    // runtime sweep in `list-date-calendar-surfaces.test.ts` cannot reach
    // because they need a path parameter. Measured 2026-09-22: 76 of the 80
    // routes declare a calendar-aware contract — the same 76 operations the
    // document offers `dateCalendar` on, counted there from the other end.
    const aware = judged.filter((route) => route.calendarAware > 0);
    expect(aware.length, "the calendar-aware population has collapsed").toBeGreaterThan(70);
    const findings = judged
      .filter((route) => route.uncontexted.length > 0 && !(route.key in RESOLVED_UNSEEN))
      .map((route) => `  ${route.key} — ${route.uncontexted.join(", ")}`)
      .sort();
    expect(
      findings,
      "These routes declare a calendar-aware contract and their chain never passes `resolve` a " +
        "context built by `listDateContext()` — a `dateCalendar` request on them throws:\n" +
        findings.join("\n"),
    ).toEqual([]);
  });

  it("every RESOLVED_UNSEEN row still excuses a route the walk cannot see resolved", () => {
    const unresolved = new Set(judged.filter((r) => r.unresolved.length > 0).map((r) => r.key));
    const stale = Object.keys(RESOLVED_UNSEEN).filter((key) => !unresolved.has(key));
    expect(stale, `rows that excuse nothing:\n  ${stale.join("\n  ")}`).toEqual([]);
  });
});
