import type { FastifyInstance } from "fastify";
import { Prisma } from "../../../src/generated/prisma/client.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { expectError, expectNoPii, expectValidationError } from "../../helpers/contract.js";

/**
 * The operator return queue at the wire (M40 T40.1d, T30.91).
 *
 * ## What was already proved, and where
 *
 * `test/integration/claims.test.ts` drives the decision rules against the
 * SERVICES — the three-reason split, the already-decided refusal, the
 * finalisation guard, the change history — in 848 lines containing no
 * `app.inject` at all. `test/integration/claim-organization-scope.test.ts` adds
 * the organisation narrowing (#692), with one test that reaches the routes.
 *
 * This file is the surface those two do not touch, and the gap turned out to
 * matter more than usual: **the routes refused every move an operator could
 * make** (#1028, fixed in wave 2). Every existing assertion about this surface
 * was a refusal — a 404 for another organisation's claim — and a surface that
 * refuses everything is indistinguishable from a correct one when every test
 * asserts a refusal.
 *
 * So the walk below is written in the positive direction first. It used to need
 * an `openTheDoor` helper that rewrote the seeded rows before every scenario;
 * the rows now name a capability, so the helper is gone and these requests
 * exercise the surface as it ships.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

/**
 * `notify` spied rather than replaced: the module's other exports are reached
 * at load time by the notification plumbing, and a bare factory would leave
 * them undefined in a way that fails somewhere unrelated to this file.
 */
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../../helpers/fiscal.js");
const {
  asAdmin,
  asOperatorIn,
  asAdminWithCapability,
  asUser,
  capabilitiesOfSystemRole,
  roleGranting,
} = await import("../../helpers/actors.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedClaimWorkflowForTest();
  await seedSellerIdentity();
  vi.clearAllMocks();
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** An id shaped like a real one that has never been issued. */
const NEVER_ISSUED = "clnever00000000000000000";

/** A token that parses as nothing. */
const GARBAGE = "access_token=not-a-real-token";

let sequence = 0;
const next = () => (sequence += 1);

/** A delivered order for this customer, with `lineCount` distinct lines. */
async function deliveredOrder(userId: string, email: string, lineCount = 1) {
  const order = await makeFiscalOrder({
    number: `ORD-Q${String(next()).padStart(4, "0")}`,
    userId,
    email,
    lines: Array.from({ length: lineCount }, (_, index) => ({
      title: `Piece ${index + 1}`,
      reference: `P-${index}`,
      unitPriceMinor: 122_00,
      netMinor: 100_00,
      taxMinor: 22_00,
    })),
  });
  await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
  await prisma.orderEvent.create({ data: { orderId: order.id, type: "delivered" } });
  return prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
}

interface ClaimOptions {
  lineCount?: number;
  raisedAt?: Date;
  reasonKey?: string;
  stateKey?: string;
  organizationId?: string;
  /** No card intent to reverse, so finalisation never reaches a gateway. */
  cardless?: boolean;
}

/** A claim with its order and its claimant, in whatever state the test needs. */
/**
 * The query parameters an operation DECLARES, from the generated document.
 *
 * Not from the route file: a TypeScript `Querystring` type is not a contract —
 * nothing validates a request against it — and reading it back would be
 * asserting a copy against itself, which is the whole of #1031.
 */
function declaredQueryParams(path: string): string[] {
  const spec = app.swagger() as unknown as {
    paths: Record<string, { get?: { parameters?: { name: string; in: string }[] } }>;
  };
  const parameters = spec.paths[path]?.get?.parameters ?? [];
  expect(parameters.length, `no GET ${path} in the document`).toBeGreaterThan(0);
  return parameters.filter((p) => p.in === "query").map((p) => p.name);
}

async function aClaim(options: ClaimOptions = {}) {
  const {
    lineCount = 1,
    raisedAt = new Date(),
    reasonKey = "withdrawal",
    stateKey = "raised",
    organizationId,
    cardless = false,
  } = options;
  const customer = await asUser(app);
  const order = await deliveredOrder(customer.id, customer.email, lineCount);
  if (organizationId || cardless) {
    await prisma.order.update({
      where: { id: order.id },
      data: {
        ...(organizationId ? { organizationId } : {}),
        ...(cardless ? { paymentIntentId: null } : {}),
      },
    });
  }
  const claim = await prisma.claim.create({
    data: {
      claimNumber: `CLM-${String(next()).padStart(5, "0")}`,
      orderId: order.id,
      userId: customer.id,
      email: customer.email,
      reasonKey,
      stateKey,
      raisedAt,
      items: {
        create: order.lines.map((line) => ({
          orderLineId: line.id,
          requestedQty: line.quantity,
          claimedReason: `what the customer said about ${line.title}`,
          lineGrossMinor: (line.netCents ?? 0) + (line.taxCents ?? 0),
        })),
      },
    },
    include: { items: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });
  return { claim, order, customer, items: claim.items };
}

function get(cookie: string | undefined, url: string) {
  return app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });
}

function post(
  cookie: string | undefined,
  id: string,
  leaf: "inspect" | "decide" | "transition",
  payload: Record<string, unknown>,
) {
  return app.inject({
    method: "POST",
    url: `/admin/claims/${id}/${leaf}`,
    ...(cookie ? { headers: { cookie } } : {}),
    payload,
  });
}

/** An operator who works returns. */
const operatorActor = () => asAdmin(app, ["claims:manage"]);

/**
 * An operator who may dispatch a parcel and may not decide to refund one.
 *
 * The whole point of gating this surface on `claims.*` rather than `orders.*`,
 * so the actor is the seeded role that holds the one and not the other rather
 * than a minted role that holds nothing.
 */
const dispatcherActor = () => asAdmin(app, ["orders:manage"]);

/** Every change record written about one claim item, oldest first. */
function historyFor(claimItemId: string) {
  return prisma.changeRecord.findMany({
    where: { targetType: "claim_item", targetId: claimItemId },
    include: { fields: true },
    orderBy: { occurredAt: "asc" },
  });
}

