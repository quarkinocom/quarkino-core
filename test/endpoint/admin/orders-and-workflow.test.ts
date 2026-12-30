import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Capability } from "../../../src/services/authz/capabilities.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability, asOperatorIn, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoInternalAnnotations } =
  await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { bumpWorkflowVersion, bustWorkflowCache } =
  await import("../../../src/services/order/workflow/workflow.service.js");

/**
 * Admin orders and the order-workflow engine, through the API (M30 T30.50, #619).
 *
 * Ten endpoints: the five that configure the workflow graph, and the five that read and drive an
 * order through it. The order desk and drafts are M39's and are covered elsewhere.
 *
 * **Most of this surface's behaviour is already proved, and this file deliberately does not repeat
 * it.** Three integration files carry it:
 *
 * - `test/integration/order-workflow.test.ts` — the engine: the seeded graph, refusing a jump, a
 *   failing guard leaving nothing behind, an in-transaction effect rolling the move back, a
 *   post-effect failure leaving it standing, who may invoke what, one event per transition, an
 *   order in a retired state, and the coherence rules on an incoherent edit.
 * - `test/integration/admin-orders.test.ts` — the list contract in depth (including **page 2
 *   continuing page 1**), the detail shape, the four-stage ladder, and the idempotent refund.
 * - `test/integration/coupon-release.test.ts` — twelve scenarios on the release, including the one
 *   that proves it blocks on the order's **row lock** rather than merely interleaving.
 *
 * What this file adds is the route layer those three do not touch: the guard on each of the ten, the
 * validation the schema does before any handler runs, and the acceptance criteria that only make
 * sense end to end.
 *
 * Two structural facts shape the scenarios:
 *
 * - **Reading the workflow and editing it are different rights.** `orders:manage` grants
 *   `order_workflow` read-only, so the desk sees the graph it moves orders through and cannot
 *   invent a move. The two verbs sit in one route file with different guards.
 * - **The workflow's per-transition access control is applied by `permitted()`**, which reads the
 *   actor — so an endpoint that supplies the wrong actor silently opts out of it.
 *
 * One finding is pinned here:
 *
 * - 🔴 **#930** `PATCH /admin/orders/{id}/status` and `POST /admin/orders/{id}/refund` pass **no
 *   actor**, so the workflow evaluates an admin's move as the system and `permitted()` returns
 *   early, skipping both `allowAdmin` and `requiredCapability`. The existing AC9 test is green
 *   because it calls `transitionOrder` directly with the actor the guard wants.
 */

