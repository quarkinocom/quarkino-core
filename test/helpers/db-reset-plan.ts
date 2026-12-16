import { prisma } from "../../src/database/prisma.js";

/**
 * Which tables a reset must empty, and in what order (#30).
 *
 * ## Why this exists at all
 *
 * `resetDatabase()` used to `TRUNCATE` every table in the schema on every
 * `beforeEach`. Profiled, that was **204 ms of a 224 ms reset** — over 90% of
 * it — and it ran across thousands of tests, which is the suite's real ceiling.
 * The cost is per-table locking and file truncation, so it is paid in full
 * whether a test wrote to one table or a hundred.
 *
 * Three strategies were measured. The two that were rejected are recorded here
 * rather than in a commit message, because the next person to look at this file
 * is the one who needs to know why it is not a transaction:
 *
 * - **Wrap each test in a transaction and roll back.** Rejected on a
 *   CORRECTNESS ground, not a speed one. Several tests commit inside their own
 *   transaction on purpose — the concurrency tests that catch the most
 *   expensive class of defect — and a rollback strategy cannot host them. The
 *   choice would have been to disable those tests or to run two reset
 *   strategies side by side, and the first is unacceptable while the second is
 *   the thing this file exists to avoid.
 * - **Restore from the per-worker template database.** `CREATE DATABASE …
 *   TEMPLATE …` requires that no session is connected to the template, so it
 *   cannot run between two tests in a live worker. It is what
 *   `global-setup.ts` already does ONCE per worker, which is the right place
 *   for it.
 *
 * ## What it does instead
 *
 * It asks the database which tables hold rows, and deletes from those.
 *
 * Asking the DATABASE is the load-bearing part. A strategy that tracked what
 * the ORM wrote would miss every one of this schema's thirteen triggers — and
 * one of them, `users_enrol_in_root_organization`, writes a `memberships` row
 * that no application code touches. That row shows up in the probe below exactly
 * like any other, because the probe asks what IS there rather than what was
 * sent. Do not take the count on trust, here or anywhere else: ask `pg_trigger`,
 * and ask it of a CURRENT database. A local one that has missed a migration will
 * confirm an out-of-date answer without a word of warning, which is how the
 * "four triggers" this comment used to claim survived nine more being added.
 *
 * `DELETE`, not `TRUNCATE`, once the set is small: `TRUNCATE … CASCADE` over
 * five tables still costs 136 ms, because CASCADE drags in the whole foreign-key
 * closure — 101 tables for `users` alone. A `DELETE` touches only the rows that
 * exist. Interleaved on one connection so both strategies meet the same machine,
 * twelve iterations each over a fixture dirtying content types, users, entries
 * and settings: **164.1 ms median to truncate the schema, 23.5 ms median to
 * delete the dirty set** — and on an idle machine with a smaller fixture, 7.0 ms.
 * Measured over 400 consecutive resets the cost does not drift (first 50:
 * 8.0 ms, last 50: 6.6 ms), so the dead tuples `DELETE` leaves behind are not
 * accumulating faster than autovacuum clears them.
 */

/**
 * The one table the reset corrects in place instead of emptying.
 *
 * `organizations` carries the root row the migration guarantees exists, and
 * `organizations_forbid_root_delete` REFUSES a row-level delete of it — a
 * trigger `TRUNCATE` never fired and `DELETE` does. So the reset removes the
 * non-root organisations and leaves the root standing, rather than asking the
 * database to remove a row it says cannot be removed.
 *
 * Everything else the old reset treated as an invariant — the units of measure,
 * the stock reasons, the numbering series, the system upload policies, the
 * default stock location — is emptied and re-seeded exactly as before. Their
 * seeds already ran after a `TRUNCATE`, so a `DELETE` puts them in the same
 * state by the same code, and nothing about their restoration changes.
 */
export const CORRECTED_IN_PLACE: readonly string[] = ["organizations"];