describe("GET /admin/claims/ — the return queue", () => {
  it("serves the queue oldest first, against a corpus whose insert order is not its age order", async () => {
    const operator = await operatorActor();
    const middle = await aClaim({ raisedAt: new Date(Date.now() - 10 * DAY_MS) });
    const oldest = await aClaim({ raisedAt: new Date(Date.now() - 30 * DAY_MS) });
    const newest = await aClaim({ raisedAt: new Date(Date.now() - 1 * DAY_MS) });

    const res = await get(operator.cookie, "/admin/claims/");

    expect(res.statusCode).toBe(200);
    // Inserted middle, oldest, newest — so a handler returning insertion order
    // would pass an assertion written only against the first row.
    expect((res.json().claims as { id: string }[]).map((claim) => claim.id)).toEqual([
      oldest.claim.id,
      middle.claim.id,
      newest.claim.id,
    ]);
  });

  it("filters by state and by reason, and the two subsets are not the same subset", async () => {
    const operator = await operatorActor();
    const received = await aClaim({ stateKey: "received", reasonKey: "withdrawal" });
    const damaged = await aClaim({ stateKey: "raised", reasonKey: "damaged" });

    const byState = await get(operator.cookie, "/admin/claims/?stateKey=received");
    const byReason = await get(operator.cookie, "/admin/claims/?reasonKey=damaged");

    expect((byState.json().claims as { id: string }[]).map((c) => c.id)).toEqual([
      received.claim.id,
    ]);
    expect((byReason.json().claims as { id: string }[]).map((c) => c.id)).toEqual([
      damaged.claim.id,
    ]);
  });

  it("filters by age, which is a window that moves with today rather than a date", async () => {
    const operator = await operatorActor();
    const old = await aClaim({ raisedAt: new Date(Date.now() - 10 * DAY_MS) });
    const fresh = await aClaim({ raisedAt: new Date(Date.now() - 1 * DAY_MS) });

    const aged = await get(operator.cookie, "/admin/claims/?minAgeDays=7");
    const all = await get(operator.cookie, "/admin/claims/?minAgeDays=0");

    expect((aged.json().claims as { id: string }[]).map((c) => c.id)).toEqual([old.claim.id]);
    expect((all.json().claims as { id: string }[]).map((c) => c.id).sort()).toEqual(
      [old.claim.id, fresh.claim.id].sort(),
    );
  });

  it("🔴 composes a date window and an age filter, where each alone admits what the other excludes", async () => {
    const operator = await operatorActor();
    const tooOld = await aClaim({ raisedAt: new Date(Date.now() - 20 * DAY_MS) });
    const both = await aClaim({ raisedAt: new Date(Date.now() - 10 * DAY_MS) });
    const tooNew = await aClaim({ raisedAt: new Date(Date.now() - 1 * DAY_MS) });

    const from = new Date(Date.now() - 15 * DAY_MS).toISOString();
    const res = await get(operator.cookie, `/admin/claims/?raisedFrom=${from}&minAgeDays=7`);

    // The window alone admits `both` and `tooNew`; the age alone admits `tooOld`
    // and `both`. Only the conjunction leaves one, so a `where` that dropped
    // either fragment returns two and this is the assertion that says so (#694).
    expect((res.json().claims as { id: string }[]).map((c) => c.id)).toEqual([both.claim.id]);
    expect(res.json().total).toBe(1);
    expect([tooOld.claim.id, tooNew.claim.id]).toHaveLength(2);
  });

  it("🔴 pages a set whose two pages tile it, with a total describing the same set", async () => {
    const operator = await operatorActor();
    const ids = [];
    for (let index = 0; index < 3; index += 1) {
      const made = await aClaim({
        stateKey: "raised",
        raisedAt: new Date(Date.now() - (index + 1) * DAY_MS),
      });
      ids.push(made.claim.id);
    }
    // A fourth claim the filter EXCLUDES, so a total counted over the wrong
    // `where` is a different number rather than accidentally the right one.
    await aClaim({ stateKey: "received" });

    const url = "/admin/claims/?stateKey=raised&pageSize=2&page=";
    const first = await get(operator.cookie, `${url}1`);
    const second = await get(operator.cookie, `${url}2`);

    const page1 = (first.json().claims as { id: string }[]).map((c) => c.id);
    const page2 = (second.json().claims as { id: string }[]).map((c) => c.id);
    const union = [...page1, ...page2];
    // Not "total is 3": that passes whenever two different queries happen to
    // agree on a number. The pages have to TILE the set — every claim once and
    // none twice — and the total has to be the size of that union.
    expect(union.sort()).toEqual([...ids].sort());
    expect(new Set(union).size).toBe(union.length);
    expect(first.json().total).toBe(union.length);
    expect(second.json().total).toBe(first.json().total);
  });

  it("answers an empty result with an empty page, never a 404", async () => {
    const operator = await operatorActor();
    await aClaim({ stateKey: "raised" });

    const res = await get(operator.cookie, "/admin/claims/?stateKey=finalised");

    expect(res.statusCode).toBe(200);
    expect(res.json().claims).toEqual([]);
    expect(res.json().total).toBe(0);
  });

  it("refuses a sort outside the allow-list and an unparseable date rather than ignoring either", async () => {
    const operator = await operatorActor();

    const badSort = await get(operator.cookie, "/admin/claims/?sort=email");
    const badDate = await get(operator.cookie, "/admin/claims/?raisedFrom=not-a-date");

    expectValidationError(badSort, "sort");
    // Refused rather than dropped — the defect #544 was raised for. It arrives
    // as a BAD_REQUEST from the contract rather than a schema rejection,
    // because the schema accepts any string and the contract parses it.
    expectError(badDate, 400, "BAD_REQUEST");
    expect(String(badDate.json().error.message)).toContain("raisedFrom");
  });

  it("declares the date bounds it accepts, and only those (#1031)", async () => {
    const operator = await operatorActor();
    await aClaim();

    // `claims.routes.ts` and the controller's `QueueQuery` both declared
    // `raisedAtFrom`/`raisedAtTo` — the only place in the repository that named
    // the parameter, naming it wrongly. `defineListContract` derives the real
    // pair from the `raisedAt` column by dropping the `At` (`rangeStem`), so
    // the spelling those types declared has always been refused. The types are
    // gone; the answer to a request carrying them is unchanged.
    expectValidationError(
      await get(operator.cookie, "/admin/claims/?raisedAtFrom=2026-01-01"),
      "raisedAtFrom",
    );

    // The accepted pair, exercised rather than assumed: a bound that filters.
    const inside = await get(operator.cookie, "/admin/claims/?raisedFrom=2000-01-01");
    expect(inside.statusCode).toBe(200);
    expect((inside.json() as { total: number }).total).toBeGreaterThan(0);
    const after = await get(operator.cookie, "/admin/claims/?raisedFrom=2099-01-01");
    expect(after.statusCode).toBe(200);
    expect((after.json() as { total: number }).total).toBe(0);

    // And the DOCUMENT names the same pair — the half a TypeScript type cannot
    // state, and the half a client is generated from.
    const params = declaredQueryParams("/admin/claims/");
    expect(params).toContain("raisedFrom");
    expect(params).toContain("raisedTo");
    expect(params.filter((name) => name.includes("raisedAt"))).toEqual([]);
  });

  it("refuses a page size outside its bounds at the schema", async () => {
    const operator = await operatorActor();

    expectValidationError(await get(operator.cookie, "/admin/claims/?pageSize=0"), "pageSize");
    expectValidationError(await get(operator.cookie, "/admin/claims/?page=0"), "page");
  });

  it("answers 401 with no session and 401 with a token that parses as nothing", async () => {
    await aClaim();

    expectError(await get(undefined, "/admin/claims/"), 401);
    expectError(await get(GARBAGE, "/admin/claims/"), 401);
  });

  it("🔴 refuses an operator who may dispatch a parcel and not decide to refund one", async () => {
    const dispatcher = await dispatcherActor();
    await aClaim();

    // The actor is the seeded role, and the assertion below is what makes the
    // 403 mean something: it holds `orders:manage` and not `claims:manage`, so
    // the refusal is about the separation this surface exists to draw rather
    // than about an actor who holds nothing.
    const held = capabilitiesOfSystemRole(roleGranting(["orders:manage"]));
    expect(held).toContain("orders:manage");
    expect(held).not.toContain("claims:manage");

    expectError(await get(dispatcher.cookie, "/admin/claims/"), 403, "FORBIDDEN");
  });

  it("carries no credential material anywhere in the queue body", async () => {
    const operator = await operatorActor();
    await aClaim({ lineCount: 2 });

    const res = await get(operator.cookie, "/admin/claims/");

    expectNoPii(res.json());
  });
});