let app: FastifyInstance;
let cookie: string;
let adminId: string;
let seq = 0;
const unique = () => `${(seq += 1)}${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  const actor = await asAdminWithCapability(app, [
    "orders:manage",
    "settings:manage",
    "coupons:manage",
  ]);
  cookie = actor.cookie;
  adminId = actor.id;
});

// `GUEST` is a sentinel, not `undefined`: a default parameter value applies when the argument IS
// undefined, so passing `undefined` for "no cookie" would silently send the admin's.
const GUEST = Symbol("guest");
type Actor = string | typeof GUEST;

function request(method: string, url: string, payload?: unknown, actor: Actor | "" = "") {
  return app.inject({
    method: method as "GET",
    url,
    ...(actor === GUEST ? {} : { headers: { cookie: actor === "" ? cookie : (actor as string) } }),
    ...(payload !== undefined ? { payload } : {}),
  } as never);
}
const get = (url: string, actor: Actor | "" = "") => request("GET", url, undefined, actor);
const put = (url: string, body: unknown, actor: Actor | "" = "") =>
  request("PUT", url, body, actor);
const post = (url: string, body: unknown, actor: Actor | "" = "") =>
  request("POST", url, body, actor);
const patch = (url: string, body: unknown, actor: Actor | "" = "") =>
  request("PATCH", url, body, actor);
const del = (url: string, actor: Actor | "" = "") => request("DELETE", url, undefined, actor);

async function makeOrder(over: Record<string, unknown> = {}) {
  return prisma.order.create({
    data: {
      orderNumber: `DEMO-Q-${unique()}`,
      email: "buyer@example.com",
      subtotalCents: 120000,
      totalCents: 120000,
      netCents: 98361,
      vatCents: 21639,
      ...over,
    },
  });
}
/** A paid order the refund guard will actually accept — PAID alone is not enough. */
const makeRefundableOrder = () =>
  makeOrder({ stateKey: "paid", paymentStatus: "PAID", paymentIntentId: `pi_${unique()}` });

/** The workflow graph, read back through its own endpoint. */
async function readWorkflow() {
  const res = await get("/admin/order-workflow/");
  expect(res.statusCode, `reading the workflow failed: ${res.body.slice(0, 160)}`).toBe(200);
  return res.json() as {
    version: number;
    states: { key: string }[];
    transitions: Record<string, unknown>[];
    effects: unknown[];
  };
}
const transitionNamed = async (key: string) =>
  (await readWorkflow()).transitions.find((t) => t.key === key)!;

/** The three refusals every endpoint here owes. `weak` is an admin who fails this route's guard. */
async function expectGuarded(
  method: string,
  url: string,
  payload: unknown,
  weakCapabilities: readonly Capability[],
) {
  const weak = await asAdminWithCapability(app, weakCapabilities);
  const customer = await asUser(app);
  expectError(await request(method, url, payload, GUEST), 401, "UNAUTHORIZED");
  expectError(await request(method, url, payload, weak.cookie), 403, "FORBIDDEN");
  expectError(await request(method, url, payload, customer.cookie), 403, "FORBIDDEN");
}

// ---------------------------------------------------------------------------
describe("GET /admin/order-workflow/ — the graph the whole order surface obeys", () => {
  it("S1 returns the seeded states and transitions with a version", async () => {
    const wf = await readWorkflow();
    expect(wf.version).toBeGreaterThan(0);
    expect(wf.states.map((s) => s.key)).toEqual(expect.arrayContaining(["paid", "refunded"]));
    expect(wf.transitions.map((t) => t.key)).toEqual(expect.arrayContaining(["refund"]));
  });

  it("S2 returns the effect registry, which the panel's pickers are built from", async () => {
    // An empty registry would leave every transition form unfillable while this still answered 200.
    expect((await readWorkflow()).effects.length).toBeGreaterThan(0);
  });

  it("S3 reflects an edit, and moves the version", async () => {
    const before = await readWorkflow();
    expect(
      (
        await put("/admin/order-workflow/states", {
          key: "awaiting_customs",
          name: "Awaiting customs",
          category: "PROCESSING",
          sortOrder: 55,
        })
      ).statusCode,
    ).toBe(200);

    const after = await readWorkflow();
    expect(after.states.map((s) => s.key)).toContain("awaiting_customs");
    expect(after.version, "an edit must move the version").not.toBe(before.version);
  });

  type Named = { key: string; name?: string; label: string; localizedLabel?: string };
  const inPersian = async (url: string) =>
    (await app.inject({ method: "GET", url, headers: { cookie, "accept-language": "fa" } })).json();

  it("🔴 S6 names the built-in states and moves in the reader's language, beside what is stored", async () => {
    const wf = await inPersian("/admin/order-workflow/");
    const of = (list: Named[], key: string) => list.find((one) => one.key === key);
    expect(of(wf.states, "paid")).toMatchObject({
      name: "Paid",
      label: "پرداخت‌شده",
      labelKey: "order_state.paid",
    });
    expect(of(wf.transitions, "refund")).toMatchObject({
      label: "Order refunded",
      localizedLabel: "بازپرداخت سفارش",
      labelKey: "order_move.refund",
    });
    // Every move it ships has a word of its own in Persian: none fell back to English.
    for (const move of wf.transitions as Named[]) {
      expect(move.localizedLabel, move.key).toMatch(/[\u0600-\u06FF]/);
    }
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    const moves = (await inPersian(`/admin/orders/${order.id}`)).availableMoves as Named[];
    expect(of(moves, "hand_to_courier")).toMatchObject({
      label: "Handed to the courier",
      localizedLabel: "تحویل به پیک",
      labelKey: "order_move.hand_to_courier",
    });
  });

  it("S7 leaves what an operator wrote as it is, in every language", async () => {
    await put("/admin/order-workflow/states", {
      key: "awaiting_customs",
      name: "At the customs",
      category: "PROCESSING",
    });
    await prisma.orderTransition.update({ where: { key: "ship" }, data: { label: "Off it goes" } });
    await bumpWorkflowVersion();
    const wf = await inPersian("/admin/order-workflow/");
    expect(wf.states.find((s: Named) => s.key === "awaiting_customs")).toMatchObject({
      label: "At the customs",
      labelKey: null,
    });
    expect(wf.transitions.find((t: Named) => t.key === "ship")).toMatchObject({
      label: "Off it goes",
      localizedLabel: "Off it goes",
      labelKey: null,
    });
  });

  it("🔴 S8 a built-in state renamed by a form that sends back every field keeps the new name", async () => {
    const read = (await inPersian("/admin/order-workflow/")).states as Named[];
    const paid = read.find((s) => s.key === "paid")!;
    expect(
      (await put("/admin/order-workflow/states", { ...paid, name: "Settled" })).statusCode,
    ).toBe(200);
    const states = (await inPersian("/admin/order-workflow/")).states as Named[];
    expect(states.find((s) => s.key === "paid")).toMatchObject({
      name: "Settled",
      label: "Settled",
      labelKey: null,
    });
  });

  it("S4 refuses a guest and a customer", async () => {
    expectError(await get("/admin/order-workflow/", GUEST), 401, "UNAUTHORIZED");
    expectError(await get("/admin/order-workflow/", (await asUser(app)).cookie), 403, "FORBIDDEN");
  });

  it("S5 lets an orders:manage admin READ it, though not edit it", async () => {
    const desk = await asAdminWithCapability(app, ["orders:manage"]);
    // `orders:manage` declares order_workflow as a read-only resource: the desk must see the graph
    // it moves orders through, and must not be able to invent a move.
    expect((await get("/admin/order-workflow/", desk.cookie)).statusCode).toBe(200);
    expectError(
      await put(
        "/admin/order-workflow/states",
        { key: "nope", name: "Nope", category: "PROCESSING" },
        desk.cookie,
      ),
      403,
      "FORBIDDEN",
    );
  });
});

// ---------------------------------------------------------------------------
describe("PUT /admin/order-workflow/states — adding a rung to the ladder", () => {
  it("S1 🔴 a seeded state and edge become usable on a LIVE order, with no deploy (AC1)", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

    expect(
      (
        await put("/admin/order-workflow/states", {
          key: "awaiting_customs",
          name: "Awaiting customs",
          category: "PROCESSING",
          sortOrder: 55,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await put("/admin/order-workflow/transitions", {
          key: "paid_to_customs",
          label: "Send to customs",
          fromKey: "paid",
          toKey: "awaiting_customs",
          allowAdmin: true,
        })
      ).statusCode,
    ).toBe(200);

    // The whole chain in one scenario on purpose: proving the three parts separately would not show
    // that they compose, and composing with no restart is the acceptance criterion.
    const moved = await patch(`/admin/orders/${order.id}/status`, { status: "awaiting_customs" });
    expect(moved.statusCode, `the move failed: ${moved.body.slice(0, 200)}`).toBe(200);
    await expectPersisted("order", { id: order.id }, { stateKey: "awaiting_customs" });
  });

  it("S2 upserts by key rather than duplicating", async () => {
    const body = { key: "awaiting_customs", name: "First", category: "PROCESSING" as const };
    await put("/admin/order-workflow/states", body);
    await put("/admin/order-workflow/states", { ...body, name: "Second" });

    const states = (await readWorkflow()).states.filter((s) => s.key === "awaiting_customs");
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({ name: "Second" });
  });

  it("S3 refuses malformed bodies with 400, naming the field", async () => {
    expectValidationError(
      await put("/admin/order-workflow/states", { name: "No key", category: "PROCESSING" }),
      "key",
    );
    expectValidationError(
      await put("/admin/order-workflow/states", {
        key: "Bad Key",
        name: "n",
        category: "PROCESSING",
      }),
      "key",
    );
    expectValidationError(
      await put("/admin/order-workflow/states", { key: "ok_key", name: "n", category: "NOPE" }),
      "category",
    );
    expectValidationError(
      await put("/admin/order-workflow/states", {
        key: "ok_key",
        name: "n",
        category: "PROCESSING",
        stray: 1,
      }),
      "stray",
    );
  });

  it("S4 runs the graph coherence check, with unreachability deliberately excused", async () => {
    // `saveOrderState` calls assertGraphCoherent(..., ["unreachable_state"]) — the check runs on
    // every state write and ONE rule is named as tolerated. So the two halves are asserted
    // together: the excused rule passes, and a non-excused one still refuses.
    const orphan = await put("/admin/order-workflow/states", {
      key: "orphan_category",
      name: "Orphan",
      category: "REFUNDED",
    });
    expect(orphan.statusCode, "an unreachable state is excused by name").toBe(200);

    // 🔴 And a PUT is a FULL REPLACE of the state's flags, not a patch. Sending three fields
    // silently resets `paid`, `fulfilled`, `stockCommitted` and `customerVisible` to their
    // defaults — which on a state the graph depends on makes the graph incoherent, and the check
    // refuses. The refusal is the safety net; the flag reset is the hazard it caught.
    const res = await put("/admin/order-workflow/states", {
      key: "paid",
      name: "Paid",
      category: "PROCESSING",
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(
      String(envelope.message),
      "the refusal must name the state whose flags no longer add up",
    ).toMatch(/^The state “[^”]+” says that its orders are paid, but the move “[^”]+”/);
  });

  it("S4b a state read and written back verbatim is a no-op", async () => {
    const before = (await readWorkflow()).states.find((st) => st.key === "paid")!;

    expect((await put("/admin/order-workflow/states", before)).statusCode).toBe(200);

    // The safe way to edit one field, and the counterpart to S4: read, change, write the whole
    // thing back. A client that sends only what it changed loses everything it did not send.
    const after = (await readWorkflow()).states.find((st) => st.key === "paid")!;
    expect(after).toEqual(before);
  });

  it("S5 allows a state nothing leads to yet — the edge comes second", async () => {
    const res = await put("/admin/order-workflow/states", {
      key: "orphan_state",
      name: "Orphan",
      category: "PROCESSING",
    });
    // Refusing this would make the two-step edit impossible: you cannot add the edge before the
    // destination exists.
    expect(res.statusCode).toBe(200);
    expect((await readWorkflow()).states.map((s) => s.key)).toContain("orphan_state");
  });

  it("S6 refuses a guest, an orders:manage-only admin and a customer", async () => {
    await expectGuarded(
      "PUT",
      "/admin/order-workflow/states",
      { key: "nope", name: "Nope", category: "PROCESSING" },
      ["orders:manage"],
    );
  });
});

// ---------------------------------------------------------------------------
describe("DELETE /admin/order-workflow/states/{key} — retiring a rung nobody is standing on", () => {
  it("S1 🔴 refuses while an order sits in the state, and says how many (AC4)", async () => {
    await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

    const res = await del("/admin/order-workflow/states/paid");
    const envelope = expectError(res, 409, "CONFLICT");
    // The count is the actionable part: an operator told only "in use" has to go and find them.
    expect(String(envelope.message), "the refusal must name how many orders block it").toMatch(
      /1 order/,
    );
    // A 409 that had already deleted would be the worse failure, and no status assertion sees it.
    expect((await readWorkflow()).states.map((s) => s.key)).toContain("paid");
  });

  it("S2 removes a state nobody occupies and nothing routes into", async () => {
    await put("/admin/order-workflow/states", {
      key: "orphan_state",
      name: "Orphan",
      category: "PROCESSING",
    });
    const before = await readWorkflow();

    expect((await del("/admin/order-workflow/states/orphan_state")).statusCode).toBe(200);

    const after = await readWorkflow();
    expect(after.states.map((s) => s.key)).not.toContain("orphan_state");
    expect(after.version).not.toBe(before.version);
  });

  it("S3 answers 404 for a key that does not exist", async () => {
    expectError(await del("/admin/order-workflow/states/no_such_state"), 404, "NOT_FOUND");
  });

  it("S4 🔴 retiring a state takes every transition into it, in one 200", async () => {
    await expectPersistedStateExists("refunded");
    const before = await readWorkflow();
    const edgesIn = before.transitions.filter((t) => t.toKey === "refunded").map((t) => t.key);
    expect(edgesIn, "the fixture expects the seeded graph to route into refunded").toContain(
      "refund",
    );

    // No order is in `refunded`, so the live-order guard does not apply — and nothing else objects.
    expect((await del("/admin/order-workflow/states/refunded")).statusCode).toBe(200);

    // Measured rather than assumed: the ability to refund an order left with the state, silently.
    // An operator tidying an unused state also removed a capability of the shop, and the 200 said
    // nothing about it. This is the counterpart to DELETE /transitions/{key}, which refuses to
    // remove the last edge INTO a state — the state delete takes the same edges without comment.
    const after = await readWorkflow();
    expect(after.states.map((st) => st.key)).not.toContain("refunded");
    expect(
      after.transitions.map((t) => t.key),
      `retiring the state removed ${edgesIn.join(", ")} with it`,
    ).not.toEqual(expect.arrayContaining(edgesIn));
  });

  it("S5 refuses a guest, an orders:manage-only admin and a customer", async () => {
    await expectGuarded("DELETE", "/admin/order-workflow/states/paid", undefined, [
      "orders:manage",
    ]);
  });
});

/** A state must be in the graph for a delete scenario to mean anything. */
async function expectPersistedStateExists(key: string) {
  expect(
    (await readWorkflow()).states.map((s) => s.key),
    `the fixture expects "${key}" in the seeded graph`,
  ).toContain(key);
}

// ---------------------------------------------------------------------------
describe("PUT /admin/order-workflow/transitions — declaring a move that may be made", () => {
  it("S1 adds a transition a live order can immediately take", async () => {
    await put("/admin/order-workflow/states", {
      key: "awaiting_customs",
      name: "Awaiting customs",
      category: "PROCESSING",
    });
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

    expect(
      (
        await put("/admin/order-workflow/transitions", {
          key: "paid_to_customs",
          label: "Send to customs",
          fromKey: "paid",
          toKey: "awaiting_customs",
          allowAdmin: true,
        })
      ).statusCode,
    ).toBe(200);

    expect(
      (await patch(`/admin/orders/${order.id}/status`, { status: "awaiting_customs" })).statusCode,
    ).toBe(200);
  });

  it("S2 a transition read and written back verbatim is a no-op", async () => {
    const before = await transitionNamed("refund");

    expect((await put("/admin/order-workflow/transitions", before)).statusCode).toBe(200);

    expect(await transitionNamed("refund")).toEqual(before);
  });

  it("S3 🔴 refuses a write that drops the effects a state's category depends on", async () => {
    const existing = await transitionNamed("refund");
    expect(
      existing.effectKeys,
      "the fixture expects the refund transition to carry effects",
    ).not.toEqual([]);

    // A PUT is a FULL replace. Omitting `effectKeys` keeps the key and loses the money — which is
    // how a refund transition becomes a state change that refunds nothing. The graph catches the
    // specific case where the lost effect was the only route into a state's declared category.
    const res = await put("/admin/order-workflow/transitions", {
      key: "refund",
      label: "Order refunded",
      fromKey: "paid",
      toKey: "refunded",
      allowAdmin: true,
    });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(envelope.key).toBe("order_workflow.unbacked_meaning");
    expect(String(envelope.message)).toMatch(
      /“Refunded” .*“Order refunded”.*Refunds the settled payment/,
    );
    // And it refused rather than half-applying.
    expect((await transitionNamed("refund")).effectKeys).toEqual(existing.effectKeys);
  });

  it("S4 refuses an effect key the code registry does not know", async () => {
    const existing = await transitionNamed("refund");
    const res = await put("/admin/order-workflow/transitions", {
      ...existing,
      effectKeys: [...(existing.effectKeys as string[]), "effect.does_not_exist"],
    });

    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(JSON.stringify(envelope.details ?? {})).toContain("effect.does_not_exist");
  });

  it("🔴 S4b 500 — an effect key already STORED on a transition is the instance's fault, not the caller's (#1098)", async () => {
    // S4 is the NAMED side: an operator types an unknown key and is told which
    // field (422). This is the STORED side — a row written by a build that had
    // the effect, run by one that does not. The operator moving the order named
    // no effect and can fix nothing, and it answered 404 "not found", the class
    // of thing nobody pages about. A 500 is what it is: logged, and paged.
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await put("/admin/order-workflow/states", {
      key: "awaiting_customs",
      name: "Awaiting customs",
      category: "PROCESSING",
      sortOrder: 55,
    });
    await put("/admin/order-workflow/transitions", {
      key: "paid_to_customs",
      label: "Send to customs",
      fromKey: "paid",
      toKey: "awaiting_customs",
      allowAdmin: true,
    });
    await prisma.orderTransition.update({
      where: { key: "paid_to_customs" },
      data: { effectKeys: ["effect.removed_in_this_build"] },
    });
    bustWorkflowCache();

    const res = await patch(`/admin/orders/${order.id}/status`, { status: "awaiting_customs" });
    const envelope = expectError(res, 500, "INTERNAL_SERVER_ERROR");
    expect(envelope.details, "no field is claimed for a value nobody supplied").toBeUndefined();
    // The order did not move half-way: the refusal came before anything ran.
    await expectPersisted("order", { id: order.id }, { stateKey: "paid" });
  });

  it("S5 refuses a capability the registry does not know", async () => {
    const existing = await transitionNamed("refund");
    const res = await put("/admin/order-workflow/transitions", {
      ...existing,
      requiredCapability: "finance:write_off",
    });

    // Refused at CONFIGURATION time, which is the right place: a typo that became a requirement
    // nobody can hold would lock the transition permanently while looking configured.
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(Object.keys(envelope.details?.fields ?? {})).toContain("requiredCapability");
  });

  it("S6 refuses malformed bodies with 400, naming the field", async () => {
    const ok = { key: "t_ok", label: "L", fromKey: "paid", toKey: "refunded" };
    expectValidationError(
      await put("/admin/order-workflow/transitions", { ...ok, key: undefined }),
      "key",
    );
    expectValidationError(
      await put("/admin/order-workflow/transitions", { ...ok, label: undefined }),
      "label",
    );
    expectValidationError(
      await put("/admin/order-workflow/transitions", { ...ok, fromKey: "Bad Key" }),
      "fromKey",
    );
    expectValidationError(
      await put("/admin/order-workflow/transitions", { ...ok, stray: 1 }),
      "stray",
    );
  });

  it("S7 refuses a second rule for a move that already has one", async () => {
    const existing = await transitionNamed("refund");
    const res = await put("/admin/order-workflow/transitions", {
      ...existing,
      key: "refund_again",
    });

    expectError(res, 409, "CONFLICT");
  });

  it("S8 refuses a guest, an orders:manage-only admin and a customer", async () => {
    await expectGuarded(
      "PUT",
      "/admin/order-workflow/transitions",
      { key: "nope", label: "N", fromKey: "paid", toKey: "refunded" },
      ["orders:manage"],
    );
  });
});

// ---------------------------------------------------------------------------
describe("DELETE /admin/order-workflow/transitions/{key} — removing a move", () => {
  it("🔴 409 — a move every draft needs is not removed, nor pointed elsewhere (#348)", async () => {
    const moves = () =>
      prisma.orderTransition.findMany({ where: { fromKey: "draft" }, orderBy: { key: "asc" } });
    const before = await moves();
    expect(before.map((move) => move.key)).toEqual(["abandon_draft", "finalise_draft"]);
    for (const key of ["abandon_draft", "finalise_draft"]) {
      const res = await del(`/admin/order-workflow/transitions/${key}`);
      expect(expectError(res, 409).key).toBe("order_workflow.draft_move_required");
      expect(res.body).toContain(key);
    }
    // The same by an edit: the draft given up into a state that is not "cancelled".
    const { id: _id, ...abandon } = before[0]!;
    const res = await put("/admin/order-workflow/transitions", {
      key: abandon.key,
      label: abandon.label,
      fromKey: "draft",
      toKey: "paid",
    });
    expect(expectError(res, 409).key).toBe("order_workflow.draft_move_required");
    expect(await moves()).toEqual(before);
  });

  it("S1 removes a transition whose destination keeps another route in", async () => {
    const before = await readWorkflow();

    // `cancelled` is reachable from more than one state, so removing this edge strands nothing.
    expect((await del("/admin/order-workflow/transitions/cancel_paid")).statusCode).toBe(200);

    const after = await readWorkflow();
    expect(after.transitions.map((t) => t.key)).not.toContain("cancel_paid");
    expect(after.version).not.toBe(before.version);
  });

  it("S2 🔴 refuses to remove the only edge into a state", async () => {
    const res = await del("/admin/order-workflow/transitions/refund");

    const envelope = expectError(res, 409, "CONFLICT");
    expect(String(envelope.message)).toContain("refunded");
    expect((await readWorkflow()).transitions.map((t) => t.key)).toContain("refund");
  });

  it("S3 🔴 the guard is destination REACHABILITY, not whether a live order needs the edge (AC4)", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    const outbound = (await readWorkflow()).transitions
      .filter((t) => t.fromKey === "paid")
      .map((t) => t.key as string);
    expect(outbound.length, "the fixture expects several ways out of paid").toBeGreaterThan(1);

    const outcomes: Record<string, number> = {};
    for (const key of outbound) {
      outcomes[key] = (await del(`/admin/order-workflow/transitions/${key}`)).statusCode;
    }

    // An edge this live order could have taken was removed without objection, because its
    // destination stayed reachable from elsewhere. The rule is about the graph, not the queue.
    expect(
      Object.values(outcomes),
      `each outbound edge of a state holding a live order: ${JSON.stringify(outcomes)}`,
    ).toContain(200);

    // AC4's substance still holds: the order was not stranded and can still be moved.
    const left = (await readWorkflow()).transitions.filter((t) => t.fromKey === "paid");
    expect(left.length, "the order must still have somewhere to go").toBeGreaterThan(0);
    const push = await patch(`/admin/orders/${order.id}/status`, {
      status: left[0]!.toKey as string,
    });
    expect(push.statusCode, `the live order could not move: ${push.body.slice(0, 160)}`).toBe(200);
  });

  it("S4 answers 404 for a key that does not exist", async () => {
    expectError(await del("/admin/order-workflow/transitions/no_such_move"), 404, "NOT_FOUND");
  });

  it("S5 refuses a guest, an orders:manage-only admin and a customer", async () => {
    await expectGuarded("DELETE", "/admin/order-workflow/transitions/refund", undefined, [
      "orders:manage",
    ]);
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/orders/ — the queue", () => {
  it("S1 lists orders with pagination meta", async () => {
    await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await makeOrder({ stateKey: "pending_payment" });
    await makeOrder({ stateKey: "cancelled" });

    const res = await get("/admin/orders/");
    expect(res.statusCode).toBe(200);
    expect(res.json().orders).toHaveLength(3);
    expect(res.json()).toMatchObject({ total: 3, page: 1 });
  });

  it("S2 returns an empty queue rather than an error", async () => {
    const res = await get("/admin/orders/");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ orders: [], total: 0 });
  });

  it("S3 carries no internal annotations", async () => {
    await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    expectNoInternalAnnotations((await get("/admin/orders/")).json());
  });

  it("S4 refuses a sort outside the allow-list without naming the column", async () => {
    const res = await get("/admin/orders/?sort=internalNotes");
    expectValidationError(res, "sort");
    // The allow-list is client-facing aliases; leaking the column name would describe the schema.
    expect(res.body).not.toContain("internal_notes");
  });

  it("S5 refuses a guest, an admin without orders:manage and a customer", async () => {
    await expectGuarded("GET", "/admin/orders/", undefined, ["coupons:manage"]);
  });
});

// ---------------------------------------------------------------------------
describe("GET /admin/orders/{id} — one order, with its history", () => {
  it("S1 returns the order with its lines and events", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    expect(
      (await patch(`/admin/orders/${order.id}/status`, { status: "handed_to_courier" })).statusCode,
    ).toBe(200);

    const res = await get(`/admin/orders/${order.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().order).toMatchObject({ id: order.id, status: "handed_to_courier" });
    expect(
      res.json().order.events.length,
      "the move must appear on the order's own timeline",
    ).toBeGreaterThan(0);
  });

  it("🔴 #130: names the customer's account, and null for a guest", async () => {
    const customer = await prisma.user.create({
      data: { email: `c-${unique()}@x.test`, role: "CUSTOMER" },
    });
    const theirs = await makeOrder({ userId: customer.id });
    const guest = await makeOrder();
    expect((await get(`/admin/orders/${theirs.id}`)).json().order.customerUserId).toBe(customer.id);
    expect((await get(`/admin/orders/${guest.id}`)).json().order.customerUserId).toBeNull();
  });

  it("S2 answers 404 for an unknown id", async () => {
    expectError(await get("/admin/orders/not-a-real-id"), 404, "NOT_FOUND");
  });

  it("S3 the timeline records the actor KIND and the individual behind it (#930)", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await patch(`/admin/orders/${order.id}/status`, { status: "handed_to_courier" });

    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    const meta = events[0]!.metadata as Record<string, unknown>;
    // This scenario pinned the defect rather than endorsing it: an admin's move was recorded as
    // `actor: "system"`, because the handler passed no actor at all. It is the scenario that says
    // whether the fix reached the surface an operator actually reads, and it does.
    expect(meta).toMatchObject({
      from: "paid",
      to: "handed_to_courier",
      actor: "admin",
      adminUserId: adminId,
    });
  });

  it("S6 🔴 #736 — the desk is told whether the gateway can give the money back", async () => {
    // Asserted on the RESPONSE an operator's screen reads, not on the provider
    // object: `expect(provider.supportsRefund).toBe(false)` would pass against
    // a flag nothing consults, which is the defect T62.4 found in
    // `supportsCurrency` and the reason #736 exists as an issue at all.
    //
    // ZarinPal is the real non-refunding provider — it documents a thirty-minute
    // reverse and no refund — so no fake is needed and none is used: a fake
    // would assert the plumbing rather than the shop's actual answer.
    const cannot = await makeOrder({
      stateKey: "paid",
      paymentStatus: "PAID",
      paymentProviderKey: "zarinpal",
      paymentIntentId: `pi_${unique()}`,
    });
    const can = await makeRefundableOrder();
    await prisma.order.update({
      where: { id: can.id },
      data: { paymentProviderKey: "stripe" },
    });

    expect((await get(`/admin/orders/${cannot.id}`)).json().order.refundSupported).toBe(false);
    // The control: without it, `false` is consistent with a field that is
    // always false, which would take the action away from every shop.
    expect((await get(`/admin/orders/${can.id}`)).json().order.refundSupported).toBe(true);
  });

  it("S4 carries no internal annotations", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    expectNoInternalAnnotations((await get(`/admin/orders/${order.id}`)).json());
  });

  it("S5 refuses a guest, an admin without orders:manage and a customer", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await expectGuarded("GET", `/admin/orders/${order.id}`, undefined, ["coupons:manage"]);
  });
});

