import { describe, expect, it } from "vitest";
import { readSourceWithoutComments, sourceFiles, REPO_ROOT } from "./org-scope-predicates.js";

/**
 * A restore must re-mint a name somebody else has taken (#858, §6.12 A).
 *
 * ## What changed under this rule
 *
 * `Entry.deletedAt` is a soft delete, and both name constraints —
 * `(content_type_id, locale, slug)` and the same for `url_encode` — used to
 * cover live and dead rows alike. Deleting a piece therefore took its address
 * out of circulation for ever: the row vanished from every admin surface, and
 * the next editor to want that slug got a 409 naming a row they could not see,
 * rename or restore.
 *
 * `20260920100000_entry_names_live_only` makes both indexes partial —
 * `WHERE deleted_at IS NULL` — so a deleted row holds nothing.
 *
 * ## The obligation that creates, and why it needs a tripwire
 *
 * Widening the index moves the problem to the other end. A soft-deleted entry
 * releases `about-us` the moment it is deleted; somebody else takes it; and the
 * day a RESTORE path exists, clearing `deleted_at` on the first row puts two
 * live rows on one name and the partial index refuses the write. §6.12 calls
 * the answer "a documented re-mint" — the restored entry takes the next free
 * name, and its original is reported so an operator knows what happened.
 *
 * There is no restore path today, and this file is not pretending otherwise.
 * It is a **tripwire**: the day somebody writes one, this fails and hands them
 * the rule, because the alternative is that they meet it as a P2002 in
 * production on a row that has been dead for six months.
 *
 * The rule, written out here rather than shipped as a helper nothing calls: a
 * restore takes its ORIGINAL name if it is free, and `<name>-2`, `-3`, … if it
 * is not — no `-copy`, because a restored entry is not a copy of anything, it
 * is the same piece coming back. Both spellings, slug and url key, are asked
 * the same question. The response says which name it came back under, because
 * an entry that silently returns as `about-us-2` is a link an operator will
 * not know to fix. A helper for this was written, found to have no caller, and
 * deleted; whoever writes the restore writes it where it is used.
 *
 * ## 🔴 This is not "an enumeration over an empty set"
 *
 * That failure — a scenario asserting over a population that cannot have
 * members, which passes for ever while guarding nothing — has cost this lane
 * two scenarios already. The difference is the direction. A vacuous scenario
 * claims to measure BEHAVIOUR and measures nothing. A fail-closed registry
 * claims that a SET IS EMPTY, and its emptiness is the assertion: the day the
 * set gains a member, the guard fires. `RESTORE_SITES` below being empty is the
 * finding, not the absence of one.
 *
 * The positive control at the bottom is what separates the two in practice. A
 * guard whose predicate matches nothing would also pass today, so the predicate
 * is run against a sample that MUST match.
 */

/**
 * Every production site that clears `deletedAt` on an entry, with how it
 * re-mints.
 *
 * Adding one means answering, in the entry it adds here: what happens when the
 * name is gone? `nextFreeEntryName` is the intended answer, and the response
 * must say which name the entry came back under.
 */
const RESTORE_SITES: Readonly<Record<string, string>> = {
  "src/services/content/entry-restore.service.ts":
    "#1103, `POST /admin/entries/{id}/restore`. Reads the live names in the entry's type and " +
    "locale inside the transaction and takes `nextFreeEntryName` of each — the original, else " +
    "`-2`, `-3`, … — for the slug and the url key independently; a name taken between the read " +
    "and the write is a P2002 that re-reads and retries. The response's `renamed` names every " +
    "column that did not come back as it was, and so does the audit row.",
};

/**
 * Writes `deletedAt` back to null — a clear, not a filter.
 *
 * `deletedAt: null` inside a `where` is the commonest line in this codebase and
 * means the opposite thing, so the predicate is anchored on `data:`. That is
 * narrower than "mentions deletedAt", which would match several hundred reads
 * and be a rule nobody could satisfy.
 */
const CLEARS_DELETED_AT = /data:\s*\{[^}]*\bdeletedAt\s*:\s*(?:null|undefined)/s;

const ENTRY_WRITE = /\b(?:prisma|tx)\s*\.\s*entry\s*\.\s*(?:update|updateMany|upsert)\b/;

function restoreSitesInTree(): string[] {
  const found: string[] = [];
  for (const file of sourceFiles()) {
    const source = readSourceWithoutComments(file);
    if (!ENTRY_WRITE.test(source)) continue;
    if (!CLEARS_DELETED_AT.test(source)) continue;
    found.push(file.replace(REPO_ROOT + "/", ""));
  }
  return found;
}

describe("a soft-deleted entry's name is released, and a restore must re-mint (#858)", () => {
  it("every site that un-deletes an entry is declared, with how it re-mints", () => {
    const undeclared = restoreSitesInTree().filter((file) => !(file in RESTORE_SITES));
    expect(
      undeclared,
      undeclared.length === 0
        ? ""
        : "This code clears `deletedAt` on an entry, and the name it is bringing back may " +
            "belong to somebody else now — the indexes are partial (`WHERE deleted_at IS " +
            "NULL`), so two live rows on one slug is a P2002 rather than a silent overwrite. " +
            "Take the original name if it is free and `<name>-2`, `-3`, ... if it is not, " +
            "for BOTH spellings; report the name it came back under; and declare the site in " +
            "RESTORE_SITES saying so:\n  " +
            undeclared.join("\n  "),
    ).toEqual([]);
  });

  it("a declared site that no longer un-deletes is a stale entry", () => {
    const live = new Set(restoreSitesInTree());
    const stale = Object.keys(RESTORE_SITES).filter((file) => !live.has(file));
    expect(
      stale,
      stale.length === 0
        ? ""
        : "Delete these entries; they describe code that is gone:\n  " + stale.join("\n  "),
    ).toEqual([]);
  });

  it("the predicate can actually see one — the positive control", () => {
    // 🔴 The assertion that separates a fail-closed registry from a rule whose
    // regex matches nothing. Both pass on an empty tree; only one of them is
    // guarding anything, and this is how you tell.
    const restore = `
      export function restoreEntry(id: string) {
        return prisma.entry.update({ where: { id }, data: { deletedAt: null } });
      }
    `;
    const filter = `
      export function liveEntries() {
        return prisma.entry.findMany({ where: { deletedAt: null } });
      }
    `;
    const bothConditions = (source: string) =>
      ENTRY_WRITE.test(source) && CLEARS_DELETED_AT.test(source);

    expect(bothConditions(restore), "the predicate cannot see a restore").toBe(true);
    // And it does NOT fire on the commonest line in the codebase: a filter.
    expect(bothConditions(filter), "the predicate fires on a `where` filter").toBe(false);
  });
});
