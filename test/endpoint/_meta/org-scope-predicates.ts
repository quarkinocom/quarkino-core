/**
 * How a read of an organisation-scoped model declares that it took the
 * organisation into account — shared by the two rules that ask the question.
 *
 * Lives here rather than in `organization-scope-reads.test.ts` because
 * `organization-scope-parent-reads.test.ts` (#688) needs exactly these
 * predicates for the half of the corpus that rule never looked at, and
 * importing a `.test.ts` for a helper runs its whole suite a second time — the
 * same reasoning that put `functionBlocks` next door.
 *
 * ## Why this is a MOVE and not a second copy
 *
 * #688 exists because a guard measured an empty corpus and its green was read
 * as coverage. Answering it with a second, independently-written
 * `organizationAware` would be the same disease one level up: two
 * implementations that agree today, and a guard against divergence that can
 * only see divergence which has already happened. There is one predicate, both
 * rules import it, and `organization-scope-parent-reads.test.ts` asserts by
 * NAME that the callers are the two it should be — a count would say "two" when
 * the two are the wrong two.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type { Fn } from "./function-blocks.js";

export const REPO_ROOT = join(import.meta.dirname, "../../..");

/**
 * How a read declares that it has taken the organisation into account.
 *
 * The HELPER, not a mention of `organizationId`. An earlier version of this
 * rule accepted the identifier anywhere in the function, which meant a read
 * could add an unused `organizationId?: string` parameter and pass — the exact
 * "a parameter is not a control" defect T33.3c had to add a second rule to
 * catch.
 */
