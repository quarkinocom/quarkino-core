import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { AppError } from "../../../src/utils/app-error.js";
import * as appErrors from "../../../src/utils/app-error.js";
import { layerDirs } from "../../helpers/source-layers.js";
import { withoutComments } from "./org-scope-predicates.js";

/**
 * Which `AppError` subclasses a route's handler chain can throw (#876 W7.6).
 *
 * The statuses a route author forgets are the ones produced BELOW the route:
 * `ValidationError` is a 422 by construction in `utils/app-error.ts`, and
 * `ConflictError` a 409, and both are thrown three or four files away from the
 * `response` map that has to declare them. Four issues — #914, #969, #973, #994
 * — are the same omission found by hand on four surfaces. This derives it.
 *
 * ## What the reach is, exactly
 *
 * A **function-level** walk. From the handler named at the route's call site, it
 * resolves every called identifier through the module's imports (or to a
 * module-local function of the same name), and collects `new <Error>` in each
 * body it reaches, to a depth of ten.
 *
 * ## 🔴 What it cannot see — stated here rather than discovered later
 *
 * - **A branch it will not take.** The reach is structural: a `ValidationError`
 *   thrown in a helper's error path counts even if this route's arguments can
 *   never reach it. It over-approximates, deliberately, because a status hidden
 *   from the document costs a client more than one documented and rare.
 * - **A `try` that swallows.** Calls inside a `try` block are dropped, because
 *   `hrefIsNavigable` is the live case: it calls a validator that throws and
 *   returns `false` instead, which made every menu read look like a 422. The
 *   `catch` body is kept, so a handler that rethrows as another class is seen.
 *   A `try` that swallows SOME errors and rethrows others is read as swallowing
 *   all of them — the one direction where this UNDER-approximates.
 * - **A handler written inline.** 69 route registrations pass an arrow function
 *   rather than a named import; the reach starts at a name it can resolve, so
 *   those are invisible and are reported as unresolved rather than as clean.
 * - **A dynamic call** — `handlers[kind]()`, a method on a resolved provider, a
 *   callback passed in. The registries are the live shape: a provider's `send`
 *   is reached only if the route names it.
 * - **`export *`.** A name forwarded by `export { name } from` is followed to the
 *   function where it is written; one that arrives through `export * from` is
 *   not, and the walk stops at the file that forwards it.
 */

/**
 * The subclasses a route must declare when its reach can throw one.
 *
 * Not all of them: `NotFoundError`, `ForbiddenError` and `UnauthorizedError`
 * are on essentially every authenticated route and are already declared by the
 * shared plumbing, so demanding them would produce hundreds of findings about
 * nothing. These six are the ones a route author genuinely forgets.
 *
 * `ServiceUnavailableError` (#1098) is here because its 503 is something a
 * client must branch on — "this way to pay is not available, choose another".
 * `MisconfigurationError` is not: it is a 500, which every route can answer and
 * none declares, and a client does nothing with it but report it.
 */
const DECLARED_SUBCLASSES = [
  "ConflictError",
  "ValidationError",
  "UnsupportedMediaError",
  "MediaTooLargeError",
  "GoneError",
  "ServiceUnavailableError",
] as const;

/**
 * Subclass → the status it answers with, read from the CLASS.
 *
 * 🔴 This was a hand-written table and two of its five rows were wrong:
 * `UnsupportedMediaError` was recorded as 415 and `MediaTooLargeError` as 413,
 * from their NAMES, when both are 422 — `UnsupportedMediaError`'s own docblock
 * says why ("422 so the frontend can surface a field-level message"). A guard
 * whose whole claim is that it DERIVES the statuses a route must declare cannot
 * have a hand list at the bottom of it: it demanded declarations for two
 * statuses those services never produce, and — the half that matters — did not
 * demand the 422 they do. Constructing the class is the only reading that
 * cannot drift from it.
 */
export const THROWN_STATUS: Readonly<Record<string, string>> = Object.fromEntries(
  DECLARED_SUBCLASSES.map((name) => {
    const Ctor = (appErrors as Record<string, unknown>)[name] as new (first?: unknown) => AppError;
    // `{}` satisfies both shapes: an `AppErrorInit` with no overrides, and
    // `ValidationError`'s leading field map.
    return [name, String(new Ctor({}).statusCode)];
  }),
);

