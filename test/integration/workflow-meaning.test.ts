import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";

/**
 * A state's declared meaning is backed by something that brings it about (#700).
 *
 * ## What the flags are
 *
 * `paid: true` and `category: "REFUNDED"` are not descriptions of a state. They
 * are CLAIMS the rest of the application acts on: an invoice is issued off the
 * first, a refund reads the second, and a customer is told both. A workflow can
 * declare either without any transition that does the thing — and then every
 * read afterwards is confidently wrong, with nothing anywhere to say so.
 *
 * ## The rule is about entering the meaning, not about every edge
 *
 * ⚠️ The issue asks for "a state declaring `paid: true` with no inbound
 * transition carrying `effect.mark_paid`". Taken literally that refuses the
 * shop's own seeded workflow — FIVE states carry `paid: true` and only the
 * first is entered by the transition that settles the money; the rest inherit
 * it, correctly, because an order does not stop being paid when it is packed.
 *
 * So the rule is on the BOUNDARY: an edge that takes an order from not-paid to
 * paid must be the edge that marks it paid. That is the reading the DoD's own
 * first line demands — the seeded default must pass unchanged — and the first
 * assertion below is that check, run against the seed rather than assumed.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));
const mockStripe = vi.hoisted(() => ({
  refundPaymentIntent: vi.fn().mockResolvedValue({ id: "re_meaning_1" }),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { loadOrderWorkflow, unbackedMeanings } =
  await import("../../src/services/order/workflow/workflow.service.js");
const { listOrderEffects } = await import("../../src/services/order/workflow/effect-registry.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");

let app: FastifyInstance;
let adminCookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  const admin = await prisma.user.create({ data: { email: "wf@x.com", role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
});

const H = () => ({ cookie: adminCookie });
/** The workflow's own driver — a system actor passes every capability gate. */
const SYSTEM = { kind: "system", reason: "test" } as const;
const put = (path: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PUT", url: `/admin/order-workflow/${path}`, headers: H(), payload });
/** What the move editor's picker shows for an effect (`effects[].description`), without its full stop. */
const inTheForm = (key: string) =>
  listOrderEffects()
    .find((effect) => effect.key === key)!
    .description.replace(/\.$/, "");
/** The refusal's sentence, in the words of the form, and its raw keys beside it (#362). */
const unbacked = (res: { json: () => { error: Record<string, never> } }) => {
  const error = res.json().error as unknown as {
    key: string;
    message: string;
    details: { fieldParams: { states: Record<string, string> } };
  };
  expect(error.key).toBe("order_workflow.unbacked_meaning");
  return { said: error.message, raw: error.details.fieldParams.states };
};
const message = (res: { json: () => Record<string, never> }) =>
  JSON.stringify(res.json().error ?? res.json());

let seq = 0;
async function makeOrder(over: Record<string, unknown> = {}) {
  seq += 1;
  return prisma.order.create({
    data: {
      orderNumber: `WFM-${seq}`,
      email: `buyer${seq}@example.test`,
      currency: "EUR",
      subtotalCents: 10_000,
      totalCents: 12_200,
      netCents: 10_000,
      vatCents: 2_200,
      stateKey: "pending_payment",
      ...over,
    },
  });
}

describe("the seeded workflow says nothing it cannot do (#700)", () => {
  it("🔒 the corpus: several states claim `paid`, and ONE edge makes it true", async () => {
    // First, so the two assertions below cannot pass over an empty graph — and
    // because this is the fact that makes the literal reading of the issue
    // wrong: five states claim `paid` and only one transition marks it.
    const workflow = await loadOrderWorkflow();
    expect(workflow.states.filter((state) => state.paid).length).toBeGreaterThan(1);
    expect(
      workflow.transitions.filter((t) => t.effectKeys.includes("effect.mark_paid")),
    ).toHaveLength(1);
    expect(workflow.states.filter((state) => state.category === "REFUNDED")).toHaveLength(1);
    expect(
      workflow.transitions.filter((t) => t.preEffectKeys.includes("pre.refund_payment")).length,
    ).toBeGreaterThan(0);
  });

  it("🔒 no `paid` claim in the seeded workflow is unbacked", async () => {
    // Split from the refund case below on purpose: breaking one of the two
    // effects out of the seed must redden ONE of these, or the two rules are
    // not separately tested and a single fix could satisfy both.
    const workflow = await loadOrderWorkflow();
    expect(
      unbackedMeanings(workflow.states, workflow.transitions).filter((m) =>
        m.demand.startsWith("paid"),
      ),
    ).toEqual([]);
  });

  it("🔒 no REFUNDED claim in the seeded workflow is unbacked", async () => {
    const workflow = await loadOrderWorkflow();
    expect(
      unbackedMeanings(workflow.states, workflow.transitions).filter((m) =>
        m.demand.includes("REFUNDED"),
      ),
    ).toEqual([]);
  });
});

describe("a claim nothing backs is refused (#700 AC1)", () => {
  it("refuses a paid state entered by a transition that does not mark it paid", async () => {
    expect(
      (
        await put("states", {
          key: "paid_by_assertion",
          name: "Paid, apparently",
          category: "PROCESSING",
          paid: true,
          sortOrder: 25,
        })
      ).statusCode,
    ).toBe(200);

    const res = await put("transitions", {
      key: "declare_paid",
      label: "Declare it paid",
      fromKey: "pending_payment",
      toKey: "paid_by_assertion",
      requiredCapability: "orders:manage",
      effectKeys: ["effect.mark_pieces_sold"],
    });

    expect(res.statusCode).toBe(422);
    // The state, the flag that made the demand, and the effect that would
    // satisfy it — because "invalid workflow" tells an owner to go and read
    // their whole graph.
    const { said, raw } = unbacked(res);
    expect(raw).toMatchObject({
      state: "paid_by_assertion",
      demand: "paid: true",
      effectKey: "effect.mark_paid",
      via: "declare_paid",
    });
    expect(said).toBe(
      "The state “Paid, apparently” says that its orders are paid, but the move “Declare it paid” " +
        `into it lacks the effect “${inTheForm("effect.mark_paid")}”. Add that effect to the move, ` +
        "or change the state.",
    );
  });

  it("refuses a REFUNDED state entered without the refund that makes it true", async () => {
    expect(
      (
        await put("states", {
          key: "refunded_by_assertion",
          name: "Refunded, apparently",
          category: "REFUNDED",
          isTerminal: true,
          sortOrder: 90,
        })
      ).statusCode,
    ).toBe(200);

    const res = await put("transitions", {
      key: "declare_refunded",
      label: "Declare it refunded",
      fromKey: "delivered",
      toKey: "refunded_by_assertion",
      requiredCapability: "orders:manage",
      effectKeys: ["effect.mark_refunded"],
    });

    expect(res.statusCode).toBe(422);
    const { said, raw } = unbacked(res);
    expect(raw).toMatchObject({
      state: "refunded_by_assertion",
      demand: 'category: "REFUNDED"',
      effectKey: "pre.refund_payment",
    });
    expect(said).toContain("“Refunded, apparently” says that its orders are refunded");
    expect(said).toContain(`the effect “${inTheForm("pre.refund_payment")}”`);
  });

  it("🔒 refuses REMOVING the last backing effect, not only adding an unbacked state", async () => {
    // The graph is checked as it WOULD BE after the write, so the two are the
    // same question. This is the half an "on create" check would miss, and it
    // is the likelier accident: nobody adds a lying state on purpose, and
    // everybody edits a transition's effect list.
    const res = await put("transitions", {
      key: "settle_payment",
      label: "Payment received",
      fromKey: "pending_payment",
      toKey: "paid",
      allowAdmin: false,
      effectKeys: ["effect.mark_pieces_sold"],
    });

    expect(res.statusCode).toBe(422);
    const { said, raw } = unbacked(res);
    expect(raw).toMatchObject({ effectKey: "effect.mark_paid", via: "settle_payment" });
    expect(said).toContain("the move “Payment received”");
    expect(said).toContain(inTheForm("effect.mark_paid"));
  });

  it("🔒 refuses a paid state orders are created DIRECTLY into", async () => {
    // No inbound edge exists to inspect, so an inbound-transition rule cannot
    // see this at all: an order created straight into the state was never
    // marked paid by anything, and the flag is a claim about a payment nobody
    // took.
    const res = await put("states", {
      key: "paid_on_arrival",
      name: "Paid on arrival",
      category: "PROCESSING",
      paid: true,
      isEntry: true,
      sortOrder: 26,
    });

    expect(res.statusCode).toBe(422);
    const { said, raw } = unbacked(res);
    expect(raw.state).toBe("paid_on_arrival");
    expect(said).toContain("“Paid on arrival”");
    expect(said).toContain("orders can be created directly in it");
  });
});

describe("what the acceptance produced (#700 AC1, the positive half)", () => {
  it("accepts the backed version, and the order really is paid and really is refunded", async () => {
    // The same edit as the first refusal above, with the effect that makes the
    // claim true. A case asserting only `200` would pass against a validator
    // that refuses nothing at all.
    expect(
      (
        await put("states", {
          key: "paid_properly",
          name: "Paid properly",
          category: "PROCESSING",
          paid: true,
          stockCommitted: true,
          sortOrder: 25,
        })
      ).statusCode,
    ).toBe(200);
    const edge = await put("transitions", {
      key: "settle_properly",
      label: "Money arrived",
      fromKey: "pending_payment",
      toKey: "paid_properly",
      requiredCapability: "orders:manage",
      effectKeys: ["effect.mark_paid"],
    });
    expect(edge.statusCode).toBe(200);
    expect(edge.json().problems).toEqual([]);

    const order = await makeOrder({ paymentIntentId: "pi_meaning_1" });
    await transitionOrder(order.id, "paid_properly", SYSTEM);

    // Not "it moved": the flag's meaning ARRIVED. `paidAt` is what an invoice,
    // a refund window and a customer's receipt all read.
    const paid = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(paid.stateKey).toBe("paid_properly");
    expect(paid.paymentStatus).toBe("PAID");
    expect(paid.paidAt).not.toBeNull();

    // And the other claim, through the SEEDED refund route, which runs from
    // `paid` — the order is moved onto that state directly, because the point
    // here is what the refund edge produces, not how the order reached it.
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "paid", paymentProviderKey: "stripe" },
    });
    await transitionOrder(order.id, "refunded", SYSTEM);

    const refunded = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(refunded.stateKey).toBe("refunded");
    expect(refunded.refundedCents).toBeGreaterThan(0);
    const attempts = await prisma.orderRefundAttempt.findMany({ where: { orderId: order.id } });
    expect(attempts).toHaveLength(1);
    // The amount and the currency, not the outcome: the row is written by the
    // CLAIM, inside the transition's transaction, and the gateway's answer is a
    // later step this test does not run. `PENDING` here is the honest state of
    // a refund that has been claimed and not yet answered — asserting
    // `SUCCEEDED` would be asserting something the transition does not do.
    expect(attempts[0]).toMatchObject({ amountMinor: 12_200, currencyCode: "EUR" });
    expect(attempts[0]!.refundedBeforeMinor).toBe(0);
  });
});

