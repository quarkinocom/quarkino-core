import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import {
  getCachedRedirect,
  setCachedRedirect,
  type CachedRedirect,
} from "../../lib/cache/redirect-cache.js";
import { normalisePath } from "./url-path.js";
import {
  expandRedirectTarget,
  expandedTargetIsSafe,
  matchRedirectPattern,
  parseRedirectPattern,
  MAX_PATTERN_RULES,
  type RedirectPattern,
} from "./redirect-pattern.js";
import type { RedirectTargetKind } from "./redirect-target.js";
import { loadAddressRules, matchAddressRules, type AddressRule } from "./address-rules.js";

/**
 * Serving a redirect (M47 T47.1d).
 *
 * Three properties, and each one is about cost or about not looping:
 *
 * **It runs on the 404 path only.** A request that matched a route never comes
 * near this code, so a redirect table costs a successful request exactly
 * nothing. That is T47.1d AC3 and it is a structural property rather than an
 * optimisation: the lookup is inside the not-found handler, which by definition
 * only runs when nothing else matched.
 *
 * **It caches both answers.** Most 404s are not redirects — a scanner asking
 * for `/wp-login.php` a thousand times must not put a thousand queries behind
 * itself — so a miss is cached too.
 *
 * **It bounds the walk.** Loop detection at write time is defeated by two edits
 * that are individually fine: A→B and B→C are both legal, and adding C→A closes
 * a ring nobody's single write created. `MAX_CHAIN_DEPTH` is the belt to that
 * brace — resolution stops and serves the 404 rather than looping, and says so
 * loudly enough that somebody fixes the ring.
 *
 * ## M65 T65.1 — patterns, and what they were not allowed to cost
 *
 * A pattern rule matches a whole moved section. It is a SECOND, ordered pass
 * that runs only when the exact lookup has missed (D65.1), which is what keeps
 * all three properties above intact:
 *
 * - the exact table is still a keyed lookup on `sourcePath`, tried first, so an
 *   exact rule and a pattern that both match resolve to the exact one;
 * - this still runs on the 404 path only, so a successful request still costs
 *   nothing — patterns did not move the lookup earlier;
 * - the pattern rules are read ONCE per resolution and reused across hops, and
 *   the read is bounded by `MAX_PATTERN_RULES` rather than by the size of the
 *   redirect table.
 *
 * The miss cache needed no new mechanism and one new REASON to exist: adding a
 * pattern turns an unknown number of already-cached misses into matches, and
 * there is no key to invalidate because the paths it now covers are not known
 * (D65.2). `bustRedirects` was already blunt — every redirect write drops the
 * whole cache — and this is the case that makes the bluntness load-bearing
 * rather than merely tidy.
 */

/**
 * How many hops resolution will follow.
 *
 * Five, because a chain longer than that is a mistake rather than a design:
 * writes COLLAPSE chains (T47.1c), and every rule of a changed path pattern
 * leads to the address of today (#304), so the longest honest walk is a page
 * renamed, its type moved, and the page renamed again: three steps, and the
 * look at the last address that finds nothing more. One is left for a collapse
 * racing a concurrent write. Small enough that a ring is cheap to detect.
 */
export const MAX_CHAIN_DEPTH = 5;

export interface ResolvedRedirect {
  target: string;
  statusCode: number;
}

/**
 * Find where this path should send somebody, or `null`.
 *
 * Returns `null` for anything that is not a live redirect — no row, a disabled
 * one (AC6), a chain that ran too deep (AC2) — because the caller's next move
 * is the same in every case: serve the 404.
 */