describe("GET /admin/claims/{id} — one return and every reason recorded about it", () => {
  it("serves a claim with both its items, each carrying its own quantities and frozen value", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim({ lineCount: 2 });

    const res = await get(operator.cookie, `/admin/claims/${claim.id}`);

    expect(res.statusCode).toBe(200);
    const items = res.json().claim.items as { title: string; lineGrossMinor: number }[];
    expect(items.map((item) => item.title)).toEqual(["Piece 1", "Piece 2"]);
    expect(items.every((item) => item.lineGrossMinor === 122_00)).toBe(true);
  });

  it("🔴 #130: carries the order's currency and the customer's account id", async () => {
    const operator = await operatorActor();
    const { claim, order, customer } = await aClaim();
    await prisma.order.update({ where: { id: order.id }, data: { currency: "USD" } });

    const body = (await get(operator.cookie, `/admin/claims/${claim.id}`)).json().claim;
    expect(body.currency).toBe("USD");
    expect(body.customerUserId).toBe(customer.id);
    // The queue's rows say the same.
    const queued = (await get(operator.cookie, "/admin/claims/")).json().claims[0];
    expect(queued).toMatchObject({ currency: "USD", customerUserId: customer.id });
  });

  it("🔴 #349: names the customer, on the page, in the queue and after a write, and not to the customer", async () => {
    const operator = await operatorActor();
    const { claim, order, customer, items } = await aClaim();
    await prisma.order.update({
      where: { id: order.id },
      data: { shipTo: { firstName: "Lea", lastName: "Conti", city: "Milano" } },
    });
    await prisma.claim.update({ where: { id: claim.id }, data: { phone: "+390200000001" } });
    const who = { name: "Lea Conti", email: customer.email, phone: "+390200000001" };

    expect((await get(operator.cookie, `/admin/claims/${claim.id}`)).json().claim.customer).toEqual(
      who,
    );
    expect((await get(operator.cookie, "/admin/claims/")).json().claims[0].customer).toEqual(who);
    const moved = await post(operator.cookie, claim.id, "transition", { toStateKey: "received" });
    expect(moved.json().claim.customer).toEqual(who);
    const inspected = await post(operator.cookie, claim.id, "inspect", {
      claimItemId: items[0]!.id,
      inspectedReason: "a scuff",
    });
    expect(inspected.json().claim.customer).toEqual(who);
    const own = await get(customer.cookie, `/me/returns/${claim.id}`);
    expect(own.statusCode, own.body).toBe(200);
    expect(own.json().claim).not.toHaveProperty("customer");
  });

  it("🔒 #349: a collected order has no name of its own: the account's, for its own people only", async () => {
    const operator = await operatorActor();
    const { claim, order, customer } = await aClaim();
    await prisma.order.update({ where: { id: order.id }, data: { shipTo: Prisma.DbNull } });
    await prisma.user.update({
      where: { id: customer.id },
      data: { firstName: "Sara", lastName: "Neri" },
    });
    const read = async (cookie: string, headers: Record<string, string> = {}) =>
      (
        await app.inject({
          method: "GET",
          url: `/admin/claims/${claim.id}`,
          headers: { cookie, ...headers },
        })
      ).json().claim.customer.name;
    expect(await read(operator.cookie)).toBe("Sara Neri");

    // Another organisation's order, written at its desk for an account that has
    // done nothing there itself.
    const other = await prisma.organization.create({ data: { key: "other-shop", name: "Other" } });
    await prisma.order.update({
      where: { id: order.id },
      data: { organizationId: other.id, customerActedAt: null },
    });
    const there = await asOperatorIn(app, other, ["claims:manage"]);
    expect(await read(there.cookie, there.headers)).toBeNull();
  });

  it("🔴 keeps the customer's words, the inspector's finding and the rejection apart through finalisation", async () => {
    const operator = await operatorActor();
    const { claim, items } = await aClaim({ lineCount: 1, cardless: true });

    await post(operator.cookie, claim.id, "transition", { toStateKey: "received" });
    await post(operator.cookie, claim.id, "inspect", {
      claimItemId: items[0]!.id,
      inspectedReason: "the clasp is bent",
    });
    await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "REJECTED",
      rejectedReason: "damage caused after delivery",
    });
    await post(operator.cookie, claim.id, "transition", { toStateKey: "inspected" });
    const finalised = await post(operator.cookie, claim.id, "transition", {
      toStateKey: "finalised",
    });
    expect(finalised.statusCode).toBe(200);

    const res = await get(operator.cookie, `/admin/claims/${claim.id}`);
    const item = res.json().claim.items[0] as Record<string, string>;
    // Three DIFFERENT strings, each asserted by value at its own key. Asserting
    // only that the three keys are present would pass against an implementation
    // that wrote the inspector's finding over the customer's words, which is the
    // collapse this design refuses (AC1).
    expect(res.json().claim.stateKey).toBe("finalised");
    expect(item.claimedReason).toBe("what the customer said about Piece 1");
    expect(item.inspectedReason).toBe("the clasp is bent");
    expect(item.rejectedReason).toBe("damage caused after delivery");
  });

  it("🔴 #172: says what the claim would give back if accepted, and follows each decision", async () => {
    const operator = await operatorActor();
    // Three lines of 122.00, the first of two pieces; the reason gives the fee back.
    const { claim, order, items } = await aClaim({ lineCount: 3, reasonKey: "damaged" });
    await prisma.order.update({ where: { id: order.id }, data: { shippingCents: 5_00 } });
    await prisma.orderLine.update({
      where: { id: items[0]!.orderLineId },
      data: { quantity: 2 },
    });
    await prisma.claimItem.update({ where: { id: items[0]!.id }, data: { requestedQty: 2 } });
    const refund = async () =>
      (await get(operator.cookie, `/admin/claims/${claim.id}`)).json().claim.refundIfAccepted;

    // Nobody has decided anything: the whole of what was asked for, with the fee.
    expect(await refund()).toEqual({
      itemsMinor: 366_00,
      shippingMinor: 5_00,
      totalMinor: 371_00,
      cardMinor: 371_00,
      walletMinor: 0,
    });

    // One of the two pieces accepted, one line rejected, one still open.
    await post(operator.cookie, claim.id, "transition", { toStateKey: "received" });
    await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "ACCEPTED",
      acceptedQty: 1,
    });
    await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[1]!.id,
      outcome: "REJECTED",
      rejectedReason: "worn",
    });
    expect(await refund()).toMatchObject({ itemsMinor: 183_00, totalMinor: 188_00 });

    // Nothing accepted gives no fee back either.
    await prisma.claimItem.updateMany({
      where: { claimId: claim.id },
      data: { outcome: "REJECTED", acceptedQty: 0 },
    });
    expect(await refund()).toMatchObject({ itemsMinor: 0, shippingMinor: 0, totalMinor: 0 });

    // Over: `refundedMinor` says what moved.
    await prisma.claim.update({ where: { id: claim.id }, data: { stateKey: "finalised" } });
    expect(await refund()).toBeNull();
  });

  it("🔴 #172: the refundable amount is split between the payment and the store credit, and only the operator's page has it", async () => {
    const operator = await operatorActor();
    const { claim, order, customer } = await aClaim({ lineCount: 2 });
    // Half the order was paid by store credit.
    await prisma.order.update({
      where: { id: order.id },
      data: { walletAppliedCents: 122_00 },
    });

    const detail = (await get(operator.cookie, `/admin/claims/${claim.id}`)).json().claim;
    expect(detail.refundIfAccepted).toMatchObject({ totalMinor: 244_00, cardMinor: 122_00 });

    const queued = (await get(operator.cookie, "/admin/claims/")).json().claims[0];
    expect(queued.id).toBe(claim.id);
    expect(queued).not.toHaveProperty("refundIfAccepted");
    const theirs = await get(customer.cookie, `/me/orders/${order.id}/claims`);
    expect(theirs.statusCode).toBe(200);
    expect(theirs.json().claims.map((one: { id: string }) => one.id)).toEqual([claim.id]);
    expect(theirs.json().claims[0]).not.toHaveProperty("refundIfAccepted");
  });

  it("answers 404 for an id that was never issued", async () => {
    const operator = await operatorActor();

    expectError(await get(operator.cookie, `/admin/claims/${NEVER_ISSUED}`), 404, "NOT_FOUND");
  });

  it("🔴 answers another organisation's claim exactly as it answers an id that never existed", async () => {
    const operator = await operatorActor();
    const elsewhere = await prisma.organization.create({
      data: { key: `beta-${next()}`, name: "Beta" },
    });
    const { claim } = await aClaim({ organizationId: elsewhere.id });

    const theirs = await get(operator.cookie, `/admin/claims/${claim.id}`);
    const nobodys = await get(operator.cookie, `/admin/claims/${NEVER_ISSUED}`);

    // Byte for byte. A 403 would confirm the claim, its id and that somebody
    // else has it; two responses that happen to agree today are not two that
    // must (#692).
    expect(theirs.statusCode).toBe(404);
    expect(theirs.body).toBe(nobodys.body);
  });

  it("answers 401 with no session and with a garbage token", async () => {
    const { claim } = await aClaim();

    expectError(await get(undefined, `/admin/claims/${claim.id}`), 401);
    expectError(await get(GARBAGE, `/admin/claims/${claim.id}`), 401);
  });

  it("refuses the dispatcher", async () => {
    const dispatcher = await dispatcherActor();
    const { claim } = await aClaim();

    expectError(await get(dispatcher.cookie, `/admin/claims/${claim.id}`), 403, "FORBIDDEN");
  });

  it("returns the state's own key beside its name, so the panel localises rather than prints", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim();

    const body = (await get(operator.cookie, `/admin/claims/${claim.id}`)).json().claim;

    expect(body.stateKey).toBe("raised");
    expect(body.stateName).toBe("Raised");
    expect(body.stateNameKey).toBe("claim.state.raised");
    // The name is an owner's data and the key is the contract, so a mapper that
    // returned the name twice would satisfy "both present".
    expect(body.stateNameKey).not.toBe(body.stateName);
  });

  it("refuses an id longer than the schema's bound before it looks anything up", async () => {
    const operator = await operatorActor();

    const res = await get(operator.cookie, `/admin/claims/${"x".repeat(64)}`);

    expectValidationError(res, "id");
  });

  it("carries no credential material for a claim raised by a real account", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim({ lineCount: 2 });

    expectNoPii((await get(operator.cookie, `/admin/claims/${claim.id}`)).json());
  });
});

