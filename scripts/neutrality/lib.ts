import { isAbsolute, relative, resolve } from "node:path";

/**
 * The neutrality scan (M69): which tracked files still carry a client's
 * identity, line by line.
 *
 * Pure over its inputs — a list of repository-relative paths and a reader — so
 * every rule is testable on an in-memory tree, and so the CLI decides alone what
 * is read. The CLI hands it `git ls-files`, which is the whole point of the
 * input's shape: an untracked file or an ignored one (`.env`, which holds real
 * secrets) is never in the list, so it is never opened.
 */

export interface Term {
  /** Printed with each hit. Never the term itself — the output is read in CI logs. */
  id: string;
  pattern: RegExp;
  reason: string;
  /** A string the pattern must match; the tests use it so no test spells a term. */
  sample: string;
  /**
   * Spellings an incident actually produced, each of which the pattern must
   * still catch. The guards this one replaced (#121, #529) named their shapes;
   * they are recorded here, as data, so narrowing a pattern fails a test.
   */
  history?: readonly string[];
}

export interface Exemption {
  /** A directory when it ends in `/`, otherwise exactly one file. */
  path: string;
  reason: string;
}

export interface Hit {
  path: string;
  /** 1-based; 0 for a hit in the path itself. */
  line: number;
  term: string;
  excerpt: string;
}

export interface Scan {
  hits: Hit[];
  /** Hits an exemption hid, per exemption — only counted when asked for. */
  suppressed: Map<Exemption, number>;
  filesRead: number;
  binarySkipped: number;
}

/** Enough of a line to recognise it by, and never more (AC10). */
export const EXCERPT_MAX = 160;

/** `git grep -I`'s rule: a NUL byte in the first 8000 bytes means binary. */
const BINARY_SNIFF = 8000;

export function isBinary(content: Buffer): boolean {
  const end = Math.min(content.length, BINARY_SNIFF);
  for (let i = 0; i < end; i++) if (content[i] === 0) return true;
  return false;
}

export function exemptionFor(
  path: string,
  exemptions: readonly Exemption[],
): Exemption | undefined {
  return exemptions.find((exemption) =>
    exemption.path.endsWith("/") ? path.startsWith(exemption.path) : path === exemption.path,
  );
}

/**
 * A repository-relative path as an absolute one inside `root`, or null when it
 * would leave the repository — an absolute path, or one that climbs out with
 * `..`. `git ls-files` never produces either; the check is here so that no
 * input can make the scanner read outside the tree (AC10).
 */
export function insideRepository(root: string, path: string): string | null {
  if (path === "" || isAbsolute(path)) return null;
  const absolute = resolve(root, path);
  const back = relative(root, absolute);
  if (back === "" || back.startsWith("..") || isAbsolute(back)) return null;
  return absolute;
}

/** The line around a match, cut to `EXCERPT_MAX` characters with the match kept in view. */
export function excerptOf(line: string, index: number, length: number): string {
  const text = line.trim();
  if (text.length <= EXCERPT_MAX) return text;
  const room = EXCERPT_MAX - 2; // an ellipsis may stand at either end
  const at = Math.max(0, index - (line.length - line.trimStart().length));
  const start = Math.min(Math.max(0, at - Math.floor((room - length) / 2)), text.length - room);
  const body = text.slice(start, start + room);
  return `${start > 0 ? "…" : ""}${body}${start + room < text.length ? "…" : ""}`;
}

/** Every occurrence of every term in one line, in order. */
export function matchesIn(
  line: string,
  terms: readonly Term[],
): { term: Term; index: number; length: number }[] {
  const found: { term: Term; index: number; length: number }[] = [];
  for (const term of terms) {
    const global = new RegExp(term.pattern.source, `${term.pattern.flags.replace("g", "")}g`);
    for (const match of line.matchAll(global)) {
      found.push({ term, index: match.index, length: match[0].length });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

/**
 * Scan `paths` with `read`. `read` returns null for anything it will not open
 * (a symlink, a directory, a file that vanished); the scanner never opens a
 * file itself.
 *
 * With `countSuppressed`, exempt files are read too, only to count what their
 * exemption hid — that is what `--explain` prints. Without it they are not
 * opened at all.
 */
export function scan(
  paths: readonly string[],
  read: (path: string) => Buffer | null,
  terms: readonly Term[],
  exemptions: readonly Exemption[],
  { countSuppressed = false }: { countSuppressed?: boolean } = {},
): Scan {
  const result: Scan = { hits: [], suppressed: new Map(), filesRead: 0, binarySkipped: 0 };
  // One pass over the whole file first: most files match nothing, and splitting
  // and normalising only the ones that do keeps the gate step inside its budget.
  const any = new RegExp(terms.map((term) => `(?:${term.pattern.source})`).join("|"), "iu");

  for (const path of paths) {
    const exemption = exemptionFor(path, exemptions);
    if (exemption && !countSuppressed) continue;

    const found: Hit[] = [];
    const normalisedPath = path.normalize("NFC");
    for (const match of matchesIn(normalisedPath, terms)) {
      found.push({ path, line: 0, term: match.term.id, excerpt: path });
    }

    const content = read(path);
    if (content !== null) {
      result.filesRead += 1;
      if (isBinary(content)) {
        result.binarySkipped += 1;
      } else {
        const text = content.toString("utf8").normalize("NFC");
        if (any.test(text)) {
          const lines = text.split("\n");
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!;
            for (const match of matchesIn(line, terms)) {
              found.push({
                path,
                line: i + 1,
                term: match.term.id,
                excerpt: excerptOf(line, match.index, match.length),
              });
            }
          }
        }
      }
    }

    if (exemption) {
      if (found.length > 0) {
        result.suppressed.set(exemption, (result.suppressed.get(exemption) ?? 0) + found.length);
      }
    } else {
      result.hits.push(...found);
    }
  }
  return result;
}

/**
 * Tracked images outside the places an image may live, sorted. A picture cannot
 * be scanned for a name, so where it sits is the whole rule (#1275).
 */
export function misplacedImages(
  paths: readonly string[],
  image: RegExp,
  homes: readonly Exemption[],
): string[] {
  return paths.filter((path) => image.test(path) && !exemptionFor(path, homes)).sort();
}
