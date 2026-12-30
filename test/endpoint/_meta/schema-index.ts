import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { readSchemaSource } from "../../helpers/schema-source.js";
import { layerDirs } from "../../helpers/source-layers.js";

/**
 * One correct index of every exported schema, shared by the list-contract rules
 * (#531 pagination, #544 filtering).
 *
 * It replaces the regex both rules used to carry:
 *
 *     /export const (\w+Schema)\s*=\s*\{([\s\S]*?)\n\} as const;/g
 *
 * which scans forward for the next `\n} as const;` at column zero. A **one-line**
 * schema has no such terminator of its own, so it swallows the multi-line schema
 * that follows it and both are indexed as one entry under the first name:
 *
 *     export const zoneResponseSchema = { type: "object", … } as const;
 *     export const zoneListResponseSchema = {          // ← invisible
 *
 * Four schemas were being missed that way, three of them list responses
 * (`zoneListResponseSchema`, `rateListResponseSchema`, `myUgcListSchema`). All
 * three happen to carry their page metadata, so nothing was broken — but the
 * rule that exists to keep it that way was not looking at them, which is the
 * same defect M33 T33.5c found in the scoped-read rule: a guard reporting a
 * clean result over a corpus quietly smaller than the one it names.
 *
 * This walks braces instead, so a schema ends where it actually ends.
 *
 * It also keeps EVERY definition of a name rather than the last one. Eleven
 * schema names are declared in more than one file — `idParamsSchema` in eight,
 * and `rateListResponseSchema` in both `currency/currency.schemas.ts` and
 * `shipping/shipping.schemas.ts`, which is a list response. A name-keyed map
 * would silently answer for whichever file was walked last, so a rule could
 * check one schema and believe it had checked the other. Consumers ask a
 * question of all definitions and refuse to answer when they disagree.
 */

export interface IndexedSchema {
  name: string;
  /** Repo-relative path. */
  file: string;
  /** The literal's body, braces excluded. */
  body: string;
}