describe("POST /admin/claims/{id}/inspect — what the inspector found", () => {
  /** A claim whose goods are with us, which is the only state that opens decisions. */
  async function received(lineCount = 1) {
    const operator = await operatorActor();
    const made = await aClaim({ lineCount });
    const moved = await post(operator.cookie, made.claim.id, "transition", {
      toStateKey: "received",
    });
    expect(moved.statusCode, moved.body.slice(0, 200)).toBe(200);
    return { operator, ...made };
  }

  it("records the finding, the condition and the damage flag, read back through the claim", async () => {
    const { operator, claim, items } = await received();

    const res = await post(operator.cookie, claim.id, "inspect", {
      claimItemId: items[0]!.id,
      inspectedReason: "a scuff on the clasp",
      condition: "used, wearable",
      damaged: true,
    });

    expect(res.statusCode).toBe(200);
    const read = await get(operator.cookie, `/admin/claims/${claim.id}`);
    const item = read.json().claim.items[0] as Record<string, unknown>;
    expect(item.inspectedReason).toBe("a scuff on the clasp");
    expect(item.condition).toBe("used, wearable");
    expect(item.damaged).toBe(true);
  });

  it("🔴 leaves the customer's own words exactly where they were", async () => {
    const { operator, claim, items } = await received();

    const res = await post(operator.cookie, claim.id, "inspect", {
      claimItemId: items[0]!.id,
      inspectedReason: "nothing wrong with it",
    });

    const item = res.json().claim.items[0] as Record<string, unknown>;
    // The precedent collapsed the two into one field, which is how an
    // inspection came to rewrite what a customer had said about their own
    // return. Both asserted by value, and they are different strings.
    expect(item.claimedReason).toBe("what the customer said about Piece 1");
    expect(item.inspectedReason).toBe("nothing wrong with it");
  });

  it("🔴 keeps a finding through an omitted key and through null, and clears it only for the empty string", async () => {
    const { operator, claim, items } = await received();
    const item = () => ({ claimItemId: items[0]!.id });
    const finding = (res: Awaited<ReturnType<typeof post>>) =>
      (res.json().claim.items[0] as Record<string, unknown>).inspectedReason;

    await post(operator.cookie, claim.id, "inspect", {
      ...item(),
      inspectedReason: "a scuff on the clasp",
    });
    const omitted = await post(operator.cookie, claim.id, "inspect", {
      ...item(),
      condition: "used",
    });
    const nulled = await post(operator.cookie, claim.id, "inspect", {
      ...item(),
      inspectedReason: null,
    });
    const emptied = await post(operator.cookie, claim.id, "inspect", {
      ...item(),
      inspectedReason: "",
    });

    // `input.inspectedReason?.trim() ?? item.inspectedReason` — `null?.trim()`
    // is `undefined`, so null and an omitted key are the same no-op. The empty
    // string is not nullish, so it survives the `??` and clears the field. The
    // body schema declares `["string", "null"]`, which makes null LOOK like the
    // clearing value; an integrator reading only the schema guesses wrongly.
    expect(finding(omitted)).toBe("a scuff on the clasp");
    expect(finding(nulled)).toBe("a scuff on the clasp");
    expect(finding(emptied)).toBe("");
  });

  it("🔴 writes a change record naming the operator, the item and what moved", async () => {
    const { operator, claim, items } = await received();

    await post(operator.cookie, claim.id, "inspect", {
      claimItemId: items[0]!.id,
      inspectedReason: "a scuff on the clasp",
      damaged: true,
    });

    const [record, ...rest] = await historyFor(items[0]!.id);
    expect(rest).toEqual([]);
    // Nothing in this path passes an actor id — the attribution travels with
    // the request context — so this is also the assertion that the context
    // reached a repository three modules away (AC7).
    expect(record!.actorId).toBe(operator.id);
    expect(record!.actorKind).toBe("ADMIN");
    expect(record!.targetId).toBe(items[0]!.id);
    expect(
      record!.fields.map((field) => `${field.field}:${field.oldValue}->${field.newValue}`).sort(),
    ).toEqual(["damaged:false->true", "inspectedReason:null->a scuff on the clasp"]);
  });

  it("🔴 refuses an inspection while the claim is still raised, and writes nothing", async () => {
    const operator = await operatorActor();
    const { claim, items } = await aClaim();

    const res = await post(operator.cookie, claim.id, "inspect", {
      claimItemId: items[0]!.id,
      inspectedReason: "a scuff on the clasp",
    });

    // The refusal is correct; that a shipped claim can never leave `raised` is
    // #1028, and belongs to the transition endpoint rather than to this one.
    expectError(res, 409, "CONFLICT");
    expect(String(res.json().error.message)).toContain("raised");
    expect(await historyFor(items[0]!.id)).toEqual([]);
    const item = await prisma.claimItem.findUniqueOrThrow({ where: { id: items[0]!.id } });
    expect(item.inspectedReason).toBeNull();
  });

  it("answers an item from another claim exactly as it answers one that never existed", async () => {
    const { operator, claim } = await received();
    const other = await aClaim();

    const theirs = await post(operator.cookie, claim.id, "inspect", {
      claimItemId: other.items[0]!.id,
      inspectedReason: "x",
    });
    const nobodys = await post(operator.cookie, claim.id, "inspect", {
      claimItemId: NEVER_ISSUED,
      inspectedReason: "x",
    });

    // An item is found WITHIN its claim or not at all, so an id that exists
    // elsewhere must not be distinguishable from one that does not exist.
    expect(theirs.statusCode).toBe(404);
    expect(theirs.body).toBe(nobodys.body);
  });

  it("refuses a missing id, an unknown field and an over-long condition at the schema", async () => {
    const { operator, claim, items } = await received();

    expectValidationError(
      await post(operator.cookie, claim.id, "inspect", { inspectedReason: "x" }),
      "claimItemId",
    );
    expectValidationError(
      await post(operator.cookie, claim.id, "inspect", {
        claimItemId: items[0]!.id,
        verdict: "guilty",
      }),
      "verdict",
    );
    expectValidationError(
      await post(operator.cookie, claim.id, "inspect", {
        claimItemId: items[0]!.id,
        condition: "x".repeat(201),
      }),
      "condition",
    );
  });

  it("answers 401 with no session and with a garbage token, and writes nothing", async () => {
    const { claim, items } = await aClaim();
    const body = { claimItemId: items[0]!.id, inspectedReason: "x" };

    expectError(await post(undefined, claim.id, "inspect", body), 401);
    expectError(await post(GARBAGE, claim.id, "inspect", body), 401);
    expect(await historyFor(items[0]!.id)).toEqual([]);
  });

  it("refuses the dispatcher, and writes nothing", async () => {
    const dispatcher = await dispatcherActor();
    const { claim, items } = await aClaim();

    const res = await post(dispatcher.cookie, claim.id, "inspect", {
      claimItemId: items[0]!.id,
      inspectedReason: "x",
    });

    expectError(res, 403, "FORBIDDEN");
    expect(await historyFor(items[0]!.id)).toEqual([]);
  });
});