// ---------------------------------------------------------------------------
describe("PATCH /admin/orders/{id}/status — the move, and who is allowed to make it", () => {
  it("S1 performs a legal move and records it on the order", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

    const res = await patch(`/admin/orders/${order.id}/status`, { status: "handed_to_courier" });
    expect(res.statusCode).toBe(200);
    await expectPersisted("order", { id: order.id }, { stateKey: "handed_to_courier" });

    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    expect(events, "exactly one event per transition").toHaveLength(1);
    expect(events[0]!.metadata).toMatchObject({ from: "paid", to: "handed_to_courier" });
  });

  it("S2 🔴 refuses an illegal move with 409, naming where the order CAN go (AC1)", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

    const res = await patch(`/admin/orders/${order.id}/status`, { status: "delivered" });
    const envelope = expectError(res, 409, "CONFLICT");
    // The list of reachable states is what makes the error usable in a panel; "it 409s" would
    // leave the operator guessing.
    expect(String(envelope.message)).toContain("handed_to_courier");
    await expectPersisted("order", { id: order.id }, { stateKey: "paid" });
  });

  it("S3 answers 404 for a missing id, but 400 when the body is schema-invalid too", async () => {
    expectError(
      await patch("/admin/orders/not-a-real-id/status", { status: "paid" }),
      404,
      "NOT_FOUND",
    );
    // Fastify judges the body before the handler looks the id up, so the id is never read.
    expectValidationError(
      await patch("/admin/orders/not-a-real-id/status", { status: 123 }),
      "status",
    );
  });

  it("S4 writes an audit row carrying the acting admin", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await patch(`/admin/orders/${order.id}/status`, { status: "handed_to_courier" });

    const rows = await prisma.auditLog.findMany({ where: { action: "order.status_change" } });
    expect(rows).toHaveLength(1);
    // The identity IS recorded — on the security trail. It is the order's own timeline that says
    // "system" (S3 of GET /admin/orders/{id}), which is the half #930 leaves open.
    expect(rows[0]).toMatchObject({ actorId: adminId, targetType: "order", targetId: order.id });
  });

  it("S5 refuses a guest, an admin without orders:manage and a customer, moving nothing", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await expectGuarded(
      "PATCH",
      `/admin/orders/${order.id}/status`,
      { status: "handed_to_courier" },
      ["coupons:manage"],
    );
    await expectPersisted("order", { id: order.id }, { stateKey: "paid" });
  });

  it("S6 a transition marked allowAdmin:false is refused to an admin (#930)", async () => {
    // The handler used to pass no actor, so permitted() took `case "system": return null` and
    // skipped the allowAdmin check entirely — measured at 200, performed. A transition the
    // workflow says no human may make is exactly the kind a nightly job owns.
    await put("/admin/order-workflow/states", {
      key: "auto_settled",
      name: "Auto settled",
      category: "COMPLETED",
    });
    await put("/admin/order-workflow/transitions", {
      key: "auto_settle",
      label: "Settled by the nightly job",
      fromKey: "paid",
      toKey: "auto_settled",
      allowAdmin: false,
      allowCustomer: false,
    });
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

    expectError(
      await patch(`/admin/orders/${order.id}/status`, { status: "auto_settled" }),
      403,
      "FORBIDDEN",
    );
    await expectPersisted("order", { id: order.id }, { stateKey: "paid" });
  });

  it("S7 a transition requiring a capability the admin lacks is refused (#930)", async () => {
    // Same root cause, the sharper half: separation of duties configured in the workflow was not
    // enforced at all. Measured before the fix: an admin holding only orders:manage performed a
    // settings:manage-gated transition, 200.
    await put("/admin/order-workflow/states", {
      key: "written_off",
      name: "Written off",
      category: "CANCELLED",
    });
    await put("/admin/order-workflow/transitions", {
      key: "write_off",
      label: "Write off",
      fromKey: "paid",
      toKey: "written_off",
      allowAdmin: true,
      requiredCapability: "settings:manage",
    });
    const desk = await asAdminWithCapability(app, ["orders:manage"]);
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

    expectError(
      await patch(`/admin/orders/${order.id}/status`, { status: "written_off" }, desk.cookie),
      403,
      "FORBIDDEN",
    );
    await expectPersisted("order", { id: order.id }, { stateKey: "paid" });
  });

  it("S8 the OrderEvent names the acting admin (#930)", async () => {
    // Two things were wrong, and fixing one would not have shown: the handler passed no actor,
    // AND the event writer stored `actor.kind` only — so even a genuine admin actor would have
    // left the individual unnamed. "An admin moved it" is not an answer to "who moved it".
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    await patch(`/admin/orders/${order.id}/status`, { status: "handed_to_courier" });

    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    expect(events[0]!.metadata).toMatchObject({ actor: "admin", adminUserId: adminId });
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/orders/{id}/refund — giving money back, once", () => {
  it("S1 refuses an unpaid order with 409 — the GRAPH declines before any guard runs", async () => {
    const order = await makeOrder({ stateKey: "pending_payment" });

    // Two different mechanisms answer "you cannot refund this", and which one you get depends on
    // where the order is standing. From `pending_payment` there is no edge to `refunded` at all,
    // so the graph refuses with 409 and names the reachable states — `guard.payment_settled`
    // never runs. S3 is the other mechanism: an order that CAN reach `refunded` but has no
    // reversible payment is refused 422 by the guard.
    const res = await post(`/admin/orders/${order.id}/refund`, undefined);
    const envelope = expectError(res, 409, "CONFLICT");
    expect(String(envelope.message)).toContain("pending_payment");
    await expectPersisted("order", { id: order.id }, { stateKey: "pending_payment" });
  });

  it("S2 refuses an order already refunded", async () => {
    const order = await makeOrder({
      stateKey: "paid",
      paymentStatus: "REFUNDED",
      paymentIntentId: `pi_${unique()}`,
    });

    // `guard.payment_settled` distinguishes the two refusals, and this is the idempotency story:
    // a second refund is refused by the guard rather than deduplicated downstream.
    const res = await post(`/admin/orders/${order.id}/refund`, undefined);
    expectError(res, 422, "VALIDATION_FAILED");
  });

  it("S3 refuses an order marked PAID with no reversible payment behind it", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

    // PAID alone is not enough — the guard requires a paymentIntentId, because a status without a
    // provider reference is nothing the gateway can reverse.
    expectError(
      await post(`/admin/orders/${order.id}/refund`, undefined),
      422,
      "VALIDATION_FAILED",
    );
  });

  it("S4 answers 404 for an unknown id", async () => {
    expectError(await post("/admin/orders/not-a-real-id/refund", undefined), 404, "NOT_FOUND");
  });

  it("S5 refuses a guest, an admin without orders:manage and a customer", async () => {
    const order = await makeRefundableOrder();
    await expectGuarded("POST", `/admin/orders/${order.id}/refund`, undefined, ["coupons:manage"]);
    await expectPersisted("order", { id: order.id }, { stateKey: "paid" });
  });

  it("S7 🔒 refuses to refund another organisation's order — and the money stays put", async () => {
    // 🔴 Found while fixing #930, and not reported by any issue. This handler
    // called `refundOrder(id)` with no reach at all, so an operator holding
    // `orders.process` in one organisation could refund another's order by id —
    // a money movement across a tenant boundary. Wave 1's exemption for
    // `transitionOrder` says what authorises is "the admin HANDLER, which
    // resolves through `findOrderInOrganization`"; that was true of the status
    // handler and had never been true of this one.
    const org = await prisma.organization.create({
      data: { key: `other-${unique()}`, name: "Another shop" },
    });
    const theirs = await makeOrder({
      organizationId: org.id,
      stateKey: "paid",
      paymentStatus: "PAID",
      paymentIntentId: `pi_${unique()}`,
      email: "theirbuyer@example.test",
    });

    expectError(await post(`/admin/orders/${theirs.id}/refund`, undefined), 404, "NOT_FOUND");
    // The status is the smaller half: this is the refund NOT landing on somebody
    // else's order. A 404 alone would also be produced by a handler that
    // refused after the gateway call.
    await expectPersisted("order", { id: theirs.id }, { stateKey: "paid", paymentStatus: "PAID" });
  });

  it("S6 a capability-gated refund is refused to an admin without it (#930)", async () => {
    // `postAdminOrderRefund` called refundOrder(id) with no actor, exactly as the status handler
    // did. Latent rather than live: the seeded transition requires orders:manage, which every
    // admin reaching the route already holds. It opened the moment an operator narrowed it.
    const existing = await transitionNamed("refund");
    await put("/admin/order-workflow/transitions", {
      ...existing,
      requiredCapability: "settings:manage",
    });
    const desk = await asAdminWithCapability(app, ["orders:manage"]);
    const order = await makeRefundableOrder();

    expectError(
      await post(`/admin/orders/${order.id}/refund`, undefined, desk.cookie),
      403,
      "FORBIDDEN",
    );
  });
});