interface Target {
  file: string;
  name: string;
}

export interface SourceIndex {
  /** Absolute file → identifier → where it is defined. */
  imports: Map<string, Map<string, Target>>;
  /** Absolute file → function name → its source text. */
  blocks: Map<string, Map<string, string>>;
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (path.endsWith(".ts")) out.push(path);
  }
  return out;
}

const FUNCTION_START =
  /^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\(/gm;

/** Every module under `src`, with its imports resolved and its functions sliced. */
export function indexSource(repoRoot: string): SourceIndex {
  const files = walk(join(repoRoot, "src"));
  const imports = new Map<string, Map<string, Target>>();
  const blocks = new Map<string, Map<string, string>>();
  /** File → a name it re-exports → where that name is written. */
  const reexports = new Map<string, Map<string, Target>>();

  for (const file of files) {
    // 🔴 Comments blanked, not kept (M71 T71.8). A block runs from one function
    // to the next, so it held the next function's docblock too, and a call
    // written in that prose counted as a call: `createContentTypeDef` "reached"
    // `refuse` through the sentence above it, and a 422 nothing produces passed
    // `declared-status-reach` for two waves. Blanked rather than deleted, so
    // every offset and line stays where the file has it.
    const source = withoutComments(readFileSync(file, "utf8"), { blank: true });

    const bindings = new Map<string, Target>();
    for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+"([^"]+)"/g)) {
      if (!match[2]!.startsWith(".")) continue;
      const target = resolve(dirname(file), match[2]!.replace(/\.js$/, ".ts"));
      for (const raw of match[1]!.split(",")) {
        const part = raw.trim().replace(/^type\s+/, "");
        if (!part) continue;
        const [original, alias] = part.split(/\s+as\s+/).map((x) => x.trim());
        bindings.set(alias ?? original!, { file: target, name: original! });
      }
    }
    for (const match of source.matchAll(/import\s+(\w+)\s+from\s+"([^"]+)"/g)) {
      if (!match[2]!.startsWith(".")) continue;
      bindings.set(match[1]!, {
        file: resolve(dirname(file), match[2]!.replace(/\.js$/, ".ts")),
        name: "default",
      });
    }
    imports.set(file, bindings);

    const forwarded = new Map<string, Target>();
    for (const match of source.matchAll(/export\s+(?:type\s+)?\{([^}]+)\}\s+from\s+"([^"]+)"/g)) {
      if (!match[2]!.startsWith(".")) continue;
      const target = resolve(dirname(file), match[2]!.replace(/\.js$/, ".ts"));
      for (const raw of match[1]!.split(",")) {
        const part = raw.trim().replace(/^type\s+/, "");
        if (!part) continue;
        const [original, alias] = part.split(/\s+as\s+/).map((x) => x.trim());
        forwarded.set(alias ?? original!, { file: target, name: original! });
      }
    }
    if (forwarded.size > 0) reexports.set(file, forwarded);

    const starts = [...source.matchAll(FUNCTION_START)].map((m) => ({
      name: (m[1] ?? m[2])!,
      index: m.index,
    }));
    const byName = new Map<string, string>();
    for (let i = 0; i < starts.length; i++) {
      byName.set(
        starts[i]!.name,
        source.slice(starts[i]!.index, starts[i + 1]?.index ?? source.length),
      );
    }
    blocks.set(file, byName);
  }

  // A name imported from a file that only forwards it is the function where it
  // is written (M80 T80.2). A module's `public/index.ts` is such a file, and
  // without this every call through one ended at a file with no body: the reach
  // of whatever called it came back smaller, and looked cleaner, than it was.
  for (const bindings of imports.values()) {
    for (const [local, bound] of bindings) {
      let target = bound;
      for (let hops = 0; hops < 8; hops++) {
        const onward = reexports.get(target.file)?.get(target.name);
        if (!onward) break;
        target = onward;
      }
      if (target !== bound) bindings.set(local, target);
    }
  }

  return { imports, blocks };
}