export async function resolveRedirect(rawPath: string): Promise<ResolvedRedirect | null> {
  const path = normalisePath(rawPath);
  if (!path) return null;

  const cached = await getCachedRedirect(path);
  // `undefined` is "not cached"; `null` is a cached miss and is an answer.
  if (cached !== undefined) {
    // An answer from the cache is still a hit on the rule (F-414): the counter
    // is buffered, so counting here costs a map write and no query.
    for (const id of cached?.ids ?? []) countHit(id);
    return cached ? { target: cached.target, statusCode: cached.statusCode } : null;
  }

  const resolved = await walk(path);
  await setCachedRedirect(path, resolved);
  for (const id of resolved?.ids ?? []) countHit(id);
  return resolved ? { target: resolved.target, statusCode: resolved.statusCode } : null;
}

/**
 * Follow the chain, bounded.
 *
 * `seen` catches a ring inside the depth budget and the budget catches
 * everything else; both are needed, because a ring of two is not a chain of
 * four and only one of the two checks notices each.
 */
async function walk(path: string): Promise<CachedRedirect | null> {
  const seen = new Set<string>([path]);
  let current = path;
  let last: CachedRedirect | null = null;
  // The rules this answer passed through, so a cached answer can count them (F-414).
  const hops: string[] = [];
  // Read lazily and at most once, then reused for every hop: a chain of three
  // must not be three scans of the same rule table.
  let rules: PatternRule[] | null = null;
  let addresses: AddressRule[] | null = null;

  for (let hop = 0; hop < MAX_CHAIN_DEPTH; hop += 1) {
    const exact = await prisma.redirect.findUnique({
      where: { sourcePath: current },
      select: {
        id: true,
        target: true,
        targetKind: true,
        statusCode: true,
        enabled: true,
        matchKind: true,
      },
    });

    let row: MatchedRedirect | null;
    // A disabled rule is ABSENT (F-416): it neither answers nor shadows. It used
    // to stop the walk, so a page's old address stayed dead behind a rule
    // somebody had switched off, and the patterns beneath it were silenced too.
    if (exact && exact.matchKind === "exact" && exact.enabled) {
      row = {
        id: exact.id,
        target: exact.target,
        targetKind: exact.targetKind,
        statusCode: exact.statusCode,
      };
    } else {
      // Only now, and only for the hops that missed (D65.1). `exact` may hold a
      // PATTERN row here — a request for the literal path `/old/*` finds the
      // rule by its unique key — and it is ignored, because a pattern's source
      // is a rule rather than a path anybody can visit.
      rules ??= await loadPatternRules();
      const matched = matchPatternRules(rules, current);
      // An operator's own rule wins, one that must not be followed included.
      if (matched === "refused") return last;
      row = matched;
      if (!row) {
        // Last: an address a type or a vocabulary had under an earlier pattern (#304).
        addresses ??= await loadAddressRules();
        const moved = await matchAddressRules(addresses, current);
        row = moved ? { ...moved, targetKind: "internal" } : null;
      }
    }
    // Nothing matched, exactly or by rule: the 404 is the answer.
    if (!row) return last;

    hops.push(row.id);
    last = { target: row.target, statusCode: row.statusCode, ids: [...hops] };

    // An external target ends the chain by definition — we do not own the next
    // hop and must not pretend to resolve it.
    if (row.targetKind !== "internal") return last;

    const next = normalisePath(row.target);
    if (!next) return last;
    if (seen.has(next)) {
      // A ring that no single write created. Serving the 404 is the only safe
      // answer; the alert is what gets it fixed.
      logger.error(
        { path, ring: [...seen, next] },
        "redirect ring detected at resolution — serving 404; a chain was built that cannot be followed",
      );
      return null;
    }
    seen.add(next);
    current = next;
  }

  // The depth cap, reached without terminating. Same answer as a ring: refuse
  // rather than guess, and say so.
  logger.error(
    { path, maxDepth: MAX_CHAIN_DEPTH },
    "redirect chain exceeded the maximum depth at resolution — serving 404",
  );
  return null;
}

// --- The pattern pass (M65 T65.1) ------------------------------------------

/** What either pass hands back: enough to serve one hop and to count it. */
interface MatchedRedirect {
  id: string;
  target: string;
  targetKind: string;
  statusCode: number;
}