export const CALLS_ORG_HELPER = /whereForOrg\(|sqlForOrg\(/;

/**
 * A `ScopedQuery`'s narrowing, as a value: `scope.where`, `params.scope?.sql`,
 * `context.scope.where`. It is always reached through a `.scope` accessor,
 * because that is the property `scopedQuery()` fills and the name every caller
 * in this codebase uses for it.
 */
export const SCOPE_VALUE = String.raw`[\w.]*\bscope\s*\??\.\s*(?:where|sql)\b`;

/**
 * The second legitimate form of narrowing (#680): the function does not build
 * the organisation predicate, it **receives one already folded in and applies
 * it**.
 *
 * Each pattern is a position in which the value is actually **used to build the
 * query** — spread into a `where`, assigned as one, handed to the function that
 * builds one, or interpolated into the raw SQL. Accepting the parameter is not
 * the property: a check that could not tell the two apart would be worse than
 * the regex it replaces, because it would have passed `listEntries` before #679
 * too, while looking thorough.
 *
 * Matched a LINE at a time rather than over the whole block. Over a block,
 * `\([^()]*` will happily start at a parenthesis twenty lines above and reach a
 * mention that is doing nothing — the widening that turns this back into
 * "mentions an organisation somewhere", which is what it must never become.
 */
export const APPLIES_RECEIVED_SCOPE: RegExp[] = [
  // `...(params.scope?.where ?? {})`, `{ id, ...scope.where }`
  new RegExp(String.raw`\.\.\.\s*\(?\s*${SCOPE_VALUE}`),
  // `where: prepared.scope?.where ?? {}`
  new RegExp(String.raw`\bwhere\s*:\s*${SCOPE_VALUE}`),
  // `orderWhere(context.filters, context.scope.where)`, `clauses.push(params.scope.sql)`
  new RegExp(String.raw`\(\s*[^()]*${SCOPE_VALUE}`),
  // Prisma.sql`… ${scope.sql} …`
  new RegExp(String.raw`\$\{\s*${SCOPE_VALUE}`),
];

/** How `withoutComments` should treat the space the comments occupied. */
export interface CommentOptions {
  /** Replace comment text with spaces instead of deleting it, so lines and offsets hold. */
  blank?: boolean;
}

/**
 * A block with its comments removed, so a claim in prose cannot satisfy a rule.
 *
 * 🔴 **A scanner, because the two-pass regex could be opened by a comment
 * (#831, W7.26).** It used to be one `replace` stripping block comments
 * followed by another stripping line comments, and the ORDER is the defect:
 * the block pass runs first, so a slash-star written inside a line comment or a
 * string literal opens a comment nobody opened, and everything up to the next
 * star-slash anywhere in the file leaves the sweep.
 *
 * Measured rather than supposed — three files and **124 lines** of `src/`,
 * including the whole body of `updateRedirect` (33 code lines, a
 * `prisma.redirect.findUnique`, a `prisma.redirect.update` and an audit call),
 * invisible to every rule here because a comment two lines above it says *an
 * exact rule edited into a slash-star path*. Swapping the two passes does not fix
 * it either: a `//` inside a string (`"https://…"`) then eats the rest of its
 * line, and `src/` is full of URLs.
 *
 * So this walks the source once, tracking the three contexts in which a `/`
 * does not begin a comment: a quoted string, a template literal (including its
 * `${…}` substitutions, which can hold further templates), and a regular
 * expression literal.
 *
 * Comment text is deleted by default, which is what the two-pass version did.
 * `{ blank: true }` replaces it with spaces instead, keeping every newline and
 * every offset, for the rules that report a LINE NUMBER — a finding nobody can
 * locate is a finding nobody acts on.
 */
export function withoutComments(source: string, options: CommentOptions = {}): string {
  const out: string[] = [];
  const drop = (text: string) => {
    if (options.blank) out.push(text.replace(/[^\n]/g, " "));
  };
  // The stack of enclosing template literals. An entry is the brace depth the
  // substitution we are inside started at; an empty stack means ordinary code.
  const templates: number[] = [];
  let braces = 0;
  let previous = "";
  let index = 0;

  while (index < source.length) {
    const char = source[index]!;
    const pair = source.slice(index, index + 2);

    if (pair === "//") {
      const end = source.indexOf("\n", index);
      const stop = end === -1 ? source.length : end;
      drop(source.slice(index, stop));
      index = stop;
      continue;
    }
    if (pair === "/*") {
      const end = source.indexOf("*/", index + 2);
      const stop = end === -1 ? source.length : end + 2;
      drop(source.slice(index, stop));
      index = stop;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = endOfString(source, index, char);
      out.push(source.slice(index, end));
      index = end;
      previous = char;
      continue;
    }
    if (char === "`") {
      const end = endOfTemplateText(source, index + 1);
      out.push(source.slice(index, end));
      index = end;
      // Ended by its own backtick, or by a `${` that hands control back here.
      if (source[end - 1] === "$" && source[end] === "{") {
        templates.push(braces);
        out.push("{");
        index = end + 1;
        braces += 1;
      }
      previous = "`";
      continue;
    }
    if (char === "{") braces += 1;
    if (char === "}") {
      braces -= 1;
      if (templates.length > 0 && templates[templates.length - 1] === braces) {
        // The end of a `${…}`: what follows is template text again.
        templates.pop();
        const end = endOfTemplateText(source, index + 1);
        out.push(source.slice(index, end));
        index = end;
        if (source[end - 1] === "$" && source[end] === "{") {
          templates.push(braces);
          out.push("{");
          index = end + 1;
          braces += 1;
        }
        previous = "`";
        continue;
      }
    }
    if (char === "/" && startsARegex(source, index, previous)) {
      const end = endOfRegex(source, index);
      if (end > index) {
        out.push(source.slice(index, end));
        index = end;
        previous = "/";
        continue;
      }
    }
    out.push(char);
    if (!/\s/.test(char)) previous = char;
    index += 1;
  }
  return out.join("");
}

/**
 * What can precede a `/` that opens a regular expression. A division's left
 * operand ends in an identifier character, a `)` or a `]`, none of which are
 * punctuation here — so `a / b` stays a division and `.filter((x) => /re/)`
 * does not.
 */
const PUNCTUATION_BEFORE_A_REGEX = /^[(,=:[!&|?{};+\-*%~^<>]?$/;

/**
 * …and the keywords, which end in an identifier character and are the one case
 * where that is not a division: `return /re/.test(x)` is written sixteen times
 * in this repository. Reading it as a division scans the pattern as code, and a
 * pattern containing a slash-slash would then eat the rest of its line — the
 * same class of bug this scanner exists to remove.
 */
const KEYWORD_BEFORE_A_REGEX =
  /\b(?:return|typeof|instanceof|case|in|of|do|else|yield|await|void|delete|new|throw)$/;

function startsARegex(source: string, index: number, previous: string): boolean {
  if (PUNCTUATION_BEFORE_A_REGEX.test(previous)) return true;
  return KEYWORD_BEFORE_A_REGEX.test(source.slice(Math.max(0, index - 12), index).trimEnd());
}

/** The index just past the closing quote of the string starting at `open`. */
function endOfString(source: string, open: number, quote: string): number {
  let index = open + 1;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "\\") {
      index += 2;
      continue;
    }
    index += 1;
    if (char === quote || char === "\n") return index;
  }
  return source.length;
}

/**
 * The index just past the end of a run of template TEXT: either past its
 * closing backtick, or at the `{` of a `${` substitution — the caller tells the
 * two apart by looking at the character before.
 */
function endOfTemplateText(source: string, from: number): number {
  let index = from;
  while (index < source.length) {
    if (source[index] === "\\") {
      index += 2;
      continue;
    }
    if (source[index] === "`") return index + 1;
    if (source.slice(index, index + 2) === "${") return index + 1;
    index += 1;
  }
  return source.length;
}

/** The index just past a regular-expression literal, or `open` if it is not one. */
function endOfRegex(source: string, open: number): number {
  let index = open + 1;
  let inClass = false;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "\n") return open;
    if (char === "[") inClass = true;
    else if (char === "]") inClass = false;
    else if (char === "/" && !inClass) {
      index += 1;
      while (index < source.length && /[a-z]/.test(source[index]!)) index += 1;
      return index;
    }
    index += 1;
  }
  return open;
}

/** The Prisma read methods. A model is READ when one of these is called on its delegate. */
export const READ_METHODS =
  "findMany|findFirst|findUnique|findUniqueOrThrow|findFirstOrThrow|count|aggregate|groupBy";