/**
 * A body with its `try` blocks removed and its `catch`/`finally` kept.
 *
 * See the header: a call whose throw is swallowed cannot reach the client, and
 * the read path that renders a menu was the case that proved it.
 */
export function withoutTryBlocks(source: string): string {
  let out = "";
  let cursor = 0;
  while (cursor < source.length) {
    const at = source.indexOf("try", cursor);
    if (at === -1 || !/^try\s*\{/.test(source.slice(at, at + 8))) {
      out += source.slice(cursor);
      break;
    }
    out += source.slice(cursor, at);
    let depth = 0;
    let i = source.indexOf("{", at);
    for (; i < source.length; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    cursor = i + 1;
  }
  return out;
}

/** The error classes reachable from one function, as class names. */
export function reachableErrors(
  index: SourceIndex,
  file: string,
  name: string,
  seen = new Set<string>(),
  depth = 0,
): Set<string> {
  const key = `${file}::${name}`;
  if (depth > 10 || seen.has(key)) return new Set();
  seen.add(key);
  const raw = index.blocks.get(file)?.get(name);
  if (!raw) return new Set();
  const body = withoutTryBlocks(raw);

  const found = new Set<string>();
  for (const error of Object.keys(THROWN_STATUS)) {
    if (new RegExp(`new ${error}\\b`).test(body)) found.add(error);
  }
  const bindings = index.imports.get(file) ?? new Map<string, Target>();
  const local = index.blocks.get(file) ?? new Map<string, string>();
  for (const call of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    const called = call[1]!;
    if (called === name) continue;
    const target = bindings.get(called);
    if (target) {
      for (const e of reachableErrors(index, target.file, target.name, seen, depth + 1))
        found.add(e);
    } else if (local.has(called)) {
      for (const e of reachableErrors(index, file, called, seen, depth + 1)) found.add(e);
    }
  }
  return found;
}

/**
 * Whether a handler chain reads a MULTIPART body (#924, #1038).
 *
 * The same walk as {@link reachableErrors}, looking for the reads that hand the
 * request to `@fastify/multipart` — because the statuses that plugin aborts with
 * are produced before any handler runs, so nothing in the route file names them
 * and a hand-written list of "the upload routes" is a list somebody forgets to
 * add to.
 *
 * `try` blocks are NOT dropped here: a handler that catches its own parse error
 * still asked the parser to run, and the abort happens before the call returns.
 */
const MULTIPART_READS = /request\.(?:file|parts|files)\(|saveRequestFiles\(|isMultipart\b/;

export function readsMultipart(
  index: SourceIndex,
  file: string,
  name: string,
  seen = new Set<string>(),
  depth = 0,
): boolean {
  const key = `${file}::${name}`;
  if (depth > 10 || seen.has(key)) return false;
  seen.add(key);
  const body = index.blocks.get(file)?.get(name);
  if (!body) return false;
  if (MULTIPART_READS.test(body)) return true;
  const bindings = index.imports.get(file) ?? new Map<string, Target>();
  const local = index.blocks.get(file) ?? new Map<string, string>();
  for (const call of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    const called = call[1]!;
    if (called === name) continue;
    const target = bindings.get(called);
    if (target) {
      if (readsMultipart(index, target.file, target.name, seen, depth + 1)) return true;
    } else if (local.has(called) && readsMultipart(index, file, called, seen, depth + 1)) {
      return true;
    }
  }
  return false;
}

export interface RouteRegistration {
  /** Repo-relative route file. */
  file: string;
  verb: string;
  url: string;
  /** The identifier passed as the handler, or null for an inline arrow. */
  handler: string | null;
  /** The status codes the route's own `response:` map declares. */
  declared: Set<string>;
  /** Offset of the `fastify.<verb>(` in its file — which plugin a route is in. */
  at: number;
}

const VERB = /fastify\.(get|post|put|patch|delete)\b/g;

function objectAt(text: string, key: string, from: number, to: number): string | null {
  const at = text.indexOf(`${key}:`, from);
  if (at === -1 || at > to) return null;
  const open = text.indexOf("{", at);
  if (open === -1 || open > to) return null;
  let depth = 0;
  for (let i = open; i < to; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/** The body of an imported `export const <name> = { … }`, or null. */
function importedResponseMap(repoRoot: string, file: string, name: string): string | null {
  const source = readFileSync(file, "utf8");
  const match = source.match(
    new RegExp(`import\\s+(?:type\\s+)?\\{[^}]*\\b${name}\\b[^}]*\\}\\s+from\\s+"([^"]+)"`),
  );
  if (!match) return null;
  const target = resolve(dirname(file), match[1]!.replace(/\.js$/, ".ts"));
  let text: string;
  try {
    text = readFileSync(target, "utf8");
  } catch {
    return null;
  }
  const at = text.indexOf(`export const ${name} =`);
  if (at === -1) return null;
  const open = text.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

/** Every `fastify.<verb>(…)` registration in the routes layer, either layout, read textually. */
export function routeRegistrations(repoRoot: string): RouteRegistration[] {
  const out: RouteRegistration[] = [];
  for (const file of layerDirs(repoRoot, "routes").flatMap((dir) => walk(dir))) {
    const text = readFileSync(file, "utf8");
    const starts = [...text.matchAll(VERB)].map((m) => ({ verb: m[1]!, index: m.index }));
    for (let i = 0; i < starts.length; i++) {
      const start = starts[i]!.index;
      const end = starts[i + 1]?.index ?? text.length;
      const block = text.slice(start, end);
      const url = (block.match(/\(\s*\n?\s*"([^"]*)"/) ?? [])[1];
      if (url === undefined) continue;
      // `response: metadataResponses` — five routes name an IMPORTED map rather
      // than writing one, and reading only the literal form would report them
      // as declaring nothing at all.
      const named = block.match(/response:\s*([A-Za-z_$][\w$]*)\s*,/);
      const responses =
        (named ? importedResponseMap(repoRoot, file, named[1]!) : null) ??
        objectAt(text, "response", start, end) ??
        "";
      const declared = new Set<string>();
      for (const code of responses.matchAll(/(?:^|[\s{,])(\d{3})\s*:/g)) declared.add(code[1]!);
      // Spread maps (`...errors`) carry most of a file's 4xx in the nine route
      // files that keep one — and `fieldSetErrors` is IMPORTED rather than local,
      // which is why both spellings are resolved. Reading only the local one
      // reported five routes as undeclared while their map already had 409/422.
      for (const spread of responses.matchAll(/\.\.\.(\w+)/g)) {
        const name = spread[1]!;
        const local = text.match(new RegExp(`const ${name}\\s*=\\s*\\{([\\s\\S]*?)\\}`));
        const body = local?.[1] ?? importedResponseMap(repoRoot, file, name) ?? "";
        for (const code of body.matchAll(/(?:^|[\s{,])(\d{3})\s*:/g)) declared.add(code[1]!);
      }
      out.push({
        file: relative(repoRoot, file),
        verb: starts[i]!.verb.toUpperCase(),
        url,
        handler: (block.match(/,\s*(\w+),?\s*\)\s*;/) ?? [])[1] ?? null,
        declared,
        at: start,
      });
    }
  }
  return out;
}

/**
 * Every function a handler chain reaches, as `<absolute file>::<name>` (#1065).
 *
 * The same walk as {@link reachableErrors} and {@link readsMultipart}, returning
 * the nodes rather than a property of them — `operator-reach.test.ts` asks two
 * questions of one chain (does it reach an unscoped read, and does it narrow
 * anywhere), and walking twice would be two chances for the answers to be about
 * different graphs.
 *
 * `try` blocks are KEPT, unlike the error walk: a read inside a `try` still
 * runs, and it is the read that matters here, not whether its throw escapes.
 * The bounds in `error-reach.ts`'s header apply unchanged — an inline handler,
 * a dynamic call and a re-export barrel are all invisible.
 */
export function reachedFunctions(
  index: SourceIndex,
  file: string,
  name: string,
  seen = new Set<string>(),
  depth = 0,
): Set<string> {
  const key = `${file}::${name}`;
  if (depth > 12 || seen.has(key)) return seen;
  const body = index.blocks.get(file)?.get(name);
  if (!body) return seen;
  seen.add(key);
  const bindings = index.imports.get(file) ?? new Map<string, Target>();
  const local = index.blocks.get(file) ?? new Map<string, string>();
  for (const call of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
    const called = call[1]!;
    if (called === name) continue;
    const target = bindings.get(called);
    if (target) reachedFunctions(index, target.file, target.name, seen, depth + 1);
    else if (local.has(called)) reachedFunctions(index, file, called, seen, depth + 1);
  }
  return seen;
}

// --- the inverse question: what a route CAN answer (#1095) -----------------

/**
 * Every `AppError` subclass in `src`, with the status it answers — by
 * construction for the ones `app-error.ts` exports, by inheritance for a
 * subclass declared anywhere else (`MandateUnsupportedError extends
 * BadRequestError` is the live one).
 *
 * Wider than {@link THROWN_STATUS} on purpose. That map lists the classes a
 * route must DECLARE; this one lists every class that can PRODUCE a status,
 * because the inverse question fails the other way — a producer this misses is
 * a declaration it would call unanswerable.
 */
export function statusOfClasses(repoRoot: string): ReadonlyMap<string, number> {
  const known = new Map<string, number>();
  for (const [name, value] of Object.entries(appErrors)) {
    if (typeof value !== "function" || name === "AppError") continue;
    try {
      const instance: unknown = new (value as new (first?: unknown) => unknown)({});
      if (instance instanceof appErrors.AppError) known.set(name, instance.statusCode);
    } catch {
      // Not constructible from `{}` — not an error class this reads.
    }
  }
  const declared = walk(join(repoRoot, "src")).flatMap((file) => [
    ...readFileSync(file, "utf8").matchAll(/\bclass\s+(\w+)\s+extends\s+(\w+)/g),
  ]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [, child, parent] of declared) {
      const status = known.get(parent!);
      if (status !== undefined && !known.has(child!)) {
        known.set(child!, status);
        grew = true;
      }
    }
  }
  return known;
}

/** Every three-digit status written into a `.code(…)`, a `.status(…)` or a `statusCode:`. */
function literalStatuses(body: string): number[] {
  const out: number[] = [];
  for (const call of body.matchAll(/\.(?:code|status)\(([^)]*)\)/g)) {
    for (const digits of call[1]!.matchAll(/\b[1-5]\d\d\b/g)) out.push(Number(digits[0]));
  }
  for (const property of body.matchAll(/\bstatusCode:\s*([1-5]\d\d)\b/g)) {
    out.push(Number(property[1]));
  }
  return out;
}

/**
 * The statuses a handler chain can ANSWER with — an over-approximation (#1095).
 *
 * The inverse of {@link reachableErrors}, and built to fail the opposite way.
 * W7.6's reach may miss a producer and the cost is a declaration it did not
 * demand; here a missed producer is a declaration reported as unanswerable,
 * which is a person deleting a branch a client needs. So everything that could
 * produce a status counts:
 *
 * - `try` blocks are KEPT (`reachedFunctions`, not `withoutTryBlocks`). A throw
 *   a `catch` swallows is still a producer to this, because telling a swallow
 *   from a partial rethrow is the judgement the header of this file says the
 *   walk cannot make.
 * - Every `AppError` subclass in `src`, not the six W7.6 demands.
 * - A literal status in `reply.code(ok ? 200 : 503)`, `.status(…)` or a
 *   `statusCode:` property — the readiness probe's 503 is the live case.
 *
 * It inherits the walk's other blind spots (a dynamic call, a method on a
 * resolved object, a barrel), and those are the cases a finding has to be
 * reviewed for; the guard's header says so.
 */
export function answerableStatuses(
  index: SourceIndex,
  classes: ReadonlyMap<string, number>,
  file: string,
  name: string,
): Set<number> {
  const found = new Set<number>();
  for (const key of reachedFunctions(index, file, name)) {
    const [owner, fn] = key.split("::") as [string, string];
    const body = index.blocks.get(owner)?.get(fn) ?? "";
    for (const [error, status] of classes) {
      if (new RegExp(`\\bnew ${error}\\b`).test(body)) found.add(status);
    }
    for (const status of literalStatuses(body)) found.add(status);
  }
  return found;
}
