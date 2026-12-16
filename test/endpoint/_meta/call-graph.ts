/**
 * A textual call graph over modules, keyed on FUNCTIONS (#1309).
 *
 * Lives here rather than in the cache scan that first needed it so its
 * predicate can be tested on fixtures (`test/unit/call-graph.test.ts`): a
 * sabotage that let method calls back into the graph left the scan green on
 * the tree, because the tree is not where the difference shows. Same reasoning
 * as `function-blocks.ts` next door.
 *
 * ## Why functions and not names
 *
 * The graph it replaces was keyed on bare names and read `x.find(` as a call
 * to every function named `find`. Through `find`, `get` and `has`, three
 * cache busts were each reached by about 2 980 of src's 7 440 functions, so a
 * rule asking "does this write reach the bust" was satisfied by almost any
 * write. #1308 found the same bridge through a free function (`notify`) and
 * renamed it; this is the fix for the shape rather than the instance.
 *
 * So a FREE call is resolved to the function its module declares or imports
 * under that name, through `export { } from` and `export * from`, and a call
 * that resolves to nothing (a parameter, a local, a built-in, a package's
 * export) is no edge. A MEMBER call (`x.name(`, `x?.name(`) is no edge at all:
 * the text cannot type its receiver, and every guess at it is a bridge.
 *
 * The literature's name for the old graph is field-based: ACG (Feldthaus et
 * al., "Efficient Construction of Approximate Call Graphs for JavaScript IDE
 * Services", ICSE 2013) keys a property call by the property's name alone.
 * Jelly (github.com/cs-au-dk/jelly) resolves through the module system, which
 * is what this does for free calls. Typing receivers with the TypeScript
 * compiler would recover member calls, at the cost of a program build per run.
 *
 * ## Bounds
 *
 * A dynamic import, a callback and a registry's dispatch (`action.run(`) are
 * not seen. A module's `default` is not followed: nothing in src
 * default-exports a function a write calls.
 */

import { functionBlocks } from "./function-blocks.js";

/** A module as the graph reads it: its repo-relative path and its code. */
export interface GraphModule {
  rel: string;
  /** The source with its comments removed (`withoutComments`). */
  source: string;
}

export interface GraphSite {
  rel: string;
  name: string;
  source: string;
  /** The site as the graph knows it: `src/x/y.ts::name`, never a bare name. */
  node: string;
}

export interface CallGraph {
  sites: GraphSite[];
  /** A node → the nodes it calls. */
  callees: ReadonlyMap<string, ReadonlySet<string>>;
  /** A node → the nodes that call it. */
  callers: ReadonlyMap<string, ReadonlySet<string>>;
}

interface ModuleLinks {
  /** A local name → the module and the name it is imported under. */
  imports: Map<string, { from: string; name: string }>;
  /** An exported name → the module and the name it is re-exported from. */
  reexports: Map<string, { from: string; name: string }>;
  /** The modules `export * from` hands on whole. */
  stars: string[];
}

/** `./x.js` from `src/a/b.ts` → `src/a/x.ts`; null for a package. */
function moduleAt(rel: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const dir = rel.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === ".") continue;
    else if (part === "..") dir.pop();
    else dir.push(part);
  }
  return dir.join("/").replace(/\.js$/, ".ts");
}

/** `a`, `a as b`, `type a` → `[imported, local]`. */
function specifiers(list: string): [string, string][] {
  const out: [string, string][] = [];
  for (const spec of list.split(",")) {
    const [imported, local] = spec
      .replace(/^\s*type\s+/, "")
      .split(/\s+as\s+/)
      .map((s) => s.trim());
    if (imported) out.push([imported, local ?? imported]);
  }
  return out;
}

