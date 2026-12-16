import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { softDeleteUserIfAllowed } from "../../src/repositories/user/user.repository.js";
import {
  administratorFloorTransaction,
  lockAdministratorFloor,
} from "../../src/services/authz/guards.js";
import { ServiceUnavailableError } from "../../src/utils/app-error.js";
import { composeFirstParty } from "../helpers/composition.js";

await composeFirstParty();

/**
 * #1379 — a queue of administrator changes waits, or refuses cleanly.
 *
 * The lock of #1078 serialises every change that can remove an administrator.
 * `last-admin-floor.test.ts` holds the invariant; this file holds what happens
 * to the callers who wait. On the shared runner the eighth erasure waited
 * longer than the client's default budget and the caller saw an unhandled
 * error.
 *
 * The slow database is made here by the thing that made it slow there:
 * somebody else holding the lock. No timing is guessed from the machine.
 */

const ADMINS = 8;

/** Longer than the client's default five seconds for a whole transaction. */
const HELD_PAST_THE_DEFAULT_MS = 6_500;

async function seedAdministrators(): Promise<string[]> {
  const ids: string[] = [];
  for (let n = 0; n < ADMINS; n += 1) {
    const row = await prisma.user.create({
      data: { email: `queue${n}@example.com`, role: "ADMIN", passwordHash: `hash-${n}` },
    });
    ids.push(row.id);
  }
  return ids;
}

/** Hold the administrator lock for a while; resolves once it is held. */
async function holdTheLock(ms: number): Promise<{ released: Promise<void> }> {
  let held!: () => void;
  const isHeld = new Promise<void>((resolve) => {
    held = resolve;
  });
  const released = prisma.$transaction(
    async (tx) => {
      await lockAdministratorFloor(tx);
      held();
      await tx.$executeRaw`SELECT pg_sleep(${ms / 1000}::float8)`;
    },
    { maxWait: 10_000, timeout: ms + 10_000 },
  );
  await isHeld;
  return { released };
}

describe("#1379 — administrator changes queued behind the lock", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("eight erasures behind a lock held past the default budget all end, and one administrator remains", async () => {
    const ids = await seedAdministrators();
    const lock = await holdTheLock(HELD_PAST_THE_DEFAULT_MS);

    const settled = await Promise.allSettled(ids.map((id) => softDeleteUserIfAllowed(id)));
    await lock.released;

    const failures = settled.filter((s) => s.status === "rejected");
    expect(failures, "an erasure gave up waiting for its turn").toEqual([]);
    const outcomes = settled.map((s) => (s.status === "fulfilled" ? s.value : "rejected"));
    expect(outcomes.filter((o) => o === "ok")).toHaveLength(ADMINS - 1);
    expect(outcomes.filter((o) => o === "last_admin")).toHaveLength(1);
    expect(
      await prisma.user.count({ where: { role: "ADMIN", status: "ACTIVE", deletedAt: null } }),
    ).toBe(1);
  }, 60_000);

  it("a caller whose budget runs out is refused with a 503 it can retry, and nothing is written", async () => {
    const [id] = await seedAdministrators();
    const lock = await holdTheLock(1_500);

    const attempt = administratorFloorTransaction(
      async (tx) => {
        await lockAdministratorFloor(tx);
        await tx.user.update({ where: { id }, data: { status: "DISABLED" } });
      },
      { maxWait: 300, timeout: 300 },
    );

    await expect(attempt).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(attempt).rejects.toMatchObject({
      statusCode: 503,
      messageKey: "authz.administrators_busy",
    });
    await lock.released;
    expect((await prisma.user.findUniqueOrThrow({ where: { id } })).status).toBe("ACTIVE");
  }, 30_000);
});

describe("#1379 — every taker of the lock runs in the queue's transaction", () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "generated" ? [] : sourceFiles(path);
      return entry.name.endsWith(".ts") ? [path] : [];
    });
  }

  it("a file opens one such transaction for each time it takes the lock", () => {
    const takers: Record<string, { locks: number; transactions: number }> = {};
    for (const file of sourceFiles("src")) {
      const text = readFileSync(file, "utf8");
      const locks = text.split("await lockAdministratorFloor(tx)").length - 1;
      if (locks === 0) continue;
      takers[file] = {
        locks,
        transactions: text.split("administratorFloorTransaction(async (tx) =>").length - 1,
      };
    }

    // The members, so a file that stops taking the lock is noticed too.
    expect(Object.keys(takers).sort()).toEqual([
      "src/repositories/user/user.repository.ts",
      "src/services/authz/role-admin.service.ts",
    ]);
    for (const [file, counted] of Object.entries(takers)) {
      expect(counted.transactions, `${file} takes the lock in a plain transaction`).toBe(
        counted.locks,
      );
    }
  });
});
