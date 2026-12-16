import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { expandAlias } from "../../src/services/authz/legacy-aliases.js";
import { RESOURCES } from "../../src/services/authz/catalog.js";
import { layerDirs } from "../helpers/source-layers.js";

/**
 * A permission a route gates on can be granted to somebody (#691).
 *
 * ## The state this exists to end
 *
 * `claims`, `membership_plans` and `subscriptions` were declared in the
 * permission catalogue and expanded to by **no capability at all**. Fourteen
 * admin endpoints were gated on twenty-two permissions no role could hold, so
 * every one of them answered **403 to everybody** — a super-admin included —
 * from the day it shipped.
 *
 * ## Why nothing caught it, and why that is the interesting part
 *
 * Because the tests around those routes all passed. "An unauthorised actor is
 * refused" is the assertion an admin route gets written with, and it passed
 * _more easily than it should have_: it passes when the gate works, and it also
 * passes when the gate is shut against the whole world. The two are the same
 * status code, and nothing in the suite distinguished them.
 *
 * That is this repository's recurring shape — a green that means nothing — and
 * the answer is the same as everywhere else it appears: derive the corpus and
 * make the rule fail on something real. Neither rule below is a list of the
 * three resources known to have been broken. Both are computed from the
 * catalogue and from the routes as they stand, so a fourth resource added
 * tomorrow is examined without anybody remembering to add it.
 *
 * ## Two rules, and only one of them has exemptions
 *
 * A permission **declared** and unreachable is a design question: it may be
 * waiting for the surface it will gate. That can be exempted, in writing.
 *
 * A permission a **route already gates on** and that nothing can grant is never
 * right — the endpoint exists, it is deployed, and it is closed to everyone.
 * That rule has no exemption map on purpose, because there is no reason it
 * would ever take one.
 */

const REPO_ROOT = new URL("../../", import.meta.url).pathname;
const CATALOG = "src/services/authz/catalog.ts";

/**
 * Permissions the catalogue declares that nothing may grant, with the reason.
 *
 * 🔒 An entry is a DECISION and must say why. A permission that is merely not
 * wired yet belongs here with the milestone that will wire it; one that ought
 * to be grantable belongs in `legacy-aliases.ts` instead.
 *
 * The map is a ratchet: an entry naming a permission that IS reachable fails
 * the suite, so an exemption cannot outlive the grant that resolves it.
 */
const KNOWN_UNREACHABLE: Record<string, string> = {};

/** Every `<resource>.<action>` the catalogue declares, with where it is declared. */
function declaredPermissions(): { permission: string; resource: string; line: number }[] {
  const source = readFileSync(join(REPO_ROOT, CATALOG), "utf8").split("\n");
  const lineOf = (resource: string) => {
    const index = source.findIndex((text) => text.includes(`key: "${resource}"`));
    return index + 1;
  };
  return RESOURCES.flatMap((resource) =>
    resource.actions.map((action) => ({
      permission: `${resource.key}.${action}`,
      resource: resource.key,
      line: lineOf(resource.key),
    })),
  );
}

/** Everything any capability in the vocabulary expands to. */
const REACHABLE: ReadonlySet<string> = new Set(CAPABILITIES.flatMap((c) => expandAlias(c)));

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
  });
}

/**
 * Every permission a route hands to `requirePermission`.
 *
 * Matched across a newline, because plenty of the call sites wrap:
 * `fastify.requirePermission(\n    "organizations.destroy",`. Counted rather
 * than estimated — **214 calls under `src/routes/`, of which the single-line
 * pattern matches 196 and misses 18, across 7 files** — because a comment
 * carrying an approximate number nobody can check is the species this branch
 * spent four commits correcting elsewhere.
 *
 * A pattern that found only the 196 would be the corpus failure this whole file
 * is about, one level down. The rule below is what keeps that honest, and it
 * had to be rewritten once before it could.
 */