/**
 * The tables whose DELETE the database REFUSES, and which are therefore emptied
 * with `TRUNCATE` instead.
 *
 * This is the one place where switching from `TRUNCATE` to `DELETE` changed
 * what the reset is allowed to do, and it is worth being precise about why.
 * `TRUNCATE` fires no row-level trigger; `DELETE` fires every one. This schema
 * has three append-only ledgers, each guarded by a trigger that raises rather
 * than writes, and a reset that deleted from them would fail with the ledger's
 * own error message in a test that has nothing to do with ledgers. That is
 * exactly what happened the first time this ran over the whole suite: `M53`'s
 * dirty-set delete met `stock_movements is append-only` in a pricing test.
 *
 * They are truncated rather than exempted, because a ledger row IS test state —
 * leaving it behind would make every following test in the worker read another
 * test's movements. `TRUNCATE` is the right instrument here for the same reason
 * it was the wrong one everywhere else: it bypasses the row-level guard, which
 * is a bug when the guard is a foreign key and the point when the guard is a
 * business rule about the application, not about the harness.
 *
 * ## Why this list is hand-written
 *
 * `pg_trigger`'s bitmask says a trigger fires on DELETE; it does not say whether
 * the trigger REFUSES. Joining `pg_proc` and looking for `RAISE EXCEPTION` gets
 * closer — M56's retention guard derives exactly that, and it is the right
 * predicate for its question — but it is still not this list, because
 * `organizations_forbid_root_delete` raises only for the root row. Deriving
 * `APPEND_ONLY` from "the function can raise" would put `organizations` in the
 * truncate set and take with it the row a migration guarantees exists.
 *
 * So: the fact is derived and pinned in `db-reset-plan.test.ts`, including the
 * `raises` flag, so this list and M56's guard cannot answer differently without
 * something going red. The list itself stays a judgement, because the question
 * it answers — "can this table go through the cheap path?" — is not the same
 * question as "could a delete here be refused?".
 *
 * Read the bodies, not the names. Of the four DELETE triggers that can raise,
 * **only `stock_movements_append_only` raises unconditionally.** The other three
 * each have a way through: `legal_documents_immutable` AND
 * `legal_document_lines_immutable` both return `OLD` when
 * `current_setting('app.erasure_discharge')` is on — the path a lawful GDPR
 * erasure takes — and `forbid_root_organization_delete` raises only for the root
 * row. So "this trigger raises" is not "this table cannot be emptied", and three
 * of the four prove it.
 *
 * The erasure hatch is an alternative that was seen and not taken: the reset
 * could set that flag and keep the ledgers on the cheap DELETE path. It does
 * not, because the setting means "a lawful erasure is discharging this document"
 * and a reset is not one — a harness that borrows a production flag for an
 * unrelated purpose is a harness that will eventually be read as evidence that
 * the flag is safe to set.
 */
export const APPEND_ONLY = new Map<string, string>([
  [
    "stock_movements",
    "`stock_movements_no_delete` — the stock ledger is corrected with a compensating movement, " +
      "never an edit (M38 T38.3b)",
  ],
  [
    "legal_documents",
    "`legal_documents_no_delete` — an issued invoice or credit note is immutable, which is a legal " +
      "requirement and not a preference (M44)",
  ],
  ["legal_document_lines", "`legal_document_lines_no_delete` — the lines of that same document"],
]);

/**
 * The sequence-backed columns, by table: the sequence the reset restarts when
 * it empties that table, and why the column is one.
 *
 * `TRUNCATE … RESTART IDENTITY` reset every sequence for free. `DELETE` resets
 * none, so a counter would climb across every test of a worker and a test that
 * reads a number would pass or fail by the order the files ran in. Ids here are
 * cuids for that reason. A column that has to be a number is listed, restarted
 * with its table, and held by the harness test in both directions: a sequence
 * that is not listed fails, and so does a row naming one that is gone.
 */
export const RESTARTED_SEQUENCES = new Map<
  string,
  { sequence: string; column: string; why: string }
>([
  [
    "wallet_ledger_entries",
    {
      sequence: "wallet_ledger_entries_code_seq",
      column: "code",
      why:
        "the number a person quotes for a ledger entry (M80 T80.3): the database's own sequence, " +
        "so a write pays nothing for it and the wallet needs no other module's numbering",
    },
  ],
]);

export interface ForeignKey {
  child: string;
  parent: string;
  /** `pg_constraint.confdeltype`: `c` CASCADE, `n` SET NULL, `r` RESTRICT, `a` NO ACTION, `d` SET DEFAULT. */
  onDelete: string;
  /**
   * Whether the referencing column(s) accept `NULL`.
   *
   * Only meaningful for `n`, and it is the difference between an edge a DELETE
   * can clear and one that raises exactly like `RESTRICT` — `SET NULL` onto a
   * `NOT NULL` column is a runtime error, not a no-op. Without this the cycle
   * guard could not tell the two apart and had to refuse both (#695).
   */
  nullable: boolean;
}

