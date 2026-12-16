import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { indexSource } from "./error-reach.js";
import { REPO_ROOT, sourceFiles, withoutComments } from "./org-scope-predicates.js";
import { inLayer } from "../../helpers/source-layers.js";

/**
 * A route's organisation reach is computed from the permission it GATES on
 * (#1097).
 *
 * `adminAccess(admin, permission)` calls `orgScopeFor(admin.capabilities,
 * permission)`, and its own doc block says why the argument matters:
 *
 * > `permission` is the route's own — a read and a delete on the same resource
 * > can have different organisation reach, so taking the caller's word for
 * > which permission is in play is the only correct thing to do.
 *
 * 🔴 Five routes took a different word. Four block writes gated on
 * `content_types.*` and computed their reach from `content.*.*`, and the entry
 * rollback gated on `content.*.create` while computing from `content.*.edit`.
 * `grantCovers("content_types.edit", "content.*.edit")` is false, so those are
 * not two spellings of one thing, and the consequence runs both ways: an
 * operator holding `content.*.edit:all_orgs` and not `content_types.edit:all_orgs`
 * gets cross-organisation reach on a route that never gated on the permission
 * granting it, and the mirror case is refused a route they hold.
 *
 * Neither was reachable — no `:all_orgs` grant exists in `capabilities.ts`, so
 * `orgScopeFor` answers `own_org` for everybody and both halves were dormant.
 * That is exactly why it is worth deriving rather than noting: the day somebody
 * adds one, four write routes acquire reach nobody decided to give them, and
 * nothing would say so.
 *
 * ## What it derives
 *
 * For every admin route: the permission its `onRequest` guard requires,
 * resolved through the `const can_x = fastify.requirePermission("…")`
 * declarations in the same file, against the permission string its handler
 * passes to `adminAccess`. Both directions fail — a gate the handler
 * contradicts, and a handler naming a permission no route gate does.
 *
 * ## Bound, stated before the number is read as a result
 *
 * Textual, and it sees only two shapes: a guard named by a local `const`, and an
 * `adminAccess("…")` literal inside the handler's own top-level block. 44 of the
 * 48 `adminAccess(` call sites in `src/controllers` are paired.
 *
 * The four it does not see are not an accident of the regex, and saying which
 * is the difference between a bound and an excuse. Two are HELPERS —
 * `admin-ugc.controller.ts` and `admin-order.controller.ts` each wrap
 * `adminAccess(request.adminUser!, permission)` behind a function taking the
 * permission as an ARGUMENT, which is the shape that cannot get this wrong,
 * since the permission travels with the call rather than being retyped at it.
 * Their callers pass a literal one level out and are invisible to this walk;
 * widening it to follow a one-level local helper is the obvious extension and
 * is not done here, because the population it would add is six routes in two
 * files and the machinery is a second call graph.
 *
 * So a handler that computes its permission, or reaches `adminAccess` through a
 * helper, presents as an operation absent from the population rather than as a
 * false green — and the floor is what reports the population shrinking.
 */

/**
 * The pairs where the gate and the reach are deliberately different, with why.
 *
 * 🔴 The bar is not "these differ and I think it is fine". It is: name the two
 * RESOURCES, and say which one each permission is about. A handler whose gate
 * and reach differ because somebody copied a line belongs in the diff, not
 * here — that is the entire finding of #1097, five times.
 */
const DELIBERATE: Readonly<Record<string, string>> = {
  "POST /capture (src/routes/admin/layout-templates.routes.ts → postTemplateCapture)":
    "Two resources, and that is the whole reason. The route gates on " +
    "`layout_templates.create` because it CREATES a template; the reach is computed over the " +
    "ENTRY it captures from, which is a different row in a different family, so it comes from " +
    "`content.*.view`. Recorded on the handler since #966 and corrected in #1097, which found " +
    "it naming `content_types.view` — the right intent on the wrong family, since a page is " +
    "`content.*` and `content_types.*` is the right to decide what a type IS.",
};