function linksOf(module: GraphModule): ModuleLinks {
  const links: ModuleLinks = { imports: new Map(), reexports: new Map(), stars: [] };
  const { rel, source } = module;
  // `import type { … }` binds no function, and the pattern skips it: the
  // brace must follow `import` or a default binding directly.
  for (const m of source.matchAll(/\bimport\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    const from = moduleAt(rel, m[2]!);
    if (!from) continue;
    for (const [name, local] of specifiers(m[1]!)) links.imports.set(local, { from, name });
  }
  for (const m of source.matchAll(/\bexport\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    const from = moduleAt(rel, m[2]!);
    if (!from) continue;
    for (const [name, exported] of specifiers(m[1]!)) links.reexports.set(exported, { from, name });
  }
  for (const m of source.matchAll(/\bexport\s*\*\s*from\s*"([^"]+)"/g)) {
    const from = moduleAt(rel, m[1]!);
    if (from) links.stars.push(from);
  }
  return links;
}

/** A free call: a name not preceded by `.`, `?.` or another identifier character. */
const FREE_CALL = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g;

/** The call graph of these modules, both ways. */
export function callGraph(modules: readonly GraphModule[]): CallGraph {
  const sites: GraphSite[] = [];
  // The names a module binds to its own functions, each to its site's node.
  // Not an object literal's callback property (`run: async () => …`): a
  // property is not a binding, and `run(` elsewhere in the file is not a call
  // to it.
  const declared = new Map<string, Map<string, string>>();
  const links = new Map<string, ModuleLinks>();

  for (const module of modules) {
    const taken = new Set<string>();
    const own = new Map<string, string>();
    for (const block of functionBlocks(module.source)) {
      // Two blocks of one name in one module (the callback properties of two
      // `define*` calls, say) are two nodes: merged, one's bust would answer
      // for the other's write.
      let node = `${module.rel}::${block.name}`;
      for (let n = 2; taken.has(node); n += 1) node = `${module.rel}::${block.name}#${n}`;
      taken.add(node);
      sites.push({ rel: module.rel, name: block.name, source: block.source, node });
      if (!/^\s+[\w$]+\s*:/.test(block.source) && !own.has(block.name)) own.set(block.name, node);
    }
    declared.set(module.rel, own);
    links.set(module.rel, linksOf(module));
  }

  // The function a module exports under `name`, followed through re-exports
  // (the barrels in `payments/providers`, `fields`, `coupon/rules`), or null.
  const exported = (rel: string, name: string, seen = new Set<string>()): string | null => {
    const own = declared.get(rel);
    const onward = links.get(rel);
    if (seen.has(rel) || !own || !onward) return null;
    seen.add(rel);
    const node = own.get(name);
    if (node) return node;
    const next = onward.reexports.get(name) ?? onward.imports.get(name);
    if (next) return exported(next.from, next.name, seen);
    for (const star of onward.stars) {
      const found = exported(star, name, seen);
      if (found) return found;
    }
    return null;
  };

  // The function a free call `name(` in this module names: the module's own
  // function of that name, or the one it imports under it.
  const calleeOf = (rel: string, name: string): string | null => {
    const own = declared.get(rel)?.get(name);
    if (own) return own;
    const imported = links.get(rel)?.imports.get(name);
    return imported ? exported(imported.from, imported.name) : null;
  };

  const callees = new Map<string, Set<string>>();
  const callers = new Map<string, Set<string>>();
  for (const site of sites) {
    const out = new Set<string>();
    for (const m of site.source.matchAll(FREE_CALL)) {
      const callee = calleeOf(site.rel, m[1]!);
      if (!callee || callee === site.node) continue;
      out.add(callee);
      (callers.get(callee) ?? callers.set(callee, new Set()).get(callee)!).add(site.node);
    }
    callees.set(site.node, out);
  }
  return { sites, callees, callers };
}

/** Every node that reaches `target`, transitively, `target` included. */
export function reachersOf(graph: CallGraph, target: string): Set<string> {
  const set = new Set([target]);
  const queue = [target];
  while (queue.length > 0) {
    for (const caller of graph.callers.get(queue.pop()!) ?? []) {
      if (set.has(caller)) continue;
      set.add(caller);
      queue.push(caller);
    }
  }
  return set;
}