describe("POST /admin/claims/{id}/decide — accept or reject one item", () => {
  async function received(lineCount = 1) {
    const operator = await operatorActor();
    const made = await aClaim({ lineCount, cardless: true });
    const moved = await post(operator.cookie, made.claim.id, "transition", {
      toStateKey: "received",
    });
    expect(moved.statusCode, moved.body.slice(0, 200)).toBe(200);
    return { operator, ...made };
  }

  it("records an accept and a reject on one claim, each carrying its own reason", async () => {
    const { operator, claim, items } = await received(2);

    const accepted = await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "ACCEPTED",
      acceptedQty: 1,
    });
    const rejected = await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[1]!.id,
      outcome: "REJECTED",
      rejectedReason: "worn beyond a return",
    });

    expect(accepted.statusCode).toBe(200);
    expect(rejected.statusCode).toBe(200);
    const read = await get(operator.cookie, `/admin/claims/${claim.id}`);
    const byId = new Map(
      (read.json().claim.items as Record<string, unknown>[]).map((item) => [item.id, item]),
    );
    // Two different inputs with two different shapes, not one golden case.
    expect(byId.get(items[0]!.id)).toMatchObject({
      outcome: "ACCEPTED",
      acceptedQty: 1,
      rejectedReason: null,
    });
    expect(byId.get(items[1]!.id)).toMatchObject({
      outcome: "REJECTED",
      acceptedQty: 0,
      rejectedReason: "worn beyond a return",
    });
  });

  it("refuses a second decision on a decided item rather than overwriting it", async () => {
    const { operator, claim, items } = await received();
    await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "ACCEPTED",
    });

    const again = await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "REJECTED",
      rejectedReason: "changed my mind",
    });

    // 🔴 This SEQUENTIAL scenario passes against #1029 and is not evidence
    // about it. The concurrent one below is.
    expectError(again, 409, "CONFLICT");
    expect(String(again.json().error.message)).toContain("Piece 1");
    const item = await prisma.claimItem.findUniqueOrThrow({ where: { id: items[0]!.id } });
    expect(item.outcome).toBe("ACCEPTED");
    expect(item.rejectedReason).toBeNull();
  });

  it("two simultaneous decisions: one wins, one is refused, and the history says so once (#1029)", async () => {
    const operator = await operatorActor();
    const made = await aClaim({ cardless: true });
    await post(operator.cookie, made.claim.id, "transition", { toStateKey: "received" });

    // 🔴 EIGHT, not two. The record this replaces had to retry up to five fresh
    // claims to catch the race at all, because two requests are not reliably
    // concurrent in-process. A repaired endpoint gets STRONGER under pressure,
    // so the inversion raises it rather than keeping the number the defect
    // needed.
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        post(operator.cookie, made.claim.id, "decide", {
          claimItemId: made.items[0]!.id,
          ...(i % 2 === 0
            ? { outcome: "ACCEPTED" }
            : { outcome: "REJECTED", rejectedReason: "not ours" }),
        }),
      ),
    );

    const codes = answers.map((res) => res.statusCode).sort();
    expect(
      codes.filter((code) => code === 200),
      JSON.stringify(codes),
    ).toHaveLength(1);
    expect(codes.filter((code) => code === 409)).toHaveLength(7);
    for (const loser of answers.filter((res) => res.statusCode === 409)) {
      expect(loser.json().error.code).toBe("CONFLICT");
    }

    // The lost write was the smaller half. `decideClaimItem` captured the item
    // it had read BEFORE its transaction, so every winner's record said the
    // item left PENDING — two incompatible exits from a state it occupied once,
    // on the surface a dispute is settled from. The `before` is read inside the
    // transaction that writes now, and only the winner writes.
    const records = await historyFor(made.items[0]!.id);
    expect(records).toHaveLength(1);
    expect(
      records.flatMap((record) =>
        record.fields
          .filter((field) => field.field === "outcome")
          .map((field) => `${field.oldValue}->${field.newValue}`),
      ),
    ).toEqual([expect.stringMatching(/^PENDING->(ACCEPTED|REJECTED)$/)]);

    const item = await prisma.claimItem.findUniqueOrThrow({ where: { id: made.items[0]!.id } });
    expect(item.outcome).not.toBe("PENDING");
  });

  it("🔴 refuses a rejection with no reason, and one made only of whitespace", async () => {
    const { operator, claim, items } = await received();
    const still = async () =>
      (await prisma.claimItem.findUniqueOrThrow({ where: { id: items[0]!.id } })).outcome;

    const missing = await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "REJECTED",
    });
    expect(await still()).toBe("PENDING");
    const blank = await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "REJECTED",
      rejectedReason: "   ",
    });

    // The check is on the TRIMMED value, so a test that only omitted the field
    // would pass against a check that merely looked for presence. The reason
    // travels to the customer; a refusal without one is the worst message to
    // receive (AC4).
    expectError(missing, 422, "VALIDATION_FAILED");
    expect(Object.keys(missing.json().error.details.fields)).toContain("rejectedReason");
    expectError(blank, 422, "VALIDATION_FAILED");
    expect(await still()).toBe("PENDING");
  });

  it("🔴 writes a change record naming the operator, the item and the outcome that moved", async () => {
    const { operator, claim, items } = await received();

    await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "ACCEPTED",
      acceptedQty: 1,
    });

    const [record, ...rest] = await historyFor(items[0]!.id);
    expect(rest).toEqual([]);
    expect(record!.actorId).toBe(operator.id);
    expect(record!.targetId).toBe(items[0]!.id);
    expect(
      record!.fields.map((field) => `${field.field}:${field.oldValue}->${field.newValue}`).sort(),
    ).toEqual(["acceptedQty:0->1", "outcome:PENDING->ACCEPTED"]);
  });

  it("clamps an accepted quantity to what was claimed, and a rejection accepts nothing", async () => {
    const { operator, claim, items } = await received(2);

    await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "ACCEPTED",
      acceptedQty: 9,
    });
    await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[1]!.id,
      outcome: "REJECTED",
      rejectedReason: "worn",
      acceptedQty: 9,
    });

    // A clamp that only ever sees valid input is a clamp nobody has tested.
    const rows = await prisma.claimItem.findMany({
      where: { claimId: claim.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    expect(rows[0]!.requestedQty).toBe(1);
    expect(rows[0]!.acceptedQty).toBe(1);
    expect(rows[1]!.acceptedQty).toBe(0);
  });

  it("refuses a decision while the claim is still raised, and writes nothing", async () => {
    const operator = await operatorActor();
    const { claim, items } = await aClaim();

    const res = await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "ACCEPTED",
    });

    expectError(res, 409, "CONFLICT");
    expect(await historyFor(items[0]!.id)).toEqual([]);
  });

  it("answers an item from another claim exactly as it answers one that never existed", async () => {
    const { operator, claim } = await received();
    const other = await aClaim();

    const theirs = await post(operator.cookie, claim.id, "decide", {
      claimItemId: other.items[0]!.id,
      outcome: "ACCEPTED",
    });
    const nobodys = await post(operator.cookie, claim.id, "decide", {
      claimItemId: NEVER_ISSUED,
      outcome: "ACCEPTED",
    });

    expect(theirs.statusCode).toBe(404);
    expect(theirs.body).toBe(nobodys.body);
  });

  it("refuses an outcome outside the enum, a missing id and an unknown field at the schema", async () => {
    const { operator, claim, items } = await received();

    expectValidationError(
      await post(operator.cookie, claim.id, "decide", {
        claimItemId: items[0]!.id,
        outcome: "MAYBE",
      }),
      "outcome",
    );
    expectValidationError(
      await post(operator.cookie, claim.id, "decide", { outcome: "ACCEPTED" }),
      "claimItemId",
    );
    expectValidationError(
      await post(operator.cookie, claim.id, "decide", {
        claimItemId: items[0]!.id,
        outcome: "ACCEPTED",
        restock: false,
      }),
      "restock",
    );
  });

  it("answers 401 with no session and with a garbage token, and writes nothing", async () => {
    const { claim, items } = await aClaim();
    const body = { claimItemId: items[0]!.id, outcome: "ACCEPTED" };

    expectError(await post(undefined, claim.id, "decide", body), 401);
    expectError(await post(GARBAGE, claim.id, "decide", body), 401);
    expect(await historyFor(items[0]!.id)).toEqual([]);
  });

  it("refuses the dispatcher, and writes nothing", async () => {
    const dispatcher = await dispatcherActor();
    const { claim, items } = await aClaim();

    const res = await post(dispatcher.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "ACCEPTED",
    });

    expectError(res, 403, "FORBIDDEN");
    expect(await historyFor(items[0]!.id)).toEqual([]);
  });
});