const GATE = /requirePermission\(\s*"([a-z0-9_.*]+)"/g;

function gatedPermissions(): { permission: string; file: string; line: number }[] {
  const out: { permission: string; file: string; line: number }[] = [];
  for (const path of layerDirs(REPO_ROOT, "routes").flatMap((dir) => routeFiles(dir))) {
    const source = readFileSync(path, "utf8");
    const file = path.slice(REPO_ROOT.length);
    GATE.lastIndex = 0;
    for (const match of source.matchAll(GATE)) {
      const line = source.slice(0, match.index).split("\n").length;
      out.push({ permission: match[1]!, file, line });
    }
  }
  return out;
}

describe("a gated permission can be granted to somebody (#691)", () => {
  const DECLARED = declaredPermissions();
  const GATED = gatedPermissions();

  // --- the corpus, before any verdict ---------------------------------------

  it("🔒 the scan read EVERY `requirePermission` call, not merely one per file", () => {
    // The rule below is only as good as this. A regex that stops matching makes
    // the offender list empty, and an empty offender list is what a passing
    // fail-closed guard looks like — which is the defect #688 is, arriving here
    // in this file's own machinery.
    //
    // ⚠️ Counted per CALL, and it took a sabotage to learn why. The first
    // version asked whether every file mentioning `requirePermission` yielded
    // at least one permission — and narrowing the pattern to the single-line
    // form, which drops the 18 call sites that wrap onto the next line, LEFT
    // IT GREEN. Files like `organizations.routes.ts` hold both shapes, so the
    // unwrapped ones kept the file from looking silent while seven of its
    // gates went unmeasured. A presence check cannot see a partial loss.
    const missed: string[] = [];
    for (const path of layerDirs(REPO_ROOT, "routes").flatMap((dir) => routeFiles(dir))) {
      const source = readFileSync(path, "utf8");
      const calls = (source.match(/requirePermission\(/g) ?? []).length;
      if (calls === 0) continue;
      const read = GATED.filter((g) => join(REPO_ROOT, g.file) === path).length;
      if (read !== calls) {
        missed.push(`${path.slice(REPO_ROOT.length)}: ${calls} calls, ${read} read`);
      }
    }
    expect(
      missed,
      "the scan did not read a permission out of every `requirePermission` call — whatever it " +
        "skipped is a gate this file is not measuring:\n  " +
        missed.join("\n  "),
    ).toEqual([]);
    expect(GATED.length).toBeGreaterThan(0);
  });

  it("🔒 the catalogue and the gates are both non-empty, and overlap", () => {
    expect(DECLARED.length).toBeGreaterThan(0);
    expect(GATED.length).toBeGreaterThan(0);
    // Not a count — a relationship. If the two sets stopped overlapping, both
    // rules below would pass over nothing at all.
    const declared = new Set(DECLARED.map((d) => d.permission));
    expect(GATED.filter((g) => declared.has(g.permission)).length).toBeGreaterThan(0);
  });

  // --- rule 1: no gate is shut against everybody ----------------------------

  it("🔒 every permission a route gates on is one some capability can grant", () => {
    const closed = GATED.filter((g) => !REACHABLE.has(g.permission)).map(
      (g) => `${g.permission}  [${g.file}:${g.line}]`,
    );
    expect(
      [...new Set(closed)],
      "these endpoints are gated on a permission NO capability expands to, so they answer 403 to " +
        "every actor including a super-admin. Grant them in `legacy-aliases.ts`:\n  " +
        [...new Set(closed)].join("\n  "),
    ).toEqual([]);
  });

  it("🔒 every permission a route gates on is one the catalogue declares", () => {
    // The other half of the same question. A gate naming a permission nothing
    // declares is unreachable too, and for a different reason — so a fix that
    // only added an alias would leave it exactly as shut.
    const declared = new Set(DECLARED.map((d) => d.permission));
    const undeclared = GATED.filter(
      (g) => !g.permission.includes("*") && !declared.has(g.permission),
    ).map((g) => `${g.permission}  [${g.file}:${g.line}]`);
    expect(
      [...new Set(undeclared)],
      "gated on a permission the catalogue does not declare",
    ).toEqual([]);
  });

  // --- rule 2: the whole catalogue, not only what is routed today -----------

  it("🔒 every permission the catalogue declares is reachable from some capability", () => {
    const unreachable = DECLARED.filter(
      (d) => !REACHABLE.has(d.permission) && KNOWN_UNREACHABLE[d.permission] === undefined,
    ).map((d) => `${d.permission}  [${CATALOG}:${d.line}]`);
    expect(
      [...new Set(unreachable)],
      "declared in the catalogue and expanded to by no capability. Either grant it in " +
        "`legacy-aliases.ts`, or add it to KNOWN_UNREACHABLE with the reason:\n  " +
        [...new Set(unreachable)].join("\n  "),
    ).toEqual([]);
  });

  it("🔒 no exemption survives the grant that resolves it", () => {
    const redundant = Object.keys(KNOWN_UNREACHABLE).filter((p) => REACHABLE.has(p));
    expect(
      redundant,
      "these are exempted and reachable anyway — delete the exemption:\n  " +
        redundant.join("\n  "),
    ).toEqual([]);
  });

  it("🔒 every exemption names a permission that exists", () => {
    const declared = new Set(DECLARED.map((d) => d.permission));
    const ghosts = Object.keys(KNOWN_UNREACHABLE).filter((p) => !declared.has(p));
    expect(ghosts, "exempted and not declared anywhere — a stale key silences nothing").toEqual([]);
  });

  it("🔒 every exemption gives a reason, not a shrug", () => {
    for (const [permission, reason] of Object.entries(KNOWN_UNREACHABLE)) {
      expect(reason.length, `${permission} needs a written reason`).toBeGreaterThan(20);
    }
  });
});