const index = indexSource(REPO_ROOT);
const SRC = new Map<string, string>();
for (const file of sourceFiles())
  SRC.set(file, withoutComments(readFileSync(join(REPO_ROOT, file), "utf8")));

interface GatedRoute {
  key: string;
  gate: string;
  reach: string;
}

/** `can_edit` → `content.*.edit`, per route file. */
function guardPermissions(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of source.matchAll(
    /const\s+(\w+)\s*=\s*fastify\.requirePermission\(\s*"([^"]+)"/g,
  )) {
    out.set(m[1]!, m[2]!);
  }
  return out;
}

/** The permission strings a function passes to `adminAccess`, in its own body. */
function reachPermissions(file: string, handler: string): string[] {
  const body = index.blocks.get(join(REPO_ROOT, file))?.get(handler);
  if (!body) return [];
  return [...body.matchAll(/adminAccess\([^,]+,\s*"([^"]+)"/g)].map((m) => m[1]!);
}

function gatedRoutes(): GatedRoute[] {
  const out: GatedRoute[] = [];
  for (const file of [...SRC.keys()].filter((f) => inLayer(f, "routes"))) {
    const source = SRC.get(file)!;
    const guards = guardPermissions(source);
    if (guards.size === 0) continue;
    const imports = index.imports.get(join(REPO_ROOT, file));
    const starts = [...source.matchAll(/\bfastify\.(get|post|patch|put|delete)\b/g)];
    for (let i = 0; i < starts.length; i++) {
      const block = source.slice(starts[i]!.index, starts[i + 1]?.index ?? source.length);
      const url = /\(\s*\n?\s*"([^"]*)"/.exec(block)?.[1];
      const guard = /onRequest:\s*(\w+)/.exec(block)?.[1];
      const handler = /,\s*(\w+),?\s*\)\s*;/.exec(block)?.[1];
      if (url === undefined || !guard || !handler) continue;
      const gate = guards.get(guard);
      const target = imports?.get(handler);
      if (!gate || !target) continue;
      const handlerFile = target.file.slice(REPO_ROOT.length + 1);
      for (const reach of reachPermissions(handlerFile, target.name)) {
        out.push({
          key: `${starts[i]![1]!.toUpperCase()} ${url} (${file} → ${handler})`,
          gate,
          reach,
        });
      }
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

const ROUTES = gatedRoutes();

describe("a route's organisation reach comes from the permission it gates on (#1097)", () => {
  it("inspects a population, and says how big it is", () => {
    // 🔴 The floor comes FIRST. This rule is satisfied by string equality over
    // pairs it managed to extract, so a regex that stopped matching would
    // report zero mismatches over zero routes and read exactly like a pass.
    // Measured 2026-09-20: 44 pairs, against 48 `adminAccess(` call sites in
    // `src/controllers` — of which two are HELPERS taking the permission as a
    // parameter, which is the safe shape and correctly invisible here.
    expect(
      ROUTES.length,
      "the gate/reach population has collapsed — check the guard and handler patterns",
    ).toBeGreaterThan(38);
  });

  it("finds no route whose gate and reach disagree", () => {
    const offenders = ROUTES.filter(
      (route) => route.gate !== route.reach && !(route.key in DELIBERATE),
    ).map((route) => `${route.key}: gated on ${route.gate}, reach from ${route.reach}`);
    expect(
      offenders,
      "`adminAccess` must be given the route's OWN permission — a read and a delete on one " +
        "resource can have different organisation reach, so a handler taking a different one " +
        `computes reach nobody gated on:\n  ${offenders.join("\n  ")}`,
    ).toEqual([]);
  });

  it("reads the source WITHOUT comments, so a mention is not a call", () => {
    // This file's own prose names `adminAccess(` and several permissions. A
    // rule that matched a comment would attribute a reach to whichever route
    // somebody had written a note about — the shape the lane contract keeps
    // recording — so the stripper being in use is asserted rather than assumed.
    expect(SRC.get("src/routes/admin/content-entry-blocks.routes.ts")).not.toContain("🔴");
  });
});
