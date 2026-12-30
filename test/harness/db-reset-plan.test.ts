import { describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  APPEND_ONLY,
  RESTARTED_SEQUENCES,
  catalogue,
  deletionOrder,
  foreignKeys,
  stronglyConnected,
  truncateClosure,
} from "../helpers/db-reset-plan.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { stockLocations } from "../../src/services/inventory/reference-data.js";
import { syncReference } from "../helpers/reference.js";

/**
 * The reset empties what holds rows, and it is right about the order (#30).
 *
 * The old reset was one `TRUNCATE` over the whole schema, and it could not be
 * wrong about an order because it did not have one. This one does, so the order
 * is the thing that needs a test — a `DELETE` in the wrong sequence fails on a
 * foreign key, and a `DELETE` that never runs leaves rows behind.
 */
/**
 * The edges inside a cycle that a `DELETE` cannot get past on its own.
 *
 * Shared by the schema case and the constructed ones, so the two cannot drift:
 * a filter proved correct on hand-built rings and a different filter run against
 * the real schema would be two guards wearing one name.
 */
function intraCycleOffenders(edges: Awaited<ReturnType<typeof foreignKeys>>): string[] {
  const components = stronglyConnected(edges);
  const index = new Map<string, number>();
  components.forEach((component, i) => component.forEach((table) => index.set(table, i)));

  const clearable = (e: { onDelete: string; nullable: boolean }): boolean =>
    e.onDelete === "c" || (e.onDelete === "n" && e.nullable);

  return edges
    .filter(
      (e) =>
        index.get(e.child) === index.get(e.parent) && components[index.get(e.child)!]!.length > 1,
    )
    .filter((e) => !clearable(e))
    .map(
      (e) =>
        `${e.child} -> ${e.parent} is ON DELETE ${e.onDelete}` +
        (e.onDelete === "n" ? " onto a NOT NULL column" : ", which a DELETE cannot clear"),
    );
}

