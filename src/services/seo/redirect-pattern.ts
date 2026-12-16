import { hostOf, validateRedirectTarget, type RedirectTargetKind } from "./redirect-target.js";

/**
 * The restricted pattern a redirect rule may match on (M65 T65.1, #497).
 *
 * A moved section is one rule, not a row per URL. That is the whole of #497 —
 * and the shape of the rule is where the milestone's only real risk lives, so
 * D65.1a settled it before a line was written: **prefix, suffix, and exactly
 * one `*`.** Not a regular expression.
 *
 * ## Why not a regex, written down where the next person will ask
 *
 * Patterns are evaluated on the **404 path** — every request that matched no
 * route, which is every scanner probing for `/wp-login.php`. An
 * operator-authored regex there puts a catastrophically-backtracking pattern
 * ONE SAVE away from that path. They can write it by accident, and a scanner
 * will find it. That is a denial of service the shop writes for itself.
 *
 * The restricted syntax has **no runtime risk at all**, and this module is why:
 * a pattern is never compiled to anything. It is two strings and the match is
 * `startsWith` plus `endsWith`, which cannot backtrack because there is nothing
 * to backtrack over. No evaluation timeout is needed, because no pattern can be
 * slow — a bound is not required when the cost is structural.
 *
 * Widening this later is additive. Narrowing a regex after operators have
 * written them is not. So the metacharacters are refused at save with a message
 * naming the supported forms, rather than accepted and escaped: an operator who
 * typed `/old/(.*)` should be told the syntax, not have it silently mean
 * something else.
 *
 * ## The forms
 *
 * | rule | matches | capture |
 * | --- | --- | --- |
 * | `/old/*` → `/new/*` | `/old/anything` | `anything` |
 * | `/*.html` → `/*` | any path ending `.html` | the part before it |
 * | `/old/*` → `/somewhere` | `/old/anything` | discarded — a constant target |
 *
 * The replacement names the capture with `*` as well, mirroring the source. It
 * is deliberately NOT `$1`: there is exactly one capture, so a numbered
 * reference is a number that can only ever be one — and `$3` in a replacement
 * is then a silent no-op rather than a mistake. So `$1`, `$2`, `$3` are refused
 * outright with a message naming the form that works (T65.1 AC 8, read through
 * D65.1a, which reduced "capture groups" to exactly one).
 *
 * ## 🔒 The capture is attacker-controlled, and it is spliced into a URL
 *
 * Everything after `matchRedirectPattern` is handling a substring of a request
 * path a stranger chose. `expandRedirectTarget` is therefore not the end of the
 * story: the expanded target goes back through `validateRedirectTarget` — the
 * SAME validator every stored target passes — before anybody is sent to it. A
 * capture that turned `/new/*` into `//evil.example` or an external target into
 * a different host is refused at that point and the 404 is served instead.
 *
 * That check runs at resolution rather than only at save because the capture
 * does not exist at save time. It is the one part of this module that costs
 * anything on the request path, and it costs it only when a pattern matched.
 */

/** The one wildcard, in both the source and the replacement. */
export const PATTERN_WILDCARD = "*";

/**
 * How many pattern rules may exist.
 *
 * The pattern pass is an ordered scan, so its cost is the rule count — which
 * makes an unbounded rule table an unbounded scan on the 404 path, i.e. on the
 * traffic least worth spending anything on. A hundred is far past what a moved
 * section needs (the whole point of a pattern is that one rule replaces
 * thousands of rows) and small enough that the scan stays free.
 *
 * The resolver ALSO takes this many rows, so a rule table that grew past the
 * cap by some route this service did not see still cannot make the 404 path
 * slow. A limit enforced only at the write it guards is a limit that holds
 * until somebody writes another way.
 */
export const MAX_PATTERN_RULES = 100;

/** `exact` or `pattern`, and nothing else. */
export type RedirectMatchKind = "exact" | "pattern";

export const REDIRECT_MATCH_KINDS: readonly RedirectMatchKind[] = ["exact", "pattern"];

/** Why a pattern rule was refused, as a message-catalog key. */
export type RedirectPatternRefusal =
  | "redirect.pattern_no_wildcard"
  | "redirect.pattern_many_wildcards"
  | "redirect.pattern_metacharacter"
  | "redirect.pattern_capture_reference"
  | "redirect.pattern_target_wildcard_unmatched"
  | "redirect.pattern_wildcard_in_host"
  | "redirect.pattern_self_match"
  | "redirect.pattern_limit_reached"
  | "redirect.exact_source_has_wildcard";

/**
 * A refused pattern, carrying WHICH rule was broken and WHICH field to fix.
 *
 * The column travels with the reason for the same purpose the redirect target
 * validator's does: the API answers with the field an operator can change, and
 * the importer turns it into a cell error on that column rather than on the row.
 */
export class RedirectPatternError extends Error {
  constructor(
    readonly reason: RedirectPatternRefusal,
    readonly column: "sourcePath" | "target",
  ) {
    super(reason);
    this.name = "RedirectPatternError";
  }
}