/** A pattern rule, parsed once per resolution rather than once per hop. */
interface PatternRule {
  id: string;
  source: string;
  pattern: RedirectPattern;
  target: string;
  targetKind: string;
  statusCode: number;
}

/**
 * Every enabled pattern rule, in its declared order.
 *
 * `take` is the same cap the write path enforces, and it is here as well on
 * purpose: a limit checked only at the write it guards holds until somebody
 * writes another way, and the thing being protected — the cost of the 404 path
 * — is not the write path's to lose.
 *
 * The order is `sortOrder` then `createdAt`. The tiebreak matters: two rules
 * an operator left at the same order must still resolve the same way on every
 * instance and after every restart, and "whatever the planner returned" does
 * not.
 */
async function loadPatternRules(): Promise<PatternRule[]> {
  const rows = await prisma.redirect.findMany({
    where: { matchKind: "pattern", enabled: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: { id: true, sourcePath: true, target: true, targetKind: true, statusCode: true },
    take: MAX_PATTERN_RULES,
  });

  patternRowsRead += rows.length;

  const rules: PatternRule[] = [];
  for (const row of rows) {
    try {
      rules.push({
        id: row.id,
        source: row.sourcePath,
        pattern: parseRedirectPattern(row.sourcePath),
        target: row.target,
        targetKind: row.targetKind,
        statusCode: row.statusCode,
      });
    } catch {
      // The write path refuses a pattern it cannot parse, so this is an
      // out-of-band write. Skipping it is the only safe reading: a rule nobody
      // can parse is a rule nobody can predict.
      logger.error(
        { source: row.sourcePath },
        "redirect pattern rule could not be parsed at resolution — skipping it",
      );
    }
  }
  return rules;
}

/**
 * First match wins, in the declared order (T65.1 AC 3).
 *
 * 🔒 The capture is a substring of a request path a stranger chose, so the
 * expanded target goes back through the validator every stored target passed —
 * see `expandedTargetIsSafe`. A rule whose expansion is refused serves the 404
 * and says so, rather than falling through to the next rule: an operator whose
 * pattern can be steered off-site needs to fix that rule, not have a lower one
 * quietly answer for it.
 */
function matchPatternRules(
  rules: readonly PatternRule[],
  path: string,
): MatchedRedirect | "refused" | null {
  for (const rule of rules) {
    patternEvaluations += 1;
    const capture = matchRedirectPattern(rule.pattern, path);
    if (capture === null) continue;

    const target = expandRedirectTarget(rule.target, capture);
    if (!expandedTargetIsSafe(rule.target, target, rule.targetKind as RedirectTargetKind)) {
      logger.error(
        { path, source: rule.source, target: rule.target },
        "redirect pattern expanded to a target the open-redirect validator refuses — serving 404",
      );
      return "refused";
    }
    return { id: rule.id, target, targetKind: rule.targetKind, statusCode: rule.statusCode };
  }
  return null;
}

/**
 * Two numbers, because T65.1 AC 9 is about two different costs.
 *
 * `patternRowsRead` is how many ROWS the pattern query returned, and it is the
 * one that answers the acceptance criterion: "bounded by the rule count and not
 * by the redirect table's size". `patternEvaluations` is how many rules were
 * tested against a path, which is what bounds the work per hop.
 *
 * 🔴 They are separate because measuring only the second one is measuring the
 * wrong thing, and this was found by breaking the code rather than by reading
 * it. Deleting `matchKind: "pattern"` from the query — so it reads the WHOLE
 * redirect table — left the evaluation count unchanged at six, because every
 * exact row fails to parse as a pattern and is dropped before it is ever
 * evaluated. The sabotage passed, the query had become a full-table read, and
 * the only assertion watching it could not see the difference.
 */
let patternRowsRead = 0;
let patternEvaluations = 0;

/** Test seam: how many rows the pattern query has returned. */
export function patternRowsLoaded(): number {
  return patternRowsRead;
}

/** Test seam: how many pattern rules have been evaluated against a path. */
export function patternRuleEvaluations(): number {
  return patternEvaluations;
}

/** Test seam: reset both counters. */
export function clearPatternRuleEvaluations(): void {
  patternRowsRead = 0;
  patternEvaluations = 0;
}

// --- Hit counting, off the request path ------------------------------------

/**
 * Pending hit counts, flushed in batches (T47.1d AC5).
 *
 * A synchronous `UPDATE ... SET hit_count = hit_count + 1` per request would
 * put a write — and a row lock — behind every visit to a popular moved page,
 * which is exactly the traffic a redirect exists to serve. So hits accumulate
 * here and land periodically. The count is a MEASUREMENT: losing a few on an
 * unclean shutdown costs nothing anybody can name, and that is what makes the
 * trade obviously right rather than merely convenient.
 */
const pending = new Map<string, number>();

/** How many distinct redirects may be pending before a flush is forced. */
const FLUSH_AT_ENTRIES = 100;

function countHit(id: string): void {
  pending.set(id, (pending.get(id) ?? 0) + 1);
  if (pending.size >= FLUSH_AT_ENTRIES) {
    void flushRedirectHits().catch(() => {
      // Best-effort: a counter that cannot be written must not fail a redirect.
    });
  }
}

/**
 * Write the buffered counts.
 *
 * Called on a timer by the worker and forced by the tests, so the assertion
 * that this does NOT happen per request can be made against a real write count
 * rather than against a mock.
 */
export function flushRedirectHits(): Promise<number> {
  // One flush at a time. The timer's flush empties the buffer before it has
  // written a row, so a second caller that found the buffer empty used to
  // return while those rows were still on their way: the flush at shutdown
  // could finish before the counts it was waiting for were stored.
  const run = flushing.then(writeRedirectHits, writeRedirectHits);
  flushing = run.catch(() => 0);
  return run;
}

let flushing: Promise<number> = Promise.resolve(0);

async function writeRedirectHits(): Promise<number> {
  if (pending.size === 0) return 0;
  const batch = [...pending.entries()];
  pending.clear();

  let written = 0;
  for (const [id, count] of batch) {
    try {
      await prisma.redirect.update({ where: { id }, data: { hitCount: { increment: count } } });
      written += 1;
    } catch {
      // The redirect was deleted between the hit and the flush. Its count has
      // nowhere to go, which is the correct outcome.
    }
  }
  return written;
}

/**
 * How often the buffer is written out.
 *
 * Thirty seconds: a hit count is a measurement an operator reads in a list,
 * not a number anything is decided on, so half a minute of lag costs nothing —
 * and the interval bounds how many hits an unclean shutdown can lose.
 */
export const HIT_FLUSH_INTERVAL_MS = 30_000;

/**
 * Start the periodic flush, and return the way to stop it.
 *
 * In the API process rather than in the worker, and that is not an oversight:
 * the buffer is in THIS process's memory, so a queued job in another one would
 * have nothing to write. Each instance flushes its own, and the increments add
 * up in the database.
 *
 * The timer is `unref`'d so it can never hold the process open on shutdown.
 */
export function startRedirectHitFlusher(): () => Promise<void> {
  const timer = setInterval(() => {
    void flushRedirectHits().catch(() => {
      // Best-effort: a counter that cannot be written must not crash a process.
    });
  }, HIT_FLUSH_INTERVAL_MS);
  timer.unref();

  return async () => {
    clearInterval(timer);
    // One last write on the way out, so an orderly shutdown loses nothing.
    await flushRedirectHits().catch(() => 0);
  };
}

/** Test seam: how many hits are waiting to be written. */
export function pendingRedirectHits(): number {
  return [...pending.values()].reduce((sum, n) => sum + n, 0);
}

/** Test seam: drop what is buffered without writing it. */
export function clearPendingRedirectHits(): void {
  pending.clear();
}
