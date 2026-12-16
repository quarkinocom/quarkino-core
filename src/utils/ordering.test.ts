import { describe, expect, it } from "vitest";
import { assertPermutation, nextSortOrder } from "./ordering.js";

/**
 * The three conditions, as a truth table (#975).
 *
 * Written as a table rather than as prose scenarios because the point of this
 * function is that it refuses THREE different mistakes, and the interesting row
 * is the one the weaker version in the tree accepted.
 */
describe("assertPermutation", () => {
  const have = ["a", "b", "c"];
  const ok = (requested: string[]) =>
    expect(() => assertPermutation(have, requested, "x.mismatch")).not.toThrow();
  const no = (requested: string[]) =>
    expect(() => assertPermutation(have, requested, "x.mismatch")).toThrow();

  it("accepts every ordering of the same set", () => {
    ok(["a", "b", "c"]);
    ok(["c", "b", "a"]);
    ok(["b", "a", "c"]);
  });

  it("refuses a subset — the case that renumbers part of a level silently", () => {
    no(["a", "b"]);
    no(["a"]);
    no([]);
  });

  it("refuses a superset and a foreign id", () => {
    no(["a", "b", "c", "d"]);
    no(["a", "b", "d"]);
  });

  it("🔴 refuses a duplicate that does NOT shrink the set below the existing size", () => {
    // The row this function exists for. `[a,a,b,c]` has four entries and three
    // distinct ids, so `have.size === want.size` holds and every id belongs —
    // the two-condition guard that used to live in `entry-block.repository.ts`
    // accepted it, and it is exactly the shape #843 and #936 measured.
    no(["a", "a", "b", "c"]);
    // And the one a two-condition guard DOES catch, so the pair shows which
    // condition is doing the work.
    no(["a", "a", "b"]);
  });

  it("accepts an empty request against an empty set", () => {
    expect(() => assertPermutation([], [], "x.mismatch")).not.toThrow();
  });

  it("carries the caller's own message key", () => {
    expect(() => assertPermutation(have, ["a"], "menu.all_ids_must_be_existing_siblings")).toThrow(
      expect.objectContaining({ messageKey: "menu.all_ids_must_be_existing_siblings" }),
    );
  });

  it("refuses with a 400, not an unmapped Error", () => {
    // Both correct surfaces threw a bare `Error` and their callers converted it
    // with a catch-all — `reorderEntryBlocks` caught EVERYTHING and reported a
    // database failure as the caller's bad input. A typed refusal means no
    // caller needs one.
    expect(() => assertPermutation(have, ["a"], "x.mismatch")).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    );
  });
});

/**
 * The arithmetic, in isolation from Prisma (#881).
 *
 * The delegate is faked because the interesting property is not "does the query
 * run" — the endpoint scenarios cover that — it is **which number is taken from
 * the answer**, and the wrong one (`count()`) returns a plausible integer that
 * agrees with the right one until something is deleted.
 */
describe("nextSortOrder", () => {
  const model = (highest: number | null) => ({
    aggregate: (_args: { where: Record<string, unknown>; _max: { sortOrder: true } }) =>
      Promise.resolve({ _max: { sortOrder: highest } }),
  });
  /** A transaction client that records the SQL it was asked to run. */
  const txSpy = () => {
    const calls: string[] = [];
    return {
      calls,
      tx: {
        $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => {
          calls.push(query.join("?") + " :: " + JSON.stringify(values));
          return Promise.resolve(1);
        },
      },
    };
  };
  const tx = () => txSpy().tx;

  it("appends after the highest position among the siblings", async () => {
    await expect(nextSortOrder(tx(), model(4), {})).resolves.toBe(5);
    await expect(nextSortOrder(tx(), model(0), {})).resolves.toBe(1);
  });

  it("starts a childless parent at 0, not at 1", async () => {
    // `_max` is null when the scope is empty, and `null + 1` is 1 in the
    // arithmetic somebody writes by accident. The first child of a parent has
    // to be 0, because that is what the reorder renumbers to.
    await expect(nextSortOrder(tx(), model(null), {})).resolves.toBe(0);
  });

  it("🔴 is the highest plus one, which a gap makes visible", async () => {
    // Three rows at 0,1,2 with the first deleted leaves a maximum of 2 and a
    // count of 2. This function answers 3. `count()` answers 2, which is a
    // duplicate of a position that is still there — the defect on the surfaces
    // that computed their index that way.
    await expect(nextSortOrder(tx(), model(2), {})).resolves.toBe(3);
  });

  it("passes the scope through to the query unchanged", async () => {
    // The scope is the whole sibling key. A caller that forgets `parentId`
    // appends after the deepest sibling anywhere in the tree, which is a gap
    // rather than a tie and therefore does not show up in an order assertion.
    let seen: unknown;
    const spy = {
      aggregate: (args: { where: unknown; _max: { sortOrder: true } }) => {
        seen = args.where;
        return Promise.resolve({ _max: { sortOrder: null } });
      },
    };
    await nextSortOrder(tx(), spy, { taxonomyId: "t1", parentId: null });
    expect(seen).toEqual({ taxonomyId: "t1", parentId: null });
  });

  it("🔴 locks the scope BEFORE it reads the maximum", async () => {
    // Measured before this existed: six parallel creates against one form
    // produced [0,0,0,0,4,5]. Every aggregate that ran before the first insert
    // committed saw the same maximum, so the order is not the ordering — the
    // lock has to be taken first or it protects nothing.
    const order: string[] = [];
    const { calls, tx: client } = txSpy();
    const spy = {
      aggregate: (_a: { where: Record<string, unknown>; _max: { sortOrder: true } }) => {
        order.push("aggregate");
        return Promise.resolve({ _max: { sortOrder: 1 } });
      },
    };
    const locking = {
      $executeRaw: (q: TemplateStringsArray, ...v: unknown[]) => {
        order.push("lock");
        return client.$executeRaw(q, ...v);
      },
    };
    await nextSortOrder(locking, spy, { formId: "f1" });
    expect(order).toEqual(["lock", "aggregate"]);
    expect(calls[0]).toContain("pg_advisory_xact_lock");
    expect(calls[0]).toContain('["formId=f1"]');
  });

  it("keys the lock on the scope, and spells one scope one way", async () => {
    // Two call sites writing the same two conditions in a different order must
    // take the SAME lock — object literal order is a property of the call site,
    // not of the scope. A lock on the wrong key looks exactly like a lock.
    const a = txSpy();
    const b = txSpy();
    await nextSortOrder(a.tx, model(0), { taxonomyId: "t", parentId: null });
    await nextSortOrder(b.tx, model(0), { parentId: null, taxonomyId: "t" });
    expect(a.calls[0]).toEqual(b.calls[0]);

    // And two different scopes must not.
    const c = txSpy();
    await nextSortOrder(c.tx, model(0), { taxonomyId: "t", parentId: "p" });
    expect(c.calls[0]).not.toEqual(a.calls[0]);
  });
});
