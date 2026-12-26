import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asGuest, asOperatorIn } =
  await import("../../helpers/actors.js");
const { expandAlias } = await import("../../../src/services/authz/legacy-aliases.js");
const {
  METHOD,
  REJECT_REASON,
  makeHistory,
  openedAt,
  probeGateways,
  probeStore,
  seedHistoryInstance,
} = await import("../wallet/_deposit-history.js");

type DepositBody = import("../wallet/_deposit-history.js").DepositBody;
type PageBody = import("../wallet/_deposit-history.js").PageBody;
type History = import("../wallet/_deposit-history.js").History;

/**
 * Every wallet's deposits, for staff (M81 T81.10): the list a desk finds a
 * top-up in without knowing whose it is, and one deposit.
 *
 * Two people, each with the four deposits of `_deposit-history.ts`: every
 * filter has rows on both sides of it, so a filter that was ignored answers
 * eight and not four.
 */

let app: FastifyInstance;
let ann: History;
let bob: History;

beforeAll(async () => {
  app = await buildApp({ modules: ["wallet", "payments", probeGateways, probeStore] });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
});
beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  vi.clearAllMocks();
  await seedHistoryInstance();
  ann = await makeHistory(app, "ann@example.com", "ann");
  bob = await makeHistory(app, "bob@example.com", "bob");
});

/** The whole grant of a desk that reads deposits and nothing else. */
const desk = () => asAdminWithCapability(app, ["wallet_deposits:view"]);

const list = (cookie: string | undefined, query = "") =>
  app.inject({
    method: "GET",
    url: `/admin/wallet/deposits${query}`,
    headers: cookie ? { cookie } : {},
  });
const one = (cookie: string | undefined, id: string) =>
  app.inject({
    method: "GET",
    url: `/admin/wallet/deposits/${id}`,
    headers: cookie ? { cookie } : {},
  });

const idsOf = async (cookie: string, query: string) => {
  const res = await list(cookie, query);
  expect(res.statusCode, `${query}: ${res.body.slice(0, 300)}`).toBe(200);
  return (res.json() as PageBody).items.map((item) => item.depositId).sort();
};
const all = (history: History) =>
  [history.paid, history.pending, history.rejected, history.reversed].sort();

describe("GET /admin/wallet/deposits/count — how many the list's filters match", () => {
  const count = (cookie: string | undefined, query = "") =>
    app.inject({
      method: "GET",
      url: `/admin/wallet/deposits/count${query}`,
      headers: cookie ? { cookie } : {},
    });

  it("S1 — with each filter, the number of rows the list answers for it (#222)", async () => {
    const { cookie } = await desk();
    const at = encodeURIComponent(openedAt(30).toISOString());
    const queries = [
      "",
      "?status=PAID",
      `?userId=${ann.customer.id}`,
      "?productKey=tokens_10k",
      `?method=${METHOD.offline}`,
      `?from=${at}`,
      `?to=${at}`,
      `?userId=${ann.customer.id}&status=PAID`,
      "?userId=nobody",
    ];
    const counted: number[] = [];
    for (const query of queries) {
      const res = await count(cookie, query);
      expect(res.statusCode, `${query}: ${res.body}`).toBe(200);
      expect(res.json(), query).toEqual({ count: (await idsOf(cookie, query)).length });
      counted.push(res.json().count as number);
    }
    // Every filter narrowed: none of them answered the eight.
    expect(counted).toEqual([8, 2, 4, 4, 4, 4, 4, 1, 0]);
  });

  it("S2 — 400 for a backwards range and for a page position", async () => {
    const { cookie } = await desk();
    const at = (minutes: number) => encodeURIComponent(openedAt(minutes).toISOString());
    expectError(await count(cookie, `?from=${at(30)}&to=${at(10)}`), 400, "BAD_REQUEST");
    expectError(await count(cookie, "?limit=3"), 400);
  });

  it("S3 — 401 without a session, 403 without the grant", async () => {
    expectError(await count(asGuest().cookie), 401, "UNAUTHORIZED");
    const reviewer = await asAdminWithCapability(app, ["payments:review"]);
    expectError(await count(reviewer.cookie), 403, "FORBIDDEN");
  });

  it("S4 🔴 — 403 for one organisation's operator, whatever the filter; the instance's is served (#222)", async () => {
    const organization = await prisma.organization.create({
      data: { key: "tenant", name: "Tenant" },
    });
    const as = async (
      capability: "wallet_deposits:view" | "wallet_deposits:view@all_orgs",
      query = "",
    ) => {
      const { headers } = await asOperatorIn(app, organization, [capability]);
      return app.inject({ method: "GET", url: `/admin/wallet/deposits/count${query}`, headers });
    };

    for (const query of ["", `?userId=${ann.customer.id}`]) {
      const refused = await as("wallet_deposits:view", query);
      expect(expectError(refused, 403, "FORBIDDEN").key).toBe("wallet.instance_only");
      expect(Object.keys(refused.json())).toEqual(["error"]);
      expect(refused.body).not.toContain("count");
    }
    expect((await as("wallet_deposits:view@all_orgs")).json()).toEqual({ count: 8 });
    expect((await count((await desk()).cookie)).json()).toEqual({ count: 8 });
  });
});

