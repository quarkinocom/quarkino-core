import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * A filter and a repository's own rule BOTH apply (#694).
 *
 * ## What is being tested, and what would be untestable
 *
 * `{ ...filter, ...ownRule }` is a merge, not a conjunction. A key written on
 * both sides survives once, and which side wins depends on the order of two
 * lines in a file that knows nothing about the feature on the other side.
 *
 * Each case below names the key that collides and both places it comes from,
 * because "expected 1 row, got 2" is not a description of this defect — it is
 * the symptom, and the fix is in neither of the two files the reader would go
 * looking in.
 *
 * ## The discriminator, stated for each case
 *
 * A test that returns the same answer under the correct implementation and the
 * plausible broken one has measured nothing. So both are named:
 *
 *  - **Users.** The filter asks for tombstones; the repository rule says live
 *    rows only. Under `AND` they contradict, so the answer is NO rows. Under a
 *    merge the rule is spread LAST and wins, so the answer is EVERY LIVE USER —
 *    the operator's filter having silently disappeared.
 *  - **IP blocks.** The filter asks for blocks expiring before now; `active`
 *    asks for blocks expiring after it. Under `AND`, no rows. Under a merge the
 *    active clause is spread last and wins, so the answer is the live block, and
 *    the operator is shown a list that ignores what they asked for.
 *
 * In both, the two answers differ by more than one row, and neither is empty by
 * accident — which is what makes them evidence rather than decoration.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { listUsers } = await import("../../src/repositories/user/user.repository.js");
const { listIpBlocks } = await import("../../src/services/security/ip-block.service.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

describe("a caller's filter and a repository's own rule both apply (#694)", () => {
  it("does not let the list's own `deletedAt` rule silence a filter on the same key", async () => {
    const live = await asUser(app, { firstName: "Live" });
    const gone = await asUser(app, { firstName: "Gone" });
    await prisma.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

    // `deletedAt` is written by BOTH: by the caller's filter, asking for
    // tombstones, and by `toUsersWhere`, which writes `deletedAt: null` unless
    // `includeDeleted` is set. The two contradict, so a conjunction has no
    // answer — and that is the point: the merge HAD an answer, because the
    // repository's rule was spread second and won.
    const { rows, total } = await listUsers({
      filter: { deletedAt: { not: null } },
      includeDeleted: false,
    });

    expect(
      rows.map((row) => row.id),
      "`deletedAt` is written twice — by the caller's filter (`{ deletedAt: { not: null } }`) and " +
        "by the repository's own rule (`toUsersWhere` writes `deletedAt: null` unless " +
        "`includeDeleted`). Under a spread the second one wins and the filter vanishes, so this " +
        "returns every live user. Compose them under `AND`.",
    ).toEqual([]);
    expect(total).toBe(0);

    // The control, and it is load-bearing: without it a repository that
    // returned nothing at all would pass the assertion above.
    const unfiltered = await listUsers({});
    expect(unfiltered.rows.map((row) => row.id)).toEqual([live.id]);
    expect(unfiltered.total).toBe(1);
  });

  it("does not let `role` silence a filter on `role` either — the same shape, a different key", async () => {
    const customer = await asUser(app, { firstName: "Customer" });
    await asUser(app, { firstName: "Operator", role: "ADMIN" });

    // Asking for admins through the filter and customers through the parameter
    // is a contradiction. A merge answers it, by ignoring one of them.
    const { rows } = await listUsers({ filter: { role: "ADMIN" }, role: "CUSTOMER" });
    expect(
      rows.map((row) => row.id),
      "`role` is written by the filter and by the repository's own parameter. A spread keeps one",
    ).toEqual([]);

    const onlyCustomers = await listUsers({ role: "CUSTOMER" });
    expect(onlyCustomers.rows.map((row) => row.id)).toEqual([customer.id]);
  });

  it("🔒 does not let the ACTIVE rule silence an operator's expiry filter", async () => {
    const now = Date.now();
    await prisma.ipBlock.create({
      data: {
        cidr: "203.0.113.0/24",
        reason: "still-live",
        expiresAt: new Date(now + 86_400_000),
      },
    });
    await prisma.ipBlock.create({
      data: {
        cidr: "198.51.100.0/24",
        reason: "long-gone",
        expiresAt: new Date(now - 86_400_000),
      },
    });

    // The contract declares `expiresAt` as a date range, and `active: true`
    // writes `expiresAt: { gt: now }`. This is the collision that was LIVE
    // rather than latent: the operator asks for blocks expiring before now,
    // the list says blocks expiring after it, and under a spread the list's
    // clause is second and the operator's filter is discarded in silence.
    // `expiresTo`, not `expiresAtTo`: the contract names a range after the
    // column with its `At` trimmed, and a parameter it does not know is a 400
    // rather than a filter nobody applied (#544).
    const filtered = await listIpBlocks({
      active: true,
      expiresTo: new Date(now).toISOString(),
    } as never);
    expect(
      filtered.ipBlocks.map((row) => row.reason),
      "`expiresAt` is written by the contract's own date range and by the `active` clause. Under " +
        "a spread the `active` clause wins and the operator is shown a list that ignores the " +
        "window they asked for",
    ).toEqual([]);

    // Both controls, because an empty answer proves nothing on its own: the
    // active list still has its one row, and the filter still selects on its own.
    const active = await listIpBlocks({ active: true });
    expect(active.ipBlocks.map((row) => row.reason)).toEqual(["still-live"]);
    const expired = await listIpBlocks({ active: false });
    expect(expired.ipBlocks.map((row) => row.reason)).toEqual(["long-gone"]);
  });
});