/**
 * Twelve ways to put a key in the wrong list (#700 AC2).
 *
 * Four kinds, three wrong slots each. The old message called every one of them
 * "unknown effect", which sends an owner looking for a typo in a key they can
 * see in the registry — the fix is two fields away, and the message now says
 * which two.
 */
describe("a key in the wrong list is told which list it belongs in (#700 AC2)", () => {
  const KNOWN: Record<string, string> = {
    guard: "guard.payment_settled",
    pre: "pre.refund_payment",
    effect: "effect.mark_paid",
    post: "post.notify:order.shipped",
  };
  const SLOT: Record<string, string> = {
    guard: "guardKeys",
    pre: "preEffectKeys",
    effect: "effectKeys",
    post: "postEffectKeys",
  };
  const KINDS = Object.keys(KNOWN);

  for (const kind of KINDS) {
    for (const wrong of KINDS.filter((other) => other !== kind)) {
      it(`a ${kind}-effect in ${SLOT[wrong]} is named, with the list it belongs in`, async () => {
        const res = await put("transitions", {
          key: "hand_to_courier",
          label: "Handed to the courier",
          fromKey: "paid",
          toKey: "handed_to_courier",
          requiredCapability: "orders:manage",
          [SLOT[wrong]!]: [KNOWN[kind]],
        });

        expect(res.statusCode).toBe(422);
        const body = message(res);
        // The key, the kind it really is, and where it should go. Not "unknown".
        expect(body).toContain(KNOWN[kind]!.split(":")[0]!);
        expect(body).toContain(kind);
        expect(body).toContain(SLOT[kind]!);
        expect(body).not.toContain("unknown_effect");
      });
    }
  }

  it("🔒 still calls an unknown key unknown — the two messages stay different", async () => {
    // Without this the split above could be satisfied by renaming one message.
    const res = await put("transitions", {
      key: "hand_to_courier",
      label: "Handed to the courier",
      fromKey: "paid",
      toKey: "handed_to_courier",
      requiredCapability: "orders:manage",
      effectKeys: ["effect.drop_the_database"],
    });
    expect(res.statusCode).toBe(422);
    expect(message(res)).toContain("effect.drop_the_database");
    expect(message(res)).not.toContain("wrong_kind");
  });
});
