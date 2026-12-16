import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * #1078, the other door: the floor is also removable through the ROLE path.
 *
 * `assertFloorSurvives` is the better-looking guard of the two — it counts
 * AFTER the write, inside the transaction, deliberately, so that it cannot be
 * defeated by a way of losing a holder that nobody modelled. What it still
 * cannot see is another transaction: each caller's after-count runs before any
 * of them commits, so every one of them sees the others' holders still standing.
 *
 * ## 🔴 What it took to get a reproduction that means anything
 *
 * Three attempts, and the first two were the shape this wave keeps finding.
 *
 *  1. **Two concurrent revocations** — green. Then **eight** — green. The
 *     natural window is the gap between two adjacent statements.
 *  2. **A 150 ms delay in the guard** — red every time, which is what proved the
 *     defect is real rather than absent. But moving that delay into the test as
 *     a `stall` made it **flaky**: pass, fail, pass on three consecutive runs.
 *     `setUserRoles` does four queries before it opens its transaction, so
 *     whether two callers are ever inside the guard together is a matter of
 *     scheduling. A test like that reports the defect as fixed on most runs.
 *  3. **A barrier** — the two callers rendezvous inside the guard. Not "they
 *     probably overlap": neither proceeds until the other has arrived.
 *
 * Under a lock that holds, two callers cannot be inside the region at once, so
 * the barrier is never completed and each falls through its grace period. That
 * is the cost of the scenario — a few hundred milliseconds per round — and it
 * is also the proof: the rendezvous failing to happen IS the fix working.
 *
 * 🔴 The mock wraps `assertFloorSurvives`, NOT `countFloorHolders`. The count
 * that decides is the one `assertFloorSurvives` makes inside its own module,
 * which never goes through an export binding a mock can reach; the call a mock
 * does intercept is the `holdersBefore` one, taken before the transaction opens.
 * The first version wrapped the count and the scenario stayed green.
 */

/** A rendezvous for `n` callers. Everybody waits until all `n` arrive, or until `graceMs`. */
function rendezvous(n: number, graceMs: number) {
  let waiting: (() => void)[] = [];
  return async function arrive(): Promise<void> {
    if (waiting.length + 1 >= n) {
      const held = waiting;
      waiting = [];
      for (const release of held) release();
      return;
    }
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      setTimeout(() => {
        waiting = waiting.filter((r) => r !== resolve);
        resolve();
      }, graceMs);
    });
  };
}

let arrive: (() => Promise<void>) | null = null;

vi.mock("../../src/services/authz/guards.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/services/authz/guards.js")>(
    "../../src/services/authz/guards.js",
  );
  return {
    ...actual,
    assertFloorSurvives: async (...args: Parameters<typeof actual.assertFloorSurvives>) => {
      if (arrive) await arrive();
      return actual.assertFloorSurvives(...args);
    },
  };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setUserRoles } = await import("../../src/services/authz/role-admin.service.js");
const { FLOOR_CAPABILITY, countFloorHolders } = await import("../../src/services/authz/guards.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

const ROUNDS = 4;

/** An actor who outranks the floor role and does not hold the floor themselves. */
async function seedActor(): Promise<string> {
  const role = await prisma.role.create({
    data: { key: "race-actor", name: "Actor", level: 100 },
  });
  const actor = await prisma.user.create({
    data: {
      email: "actor@example.com",
      role: "ADMIN",
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  return actor.id;
}

/** Exactly two floor holders, fresh for each round. */
async function seedTwoHolders(round: number): Promise<string[]> {
  const floorRole = await prisma.role.create({
    data: {
      key: `race-floor-${round}`,
      name: "Instance",
      level: 50,
      capabilities: { create: [{ capability: FLOOR_CAPABILITY }] },
    },
  });
  const ids: string[] = [];
  for (const side of ["a", "b"]) {
    const row = await prisma.user.create({
      data: {
        email: `holder-${round}-${side}@example.com`,
        role: "ADMIN",
        roleAssignments: { create: { roleId: floorRole.id } },
      },
    });
    ids.push(row.id);
  }
  return ids;
}

describe("#1078 — the floor cannot be revoked out from under itself", () => {
  beforeEach(async () => {
    await resetDatabase();
    arrive = null;
  });

  it("the last two floor holders cannot be revoked at the same moment", async () => {
    const actorId = await seedActor();

    for (let round = 0; round < ROUNDS; round += 1) {
      const holders = await seedTwoHolders(round);
      expect(await countFloorHolders(prisma)).toBe(2);
      arrive = rendezvous(2, 250);

      const results = await Promise.allSettled(holders.map((id) => setUserRoles(id, [], actorId)));
      arrive = null;

      expect(
        await countFloorHolders(prisma),
        `round ${round}: both holders lost the grant at once — the instance can no longer administer itself`,
      ).toBe(1);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

      await prisma.user.deleteMany({ where: { email: { startsWith: `holder-${round}-` } } });
    }
  });

  it("🔴 non-vacuity — with no rendezvous, the first revocation still succeeds", async () => {
    // Without this, the scenario above passes against a guard that refuses every
    // revocation: nobody loses the grant, so a holder always survives. It runs
    // with the rendezvous OFF, so it also says the wrapper is not what decides.
    const actorId = await seedActor();
    const holders = await seedTwoHolders(0);

    await expect(setUserRoles(holders[0]!, [], actorId)).resolves.toBeDefined();
    await expect(setUserRoles(holders[1]!, [], actorId)).rejects.toThrow();
    expect(await countFloorHolders(prisma)).toBe(1);
  });
});
