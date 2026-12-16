import { describe, expect, it } from "vitest";
import { readSourceWithoutComments, sourceFiles } from "./org-scope-predicates.js";

/**
 * A paged read's `total` describes the page's own set (#900, AC4).
 *
 * `listOwnPosts` resolved the list contract's filter, handed it to the page and
 * then called an unfiltered `countUgcPostsForUser`: a narrowed request got three
 * rows and a total of thirty, and a client paging on that total walks off the
 * end of the set. The same defect was sitting in `listEntryVersionsForAdmin`,
 * unreported, and this rule is what found it.
 *
 * ## Measured before it was written
 *
 * The tree has **38** places that pair a list with a count. They fall into two
 * shapes, and the rule has a clause for each rather than one clause that fits
 * neither:
 *
 * - **The repository shape (30 of them).** `prisma.X.findMany({ where, … })`
 *   beside `prisma.X.count({ where })`, in one `Promise.all` or
 *   `$transaction`. Safe because the sharing is *visible* — the same identifier
 *   appears twice, two lines apart. Clause 2 keeps it that way.
 * - **The service shape.** Two NAMED repository calls, whose filters are
 *   invisible at the pairing site. Both defects lived here. Clause 1 says that
 *   if the list was handed a filter, the count must be handed it too.
 *
 * ## The distinction the risk note asked for, and why it needs no exemptions
 *
 * A count that legitimately describes a different set — a badge reading "3
 * unread of 40" — is not a paged read's total and must not be confused with
 * one. The tree already distinguishes them structurally, in
 * `me-dashboard.service.ts`: `listUserNotificationsPage` returns its OWN total
 * beside its rows, and `countUnreadNotifications` is a separate number with a
 * separate name. The list there carries no filter, so clause 1 never looks at
 * it.
 *
 * That is worth recording, because the alternative was a rule with an exemption
 * list: **no exemptions were needed.** An allow-list is where a rule goes to
 * die, and every legitimate case here is already outside the predicate rather
 * than inside it holding a note. If a future badge does need to sit in a
 * filtered pair, give the count its own name in the destructuring — the
 * repo's own answer — rather than adding a row here.
 */

/** A `Promise.all([…])` or `$transaction([…])` body. */
const CONCURRENT = /(?:Promise\.all|\$transaction)\(\[([\s\S]{0,900}?)\]\)/g;

/** A named call — `listFoo(…)`, not `prisma.foo.findMany(…)`. */
const NAMED_LIST = /(?<!\.)\b(?:list|find)[A-Z]\w*\(([\s\S]*?)\)(?:,|\s*\])/;
const NAMED_COUNT = /(?<!\.)\b(count[A-Z]\w*)\(([^()]*)\)/g;

/** `prisma.<model>.findMany(` / `prisma.<model>.count(` — paired BY MODEL. */
const INLINE_CALL = /prisma\.(\w+)\.(findMany|count)\(\{/g;

/**
 * The `where:` expression of one inline call, read with balanced braces.
 *
 * 🔴 A regex cannot do this, and the first version of this rule proved it: a
 * `where: { userId, createdAt: { gte: since } }` truncated at the first comma,
 * and the rule reported `activity-feed.service.ts` for a pair that is correct.
 * That file holds TWO pairs in one block — login attempts and audit rows — so
 * the artefact was compounded by comparing every count against the first list.
 * Hence the model in the key, and a scanner here.
 */
function whereExpr(source: string, openBrace: number): string | null {
  let depth = 0;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{" || ch === "[" || ch === "(") depth++;
    else if (ch === "}" || ch === "]" || ch === ")") {
      depth--;
      if (depth === 0) return null; // the call closed without a `where:`
    } else if (depth === 1 && source.startsWith("where:", i)) {
      let j = i + "where:".length;
      let inner = 0;
      let out = "";
      for (; j < source.length; j++) {
        const c = source[j]!;
        if (c === "{" || c === "[" || c === "(") inner++;
        else if (c === "}" || c === "]" || c === ")") {
          if (inner === 0) break;
          inner--;
        } else if (c === "," && inner === 0) break;
        out += c;
      }
      return out.trim().replace(/\s+/g, " ");
    }
  }
  return null;
}

interface Offence {
  file: string;
  why: string;
}

function offencesIn(file: string, source: string): Offence[] {
  const out: Offence[] = [];
  for (const block of source.matchAll(CONCURRENT)) {
    const body = block[1] ?? "";

    // --- clause 1: a filtered named list beside an unfiltered named count ---
    const list = NAMED_LIST.exec(body);
    if (list && /\bfilter:/.test(list[1] ?? "")) {
      for (const count of body.matchAll(NAMED_COUNT)) {
        if (!/\bfilter:/.test(count[2] ?? "")) {
          out.push({
            file,
            why: `\`${count[1]}\` is paired with a list that was handed \`filter:\` and was not`,
          });
        }
      }
    }

    // --- clause 2: inline prisma calls whose `where` differs, PER MODEL ---
    const byModel = new Map<string, { findMany?: string; count?: string }>();
    for (const call of body.matchAll(INLINE_CALL)) {
      const model = call[1]!;
      const expr = whereExpr(body, call.index + call[0].length - 1);
      if (expr === null) continue;
      const seen = byModel.get(model) ?? {};
      seen[call[2] as "findMany" | "count"] ??= expr;
      byModel.set(model, seen);
    }
    for (const [model, { findMany, count }] of byModel) {
      if (findMany === undefined || count === undefined) continue;
      if (findMany === count) continue;
      out.push({
        file,
        why: `\`${model}.count({ where: ${count} })\` does not share the page's \`${findMany}\``,
      });
    }
  }
  return out;
}

describe("a paged read's total describes the page's own set", () => {
  it("never counts a wider set than it pages", () => {
    const offences = sourceFiles().flatMap((file) =>
      offencesIn(file, readSourceWithoutComments(file)),
    );

    expect(
      offences.map((o) => `${o.file} — ${o.why}`),
      "build the page and its total from ONE `where`. The repository shape keeps " +
        "them side by side (`findMany({ where })` + `count({ where })`); the service " +
        "shape returns both from one call, as `listUserNotificationsPage` and " +
        "`listUgcPostsForUser` do. A count that deliberately describes a DIFFERENT " +
        "set is not a page's total — give it its own name and let the list return " +
        "the total, rather than pairing it with a filtered read",
    ).toEqual([]);
  });

  /*
   * 🔴 The positive control. This rule's population is the thing most likely to
   * rot: a predicate that silently stops matching reports an empty list, which
   * is indistinguishable from a clean tree. So the pairs are counted, and the
   * count is pinned with its members' shape rather than only its size.
   */
  it("still sees the pairs it was measured against", () => {
    let concurrent = 0;
    let withACount = 0;
    for (const file of sourceFiles()) {
      for (const block of readSourceWithoutComments(file).matchAll(CONCURRENT)) {
        concurrent++;
        if (/\bcount[A-Z]\w*\(|\.count\(/.test(block[1] ?? "")) withACount++;
      }
    }
    expect(concurrent, "the block predicate matches nothing — the rule is blind").toBeGreaterThan(
      80,
    );
    expect(withACount, "no list/count pair is in scope — the rule is blind").toBeGreaterThan(25);
  });
});
