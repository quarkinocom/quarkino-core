import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { claim } from "../../src/database/claim.js";

/**
 * The proof that a conditional write is a claim on THIS database (W3.2).
 *
 * ## Why this test exists before the nine fixes that need it
 *
 * Nine repairs in wave 3 are "move the precondition into the `where` and read
 * the count". If `count` is not the outcome of a single guarded statement, all
 * nine are no-ops that look repaired: their sequential scenarios pass, the
 * defect survives, and nothing is red.
 *
 * That is not hypothetical. Prisma has open reports of `updateMany` dropping
 * non-primary-key predicates on **MySQL** (prisma/prisma#28840, #10207) and of
 * a `SELECT`-then-`UPDATE` shape (#8612), both of which break exactly this
 * pattern. This project is PostgreSQL, where it should compile to one
 * statement — **should**, which is why it is asserted rather than assumed, in
 * the one place a future engine change would be noticed.
 *
 * ## Two assertions, and only one of them is enough
 *
 * 🔴 **A race that produces one winner is not proof.** Eight concurrent
 * conditional updates can yield exactly one winner on a machine fast enough to
 * serialise them by accident, with the predicate silently dropped. So the
 * second test reads the **emitted SQL** and requires the precondition to be in
 * the `WHERE`. The race says the behaviour is right today; the statement says
 * it is right because of the reason we think.
 */

const CONCURRENCY = 8;

/** A row with a decision column, created fresh per test. */
async function seedToken(): Promise<string> {
  const token = await prisma.otpToken.create({
    data: {
      email: `claim-${Math.random().toString(36).slice(2)}@example.com`,
      codeHash: "x".repeat(32),
      expiresAt: new Date(Date.now() + 600_000),
    },
  });
  return token.id;
}

describe("a conditional updateMany is a claim (W3.2)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it(`${CONCURRENCY} concurrent claims on one row produce exactly one winner`, async () => {
    const id = await seedToken();

    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, () =>
        prisma.otpToken.updateMany({
          where: { id, consumedAt: null },
          data: { consumedAt: new Date() },
        }),
      ),
    );

    const winners = results.filter((r) => r.count === 1);
    expect(
      winners.length,
      `${CONCURRENCY} concurrent conditional updates produced ${winners.length} winners. ` +
        "Exactly one row can move out of `consumedAt: null`, so anything else means the " +
        "precondition is not part of the statement — see docs/concurrency-contract.md, idiom A.",
    ).toBe(1);
    expect(results.filter((r) => r.count === 0)).toHaveLength(CONCURRENCY - 1);
  });

  it("the same race through `claim()` produces exactly one `true`", async () => {
    const id = await seedToken();

    const won = await Promise.all(
      Array.from({ length: CONCURRENCY }, () =>
        claim(prisma.otpToken, { id, consumedAt: null }, { consumedAt: new Date() }),
      ),
    );

    expect(won.filter(Boolean)).toHaveLength(1);
  });

  it("a claim whose precondition never held loses, and is indistinguishable from losing a race", async () => {
    // Idiom A cannot tell "somebody beat me" from "it was never true". A caller
    // that needs to know is idiom D and owes a recovery read — asserted here so
    // the contract's sentence has a test behind it.
    const id = await seedToken();
    await prisma.otpToken.update({ where: { id }, data: { consumedAt: new Date() } });

    expect(await claim(prisma.otpToken, { id, consumedAt: null }, { consumedAt: new Date() })).toBe(
      false,
    );
    expect(
      await claim(
        prisma.otpToken,
        { id: "no-such-token", consumedAt: null },
        { consumedAt: new Date() },
      ),
    ).toBe(false);
  });
});

describe("the emitted statement carries the precondition (W3.2 AC3)", () => {
  // A second client, because query events need `log: [{ emit: "event" }]` at
  // construction and the app's singleton is deliberately quiet. Same database,
  // same adapter — the point is the SQL this driver generates, not the pool.
  const logged = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env["DATABASE_URL"] }),
    log: [{ emit: "event", level: "query" }],
  });

  afterAll(async () => {
    await logged.$disconnect();
  });

  it("an UPDATE from a conditional updateMany names both the id and the precondition", async () => {
    const statements: string[] = [];
    logged.$on("query", (event) => statements.push(event.query));

    const id = await seedToken();
    await logged.otpToken.updateMany({
      where: { id, consumedAt: null },
      data: { consumedAt: new Date() },
    });

    const updates = statements.filter((sql) => /^\s*UPDATE/i.test(sql));
    expect(
      updates,
      `no UPDATE was emitted at all; statements seen:\n${statements.join("\n")}`,
    ).not.toHaveLength(0);

    // 🔴 The predicate has to look INSIDE the WHERE clause, not at the whole
    // statement. `UPDATE otp_tokens SET consumed_at = $1 WHERE id = $2` — the
    // UNGUARDED form this test exists to catch — contains "consumed_at",
    // \"id\" = and WHERE, so a test of the whole string passes on exactly the
    // failure it is written to detect. The first version of this assertion did.
    const guarded = updates.filter((sql) => {
      // 🔴 TWICE vacuous before this line. The first version tested the WHOLE
      // statement, which contains `consumed_at` in its SET clause. The second
      // took everything after WHERE — which runs into `RETURNING`, whose column
      // list names every column in the table. Both passed against the exact
      // unguarded statement they exist to catch. The clause is what is BETWEEN
      // the two keywords, and nothing else.
      const where = sql.split(/\bWHERE\b/i)[1]?.split(/\bRETURNING\b/i)[0];
      return where !== undefined && /consumed_at/i.test(where) && /"id"\s*=/i.test(where);
    });
    expect(
      guarded.length,
      "🔴 The emitted UPDATE does not carry `consumed_at` in its WHERE clause. `count` is then " +
        "the number of rows matching the id ALONE, which is always 1, so every concurrent caller " +
        "wins. Nine wave-3 repairs depend on this; switch idiom A's default to $executeRaw " +
        "(as `moveUnitAvailability` already does) before going further.\n\n" +
        updates.join("\n"),
    ).toBeGreaterThan(0);
  });
});
