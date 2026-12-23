import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { callGraph } from "./call-graph.js";
import { REPO_ROOT, withoutComments } from "./org-scope-predicates.js";

/**
 * Every handler under `/admin/helpdesk` reaches a conversation only through
 * `findVisibleConversation` (#182 C5a, D-011 §8.2).
 *
 * The operator's scope is one predicate (`visibility.ts`) in three forms, and
 * a conversation an operator may not see must answer exactly as one that does
 * not exist. That holds only while every read of a conversation goes through
 * the predicate, so the rule is structural rather than reviewed, in two
 * halves, each seen failing on its own:
 *
 * 1. **No other door.** Every function a handler reaches that touches the
 *    `helpdeskConversation` delegate or the `helpdesk_conversations` table is
 *    `findVisibleConversation` itself, or ANDs the predicate into its own query
 *    (`conversationWhere(` / `conversationSql(`): a list, a count.
 * 2. **The door is used.** Every handler of a route with an `:id` reaches
 *    `findVisibleConversation`. Without this half, a handler that read a
 *    conversation's messages by `conversationId`, and never loaded the
 *    conversation at all, would pass the first half: it touches no
 *    conversation.
 *
 * The graph is `call-graph.ts`'s: a free call resolved through the module's
 * imports, comments stripped, over the helpdesk's own layers. Its bound is
 * its own (a callback or a member call is no edge), which is why the route
 * population is cross-checked against the number of registrations.
 */

const LAYERS = ["routes", "controllers", "services", "repositories"].map(
  (l) => `src/${l}/helpdesk`,
);
const VISIBLE = "src/repositories/helpdesk/conversation.repository.ts::findVisibleConversation";
// The table, not the permission resource of the same name
// (`helpdesk_conversations.view`), which the audit of a cross-organisation read names.
const TOUCHES =
  /\bhelpdeskConversation\s*\.|\bhelpdesk_conversations\b(?!\.(?:view|list|search)\b)/;
const PREDICATE = /\b(conversationWhere|conversationSql)\s*\(/;

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(REPO_ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesUnder(rel));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push(rel);
  }
  return out;
}

const MODULES = LAYERS.flatMap(filesUnder).map((rel) => ({
  rel,
  source: withoutComments(readFileSync(join(REPO_ROOT, rel), "utf8")),
}));

interface Route {
  file: string;
  method: string;
  path: string;
  /** `src/…/x.controller.ts::handler`. */
  handler: string;
}

/** `../../x/y.js` from `src/routes/helpdesk/a.ts` → `src/x/y.ts`. */
function resolve(fromRel: string, specifier: string): string {
  const dir = fromRel.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") dir.pop();
    else if (part !== ".") dir.push(part);
  }
  return dir.join("/").replace(/\.js$/, ".ts");
}

/** Every registration of every admin helpdesk route file, and the handler it names. */
function adminRoutes(modules: readonly { rel: string; source: string }[]) {
  const routes: Route[] = [];
  let registrations = 0;
  for (const { rel, source } of modules) {
    if (!/^src\/routes\/helpdesk\/admin-[^/]+\.routes\.ts$/.test(rel)) continue;
    const imported = new Map<string, string>();
    for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
      for (const name of m[1]!.split(",").map((s) => s.trim().replace(/^type\s+/, ""))) {
        if (name) imported.set(name, resolve(rel, m[2]!));
      }
    }
    registrations += [...source.matchAll(/\bfastify\.(get|post|put|patch|delete)\s*[<(]/g)].length;
    const call =
      /\bfastify\.(get|post|put|patch|delete)\s*(?:<[^(]*?>)?\(\s*"([^"]+)"[\s\S]*?,\s*(\w+),?\s*\);/g;
    for (const m of source.matchAll(call)) {
      const from = imported.get(m[3]!);
      routes.push({
        file: rel,
        method: m[1]!.toUpperCase(),
        path: m[2]!,
        handler: from ? `${from}::${m[3]!}` : `${rel}::${m[3]!}`,
      });
    }
  }
  return { routes, registrations };
}

/** Every node `from` reaches, itself included. */
function reachedFrom(callees: ReadonlyMap<string, ReadonlySet<string>>, from: string): Set<string> {
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length > 0) {
    for (const next of callees.get(queue.pop()!) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

const GRAPH = callGraph(MODULES);
const SOURCE = new Map(GRAPH.sites.map((s) => [s.node, s.source]));
const { routes: ROUTES, registrations: REGISTRATIONS } = adminRoutes(MODULES);

describe("every /admin/helpdesk handler reaches a conversation through findVisibleConversation", () => {
  it("finds every registration, and the handler of each — the rule is worthless on an empty scan", () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(6);
    expect(ROUTES.length, "a registration whose handler the scan could not read").toBe(
      REGISTRATIONS,
    );
    const unread = ROUTES.filter((route) => !SOURCE.has(route.handler)).map(
      (route) => `${route.method} ${route.path}: ${route.handler}`,
    );
    expect(unread, "a handler the graph does not hold").toEqual([]);
    expect(SOURCE.has(VISIBLE)).toBe(true);
  });

  it("no handler reaches the conversations' table except through the predicate", () => {
    const offenders = new Set<string>();
    for (const route of ROUTES) {
      for (const node of reachedFrom(GRAPH.callees, route.handler)) {
        const source = SOURCE.get(node) ?? "";
        if (node === VISIBLE || !TOUCHES.test(source) || PREDICATE.test(source)) continue;
        offenders.add(`${route.method} /admin/helpdesk${route.path} → ${node}`);
      }
    }
    expect(
      [...offenders].sort(),
      "a conversation read with no visibility predicate: load it with `findVisibleConversation`, " +
        "or AND `conversationWhere(scope)` / `conversationSql(scope)` into the query",
    ).toEqual([]);
  });

  it("every handler of a route that names a conversation reaches findVisibleConversation", () => {
    const missing = ROUTES.filter((route) => route.path.includes(":id"))
      .filter((route) => !reachedFrom(GRAPH.callees, route.handler).has(VISIBLE))
      .map((route) => `${route.method} /admin/helpdesk${route.path} → ${route.handler}`);
    expect(
      missing,
      "a handler that takes a conversation id and never resolves it through " +
        "`findVisibleConversation` answers for a conversation the caller may not see",
    ).toEqual([]);
  });
});