/** `Claim` → `claim`, the delegate name on the Prisma client. */
export function delegateOf(model: string): string {
  return model[0]!.toLowerCase() + model.slice(1);
}

/** Does this block read rows of the model? */
export function readsModel(block: Fn, delegate: string): boolean {
  return new RegExp(`\\.${delegate}\\.(${READ_METHODS})`).test(block.source);
}

/**
 * Does this block build or apply an organisation predicate itself?
 *
 * This is narrowing **form 1** in #688's terms — the strongest of the three,
 * and the only one available to a model carrying its own organisation column.
 */
export function organizationAware(block: Fn): boolean {
  const code = withoutComments(block.source);
  if (CALLS_ORG_HELPER.test(code)) return true;
  return code
    .split("\n")
    .some((line) => APPLIES_RECEIVED_SCOPE.some((pattern) => pattern.test(line)));
}

/**
 * A file that could read a scoped model at all.
 *
 * `prisma.` OR a transaction client. The shortcut used to be `prisma.` alone,
 * and it skipped WHOLE FILES that read through `context.tx` — a corpus hole
 * rather than a missed exemption, and invisible because a rule that never
 * looks at a file reports nothing about it.
 */
export function couldReadAModel(source: string): boolean {
  return (
    source.includes("prisma.") || /\b(?:tx|db)\.\w+\.(?:find|count|aggregate|groupBy)/.test(source)
  );
}

/**
 * A message catalogue file: the kernel's under `src/i18n/messages/`, or a
 * module's in its own tree, `src/modules/<id>/messages/` (M72 T72.6). With a
 * locale, only that locale's domain files. A rule that read one of the two
 * places would lose a module's keys from its population, and a rule that
 * counted the other as code would find every module key "named" by its own
 * catalogue.
 */
export function isCatalogueFile(path: string, locale?: string): boolean {
  const match = /(?:^|\/)src\/(?:i18n|modules\/[a-z_]+)\/messages\/(?:([a-z-]+)\/)?[^/]+\.ts$/.exec(
    path,
  );
  return match !== null && (locale === undefined || match[1] === locale);
}

/**
 * Every hand-written source file — not one repository per model.
 *
 * T33.5b's version resolved a single `*.repository.ts` per model by naming
 * convention. Six of the fifteen models had no file under that convention, so
 * the rule skipped them outright; and a scoped model read from ANYWHERE else —
 * a dashboard repository, a report, a search provider — was never in scope at
 * all. The whole point of the rule is that a read added next week is caught,
 * and "next week's read" is rarely in the file the convention predicts.
 */
export function sourceFiles(dir = join(REPO_ROOT, "src"), out: string[] = []): string[] {
  if (dir === SRC_ROOT && out.length === 0) return (treeCache ??= walk(dir, []));
  return walk(dir, out);
}

function walk(dir: string, out: string[]): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    // `src/generated` is the Prisma client: machine-written, and its delegate
    // definitions would match every model in the schema.
    if (entry.isDirectory()) {
      if (entry.name !== "generated") walk(p, out);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(relative(REPO_ROOT, p));
    }
  }
  return out;
}

/**
 * The source tree, read once per test process (#1083's sibling finding).
 *
 * 🔴 These caches exist for one reason and it is worth stating, because a cache
 * in a fail-closed registry is the kind of thing that later looks like a
 * shortcut: **`callersOf` re-walked and re-read the whole tree for every
 * exemption.** 193 exemptions × 1505 files is roughly 290 000 file reads and
 * comment-strips per run, and the clause that does it measured **6143 ms**
 * against a 15 000 ms bound on an idle machine — it then timed out under the
 * load of the whole `_meta` directory, and these rules run inside the gate under
 * more load than that.
 *
 * Nothing the rules assert changes. The corpus is the same corpus; it is read
 * once instead of hundreds of times. The tree cannot change during a run — no
 * test writes to `src/`, and a sabotage sweep edits between runs, not inside one
 * — so a memo keyed on the path is the same answer the filesystem would give.
 *
 * If that stops being true, this is where it breaks: clear the caches rather
 * than reasoning about which rule read a stale file.
 */
const SRC_ROOT = join(REPO_ROOT, "src");
let treeCache: string[] | null = null;
const sourceCache = new Map<string, string>();
const strippedCache = new Map<string, string>();

/** Read a repo-relative path. */
export function readSource(file: string): string {
  let hit = sourceCache.get(file);
  if (hit === undefined) {
    hit = readFileSync(join(REPO_ROOT, file), "utf8");
    sourceCache.set(file, hit);
  }
  return hit;
}

/** `withoutComments(readSource(file))`, memoised — the per-file pair that dominated the cost. */
export function readSourceWithoutComments(file: string): string {
  let hit = strippedCache.get(file);
  if (hit === undefined) {
    hit = withoutComments(readSource(file));
    strippedCache.set(file, hit);
  }
  return hit;
}

/** `file.ts` from a repo-relative path. */
export function basename(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1);
}