let graph: ForeignKey[] | undefined;

/**
 * The schema's foreign keys, read once per process.
 *
 * Cached where the truncate list deliberately is not, and the difference is the
 * point: the truncate list is a claim about which tables EXIST and must be
 * right about one nobody declared, while this is the shape of the schema, which
 * cannot change inside a worker without a migration running.
 */
export async function foreignKeys(): Promise<ForeignKey[]> {
  graph ??= await prisma.$queryRaw<ForeignKey[]>`
    SELECT src.relname AS child,
           tgt.relname AS parent,
           k.confdeltype::text AS "onDelete",
           -- bool_and, not a single column: a composite key sets EVERY one of
           -- its columns to NULL, so one NOT NULL among them makes the whole
           -- edge unclearable.
           bool_and(NOT a.attnotnull) AS nullable
      FROM pg_constraint k
      JOIN pg_class src ON src.oid = k.conrelid
      JOIN pg_class tgt ON tgt.oid = k.confrelid
      JOIN pg_namespace n ON n.oid = src.relnamespace
      JOIN LATERAL unnest(k.conkey) AS col(attnum) ON TRUE
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = col.attnum
     WHERE k.contype = 'f' AND n.nspname = 'public' AND src.relname <> tgt.relname
     GROUP BY src.relname, tgt.relname, k.confdeltype, k.oid`;
  return graph;
}

/**
 * Every ordinary table in the `public` schema, and whether it holds a row.
 *
 * ONE query serves both questions on purpose. The reset needs the second — what
 * to empty — and #684's guarantee rests on the first: that a table nobody
 * declared is still seen. Asking them separately would be two claims about the
 * same catalogue that could drift, which is the disease #684 closed rather than
 * a shape to reintroduce here.
 *
 * The row test is **exact**: `query_to_xml` runs the `LIMIT 1` per table and
 * returns an empty document when there is nothing. The cheap alternatives are
 * both estimates — `reltuples` is a planner figure that is `-1` until a table
 * is analysed, and `pg_stat_user_tables` lags behind the writing backend — and
 * an estimate here is a leak, because a table wrongly believed empty keeps its
 * rows for the rest of the worker.
 */
export async function catalogue(): Promise<{ name: string; nonEmpty: boolean }[]> {
  return prisma.$queryRaw<{ name: string; nonEmpty: boolean }[]>`
    SELECT c.relname AS name,
           length(
             query_to_xml(format('SELECT 1 FROM %I LIMIT 1', c.relname), false, true, '')::text
           ) > 0 AS "nonEmpty"
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r'
     ORDER BY c.relname`;
}

/**
 * Strongly connected components of the foreign-key graph, by Kosaraju.
 *
 * The schema is **not** acyclic: `entry_blocks → entry_rows → entry_columns →
 * entry_blocks`, and the same triangle again for the layout templates (M46). A
 * plain topological sort silently drops those six tables, and "silently" is the
 * failure this whole milestone is about — so they are found rather than
 * assumed away.
 *
 * Every edge INSIDE those cycles is one a `DELETE` can get past on its own —
 * `CASCADE`, which carries the delete around the ring, or `SET NULL` onto a
 * nullable column, which clears the reference and lets the other member go.
 * Either way the internal order is free. That is an assumption about the
 * schema, so `db-reset-plan.test.ts` asserts it rather than trusting it.
 *
 * The distinction is narrow and it matters (#695): `SET NULL` onto a `NOT NULL`
 * column raises at delete time exactly like `RESTRICT`, so admitting every
 * `SET NULL` — the obvious reading — trades one wrong answer for another.
 */
