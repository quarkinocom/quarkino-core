import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  deactivateUserIfAllowed,
  demoteAdminIfAllowed,
  softDeleteUserIfAllowed,
} from "../../src/repositories/user/user.repository.js";
import { composeFirstParty } from "../helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * #1078 — the instance always keeps an administrator.
 *
 * The three functions below guard the same invariant the same way: count the
 * active admins, refuse at one, then write. A transaction is not
 * serialisability — under READ COMMITTED every concurrent caller counts the
 * same population, every one of them passes, and every one of them writes.
 *
 * ## Why the property and not the timing
 *
 * `docs/concurrency-contract.md`'s reproduction rule: two concurrent requests
 * is not a reproduction. These fire **one request per administrator**, all at
 * once, and assert the thing the feature is sold on — *somebody can still log
 * in and undo this*. A test that asserted "the second call answers
 * `last_admin`" would be asserting an ordering, which is exactly what is not
 * guaranteed here.
 *
 * ## Why the counts are EXACT and not a floor
 *
 * `>= 1 survivor` is satisfied by a guard that refuses everything, which is the
 * over-fix this family invites. Under a lock that actually holds, the outcome is
 * not merely safe, it is determined: whatever order the callers arrive in,
 * exactly one of them finds itself looking at the last administrator. So each
 * scenario pins **seven `ok`, one `last_admin`, one survivor** — a number a
 * broken guard misses in one direction and an over-eager one misses in the
 * other.
 */

const ADMINS = 8;

/** Emails the paired rounds create, cleared between them. */
const PAIR_PREFIX = "pair";

/** Eight active administrators, and nothing else that could hold the floor. */
async function seedAdministrators(): Promise<string[]> {
  const ids: string[] = [];
  for (let n = 0; n < ADMINS; n += 1) {
    const row = await prisma.user.create({
      data: { email: `admin${n}@example.com`, role: "ADMIN", passwordHash: `hash-${n}` },
    });
    ids.push(row.id);
  }
  return ids;
}

function survivors() {
  return prisma.user.count({ where: { role: "ADMIN", status: "ACTIVE", deletedAt: null } });
}

describe("#1078 — an instance cannot be left with no administrator", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("eight concurrent demotions cannot demote every administrator", async () => {
    const ids = await seedAdministrators();

    const outcomes = await Promise.all(ids.map((id) => demoteAdminIfAllowed(id)));

    expect(await survivors(), "every administrator was demoted at once").toBe(1);
    expect(outcomes.filter((o) => o === "ok")).toHaveLength(ADMINS - 1);
    expect(outcomes.filter((o) => o === "last_admin")).toHaveLength(1);
  });

  it("eight concurrent deactivations cannot disable every administrator", async () => {
    const ids = await seedAdministrators();

    const outcomes = await Promise.all(ids.map((id) => deactivateUserIfAllowed(id)));

    expect(await survivors(), "every administrator was disabled at once").toBe(1);
    expect(outcomes.filter((o) => o === "ok")).toHaveLength(ADMINS - 1);
    expect(outcomes.filter((o) => o === "last_admin")).toHaveLength(1);
  });

  it("eight concurrent erasures cannot erase every administrator", async () => {
    const ids = await seedAdministrators();

    const outcomes = await Promise.all(ids.map((id) => softDeleteUserIfAllowed(id)));

    expect(await survivors(), "every administrator was erased at once").toBe(1);
    expect(outcomes.filter((o) => o === "ok")).toHaveLength(ADMINS - 1);
    expect(outcomes.filter((o) => o === "last_admin")).toHaveLength(1);
  });

  it("🔴 two doors, the last two administrators, at the same moment — eight rounds", async () => {
    // The cross-door case, at the boundary and not near it.
    //
    // 🔴 The first version of this scenario sent eight callers through the three
    // doors at once and PASSED against a lock deliberately keyed PER DOOR — three
    // independent locks, which is the exact defect it was written to catch.
    // Measured, not suspected. Splitting eight callers across three doors leaves
    // at most three racing, the doors have very different latencies (an erasure
    // is an order of magnitude slower than a demotion), and by the time the last
    // caller of any door ran, enough had committed. It passed on luck.
    //
    // What discriminates is the boundary: **exactly two administrators left, and
    // two callers arriving through two different doors.** Both count two, both
    // pass, and the instance is empty — unless one lock covers both doors. Eight
    // independent rounds rather than one, because a single observation of a race
    // is an anecdote.
    for (let round = 0; round < 8; round += 1) {
      await prisma.user.deleteMany({ where: { email: { startsWith: PAIR_PREFIX } } });
      const a = await prisma.user.create({
        data: { email: `${PAIR_PREFIX}-a-${round}@example.com`, role: "ADMIN" },
      });
      const b = await prisma.user.create({
        data: { email: `${PAIR_PREFIX}-b-${round}@example.com`, role: "ADMIN" },
      });

      const outcomes = await Promise.all([
        demoteAdminIfAllowed(a.id),
        deactivateUserIfAllowed(b.id),
      ]);

      expect(
        await survivors(),
        `round ${round}: the last two administrators left through two different doors`,
      ).toBe(1);
      expect(outcomes.filter((o) => o === "ok")).toHaveLength(1);
      expect(outcomes.filter((o) => o === "last_admin")).toHaveLength(1);
    }
  });

  it("🔴 non-vacuity — run sequentially, the same calls empty the set down to one and stop", async () => {
    // Without this, every assertion above passes against a guard that refuses
    // everything: nobody is demoted, so somebody always survives.
    const ids = await seedAdministrators();

    const outcomes: string[] = [];
    for (const id of ids) outcomes.push(await demoteAdminIfAllowed(id));

    expect(outcomes.filter((o) => o === "ok")).toHaveLength(ADMINS - 1);
    expect(outcomes.at(-1)).toBe("last_admin");
    expect(await survivors()).toBe(1);
  });
});