describe("POST /admin/claims/{id}/transition — moving a return through its graph", () => {
  it("as shipped, an operator can make every move the graph offers (#1028)", async () => {
    // The inverse of what this asserted before wave 2, and the reason it is a
    // WALK over the seeded graph rather than one happy path: every one of these
    // used to be 403 for a SUPER-ADMIN, and a surface that refuses everybody
    // looks exactly like a surface that works when every other test in the file
    // asserts a refusal.
    //
    // The five moves carried `requiredCapability: "claims.process"` — a
    // route-level PERMISSION, tested against the actor's CAPABILITY set, which
    // holds `claims:manage` and can never hold a dotted string. The two
    // vocabularies never met.
    const superAdmin = await asAdmin(app);
    const graph = await prisma.claimTransition.findMany({ orderBy: { sortOrder: "asc" } });
    expect(graph.length).toBeGreaterThan(0);

    const outcomes: string[] = [];
    for (const move of graph) {
      const { claim } = await aClaim({ stateKey: move.fromKey });
      const res = await post(superAdmin.cookie, claim.id, "transition", {
        toStateKey: move.toKey,
        // A rejection owes its reason (F-521); the note is what this walk gives every move.
        note: "Walking the graph",
      });
      outcomes.push(`${move.key}: ${res.statusCode}`);
    }

    // The two 422s are the point of listing all six rather than asserting
    // "none of them is 403": a 422 is a REASON, not a gate. `cancel_claim`
    // carries no capability and is refused by its own guard (#1030);
    // `finalise` is refused by `guard.every_item_decided`, because this walk
    // gives each move a fresh claim and nobody has decided its items. Both
    // refusals come from the workflow's rules, which is where they belong —
    // authorisation is no longer in the way of either.
    expect(outcomes.sort()).toEqual([
      "cancel_claim: 422",
      "finalise: 422",
      "inspect: 200",
      "receive_goods: 200",
      "reject_after_inspection: 200",
      "reject_from_raised: 200",
    ]);
  });

  it("still refuses an operator who lacks the capability the row names (#1028)", async () => {
    // The gate is real, and it has to be shown to be — a fix that made every
    // move work for everybody would pass the scenario above just as well.
    const outsider = await asAdminWithCapability(app, ["orders:manage"]);
    const { claim } = await aClaim({ stateKey: "raised" });

    const res = await post(outsider.cookie, claim.id, "transition", { toStateKey: "received" });
    expectError(res, 403, "FORBIDDEN");
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey).toBe(
      "raised",
    );
  });

  it("walks a return from raised to finalised once the workflow row names a capability", async () => {
    const operator = await operatorActor();
    const { claim, items } = await aClaim({ lineCount: 2, cardless: true });
    const stateNow = async () =>
      (await get(operator.cookie, `/admin/claims/${claim.id}`)).json().claim.stateKey;

    expect(
      (await post(operator.cookie, claim.id, "transition", { toStateKey: "received" })).statusCode,
    ).toBe(200);
    expect(await stateNow()).toBe("received");
    for (const item of items) {
      await post(operator.cookie, claim.id, "decide", {
        claimItemId: item.id,
        outcome: "ACCEPTED",
      });
    }
    expect(
      (await post(operator.cookie, claim.id, "transition", { toStateKey: "inspected" })).statusCode,
    ).toBe(200);
    expect(await stateNow()).toBe("inspected");
    const finalised = await post(operator.cookie, claim.id, "transition", {
      toStateKey: "finalised",
    });

    expect(finalised.statusCode, finalised.body.slice(0, 200)).toBe(200);
    expect(await stateNow()).toBe("finalised");
    const row = await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(row.resolvedAt).not.toBeNull();
  });

  it("🔴 refuses a finalisation while an item is undecided, and NAMES the item", async () => {
    const operator = await operatorActor();
    const { claim, items } = await aClaim({ lineCount: 2, cardless: true });
    await post(operator.cookie, claim.id, "transition", { toStateKey: "received" });
    await post(operator.cookie, claim.id, "decide", {
      claimItemId: items[0]!.id,
      outcome: "ACCEPTED",
    });
    await post(operator.cookie, claim.id, "transition", { toStateKey: "inspected" });

    const res = await post(operator.cookie, claim.id, "transition", { toStateKey: "finalised" });

    // On a claim with nine lines, "some item is undecided" is not something an
    // operator can act on. The assertion is the TITLE, not the status (AC3).
    expectError(res, 422, "VALIDATION_FAILED");
    expect(String(res.json().error.message)).toContain("Piece 2");
    expect(String(res.json().error.message)).not.toContain("Piece 1");
    const after = await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.stateKey).toBe("inspected");
    expect(after.resolvedAt).toBeNull();
  });

  it("stamps the arrival and moves the state clock, read back from the row", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim();
    const before = await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(before.receivedAt).toBeNull();

    await post(operator.cookie, claim.id, "transition", { toStateKey: "received" });

    const after = await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after.receivedAt).not.toBeNull();
    // `stateSince` moves with the state and with nothing else: the SLA question
    // is how long this claim has been waiting HERE.
    expect(after.stateSince.getTime()).toBeGreaterThan(before.stateSince.getTime());
  });

  it("refuses a move that is not in the graph, and says what is", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim();

    const res = await post(operator.cookie, claim.id, "transition", { toStateKey: "finalised" });

    expectError(res, 409, "CONFLICT");
    // "Invalid transition" without the alternatives is a support ticket.
    const message = String(res.json().error.message);
    expect(message).toContain("received");
    expect(message).toContain("cancelled");
  });

  it("🔴 lets an operator withdraw a return, explicitly (#1030)", async () => {
    // 🔴 REWRITTEN, not un-skipped. This test used to pin the defect — "gives an
    // operator no way to withdraw a return at all" — and it held BOTH halves,
    // the 422 for the omitted field and the 400 for sending it, so the pair
    // could not be mistaken for one fixable validation error. That was the
    // right thing to write and it goes green by the fix not existing: the two
    // assertions below are the same two requests with the opposite answers.
    const operator = await operatorActor();
    const { claim } = await aClaim();

    // Still refused without it. The guard is a protection against a one-click
    // withdrawal, and that half is unchanged by giving the operator a way to
    // answer it.
    const without = await post(operator.cookie, claim.id, "transition", {
      toStateKey: "cancelled",
    });
    expectError(without, 422, "VALIDATION_FAILED");
    expect(
      (await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey,
      "a refusal moves nothing",
    ).toBe("raised");

    // And now reachable. `confirm: true` used to be a 400 `Unknown field.`,
    // because the body schema forbade the field the guard demanded.
    const confirmed = await post(operator.cookie, claim.id, "transition", {
      toStateKey: "cancelled",
      confirm: true,
    });
    expect(confirmed.statusCode, confirmed.body.slice(0, 250)).toBe(200);
    expect(confirmed.json().claim.stateKey).toBe("cancelled");
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey).toBe(
      "cancelled",
    );
  });

  it("🔴 states `allowAdmin` on the SEED ROW rather than inheriting its default (#1030)", async () => {
    // 🔴 The database cannot answer this question, and a test that asked it
    // would pass either way: the reference data applies `allowAdmin ?? true`,
    // so a row that says nothing and a row that says `true` are the same row. The
    // assertion has to be against the DECLARATION, which is the only place the
    // difference exists — the same shape `asset-unique-columns.test.ts` uses
    // for a premise that lives in a file rather than in a table.
    //
    // It matters because the permission was never a decision anybody recorded:
    // the default said an operator may withdraw a return, while the guard made
    // that yes unusable. A default that cannot be exercised is not a
    // permission, and the next reader must find a decision here.
    // The declaration left the seed for the reference data's source in M71
    // T71.4, and this read followed it in T71.11.
    const source = readFileSync(
      join(process.cwd(), "src", "services", "order", "claim", "default-process.ts"),
      "utf8",
    );
    const start = source.indexOf('key: "cancel_claim"');
    const block = start === -1 ? undefined : source.slice(start, source.indexOf("\n  },", start));
    expect(
      block,
      "the cancel_claim declaration moved; this test is measuring nothing",
    ).toBeDefined();
    expect(block, "allowAdmin is stated, not left to `?? true`").toContain("allowAdmin:");
    expect(block).toContain("allowCustomer:");

    // And the row agrees, so the declaration is not a comment about a value
    // nothing writes.
    const row = await prisma.claimTransition.findUniqueOrThrow({ where: { key: "cancel_claim" } });
    expect(row.allowAdmin).toBe(true);
    expect(row.allowCustomer, "and so may the customer whose return it is").toBe(true);
    expect(row.guardKeys, "both doors through the same explicit confirmation").toContain(
      "guard.customer_confirmed",
    );
  });

  it("🔴 leaves the customer's own withdrawal exactly as it was, one-click refusal included", async () => {
    // The guard belongs to the customer's door first, and the repair must not
    // have moved it: a customer who asks without confirming is still refused,
    // and one who confirms still succeeds. Asserted here rather than trusted,
    // because the change is to the guard's OTHER caller and nothing else would
    // notice if it had leaked.
    const { claim, customer } = await aClaim();

    const unconfirmed = await app.inject({
      method: "POST",
      url: `/me/returns/${claim.id}/cancel`,
      headers: { cookie: customer.cookie },
      payload: { confirm: false },
    });
    expectError(unconfirmed, 422, "VALIDATION_FAILED");
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey).toBe(
      "raised",
    );

    const confirmed = await app.inject({
      method: "POST",
      url: `/me/returns/${claim.id}/cancel`,
      headers: { cookie: customer.cookie },
      payload: { confirm: true },
    });
    expect(confirmed.statusCode, confirmed.body.slice(0, 250)).toBe(200);
    expect(confirmed.json().claim.stateKey).toBe("cancelled");
  });

  it("suppresses the customer's notification when the operator asks it to", async () => {
    const operator = await operatorActor();
    const loud = await aClaim();
    const quiet = await aClaim();

    await post(operator.cookie, loud.claim.id, "transition", { toStateKey: "received" });
    const spoken = notifyMock.notify.mock.calls.map((call) => call[0]);
    notifyMock.notify.mockClear();
    await post(operator.cookie, quiet.claim.id, "transition", {
      toStateKey: "received",
      notifyUser: false,
    });
    const silent = notifyMock.notify.mock.calls.map((call) => call[0]);

    // Asserted as a DIFFERENCE between two runs of the same move rather than as
    // an absence: "nothing was sent" is what a suite with no notification rows
    // reports about every endpoint.
    expect(spoken).toContain("claim.received");
    expect(silent).not.toContain("claim.received");
  });

  it("answers another organisation's claim exactly as it answers one that never existed", async () => {
    const operator = await operatorActor();
    const elsewhere = await prisma.organization.create({
      data: { key: `gamma-${next()}`, name: "Gamma" },
    });
    const { claim } = await aClaim({ organizationId: elsewhere.id });

    const theirs = await post(operator.cookie, claim.id, "transition", { toStateKey: "received" });
    const nobodys = await post(operator.cookie, NEVER_ISSUED, "transition", {
      toStateKey: "received",
    });

    // Before any question about the move: an operator in another organisation
    // learns that no such claim is theirs, not that this one exists (#692).
    expect(theirs.statusCode).toBe(404);
    expect(theirs.body).toBe(nobodys.body);
  });

  it("refuses a missing target, an unknown field, and a state that is not in the graph", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim();

    expectValidationError(await post(operator.cookie, claim.id, "transition", {}), "toStateKey");
    expectValidationError(
      await post(operator.cookie, claim.id, "transition", { toStateKey: "received", force: true }),
      "force",
    );
    expectError(
      await post(operator.cookie, claim.id, "transition", { toStateKey: "teleported" }),
      409,
      "CONFLICT",
    );
  });

  it("answers 401 with no session and with a garbage token, and the claim does not move", async () => {
    const { claim } = await aClaim();

    expectError(await post(undefined, claim.id, "transition", { toStateKey: "received" }), 401);
    expectError(await post(GARBAGE, claim.id, "transition", { toStateKey: "received" }), 401);
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey).toBe(
      "raised",
    );
  });

  it("refuses the dispatcher at the route, and lets the operator through (#1028)", async () => {
    // This asserted TWO 403s before wave 2 — one from the route's capability
    // gate and one from the workflow's, and it had to say in a comment that
    // they meant different things because the status code could not. The
    // second was #1028. With the row naming a capability the operator passes
    // both, which is the only assertion that tells the two gates apart.
    const dispatcher = await dispatcherActor();
    const operator = await operatorActor();
    const { claim } = await aClaim();

    const atTheRoute = await post(dispatcher.cookie, claim.id, "transition", {
      toStateKey: "received",
    });
    expectError(atTheRoute, 403, "FORBIDDEN");
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey).toBe(
      "raised",
    );

    expect(
      (await post(operator.cookie, claim.id, "transition", { toStateKey: "received" })).statusCode,
    ).toBe(200);
  });
});