export function stronglyConnected(edges: ForeignKey[]): string[][] {
  const nodes = [...new Set(edges.flatMap((e) => [e.child, e.parent]))];
  const forward = new Map<string, string[]>(nodes.map((n) => [n, []]));
  const back = new Map<string, string[]>(nodes.map((n) => [n, []]));
  for (const { child, parent } of edges) {
    forward.get(child)!.push(parent);
    back.get(parent)!.push(child);
  }

  const order: string[] = [];
  const seen = new Set<string>();
  for (const start of nodes) {
    if (seen.has(start)) continue;
    // Iterative, because a recursive walk over a schema this size is a stack
    // depth nobody has measured.
    const stack: { node: string; next: number }[] = [{ node: start, next: 0 }];
    seen.add(start);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const neighbours = forward.get(frame.node)!;
      if (frame.next < neighbours.length) {
        const neighbour = neighbours[frame.next]!;
        frame.next += 1;
        if (!seen.has(neighbour)) {
          seen.add(neighbour);
          stack.push({ node: neighbour, next: 0 });
        }
      } else {
        order.push(frame.node);
        stack.pop();
      }
    }
  }

  const assigned = new Set<string>();
  const components: string[][] = [];
  for (const start of [...order].reverse()) {
    if (assigned.has(start)) continue;
    const component: string[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length > 0) {
      const node = stack.pop()!;
      component.push(node);
      for (const neighbour of back.get(node)!) {
        if (!assigned.has(neighbour)) {
          assigned.add(neighbour);
          stack.push(neighbour);
        }
      }
    }
    components.push(component);
  }
  return components;
}

/**
 * The tables to delete from, children before parents.
 *
 * Ordered over the CONDENSATION of the foreign-key graph, so a cycle is one
 * unit rather than six tables the sort cannot place. A table with no foreign
 * key at all appears in no component and is appended — it depends on nothing
 * and nothing depends on it, so its position does not matter.
 */
export function deletionOrder(tables: string[], edges: ForeignKey[]): string[] {
  const wanted = new Set(tables);
  const components = stronglyConnected(edges);
  const componentOf = new Map<string, number>();
  components.forEach((component, index) => {
    for (const node of component) componentOf.set(node, index);
  });

  // Condensed edges, child-component depends on parent-component.
  const dependsOn = new Map<number, Set<number>>(components.map((_, i) => [i, new Set<number>()]));
  for (const { child, parent } of edges) {
    const from = componentOf.get(child)!;
    const to = componentOf.get(parent)!;
    if (from !== to) dependsOn.get(from)!.add(to);
  }

  // Depth-first over the condensation: emit a component only after every
  // component that depends on it. The condensation is acyclic by construction,
  // so this terminates.
  //
  // This is REDUNDANT and kept deliberately. Kosaraju already returns its
  // components in topological order of the forward edges, and the forward edge
  // here is child → parent, so the raw component order is already
  // children-first — removing this loop leaves `db-reset-plan.test.ts` green,
  // which was checked rather than assumed. It stays because the correctness of
  // the reset would then rest on an ordering guarantee of the algorithm that no
  // reader of this function can see, and the failure it protects against is a
  // foreign-key error raised from `beforeEach` in an unrelated file.
  const dependants = new Map<number, number[]>(components.map((_, i) => [i, []]));
  for (const [from, targets] of dependsOn) {
    for (const to of targets) dependants.get(to)!.push(from);
  }

  const emitted = new Set<number>();
  const out: string[] = [];
  const emit = (index: number): void => {
    if (emitted.has(index)) return;
    emitted.add(index);
    for (const dependant of dependants.get(index)!) emit(dependant);
    for (const table of components[index]!) if (wanted.has(table)) out.push(table);
  };
  for (let index = 0; index < components.length; index += 1) emit(index);

  // Tables with no foreign key in either direction are in no component at all.
  for (const table of tables) if (!componentOf.has(table)) out.push(table);
  return out;
}

/**
 * Every table that must appear in the same `TRUNCATE` as the append-only ones.
 *
 * `TRUNCATE` refuses to empty a table that another table's foreign key
 * references unless that table is in the same statement — and it refuses
 * STATICALLY, whether or not the referencing table holds a row. So the set is
 * closed over "references a member", transitively.
 *
 * `CASCADE` would compute the same closure and is one word shorter. It is not
 * used, because an invisible closure is how the old reset came to truncate 101
 * tables to empty one: computing it here lets `db-reset-plan.test.ts` assert
 * that the set stays small, so a future foreign key from `users` to a ledger
 * shows up as a failing test rather than as the reset quietly becoming slow
 * again.
 */
export function truncateClosure(edges: ForeignKey[]): string[] {
  const closure = new Set(APPEND_ONLY.keys());
  for (let added = true; added;) {
    added = false;
    for (const { child, parent } of edges) {
      if (closure.has(parent) && !closure.has(child)) {
        closure.add(child);
        added = true;
      }
    }
  }
  return [...closure].sort();
}