const OPEN_EXPORTED = /^export const (\w+Schema)\s*=\s*\{/gm;
const OPEN_ANY = /^(?:export )?const (\w+Schema)\s*=\s*\{/gm;

/**
 * The index of the matching `}` for the `{` at `start`, or -1.
 *
 * Quotes and comments are skipped so a brace inside a `description` string or a
 * commented-out block cannot end a schema early. Exported so a rule that slices
 * object literals uses this one rather than a second that skips less —
 * `list-contract-resolved.test.ts` had its own, and an apostrophe in a comment
 * ("a screen's default") opened a quote that swallowed the rest of the schema.
 */
export function matchBrace(source: string, start: number): number {
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const c = source[i]!;
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      i = source.indexOf("\n", i);
      if (i === -1) return -1;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < source.length; i++) {
        if (source[i] === "\\") i++;
        else if (source[i] === c) break;
      }
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/**
 * Whether to include the 115 schema constants that are NOT exported.
 *
 * They are row shapes — `auditLogSchema` inside `auditLogListResponseSchema` —
 * and which rules want them is not a matter of taste:
 *
 * A rule about **response envelopes** (pagination, filtering) should NOT. A 200
 * response has to be referenced by a route file, so it has to be exported;
 * including internals only adds row shapes whose arrays are compositions
 * belonging to the row, and 32 of them would need exemptions saying so.
 *
 * A rule about **fields** (#545's actor ids) MUST. An actor id lives on the row,
 * not on the envelope, and excluding internals made the actor rule see one
 * schema where there were eight.
 */
export interface IndexOptions {
  includeInternal?: boolean;
}

/** Every `const <name> = { … }` in one file, by name — the spread targets. */
const OPEN_OBJECT_CONST = /^(?:export )?const (\w+)\s*=\s*\{/gm;

/**
 * A spread of a bare local identifier: `...adminUgcPostProps,`.
 *
 * 🔴 The negative lookahead is load-bearing. `\b` alone matches the identifier
 * inside `...remarkSchema.properties` and stops before the dot, so the
 * substitution replaces the object and leaves `.properties` dangling on the
 * inlined body — which silently changed what `remarkWriteResponseSchema`
 * looked like and retired a live exemption as stale. A member expression is
 * left alone entirely; resolving one would mean evaluating the module.
 */
const LOCAL_SPREAD = /\.\.\.(\w+)(?![\w.])/g;

/**
 * How deep a spread chain is followed.
 *
 * Two is not a guess: the deepest chain in `src/models` today is a property set
 * spread into a row shape spread into an envelope. The bound is stated rather
 * than discovered, and a chain past it degrades to the unexpanded text — which
 * is what every consumer saw before this existed, so it cannot regress one.
 */
const MAX_SPREAD_DEPTH = 2;

/**
 * Inline same-file property-set spreads into a schema body.
 *
 * 🔴 Every rule built on this index reads a schema's TEXT, so a property set
 * factored into a sibling const is invisible to all of them. `adminUgcPostProps`
 * holds the `userId` that `actor-representation.test.ts` exists to find, and
 * `adminUgcPostSchema` — which spreads it — read as a schema with no actor id
 * at all. The refactor was innocent and the blind spot was total: the rule went
 * green because it could not see the property, which is the one way a
 * fail-closed rule cannot report on itself.
 *
 * SAME FILE only, and deliberately. `...paginationMetaProperties` comes from
 * `common.schemas.ts` and `isPaginated` matches that spread LITERALLY; resolving
 * across files would replace the marker it looks for with the properties it
 * stands for, which happens to be harmless today and is the kind of coupling
 * that stops being harmless silently. A cross-file property set is also
 * something a reader can follow, whereas a sibling twenty lines up is exactly
 * what gets forgotten.
 *
 * A member-expression spread (`...contract.queryProperties`) is left alone: it
 * is not a bare identifier and resolving it would mean evaluating the module.
 */
function expandSpreads(body: string, locals: Map<string, string>, depth = 0): string {
  if (depth >= MAX_SPREAD_DEPTH) return body;
  return body.replace(LOCAL_SPREAD, (whole, name: string) => {
    const target = locals.get(name);
    if (target === undefined || !isPropertySet(target)) return whole;
    return expandSpreads(target, locals, depth + 1);
  });
}

/**
 * Is this const a bag of PROPERTIES rather than a schema in its own right?
 *
 * A schema declares `type:` at its own top level; a property set is
 * `{ id: {…}, kind: {…} }` and declares nothing there. The distinction matters
 * because only one of the two is safe to inline textually: `remarkWriteResponse
 * Schema` is `{ ...remarkSchema, properties: { … } }`, and pasting a whole
 * schema in front of an overriding `properties` leaves a body with two of them
 * — which is correct JavaScript and a lie to every rule that reads the text.
 * That is not hypothetical; it retired a live exemption as stale on the first
 * attempt. A schema-level spread was never the blind spot anyway: the rules
 * already saw `remarkWriteResponseSchema` correctly.
 */
function isPropertySet(body: string): boolean {
  let depth = 0;
  let top = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < body.length; i++) {
        if (body[i] === "\\") i++;
        else if (body[i] === c) break;
      }
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (depth === 0) top += c;
  }
  return !/\btype\s*:/.test(top);
}

export function indexSchemas(
  repoRoot: string,
  options: IndexOptions = {},
): Map<string, IndexedSchema[]> {
  const out = new Map<string, IndexedSchema[]>();
  for (const file of layerDirs(repoRoot, "models").flatMap((dir) => walk(dir))) {
    const source = readSchemaSource(file);

    const locals = new Map<string, string>();
    for (const m of source.matchAll(OPEN_OBJECT_CONST)) {
      const brace = source.indexOf("{", m.index + m[0].length - 1);
      const end = matchBrace(source, brace);
      if (end === -1) continue;
      locals.set(m[1]!, source.slice(brace + 1, end));
    }

    const pattern = options.includeInternal ? OPEN_ANY : OPEN_EXPORTED;
    for (const m of source.matchAll(pattern)) {
      const brace = source.indexOf("{", m.index + m[0].length - 1);
      const end = matchBrace(source, brace);
      if (end === -1) continue;
      const name = m[1]!;
      const list = out.get(name) ?? out.set(name, []).get(name)!;
      const body = expandSpreads(source.slice(brace + 1, end), locals);
      list.push({ name, file: relative(repoRoot, file), body });
    }
  }
  return out;
}

/**
 * Does this response schema carry `total` / `page` / `pageSize`?
 *
 * Matched on a word boundary rather than at the start of a line: a schema
 * written on ONE line has its properties after `{ `, not after a newline, and
 * anchoring to line starts would miss it — the same shape as the bug this file
 * exists to fix. The looser match can in principle count a nested `total:`, and
 * that direction is the safe one: a false positive only pulls an extra route
 * into the filter rule's corpus, while a false negative drops a real list out
 * of BOTH rules silently.
 */
export function isPaginated(body: string): boolean {
  if (/\.\.\.paginationMetaProperties/.test(body)) return true;
  return /\btotal:/.test(body) && /\bpage:/.test(body) && /\bpageSize:/.test(body);
}

/**
 * Ask a yes/no question of every definition of `name`.
 *
 * `null` means the name is unknown OR its definitions disagree — the caller
 * must treat that as "cannot answer" and report it, never as a `false` that
 * looks like a clean result.
 */
export function agreeing(
  index: Map<string, IndexedSchema[]>,
  name: string,
  predicate: (body: string) => boolean,
): boolean | null {
  const found = index.get(name);
  if (!found || found.length === 0) return null;
  const answers = new Set(found.map((s) => predicate(s.body)));
  return answers.size === 1 ? [...answers][0]! : null;
}