describe("POST /admin/claims/{id}/transition — F-520, F-521: the move's note and a rejection's reason", () => {
  it("🔴 F-520: a move's note is stored, with who moved it and from where to where", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim();
    const res = await post(operator.cookie, claim.id, "transition", {
      toStateKey: "received",
      note: "Parcel arrived with a torn box",
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);

    const rows = await prisma.auditLog.findMany({
      where: { action: "claim.moved", targetId: claim.id },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actorId).toBe(operator.id);
    expect(rows[0]!.metadata).toMatchObject({
      from: "raised",
      to: "received",
      note: "Parcel arrived with a torn box",
    });
  });

  it("🔴 F-521: a rejection without a reason is refused, and nothing moves", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim();
    const res = await post(operator.cookie, claim.id, "transition", { toStateKey: "rejected" });
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.json().error.key).toBe("claim.move_rejection_reason_required");
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey).toBe(
      "raised",
    );
  });

  it("🔴 F-521: the reason given with the rejection is what the customer is told", async () => {
    const operator = await operatorActor();
    const { claim } = await aClaim();
    notifyMock.notify.mockClear();
    const res = await post(operator.cookie, claim.id, "transition", {
      toStateKey: "rejected",
      note: "The return window had closed",
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const sent = notifyMock.notify.mock.calls.find((call) => call[0] === "claim.rejected");
    expect(sent?.[1]).toMatchObject({ rejectionReason: "The return window had closed" });
  });
});