/**
 * Regex metacharacters that have no business in a path.
 *
 * `.` and `-` are absent on purpose: they are ordinary characters in real URLs
 * (`/index.html`, `/spring-sale`) and refusing them would refuse the paths this
 * feature exists to move. Everything here is a character whose only reason to
 * appear is an operator writing a regular expression — which includes the
 * classic catastrophic-backtracking shapes, since every one of them needs at
 * least a `(`, a `+` or a `{`.
 *
 * Non-ASCII is deliberately NOT refused: `/کیف-چرم/*` is a legitimate rule on a
 * site whose slugs are Persian (M61 #459), and a wildcard is not a character
 * class.
 */
const FORBIDDEN_IN_PATTERN = /[\\^$|?+()[\]{}]/;

/** A `$1`-style capture reference, which this syntax does not have. */
const CAPTURE_REFERENCE = /\$\d/;

/**
 * A parsed pattern: everything before the wildcard, and everything after it.
 *
 * Two strings, which is the entire representation. There is no compiled form
 * and no cache of one, because there is nothing to compile.
 */
export interface RedirectPattern {
  readonly prefix: string;
  readonly suffix: string;
}

/**
 * Parse a pattern source, or refuse it.
 *
 * Throws rather than returning null so no caller can forget to check, and the
 * refusal names the rule rather than saying "invalid" — the difference between
 * an operator fixing their input and an operator opening a ticket.
 */
export function parseRedirectPattern(source: string): RedirectPattern {
  const first = source.indexOf(PATTERN_WILDCARD);
  if (first === -1) {
    throw new RedirectPatternError("redirect.pattern_no_wildcard", "sourcePath");
  }
  if (source.indexOf(PATTERN_WILDCARD, first + 1) !== -1) {
    throw new RedirectPatternError("redirect.pattern_many_wildcards", "sourcePath");
  }
  if (FORBIDDEN_IN_PATTERN.test(source)) {
    throw new RedirectPatternError("redirect.pattern_metacharacter", "sourcePath");
  }
  return { prefix: source.slice(0, first), suffix: source.slice(first + 1) };
}

/**
 * Does this path match, and if so what did the wildcard cover?
 *
 * Returns the capture — possibly empty — or `null` for no match. An empty
 * string is a real answer here (`/old/*` matches `/old/` before normalisation
 * strips the slash), so the two cannot be collapsed into one falsy value.
 *
 * The length test comes FIRST, and it is not an optimisation: without it a
 * prefix and a suffix that overlap in a short path would both match the same
 * characters and the capture would be computed from a negative length.
 */
export function matchRedirectPattern(pattern: RedirectPattern, path: string): string | null {
  const { prefix, suffix } = pattern;
  if (path.length < prefix.length + suffix.length) return null;
  if (!path.startsWith(prefix)) return null;
  if (!path.endsWith(suffix)) return null;
  return path.slice(prefix.length, path.length - suffix.length);
}

/** Put the capture where the replacement's wildcard is — or ignore it, if there is none. */
export function expandRedirectTarget(target: string, capture: string): string {
  const at = target.indexOf(PATTERN_WILDCARD);
  if (at === -1) return target;
  return target.slice(0, at) + capture + target.slice(at + 1);
}

/**
 * 🔒 Is the expanded target still the target that was validated?
 *
 * The stored target passed `validateRedirectTarget` when it was saved. The
 * EXPANDED one is a different string, built with a substring of a request path
 * a stranger chose, so it is put through the same validator again — not a
 * cheaper approximation of it, which would be a second implementation of the
 * open-redirect rule and therefore a second chance to get it wrong.
 *
 * The allow-list handed in is the stored target's OWN host and nothing else, so
 * the question the validator answers is exactly the one that matters here: did
 * the capture move this to a different site? For an internal target the list is
 * empty, because an internal target that expanded into an absolute URL has
 * already failed by being absolute.
 *
 * No settings are read: the host comes from the row. That is what keeps this
 * affordable on the 404 path.
 */
export function expandedTargetIsSafe(
  storedTarget: string,
  expanded: string,
  kind: RedirectTargetKind,
): boolean {
  const allowed = kind === "external" ? [hostOf(storedTarget) ?? ""] : [];
  try {
    const verdict = validateRedirectTarget(expanded, allowed);
    // The kind must not have changed either: an internal target that expanded
    // into an allow-listed absolute URL is still not what the operator wrote.
    return verdict.kind === kind;
  } catch {
    return false;
  }
}

/**
 * Everything a pattern rule must satisfy before it can be saved.
 *
 * One function, called by the admin service and by the importer, because a
 * second copy of these rules would be a second answer to "is this rule safe"
 * and the two would disagree the first time either changed.
 */