// ---------------------------------------------------------------------------
describe("POST /admin/orders/{id}/coupons/{code}/release — giving a redemption back", () => {
  it("S1 🔴 needs its OWN capability, which coupons:manage does not grant", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    const editor = await asAdminWithCapability(app, ["coupons:manage"]);
    const releaser = await asAdminWithCapability(app, ["coupon_release:manage"]);

    // #284 AC6, and the separation is deliberate: editing the code list and forgiving a redemption
    // on a named customer's order are different powers. The route guard is the only thing
    // enforcing it, so it is asserted from both sides — a guard attached to the wrong constant
    // reads identically in the source.
    expectError(
      await post(
        `/admin/orders/${order.id}/coupons/SUMMER/release`,
        { reason: "goodwill" },
        editor.cookie,
      ),
      403,
      "FORBIDDEN",
    );
    const permitted = await post(
      `/admin/orders/${order.id}/coupons/SUMMER/release`,
      { reason: "goodwill" },
      releaser.cookie,
    );
    expect(
      permitted.statusCode,
      `the release capability must get PAST the guard, whatever the outcome: ${permitted.body.slice(0, 140)}`,
    ).not.toBe(403);
  });

  it("S1b 🔴 404s another organisation's order and gives nothing back (#1110)", async () => {
    // By id alone, an operator acting in A released the code on B's order and
    // read B's order body in the answer. Asserted with the rows, because a 404
    // thrown after the write would pass the status half — and with A's own
    // order as the control, because a route refusing everybody passes both.
    const tag = unique();
    const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
    const coupon = {
      stateKey: "paid",
      paymentStatus: "PAID",
      couponCode: "SUMMER",
      discountCents: 1000,
    };
    const theirs = await makeOrder({ ...coupon, organizationId: b.id });
    const ours = await makeOrder({ ...coupon, organizationId: a.id });
    const operator = await asOperatorIn(app, a, ["coupon_release:manage"]);
    const release = (orderId: string) =>
      app.inject({
        method: "POST",
        url: `/admin/orders/${orderId}/coupons/SUMMER/release`,
        headers: operator.headers,
        payload: { reason: "goodwill" },
      });

    expectError(await release(theirs.id), 404);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: theirs.id } });
    expect([after.couponCode, after.discountCents]).toEqual(["SUMMER", 1000]);

    const mine = await release(ours.id);
    expect([mine.statusCode, mine.body]).toEqual([200, mine.body]);
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: ours.id } })).couponCode,
    ).toBeNull();
  });

  it("S2 requires a reason, and refuses an empty one", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    const releaser = await asAdminWithCapability(app, ["coupon_release:manage"]);

    // A release is a discretionary act against a customer's account; the reason is what makes it
    // auditable, so it is refused before anything moves.
    expectValidationError(
      await post(`/admin/orders/${order.id}/coupons/SUMMER/release`, {}, releaser.cookie),
      "reason",
    );
    expectValidationError(
      await post(
        `/admin/orders/${order.id}/coupons/SUMMER/release`,
        { reason: "" },
        releaser.cookie,
      ),
      "reason",
    );
    expectValidationError(
      await post(
        `/admin/orders/${order.id}/coupons/SUMMER/release`,
        { reason: "ok", stray: 1 },
        releaser.cookie,
      ),
      "stray",
    );
  });

  it("S3 answers 404 for an unknown order", async () => {
    const releaser = await asAdminWithCapability(app, ["coupon_release:manage"]);
    expectError(
      await post(
        "/admin/orders/not-a-real-id/coupons/SUMMER/release",
        { reason: "goodwill" },
        releaser.cookie,
      ),
      404,
      "NOT_FOUND",
    );
  });

  it("S4 refuses a guest and a customer", async () => {
    const order = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
    expectError(
      await post(`/admin/orders/${order.id}/coupons/SUMMER/release`, { reason: "x" }, GUEST),
      401,
      "UNAUTHORIZED",
    );
    expectError(
      await post(
        `/admin/orders/${order.id}/coupons/SUMMER/release`,
        { reason: "x" },
        (await asUser(app)).cookie,
      ),
      403,
      "FORBIDDEN",
    );
  });

  // S5 — the behaviour of a release (restoring the count and that customer's own entitlement,
  // putting the discount back on the total as `owedCents`, giving back only what the CODE took,
  // being a no-op when the code is already gone, and blocking on the order's ROW LOCK rather than
  // merely interleaving) is covered by twelve scenarios in
  // `test/integration/coupon-release.test.ts`. Not repeated here: the row-lock scenario in
  // particular proves the mechanism rather than the outcome, which is what this programme asks
  // for, and a second test of it would only disagree the day the locking changes.
});
