/**
 * The scan behind `test/unit/where-composition.test.ts` (#694).
 *
 * It lives beside the test rather than inside it so the merge request's audit
 * table is produced by THIS code. A table written by reading the same files a
 * second time is a second opinion, and the one that disagreed would be the one
 * nobody ran.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = new URL("../../", import.meta.url).pathname;

function sourceFiles(dir = join(REPO_ROOT, "src")): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sourceFiles(path);
    return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
  });
}

/**
 * Every key a list contract can put into the `where` it hands back.
 *
 * Read from `list-query.ts` and from the contracts themselves, because a typed
 * list here would be a claim about that file rather than a reading of it — and
 * the claim would stay true-looking after the file changed.
 */
export function contractEmittableKeys(): Set<string> {
  const keys = new Set<string>();
  const listQuery = readFileSync(join(REPO_ROOT, "src/utils/list-query.ts"), "utf8");
  // The tiebreaker lands under its own name; `id` unless a contract renames it.
  const tiebreaker = listQuery.match(/const tiebreaker = def\.tiebreaker \?\? "(\w+)"/)?.[1];
  if (tiebreaker) keys.add(tiebreaker);
  // Ownership, as its own ANDed clause (#560).
  if (/where\.AND = owned/.test(listQuery)) keys.add("AND");
  for (const path of sourceFiles()) {
    for (const match of readFileSync(path, "utf8").matchAll(/dateRanges:\s*\[([^\]]*)\]/g)) {
      for (const column of match[1]!.split(",")) {
        const name = column.trim().replace(/['"]/g, "");
        if (name) keys.add(name);
      }
    }
  }
  // Any contract that renames its tiebreaker names the column here too.
  for (const path of sourceFiles()) {
    for (const match of readFileSync(path, "utf8").matchAll(/tiebreaker:\s*"(\w+)"/g)) {
      keys.add(match[1]!);
    }
  }
  return keys;
}

/** Top-level members of an object literal, with nesting preserved inside each. */
function members(literal: string): string[] {
  const inner = literal.slice(1, -1);
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const character of inner) {
    if ("{[(".includes(character)) depth += 1;
    if ("}])".includes(character)) depth -= 1;
    if (character === "," && depth === 0) {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += character;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** The object literal enclosing `offset`, as text. */
function enclosingLiteral(source: string, offset: number): string {
  let open = offset;
  while (open > 0 && source[open] !== "{") open -= 1;
  let depth = 0;
  for (let end = open; end < source.length; end += 1) {
    if (source[end] === "{") depth += 1;
    else if (source[end] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, end + 1);
    }
  }
  return source.slice(open);
}

/**
 * The keys a spread contributes, when they can be established from the source.
 *
 * `...whereForOrg(scope, id)` is not opaque in any useful sense: the function
 * returns one literal with one key, and treating it as unknown would flag every
 * organisation-scoped repository in the codebase — a guard nobody can act on,
 * which is how a rule stops being read. `null` means genuinely unknown, and in
 * practice the fragments that stay unknown are the ones carrying a CONTRACT's
 * output: exactly the ones this rule is about.
 */
function fragmentKeys(spread: string, source: string): string[] | null {
  const conditional = spread.match(/^\.\.\.\s*\(?[^?]*\?([\s\S]*)$/);
  if (conditional) return [...conditional[1]!.matchAll(/([A-Za-z_]\w*)\s*:/g)].map((m) => m[1]!);
  const call = spread.match(/^\.\.\.\s*\(?\s*(?:await\s+)?([A-Za-z_]\w*)\s*\(/);
  if (call) return returnedKeys(call[1]!, source);
  return null;
}

/** The top-level keys of the single literal `name` returns, here or anywhere. */
function returnedKeys(name: string, source: string): string[] | null {
  for (const text of [source, ...sourceFiles().map((path) => readFileSync(path, "utf8"))]) {
    const at = text.search(new RegExp(String.raw`function ${name}\b`));
    if (at === -1) continue;
    const returned = text.slice(at).match(/return\s*(\{[\s\S]*?\n\s*\};)/);
    if (!returned) continue;
    const keys: string[] = [];
    for (const part of members(returned[1]!.replace(/;$/, ""))) {
      const key = part.match(/^([A-Za-z_]\w*)\s*:/)?.[1];
      if (key) keys.push(key);
      else if (part.startsWith("...")) {
        const inner = fragmentKeys(part, text);
        if (inner === null) return null;
        keys.push(...inner);
      }
    }
    return keys;
  }
  return null;
}

export interface Site {
  key: string;
  file: string;
  line: number;
  /** Keys the site writes at the same level as the spread. */
  keys: string[];
  /** Spreads whose key set could not be established — a contract's, in practice. */
  opaque: string[];
  /** Keys contributed by the spreads whose key set COULD be established. */
  fromFragments: string[];
}

/**
 * Every place a contract-shaped fragment is spread into a predicate.
 *
 * A fragment is contract-shaped when it is a `where` destructured from a list
 * contract, or a parameter typed `Prisma.<Model>WhereInput` whose name says it
 * is a filter. Both are how a contract's output actually travels: services
 * destructure it, repositories receive it.
 */
export function spreadSites(): Site[] {
  const sites: Site[] = [];
  for (const path of sourceFiles()) {
    const source = readFileSync(path, "utf8");
    const file = path.slice(REPO_ROOT.length);
    const names = new Set<string>();
    for (const match of source.matchAll(/const\s*\{([^}]*)\}\s*=\s*\w*[Cc]ontract\.resolve\(/g)) {
      for (const part of match[1]!.split(",")) {
        const [from, to] = part.split(":").map((piece) => piece.trim());
        if (from === "where") names.add(to ?? "where");
      }
    }
    for (const match of source.matchAll(
      /(\w*[Ff]ilter\w*|\w*[Ww]here\w*|bounds)\??\s*:\s*Prisma\.\w+WhereInput/g,
    )) {
      names.add(match[1]!);
    }
    // One hop through an alias, and it is not a nicety: `listClaimQueue` reads
    // `const contractWhere = filter.where ?? {}` and spreads THAT, so a scan
    // that only knew the two shapes above walked straight past the site this
    // rule was asked about. Found by answering the breakdown's question —
    // "would the derivation have named it?" — with a probe rather than a guess.
    for (const name of [...names]) {
      for (const match of source.matchAll(
        new RegExp(String.raw`const\s+(\w+)\s*=\s*(?:\w+\.)?${name}\b`, "g"),
      )) {
        names.add(match[1]!);
      }
    }
    for (const name of names) {
      const spread = new RegExp(
        String.raw`\.\.\.\s*(?:\(\s*)?((?:\w+\.)?${name})\s*(?:\?\?\s*\{\s*\}|as\s+[\w.<>[\]]+)?\s*\)?\s*(?=[,}])`,
        "g",
      );
      for (const match of source.matchAll(spread)) {
        const literal = enclosingLiteral(source, match.index!);
        const parts = members(literal);
        const keys = parts
          .filter((part) => !part.startsWith("..."))
          .map((part) => part.match(/^([A-Za-z_]\w*)\s*:/)?.[1])
          .filter((key): key is string => key !== undefined);
        // Every spread OTHER than the one that put this site in the corpus.
        // Each is asked for its keys; the ones that cannot answer are what
        // "invisible at the site" means.
        const opaque: string[] = [];
        const fromFragments: string[] = [];
        for (const other of parts.filter(
          (part) => part.startsWith("...") && !part.includes(match[1]!),
        )) {
          const resolved = fragmentKeys(other, source);
          if (resolved === null) opaque.push(other.split("\n")[0]!.trim());
          else fromFragments.push(...resolved);
        }
        sites.push({
          key: `${file}:${match[1]}`,
          file,
          line: source.slice(0, match.index).split("\n").length,
          keys,
          opaque,
          fromFragments,
        });
      }
    }
  }
  return sites;
}

/**
 * Why a site is unsafe, or nothing at all.
 *
 * Two ways to collide, and only two. Either something the site writes — a key of
 * its own, or a key from a fragment whose keys are known — is a key a contract
 * can emit; or a SECOND fragment's keys could not be established, so two
 * invisible key sets are being merged and nothing here can say they are
 * disjoint.
 *
 * Exported with the scan beside it so the merge request's audit table is
 * produced by THIS code. A table written by reading the same files a second
 * time is a second opinion, and the one that disagreed would be the one nobody
 * ran.
 */
export function verdictFor(site: Site, emittable: Set<string>): string[] {
  const reasons: string[] = [];
  const collides = [...new Set([...site.keys, ...site.fromFragments])].filter((key) =>
    emittable.has(key),
  );
  if (collides.length > 0) {
    reasons.push(
      "writes `" + collides.join("`, `") + "` beside the fragment — a contract emits that key",
    );
  }
  if (site.opaque.length > 0) {
    reasons.push(
      `merges a second fragment whose keys are invisible here: ${site.opaque.join(" · ")}`,
    );
  }
  return reasons;
}