export function assertRedirectPatternRule(
  sourcePath: string,
  target: string,
  targetKind: RedirectTargetKind,
): void {
  const pattern = parseRedirectPattern(sourcePath);

  if (CAPTURE_REFERENCE.test(target)) {
    // T65.1 AC 8. There is one capture, so `$1` is a number that can only be
    // one and `$3` refers to a group that cannot exist — both are refused with
    // the same message, which names `*` as the form that works.
    throw new RedirectPatternError("redirect.pattern_capture_reference", "target");
  }

  const first = target.indexOf(PATTERN_WILDCARD);
  if (first !== -1 && target.indexOf(PATTERN_WILDCARD, first + 1) !== -1) {
    throw new RedirectPatternError("redirect.pattern_target_wildcard_unmatched", "target");
  }

  // 🔒 An external target's wildcard may only sit in the PATH. `https://ok.example*`
  // with a capture of `.evil.example/x` resolves to a different site entirely —
  // the capture would be writing the host. The authority is where the browser
  // decides where to go, so it must be entirely literal.
  if (targetKind === "external" && first !== -1 && first < authorityEnd(target)) {
    throw new RedirectPatternError("redirect.pattern_wildcard_in_host", "target");
  }

  // 🔴 T65.1 AC 5 — the discriminator between a correct implementation and a
  // plausible one. See `matchesItsOwnOutput`.
  if (targetKind === "internal" && matchesItsOwnOutput(pattern, target)) {
    throw new RedirectPatternError("redirect.pattern_self_match", "target");
  }
}

/**
 * An exact rule whose source carries a wildcard is a pattern somebody forgot to
 * declare.
 *
 * Refused rather than stored, because stored it is a redirect from the literal
 * path `/old/*` — which nothing will ever request. It would sit in the list
 * looking like a working rule for as long as anybody cared to look.
 */
export function assertExactRedirectSource(sourcePath: string): void {
  if (sourcePath.includes(PATTERN_WILDCARD)) {
    throw new RedirectPatternError("redirect.exact_source_has_wildcard", "sourcePath");
  }
}

/**
 * 🔴 Can this rule's output re-enter this rule without getting any shorter?
 *
 * `/old/*` → `/old/*-new` sends `/old/thing` to `/old/thing-new`, which the
 * same rule matches, which sends it to `/old/thing-new-new`. Write-time ring
 * detection cannot see this: it is not a ring BETWEEN rows, it is a fixed point
 * inside ONE rule, and there is no second row to walk to.
 *
 * ## Why this is decided algebraically rather than by trying a value
 *
 * The obvious implementation substitutes a probe capture and checks whether the
 * result still matches. It is wrong in one direction that matters: for the rule
 * `/a/*` → `/<capture>/b`, a probe of `PROBE` yields `/PROBE/b`, which does not
 * match — while a capture of `a/z` yields `/a/z/b`, which does. A probe answers
 * "does THIS value come back", and the question is "does ANY value come back".
 *
 * With one wildcard the general answer is small. The output is
 * `head + C + tail` for an arbitrary capture `C`, and it matches `prefix…suffix`
 * when the two ends line up. Since `C` may be as long as it likes, the
 * constraints it inherits — a required beginning and a required ending — never
 * conflict, so the two ends are decided independently:
 *
 * - the head: if it is at least as long as the prefix it must start with it;
 *   otherwise `C` supplies the rest, which it can do exactly when the prefix
 *   starts with the head.
 * - the tail: the same, mirrored.
 *
 * ## And then the half that separates a LOOP from a chain
 *
 * Coming back is not the same as never stopping, and refusing both would refuse
 * a rule people legitimately write. `/*.html` → `/<capture>` strips an
 * extension: its output can re-enter (`/a.html.html` → `/a.html` → `/a`) and it
 * stops every time, because each pass is strictly shorter.
 *
 * The next capture's LENGTH is `|head| + |C| + |tail| - |prefix| - |suffix|`, so
 * the change per pass is `(|head| - |prefix|) + (|tail| - |suffix|)` — a
 * constant, independent of the capture. Negative means every application
 * shortens the path, so the chain terminates and `MAX_CHAIN_DEPTH` bounds
 * whatever is left of it. Zero or positive means it never shortens, and that is
 * the loop.
 *
 * A replacement with no wildcard is the easy half: the output is one constant
 * string, so the question is whether the pattern matches that string — and if it
 * does, that path maps to itself forever.
 */
function matchesItsOwnOutput(pattern: RedirectPattern, target: string): boolean {
  const at = target.indexOf(PATTERN_WILDCARD);
  if (at === -1) return matchRedirectPattern(pattern, target) !== null;

  const head = target.slice(0, at);
  const tail = target.slice(at + 1);
  const { prefix, suffix } = pattern;

  const headLinesUp =
    head.length >= prefix.length ? head.startsWith(prefix) : prefix.startsWith(head);
  const tailLinesUp = tail.length >= suffix.length ? tail.endsWith(suffix) : suffix.endsWith(tail);
  if (!headLinesUp || !tailLinesUp) return false;

  const growthPerPass = head.length - prefix.length + (tail.length - suffix.length);
  return growthPerPass >= 0;
}

/**
 * Where the authority ends in an absolute URL — the first `/` after `scheme://`.
 *
 * A URL with no path at all (`https://ok.example`) is entirely authority, so
 * the answer is its length: any wildcard in it is in the host.
 */
function authorityEnd(target: string): number {
  const afterScheme = target.indexOf("//");
  if (afterScheme === -1) return target.length;
  const slash = target.indexOf("/", afterScheme + 2);
  return slash === -1 ? target.length : slash;
}