describe("GET /admin/wallet/deposits — every wallet's top-ups, for staff", () => {
  it("AC4 — with wallet_deposits:view, the list answers both people's deposits with whose each is", async () => {
    const { cookie } = await desk();

    const res = await list(cookie);

    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    const body = res.json() as PageBody;
    expect(body.items.map((item) => item.depositId).sort()).toEqual(
      [...all(ann), ...all(bob)].sort(),
    );
    const owners = new Map(body.items.map((item) => [item.depositId, item.userId]));
    for (const id of all(ann)) expect(owners.get(id)).toBe(ann.customer.id);
    for (const id of all(bob)) expect(owners.get(id)).toBe(bob.customer.id);
    // And who that is, as the back office names a person: resolved, not a bare id.
    const named = body.items.find((item) => item.depositId === bob.paid) as DepositBody & {
      user: { id: string; displayName: string; deleted: boolean } | null;
    };
    expect(named.user).toMatchObject({ id: bob.customer.id, deleted: false });
    expect(typeof named.user?.displayName).toBe("string");
    // The refused one says why, to staff as to its owner.
    expect(body.items.find((item) => item.depositId === ann.rejected)).toMatchObject({
      status: "FAILED",
      walletId: ann.walletId,
      userId: ann.customer.id,
      paidBy: { kind: "method", key: METHOD.offline, label: "Card to card" },
      payment: { trackingCode: ann.tracking.rejected, status: "FAILED" },
      rejectReason: REJECT_REASON,
    });
  });

  it("AC4 — filters by status", async () => {
    const { cookie } = await desk();
    expect(await idsOf(cookie, "?status=PAID")).toEqual([ann.paid, bob.paid].sort());
    expect(await idsOf(cookie, "?status=FAILED")).toEqual([ann.rejected, bob.rejected].sort());
    expect(await idsOf(cookie, "?status=REVERSED")).toEqual([ann.reversed, bob.reversed].sort());
    expect(await idsOf(cookie, "?status=SUPERSEDED")).toEqual([]);
  });

  it("AC4 — filters by userId: one person's deposits and nobody else's", async () => {
    const { cookie } = await desk();
    expect(await idsOf(cookie, `?userId=${ann.customer.id}`)).toEqual(all(ann));
    expect(await idsOf(cookie, `?userId=${bob.customer.id}`)).toEqual(all(bob));
    expect(await idsOf(cookie, "?userId=nobody")).toEqual([]);
  });

  it("AC4 — filters by productKey, by the key the product had when it was bought", async () => {
    const { cookie } = await desk();
    expect(await idsOf(cookie, "?productKey=tokens_10k")).toEqual(
      [ann.paid, ann.rejected, bob.paid, bob.rejected].sort(),
    );
    expect(await idsOf(cookie, "?productKey=coins_100")).toEqual(
      [ann.reversed, bob.reversed].sort(),
    );
    // A free amount bought no product, and is matched by none.
    expect(await idsOf(cookie, "?productKey=none")).toEqual([]);
  });

  it("AC4 — filters by method, the payment method a deposit is paid through", async () => {
    const { cookie } = await desk();
    expect(await idsOf(cookie, `?method=${METHOD.redirect}`)).toEqual([ann.paid, bob.paid].sort());
    expect(await idsOf(cookie, `?method=${METHOD.offline}`)).toEqual(
      [ann.pending, ann.rejected, bob.pending, bob.rejected].sort(),
    );
    // A store is not a payment method: its deposits are matched by none.
    expect(await idsOf(cookie, "?method=probe_store")).toEqual([]);
    // Read back: the column is what the payments module said when it took the attempt.
    expect(
      (await prisma.walletDeposit.findUniqueOrThrow({ where: { id: ann.paid } })).paymentMethodKey,
    ).toBe(METHOD.redirect);
    expect(
      (await prisma.walletDeposit.findUniqueOrThrow({ where: { id: ann.reversed } }))
        .paymentMethodKey,
    ).toBeNull();
  });

  it("AC4 — filters by a date range: from is inclusive and to is exclusive", async () => {
    const { cookie } = await desk();
    const at = (minutes: number) => encodeURIComponent(openedAt(minutes).toISOString());

    // 20 ≤ opened < 30: the reversed ones, opened at 20, and not the two at 30.
    expect(await idsOf(cookie, `?from=${at(20)}&to=${at(30)}`)).toEqual(
      [ann.reversed, bob.reversed].sort(),
    );
    expect(await idsOf(cookie, `?from=${at(30)}`)).toEqual(
      [ann.paid, ann.rejected, bob.paid, bob.rejected].sort(),
    );
    expect(await idsOf(cookie, `?to=${at(20)}`)).toEqual([ann.pending, bob.pending].sort());

    const backwards = await list(cookie, `?from=${at(30)}&to=${at(10)}`);
    expect(expectError(backwards, 400, "BAD_REQUEST").key).toBe("wallet.invalid_range");
    expectValidationError(await list(cookie, "?from=yesterday"), "from");
  });

  it("AC4 — filters combine, and the page is cut after the filter", async () => {
    const { cookie } = await desk();
    expect(await idsOf(cookie, `?userId=${ann.customer.id}&status=PAID`)).toEqual([ann.paid]);
    expect(
      await idsOf(cookie, `?userId=${bob.customer.id}&method=${METHOD.offline}&status=FAILED`),
    ).toEqual([bob.rejected]);

    // Eight deposits, three a page: every one once, newest first throughout.
    const seen: DepositBody[] = [];
    let cursor: string | null = null;
    for (let pageNo = 0; pageNo < 5; pageNo += 1) {
      const res = await list(
        cookie,
        `?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      const body = res.json() as PageBody;
      seen.push(...body.items);
      cursor = body.nextCursor;
      if (cursor === null) break;
    }
    expect(seen.map((item) => item.depositId).sort()).toEqual([...all(ann), ...all(bob)].sort());
    expect(new Set(seen.map((item) => item.depositId)).size).toBe(8);
    const order = seen.map((item) => [item.createdAt, item.depositId] as const);
    const sorted = [...order].sort((a, b) =>
      a[0] === b[0] ? (a[1] < b[1] ? 1 : -1) : a[0] < b[0] ? 1 : -1,
    );
    expect(order).toEqual(sorted);
  });

  it("AC4 — without the capability, 403; and a person's own cursor is not accepted here", async () => {
    // A desk that decides payments and may not read the deposits.
    const reviewer = await asAdminWithCapability(app, ["payments:review"]);
    expectError(await list(reviewer.cookie), 403, "FORBIDDEN");
    // A signed-in customer is not staff.
    expectError(await list(ann.customer.cookie), 403, "FORBIDDEN");
    expectError(await list(asGuest().cookie), 401, "UNAUTHORIZED");

    const mine = (
      await app.inject({
        method: "GET",
        url: `/me/wallets/${ann.walletId}/deposits?limit=1`,
        headers: { cookie: ann.customer.cookie },
      })
    ).json() as PageBody;
    const { cookie } = await desk();
    const replayed = await list(cookie, `?cursor=${encodeURIComponent(mine.nextCursor!)}`);
    expect(expectError(replayed, 400, "BAD_REQUEST").key).toBe("pagination.invalid_cursor");
  });

  it("AC4 — every grant that reads a wallet reads the list: users:manage and users:read reach it, read-only", async () => {
    // The capability is granted to every role that holds `users.view`.
    for (const capability of ["users:manage", "users:read"] as const) {
      expect(expandAlias(capability), capability).toEqual(
        expect.arrayContaining(["users.view", "wallet_deposits.list", "wallet_deposits.view"]),
      );
      const actor = await asAdminWithCapability(app, [capability]);
      expect((await list(actor.cookie)).statusCode, capability).toBe(200);
    }
    expect((await list((await asAdmin(app)).cookie)).statusCode).toBe(200);
    // And the narrow grant is the list and nothing of the accounts behind it.
    expect(expandAlias("wallet_deposits:view").sort()).toEqual([
      "wallet_deposits.list",
      "wallet_deposits.view",
    ]);
    const { cookie } = await desk();
    expectError(
      await app.inject({
        method: "GET",
        url: `/admin/wallets?userId=${ann.customer.id}`,
        headers: { cookie },
      }),
      403,
      "FORBIDDEN",
    );
  });

  it("refuses an undeclared query and a limit above the maximum", async () => {
    const { cookie } = await desk();
    expect((await list(cookie, "?walletId=x")).statusCode).toBe(400);
    expectValidationError(await list(cookie, "?limit=101"), "limit");
    expectValidationError(await list(cookie, "?status=paid"), "status");
  });
});

describe("GET /admin/wallet/deposits/{id} — one top-up of any wallet", () => {
  it("answers what the list answers for it, with its owner", async () => {
    const { cookie } = await desk();
    const listed = (await list(cookie, `?userId=${bob.customer.id}`)).json() as PageBody;
    expect(listed.items).toHaveLength(4);

    for (const item of listed.items) {
      const res = await one(cookie, item.depositId);
      expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
      expect((res.json() as { deposit: DepositBody }).deposit).toEqual(item);
    }
    const refused = (await one(cookie, bob.rejected)).json() as { deposit: DepositBody };
    expect(refused.deposit).toMatchObject({
      userId: bob.customer.id,
      walletId: bob.walletId,
      status: "FAILED",
      rejectReason: REJECT_REASON,
    });
  });

  it("🔴 says what was taken back of it, and when a refund it could not cover was reported (#348)", async () => {
    const { cookie } = await desk();
    const reported = new Date("2026-08-01T10:00:00.000Z");
    const [part, owed] = (
      (await list(cookie, `?userId=${bob.customer.id}`)).json() as PageBody
    ).items.slice(0, 2);
    await prisma.walletDeposit.update({
      where: { id: part!.depositId },
      data: { status: "PAID", reversedMinor: 1 },
    });
    await prisma.walletDeposit.update({
      where: { id: owed!.depositId },
      data: { status: "PAID", refundReportedAt: reported },
    });
    const read = async (id: string) =>
      ((await one(cookie, id)).json() as { deposit: DepositBody }).deposit;
    expect(await read(part!.depositId)).toMatchObject({
      reversedMinor: 1,
      refundReportedAt: null,
    });
    expect(await read(owed!.depositId)).toMatchObject({
      reversedMinor: 0,
      refundReportedAt: reported.toISOString(),
    });
    // Its owner's own page is not told: it is the desk's to settle.
    const own = await app.inject({
      method: "GET",
      url: `/me/wallets/${bob.walletId}/deposits/${owed!.depositId}`,
      headers: { cookie: bob.customer.cookie },
    });
    expect(own.statusCode, own.body).toBe(200);
    expect(own.body).not.toContain("refundReportedAt");
  });

  it("a deposit that does not exist is 404", async () => {
    const { cookie } = await desk();
    expect(expectError(await one(cookie, "no-such-deposit"), 404, "NOT_FOUND").key).toBe(
      "wallet.deposit_not_found",
    );
  });

  it("without the capability, 403 whether or not the deposit exists; nobody signed in, 401", async () => {
    const reviewer = await asAdminWithCapability(app, ["payments:review"]);
    const real = await one(reviewer.cookie, ann.paid);
    const unreal = await one(reviewer.cookie, "no-such-deposit");
    expectError(real, 403, "FORBIDDEN");
    expect(unreal.json()).toEqual(real.json());
    expectError(await one(asGuest().cookie, ann.paid), 401, "UNAUTHORIZED");
  });
});