describe("the reset plan (#30)", () => {
  it("orders children before parents", async () => {
    const edges = await foreignKeys();
    const tables = (await catalogue()).map((row) => row.name);
    const order = deletionOrder(tables, edges);
    const position = new Map(order.map((table, index) => [table, index]));

    // Within one strongly connected component the order is free — the CASCADE
    // case below is what makes that safe — so those edges are exempt here
    // rather than silently satisfied.
    const component = new Map<string, number>();
    stronglyConnected(edges).forEach((members, index) => {
      for (const table of members) component.set(table, index);
    });

    const wrong: string[] = [];
    for (const { child, parent } of edges) {
      const c = position.get(child);
      const p = position.get(parent);
      if (c === undefined || p === undefined) continue;
      if (component.get(child) === component.get(parent)) continue;
      if (c > p) wrong.push(`${child} is deleted after ${parent}, which it references`);
    }
    expect(
      wrong,
      "a DELETE in this order fails on a foreign key:\n  " + wrong.join("\n  "),
    ).toEqual([]);
  });

  it("places every table exactly once, and loses none", async () => {
    const tables = (await catalogue()).map((row) => row.name);
    const order = deletionOrder(tables, await foreignKeys());
    expect(order.length, "the plan dropped or duplicated a table").toBe(tables.length);
    expect(new Set(order).size).toBe(tables.length);
  });

  it("🔒 finds the schema's foreign-key cycles instead of dropping them", async () => {
    // A plain topological sort silently omits a cycle's members, and the tables
    // in this schema's two cycles are precisely the ones the page composer
    // writes — so a reset that skipped them would leak layout rows into every
    // following test in the worker.
    const components = stronglyConnected(await foreignKeys()).filter((c) => c.length > 1);
    expect(
      components.length,
      "the schema has no foreign-key cycle any more. If that is deliberate the " +
        "component handling can go; do not weaken this to `>= 0`.",
    ).toBeGreaterThan(0);
    const named = components.flat().sort();
    expect(named).toContain("entry_blocks");
    expect(named).toContain("layout_template_rows");
  });

  it("🔒 returns its components children-first, which is why the emission order is belt-and-braces", async () => {
    // A property of Kosaraju, not of `deletionOrder`: the second pass emits
    // components in topological order of the FORWARD edges, and the forward edge
    // here is child → parent — so the raw component order is already
    // children-first. `deletionOrder` walks the condensation anyway, and removing
    // that walk leaves every other case in this file green, which was checked
    // rather than assumed.
    //
    // So the redundancy is pinned HERE, on a fixture with a known answer, rather
    // than left as a comment. A future reader who wants the walk gone can delete
    // it deliberately; the alternative is code nobody dares touch because the
    // reason it is safe lives in prose.
    // `nullable` is carried even though this fixture does not read it: a
    // hand-built edge that omitted a field of `ForeignKey` would be a second
    // definition of a foreign key drifting beside the real one (#695).
    const edges = [
      { child: "leaf", parent: "middle", onDelete: "c", nullable: false },
      { child: "middle", parent: "root", onDelete: "c", nullable: false },
      // A cycle, so the fixture exercises the case a plain sort cannot place.
      { child: "ring_a", parent: "ring_b", onDelete: "c", nullable: false },
      { child: "ring_b", parent: "ring_a", onDelete: "c", nullable: false },
      { child: "ring_a", parent: "root", onDelete: "c", nullable: false },
    ];
    const position = new Map<string, number>();
    stronglyConnected(edges).forEach((component, index) => {
      for (const table of component) position.set(table, index);
    });

    expect(position.get("leaf")!).toBeLessThan(position.get("middle")!);
    expect(position.get("middle")!).toBeLessThan(position.get("root")!);
    expect(position.get("ring_a")!).toBe(position.get("ring_b")!);
    expect(
      position.get("ring_a")!,
      "the SCC pass no longer returns components children-first. `deletionOrder` still " +
        "orders the condensation itself, so the reset is unaffected — but the walk it does " +
        "is no longer redundant, and this comment is why.",
    ).toBeLessThan(position.get("root")!);
  });

  it("🔒 every edge inside a cycle is one a DELETE can clear, which is what makes the order free", async () => {
    // The assumption the plan rests on, asserted rather than trusted. Inside a
    // cycle there is no dependency order to follow, so every edge has to be one
    // the database resolves by itself: CASCADE carries the delete around the
    // ring, and SET NULL onto a nullable column clears the reference so the
    // other member can go. An edge that does neither fails the reset at runtime
    // with a foreign-key error in a file that has nothing to do with it.
    //
    // It said "must be CASCADE" until #695, and that was stricter than the
    // property it protects: M55's coupon rulebooks are a genuine cycle joined by
    // a nullable SET NULL, this reset empties them correctly thousands of times
    // per run, and the guard called it impossible. The assertion was as precise
    // as its input — `foreignKeys()` did not read nullability — which is why the
    // fix is in the query and not in the filter.
    //
    // The narrow part is deliberate: `SET NULL` onto a NOT NULL column raises at
    // delete time exactly like RESTRICT, so admitting every SET NULL would trade
    // one wrong answer for another. `clearable` below refuses that case, and the
    // cases after this one construct it rather than trusting the filter.
    const edges = await foreignKeys();
    const offenders = intraCycleOffenders(edges);

    expect(
      offenders,
      "a foreign-key cycle has an edge a DELETE cannot get past, so the cycle cannot be emptied " +
        "in any order. Make the edge CASCADE, make its column nullable, or break the cycle:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("🔒 still refuses a RESTRICT cycle, and a SET NULL onto a NOT NULL column (#695)", () => {
    // A guard that stops refusing is easy to make stop refusing everything, so
    // the two shapes it must still catch are constructed here rather than read
    // out of the filter. The second is the one the obvious loosening lets
    // through.
    const ring = (onDelete: string, nullable: boolean) => [
      { child: "a", parent: "b", onDelete: "c", nullable: true },
      { child: "b", parent: "a", onDelete, nullable },
    ];

    expect(intraCycleOffenders(ring("c", false))).toEqual([]);
    expect(intraCycleOffenders(ring("n", true))).toEqual([]);
    expect(intraCycleOffenders(ring("r", true)).join(" ")).toMatch(
      /is ON DELETE r, which a DELETE cannot clear/,
    );
    expect(
      intraCycleOffenders(ring("n", false)).join(" "),
      "SET NULL onto a NOT NULL column raises exactly like RESTRICT. A guard that admits every " +
        "SET NULL has traded one wrong answer for another.",
    ).toMatch(/onto a NOT NULL column/);
  });

  it("reports which tables hold rows, and the answer is small after a reset", async () => {
    await resetDatabase();
    const dirty = (await catalogue()).filter((row) => row.nonEmpty).map((row) => row.name);
    // The invariants the reset restores, plus Prisma's migration ledger and the
    // sync's, which records what it restored (M71 T71.11). If this grows,
    // something is being left behind on every reset.
    expect(dirty.sort()).toEqual(
      [
        "_prisma_migrations",
        "numbering_series",
        "organizations",
        "reference_data_ledger",
        "stock_locations",
        "stock_reasons",
        "units_of_measure",
        "upload_policies",
      ].sort(),
    );
  });

  it("🔒 removes what a TRIGGER wrote, not only what the ORM was told to write", async () => {
    await resetDatabase();
    // `users_enrol_in_root_organization` fires AFTER INSERT on `users` and
    // writes a membership row. No application code touches it, so a reset that
    // tracked ORM writes would never know it existed.
    const user = await prisma.user.create({ data: { email: "trg@x.test", role: "ADMIN" } });
    const enrolled = await prisma.membership.count({ where: { userId: user.id } });
    expect(enrolled, "the trigger did not fire — this case would pass vacuously").toBeGreaterThan(
      0,
    );

    await resetDatabase();

    expect(
      await prisma.membership.count(),
      "a membership row written by a trigger survived the reset (#30 AC4)",
    ).toBe(0);
  });

  it("🔒 removes a row whose search vector a trigger maintained", async () => {
    await resetDatabase();
    const type = await prisma.contentType.create({
      data: { key: "trg-article", name: "A", kind: "COLLECTION" },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "findable",
        slug: "findable",
        urlEncode: "findable",
        locale: "en",
        data: {},
        organizationId: ROOT_ORGANIZATION_ID,
      },
    });
    const vectors = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM entries WHERE search_vector IS NOT NULL`;
    expect(Number(vectors[0]?.n), "entries_search_vector_trg did not fire").toBeGreaterThan(0);

    await resetDatabase();

    expect(await prisma.entry.count()).toBe(0);
  });

  it("🔒 leaves the root organisation the database refuses to let go", async () => {
    await resetDatabase();
    const root = await prisma.organization.findUnique({ where: { id: ROOT_ORGANIZATION_ID } });
    expect(root?.isRoot).toBe(true);

    // And the guard itself is still armed — the reset did not get past it by
    // dropping or disabling it. `organizations_forbid_root_delete` is the one
    // trigger that REFUSES rather than writes, and a reset that had learned to
    // work around it would be a reset that could delete the row the migration
    // says cannot be absent.
    await expect(
      prisma.organization.delete({ where: { id: ROOT_ORGANIZATION_ID } }),
    ).rejects.toThrow(/root organisation cannot be deleted/i);
  });

  it("removes a non-root organisation and everything hanging off it", async () => {
    await resetDatabase();
    const other = await prisma.organization.create({
      data: { key: "second", name: "Second" },
    });
    // A row that hangs off that organisation, so the case proves the cascade
    // rather than only the delete. `stock_locations` is written by the sync for
    // every organisation and its foreign key is `ON DELETE CASCADE`.
    await syncReference(stockLocations);
    expect(
      await prisma.stockLocation.count({ where: { organizationId: other.id } }),
      "the second organisation has no rows hanging off it — the cascade would pass vacuously",
    ).toBeGreaterThan(0);

    await resetDatabase();

    expect(await prisma.organization.count({ where: { isRoot: false } })).toBe(0);
    expect(await prisma.stockLocation.count({ where: { organizationId: other.id } })).toBe(0);
  });

  it("🔒 isolates a test that COMMITS inside its own transaction", async () => {
    // #30 AC5. The rejected transaction-rollback strategy could not host these,
    // and the concurrency tests that catch the most expensive class of defect
    // are exactly these. This strategy has no such limitation, and that is
    // asserted rather than argued.
    await resetDatabase();
    await prisma.$transaction(async (tx) => {
      await tx.setting.create({ data: { key: "committed", group: "g", label: "l", type: "TEXT" } });
    });
    expect(await prisma.setting.count({ where: { key: "committed" } })).toBe(1);

    await resetDatabase();

    expect(await prisma.setting.count({ where: { key: "committed" } })).toBe(0);
  });

  it("sees none of the previous test's rows", async () => {
    // #30 AC3, stated directly rather than left to be inferred from every other
    // file passing. The `committed` row above is the previous case's.
    expect(await prisma.setting.count()).toBe(0);
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.entry.count()).toBe(0);
  });
});

/**
 * The assumptions this strategy rests on, asserted rather than inspected.
 *
 * `TRUNCATE` was indifferent to all of them — it emptied every table, reset
 * every sequence, and fired no row-level trigger. `DELETE` is indifferent to
 * none of them, so each one is now load-bearing and each one gets a test that
 * says WHICH strategy it is holding up. An assumption checked once by a person
 * reading the schema is an assumption that stops being true without anybody
 * noticing.
 */
describe("what the delete strategy assumes about the schema (#30)", () => {
  it("🔒 restarts every sequence-backed column, because DELETE resets none", async () => {
    // The old reset said `TRUNCATE … RESTART IDENTITY`, with a comment calling
    // it "harmless here (all ids are cuid strings) but future-proof". Under
    // TRUNCATE that comment was decorative: the statement reset sequences
    // whether or not the claim was true. Under DELETE nothing resets one, so
    // the day a migration adds an `autoincrement()` column, its numbers start
    // climbing across tests in the same worker and the symptom is a flaky
    // assertion in a file three milestones away. Ids stay cuids; a column that
    // has to be a number is listed in `RESTARTED_SEQUENCES`, and this holds the
    // list to the schema in both directions.
    const serial = await prisma.$queryRaw<{ table: string; column: string }[]>`
      SELECT table_name AS "table", column_name AS "column"
        FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (column_default LIKE 'nextval(%' OR is_identity = 'YES')
       ORDER BY 1, 2`;

    expect(
      serial.map((c) => `${c.table}.${c.column}`),
      "the reset deletes rows and does not reset sequences by itself, so a sequence-backed " +
        "column keeps counting across every test in a worker unless it is listed. Either keep " +
        "ids as cuids, or add the column to `RESTARTED_SEQUENCES` with its reason. A row for a " +
        "column that is gone fails here too — do not delete this test.",
    ).toEqual(
      [...RESTARTED_SEQUENCES].map(([table, backed]) => `${table}.${backed.column}`).sort(),
    );

    // And each listed sequence is the one its column draws from.
    for (const [table, backed] of RESTARTED_SEQUENCES) {
      const [row] = await prisma.$queryRaw<{ sequence: string | null }[]>`
        SELECT pg_get_serial_sequence(${table}, ${backed.column}) AS sequence`;
      expect(row?.sequence, `${table}.${backed.column}`).toBe(`public.${backed.sequence}`);
    }
  });

  it("🔒 starts a sequence at 1 again once its table has been emptied, whatever was drawn before", async () => {
    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    const user = await prisma.user.create({ data: { email: "sequence@example.test" } });
    const wallet = () =>
      prisma.wallet.create({
        data: { ownerUserId: user.id, code: "main", title: "Main", currencyCode: "EUR" },
      });
    const entry = (walletId: string) =>
      prisma.walletLedgerEntry.create({
        data: { walletId, direction: "CREDIT", amountMinor: 1, kindKey: "ADMIN_ADJUST" },
      });

    // Where it starts here is whatever the file before left: a sequence is
    // restarted with its table, and a table nothing was left in is not touched.
    const first = await wallet();
    const drawn = (await entry(first.id)).code!;
    expect((await entry(first.id)).code).toBe(drawn + 1);

    await resetDatabase();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    const again = await prisma.user.create({ data: { email: "sequence@example.test" } });
    const second = await prisma.wallet.create({
      data: { ownerUserId: again.id, code: "main", title: "Main", currencyCode: "EUR" },
    });
    expect((await entry(second.id)).code).toBe(1);
  });

  it("🔒 pins every trigger that fires on DELETE, because DELETE now runs them all", async () => {
    // TRUNCATE fired none of these; DELETE fires all of them, so the set is
    // part of the reset's contract now. Three of them REFUSE — those are the
    // `APPEND_ONLY` tables, truncated instead — one refuses the root
    // organisation, which is corrected in place, and one WRITES, which is
    // harmless because it only deletes. A new one is any of those three things
    // and the reset cannot tell which, so it has to be read by a person.
    // The row also carries whether the trigger's function can raise, taken from
    // `pg_proc.prosrc`. M56's `retention/policy.ts` guard derives the same fact
    // for a different purpose — it forbids classifying a model as age-purgeable
    // when a trigger would refuse the purge — and the two must not answer
    // differently. Same predicate, pinned here, and the divergence that IS
    // legitimate is spelled out below.
    const triggers = await prisma.$queryRaw<{ name: string; raises: boolean }[]>`
      SELECT c.relname || '.' || t.tgname AS name,
             position('RAISE EXCEPTION' in upper(p.prosrc)) > 0 AS raises
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE NOT t.tgisinternal
         AND n.nspname = 'public'
         AND (t.tgtype & 8) <> 0
       ORDER BY 1`;

    expect(
      triggers.map((t) => `${t.name} raises=${t.raises}`),
      "a trigger fires on DELETE that this reset has not been told about. Decide which kind it " +
        "is and act on it: if it REFUSES, its table belongs in `APPEND_ONLY`; if it WRITES to " +
        "another table, check that table is emptied after it; then add it here.",
    ).toEqual(
      [
        // Refuses: the immutable ledgers. Truncated — see `APPEND_ONLY`.
        "legal_document_lines.legal_document_lines_no_delete raises=true",
        "legal_documents.legal_documents_no_delete raises=true",
        "stock_movements.stock_movements_no_delete raises=true",
        // Refuses, but CONDITIONALLY — only for the root row. Corrected in place
        // rather than truncated, which is why `APPEND_ONLY` is hand-written and
        // not derived from this query: a derivation on `raises` alone would put
        // `organizations` in the truncate set and take the root row with it.
        "organizations.organizations_forbid_root_delete raises=true",
        // Writes: drops the user relations of a deleted entry. Only ever removes
        // rows, and `user_relations` is emptied by the reset in its own right.
        // The bitmask alone cannot tell this apart from the four above — a guard
        // on `(tgtype & 8)` with no `prosrc` join calls `entries` a refuser, and
        // `entries` is one of the widest parents in the schema.
        "entries.entries_drop_user_relations raises=false",
        // Writes: rebuilds the search vectors of the deleted assignment's type
        // (F-654). An UPDATE of `entries` rows that already exist, never an
        // insert, so whichever of the two tables the reset empties first,
        // nothing is left behind.
        "content_type_fields.content_type_fields_search_reindex_del raises=false",
        // Writes: refolds the search text of the places whose translated names
        // were deleted. An UPDATE of `divisions` rows that already exist, never
        // an insert, so whichever of the two tables the reset empties first,
        // nothing is left behind.
        "translations.translations_division_search_del raises=false",
        // Writes: starts a visitor's retention clock when its last conversation
        // goes (#183 D1). An UPDATE of `helpdesk_visitors` rows that already
        // exist, never an insert, and the reset empties that table itself.
        "helpdesk_conversations.helpdesk_conversations_visitor_since raises=false",
      ].sort(),
    );
  });

  it("🔒 puts every APPEND_ONLY table behind a trigger that really does raise", async () => {
    // The cross-check between the hand-written list and the derived fact. The
    // list exists because `raises` is necessary but not sufficient — see
    // `organizations` above — so this asserts the half that IS implied: nothing
    // is being truncated to dodge a trigger that was never going to object.
    const raising = await prisma.$queryRaw<{ table: string }[]>`
      SELECT DISTINCT c.relname AS table
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE NOT t.tgisinternal
         AND n.nspname = 'public'
         AND (t.tgtype & 8) <> 0
         AND position('RAISE EXCEPTION' in upper(p.prosrc)) > 0`;

    // The corpus, before the verdict. An empty result would make every
    // assertion below pass while measuring nothing — a wrong bitmask, a renamed
    // column, or a schema that is not `public` all look like "no offenders".
    expect(raising.length, "the probe found no refusing trigger at all").toBeGreaterThan(0);

    const names = raising.map((r) => r.table);
    for (const table of APPEND_ONLY.keys()) {
      expect(
        names,
        `${table} is truncated instead of deleted on the grounds that a trigger refuses the ` +
          `delete, and no such trigger exists. Either the trigger was dropped — in which case ` +
          `take the table out of APPEND_ONLY and let it go through the cheap path — or the ` +
          `reason recorded there is wrong.`,
      ).toContain(table);
    }
  });

  it("🔒 keeps the truncate closure small, which is the whole reason it is computed", async () => {
    const closure = truncateClosure(await foreignKeys());
    for (const table of APPEND_ONLY.keys()) expect(closure).toContain(table);

    // The old reset's problem in miniature: `TRUNCATE users CASCADE` drags in
    // 101 tables. If a foreign key ever joins a ledger to the rest of the
    // schema, this number climbs and every test that writes a stock movement
    // starts paying for it — visibly, here, rather than as a suite that got
    // slower for no reason anybody could name.
    // 7 since F-159: a renewal cycle points at the invoice it was issued as, and its
    // charge attempts point at the cycle. Two small tables, named here.
    // 8 since #356: one row for each overdue invoice that was told, pointing at it.
    expect(
      closure.length,
      `the tables that must be truncated with the append-only ledgers have grown to ` +
        `${closure.length}: ${closure.join(", ")}. Check what new foreign key points at one of ` +
        `them before raising this number.`,
    ).toBeLessThanOrEqual(8);
  });

  it("🔒 empties an append-only ledger the database refuses to let a test delete from", async () => {
    // The reproduction. Before the ledgers were truncated, this reset raised
    // `stock_movements is append-only` — from inside `beforeEach`, in whichever
    // test happened to run after one that moved stock.
    await resetDatabase();
    const [location, reason, uom] = await Promise.all([
      prisma.stockLocation.findFirstOrThrow({ where: { organizationId: ROOT_ORGANIZATION_ID } }),
      prisma.stockReason.findFirstOrThrow(),
      prisma.unitOfMeasure.findFirstOrThrow(),
    ]);
    const unit = await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        translationGroupId: "m53-ledger",
        unitOfMeasureId: uom.id,
      },
    });
    await prisma.stockMovement.create({
      data: {
        productUnitId: unit.id,
        stockLocationId: location.id,
        quantity: 1,
        kind: "adjustment",
        reasonId: reason.id,
      },
    });
    expect(
      await prisma.stockMovement.count(),
      "no movement was written — this case would pass vacuously",
    ).toBe(1);

    await expect(resetDatabase()).resolves.toBeUndefined();
    expect(await prisma.stockMovement.count()).toBe(0);
  });
});
