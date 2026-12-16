import { BadRequestError } from "./app-error.js";

/**
 * A reorder request must be a PERMUTATION of what it reorders (#975).
 *
 * ## Why this is one function and not six
 *
 * This repository had eight reorder routes over six operations, and only two of
 * them — `reorderRows` and `arrangeBlocks` — refused a request that could not be
 * a permutation. The other four checked membership in one direction: every id
 * must belong here, but no sibling need appear and no id need appear once.
 *
 * That is not a smaller version of the same check. It is a different one:
 *
 * > a partially renumbered page is a corrupted one, and it is corrupted silently
 *
 * A reorder given a subset does not fail. It renumbers what it was handed and
 * leaves everything else at whatever position it held, so the result is an
 * ordering nobody authored, reported as 200, and the next read looks fine.
 *
 * ## The three conditions, and why the middle one is not decoration
 *
 * 🔴 There were TWO nearly-right versions in the tree, and the one three issues
 * (#881, #903, #936) name as the model to copy is the weaker of them.
 * `reorderBlocks` compared set sizes and membership:
 *
 * ```ts
 * existingIds.size === requested.size && [...requested].every((id) => existingIds.has(id))
 * ```
 *
 * Against three rows `{a,b,c}` that accepts `[a,a,b,c]` — **exactly the duplicate
 * shape #843 and #936 measured** — because the duplicate collapses in the Set and
 * the sizes still agree. It catches a duplicate only when the duplicate shrinks
 * the request below the existing size (`[a,a,b]`), which is the case an
 * off-by-one drag does not produce. So copying it would have reproduced the
 * defect on four new surfaces and left `reorderBlocks` itself uncorrected.
 *
 * `want.size === requested.length` is the condition that separates them, and it
 * is load-bearing: removing it reddens scenarios on every surface below.
 *
 * ## Where it is called from, and why that matters
 *
 * Inside the transaction that renumbers, against a sibling set read in the same
 * transaction. The four broken surfaces checked in the SERVICE and wrote in the
 * repository, which is a check-then-act: between the read and the write another
 * request can add a sibling, and a "total" reorder is then not total. Totality
 * is the whole point of the check, so it is taken where the write is.
 *
 * ## The refusal is typed
 *
 * `BadRequestError`, not a bare `Error`. Both correct surfaces threw `Error` and
 * their callers converted it with a catch-all — `reorderEntryBlocks` caught
 * EVERYTHING and called it `block.id_set_mismatch`, so a genuine database
 * failure reached the editor as their own bad input. A typed refusal means no
 * caller needs a catch-all for this case.
 *
 * ## Why the schema does not de-duplicate instead
 *
 * 🔴 `uniqueItems: true` on the five request bodies was written and then taken
 * back out. It refuses a duplicate earlier, names the field, and costs nothing —
 * and it makes `want.size === requested.length` **unreachable from any route**.
 * The one condition this function exists to add would then be dead code that
 * every endpoint test passes without exercising, protected by nothing, and the
 * next refactor deletes it with the suite green. A guard whose failure cannot be
 * reached is not a guard.
 *
 * It is also one property. "The ids are a permutation of what is here" is a
 * single thing an operator got wrong; splitting it across two layers gives them
 * `REQUEST_VALIDATION` for one third of it and `BAD_REQUEST` for the other two,
 * for the same mistake.
 *
 * What the schemas DO carry is `maxItems` and a per-item `maxLength` — bounds on
 * work and on input size, which are not part of this property and belong there.
 *
 * @param actual    the ids that exist at this level, in any order
 * @param requested the ids the caller sent, in the order they want
 * @param messageKey the surface's own refusal message — each endpoint keeps its
 *                   own wording, because "sibling" means something different on
 *                   a menu, a taxonomy and a spec form
 */
export function assertPermutation(
  actual: readonly string[],
  requested: readonly string[],
  messageKey: string,
): void {
  const have = new Set(actual);
  const want = new Set(requested);
  const same =
    have.size === want.size &&
    // No duplicate in the request: a Set hides one, and `[a,a,b,c]` over
    // `{a,b,c}` passes every other condition here.
    want.size === requested.length &&
    [...want].every((id) => have.has(id));
  if (!same) throw new BadRequestError({ messageKey });
}

