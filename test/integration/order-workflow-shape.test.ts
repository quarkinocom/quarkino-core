import { describe, expect, it, beforeAll } from "vitest";

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");

/**
 * An edge is addressed by where it GOES (wave 3, W3.10).
 *
 * ## The defect this exists because of
 *
 * W3.10 needed an auto-cancel for an unpaid order, and the first attempt added
 * a new `expire_unpaid` transition from `pending_payment` to `cancelled` beside
 * the existing `cancel_unpaid`. It would never have run.
 *
 * `transitionOrder` resolves a move by its TARGET STATE:
 *
 * ```ts
 * const transition = options.find((candidate) => candidate.toKey === toStateKey);
 * ```
 *
 * and `runDueAutoTransitions` invokes a timed transition by passing
 * `transition.toKey`. So a second edge between one pair of states is
 * unreachable: `find` returns the first, every time. Its guard would never
 * refuse, its effects would never run, and **the sweep would report success**,
 * because something did move — just not through the edge that was configured.
 *
 * ## 🔴 What I got wrong about the fix, and why it is written down
 *
 * The first version of this file enumerated the seeded transitions and asserted
 * that no two shared a `(fromKey, toKey)` pair. It passed. It also passed with
 * a genuine duplicate injected into the seed — which is how it was found — and
 * the reason is that **the schema has enforced this all along**:
 *
 * ```prisma
 * @@unique([fromKey, toKey])
 * ```
 *
 * The duplicate never reached the query, because the seed's `upsert` failed
 * first. That check was an enumeration over a set the database makes empty by
 * construction: it could never fail for the reason it was written, and it would
 * have sat in the suite looking like protection.
 *
 * So what is asserted is the CONSTRAINT — the thing that can actually be lost,
 * since a future migration dropping it would leave the resolver silently
 * ambiguous again and nothing else in the suite would notice — and it is
 * asserted by attempting the insert rather than by reading the catalogue. The
 * reason it matters lives here, next to the assertion, because
 * `@@unique([fromKey, toKey])` in the schema reads as ordinary tidiness and is
 * not.
 */
describe("the order workflow stays unambiguous by (from, to)", () => {
  beforeAll(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
  });

  it("the database refuses a second transition between the same pair of states", async () => {
    // 🔴 Asserted by TRYING IT, not by reading the catalogue. The first attempt
    // at this clause looked for a `pg_constraint` row matching
    // `UNIQUE (from_key, to_key)` and found none — Prisma implements
    // `@@unique` as a unique INDEX, so the catalogue query was looking in the
    // wrong table and would have reported the constraint missing while it was
    // working perfectly. A probe that performs the write cannot be wrong about
    // where the rule lives.
    const cancel = await prisma.orderTransition.findUniqueOrThrow({
      where: { key: "cancel_unpaid" },
    });
    await expect(
      prisma.orderTransition.create({
        data: {
          key: "expire_unpaid_probe",
          label: "Probe",
          fromKey: cancel.fromKey,
          toKey: cancel.toKey,
          sortOrder: 999,
        },
      }),
      "`transitionOrder` finds an edge by its TARGET STATE, so without this a " +
        "second edge between one pair of states is unreachable — its guard " +
        "never refuses and its effects never run, silently, while the caller " +
        "sees success",
    ).rejects.toMatchObject({ code: "P2002" });

    // Non-vacuity: the same insert with a DIFFERENT destination is accepted, so
    // the refusal above is about the pair and not about inserting at all.
    const ok = await prisma.orderTransition.create({
      data: {
        key: "probe_other",
        label: "Probe",
        fromKey: cancel.fromKey,
        toKey: "refunded",
        sortOrder: 998,
      },
    });
    await prisma.orderTransition.delete({ where: { id: ok.id } });
  });

  it("the unpaid cancellation carries the clock and the guard written for it (#829)", async () => {
    // The auto-cancel is what makes a HELD redemption safe: without it an
    // abandoned checkout holds a coupon use forever. Asserted on the seeded row
    // rather than on the seed source, because a deployed instance gets this
    // from a migration and the two have to agree.
    const cancel = await prisma.orderTransition.findUniqueOrThrow({
      where: { key: "cancel_unpaid" },
    });
    expect(cancel.autoAfterMinutes, "the sweep only fires a transition with a window").toBe(2880);
    expect(cancel.guardKeys).toContain("guard.payment_unsettled");
    expect(cancel.effectKeys).toContain("effect.release_coupon_redemptions");

    const settle = await prisma.orderTransition.findUniqueOrThrow({
      where: { key: "settle_payment" },
    });
    expect(settle.effectKeys).toContain("effect.confirm_coupon_redemptions");
  });
});