/**
 * The position a newly created row takes among its siblings: one past the
 * highest that is already there, or `0` when there are none (#881, #903, #936).
 *
 * ## `count()` is the wrong arithmetic, and it is the one that was written
 *
 * 🔴 `prisma.specGroup.count({ where: { formId } })` was the create index on two
 * surfaces, and `type.fields.length` on a third. The number of siblings and one
 * past the highest index agree **only while nothing has ever been deleted**.
 * Create three, delete the first, create a fourth: the survivors sit at `1,2`,
 * the count is `2`, and the new row is written at `2` — a duplicate position,
 * produced by the code that exists to avoid one. The other surfaces wrote no
 * index at all and took the column default of `0`, so every sibling of a fresh
 * vocabulary tied and the order an editor saw was decided by `createdAt`.
 *
 * ## An aggregate, not a read of the siblings
 *
 * `_max` over the sibling scope is one indexed row, and every one of these
 * scopes has an index ending in `sortOrder`. Reading the siblings to take a
 * maximum in JavaScript would be a full scan of a vocabulary that is allowed a
 * thousand terms, for one integer.
 *
 * ## Read-then-write is a check-then-act, so it takes a lock
 *
 * 🔴 Measured, not assumed: six creates fired at one form in parallel through
 * the endpoint produced positions `[0,0,0,0,4,5]`. Every aggregate that ran
 * before the first insert committed saw the same maximum. This is not a
 * theoretical window — it is what an admin clicking twice, or any seeding
 * script, actually gets.
 *
 * So the scope is serialised with `pg_advisory_xact_lock`, the idiom this
 * codebase already uses in `wallet.repository.ts` and
 * `dashboard-widget.repository.ts`. It is taken on the **sibling scope** rather
 * than on a parent row, because two of these scopes have no parent row to lock:
 * a root term and a root menu item both have `parentId: null`, and
 * `SELECT … FOR UPDATE` on a parent that does not exist locks nothing at all.
 * The lock is transaction-scoped, so it is released by the commit that writes
 * the row it was protecting.
 *
 * **The key is derived from `siblings`, not passed alongside it.** A caller that
 * spells the scope twice can spell it differently the second time, and the
 * failure would be silent — a lock on the wrong scope looks exactly like a lock.
 * Distinct models whose `where` happens to hash alike only wait for each other,
 * which costs a little concurrency and cannot cost correctness.
 *
 * ## What is still not promised
 *
 * The positions are contiguous only if nothing is deleted. A delete leaves a
 * gap, on purpose: filling it would mean renumbering rows nobody asked to move.
 * The guarantee is **distinctness**, and any order can be authored exactly by
 * one reorder.
 *
 * Call it inside the transaction that does the create — both for the lock and
 * because a delete committing in between would otherwise leave the new row above
 * a gap it could have filled.
 *
 * @param tx       the transaction client; the lock and the aggregate must be in
 *                 the same transaction as the insert, or neither protects it
 * @param model    the Prisma delegate for the ordered table (`tx.term`, …)
 * @param siblings the `where` that selects exactly the new row's siblings —
 *                 **the whole scope**, `parentId` included. A scope wider than
 *                 the siblings gives gaps; narrower gives ties.
 */
export async function nextSortOrder<W extends Record<string, unknown>>(
  tx: { $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number> },
  model: {
    aggregate(args: {
      where: W;
      _max: { sortOrder: true };
    }): Promise<{ _max: { sortOrder: number | null } }>;
  },
  siblings: W,
): Promise<number> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${scopeKey(siblings)}))`;
  const { _max } = await model.aggregate({ where: siblings, _max: { sortOrder: true } });
  return (_max.sortOrder ?? -1) + 1;
}

/**
 * A stable string for one sibling scope, so the same `where` always hashes to
 * the same advisory-lock key. Keys are sorted because object literal order is a
 * property of the call site and not of the scope, and two call sites writing the
 * same two conditions in a different order must not take two different locks.
 */
function scopeKey(siblings: Record<string, unknown>): string {
  return Object.keys(siblings)
    .sort()
    .map((k) => `${k}=${String(siblings[k])}`)
    .join("|");
}
