import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest, seedClaimWorkflowForTest } =
  await import("../helpers/db.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { transitionClaim } =
  await import("../../src/services/order/claim/claim-transition.service.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * #1079 — a state is left once, and its effects run once.
 *
 * `transitionOrder` reads the order, resolves which moves are legal **from the
 * state it read**, runs the transition's effects, and then writes the new state
 * with an identity-only `where`. Nothing holds the state in between. Two callers
 * moving one order out of one state both find their move legal, both run the
 * effects, and both write.
 *
 * ## Why this is the root under #882
 *
 * #882 was a doubled Stripe settlement. Wave 3 claimed the webhook's EVENT,
 * which closes the reported path — and this one is the inner half, reachable
 * from the admin status route as well. The effects are the cost: a settle runs
 * its coupon confirmation, its wallet cashback and its notification twice.
 *
 * ## Why no instrumentation is needed here
 *
 * Unlike the races in this family that need a rendezvous, this one is
 * deterministic in both directions. Under the repair the claim is a conditional
 * write, so the second transaction blocks on the row lock, wakes, re-evaluates
 * its `WHERE` against the committed state and matches nothing. Without it, the
 * two transactions only meet at the final write, which neither refuses.
 */

const SYSTEM = { kind: "system", reason: "test" } as const;

describe("#1079 — an order leaves a state once", () => {
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    vi.clearAllMocks();
  });

  async function anOrder(stateKey: string) {
    seq += 1;
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const piece = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Piece ${seq}`,
        slug: `piece-${seq}`,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability: "in_stock" },
      },
    });
    return prisma.order.create({
      data: {
        orderNumber: `DEMO-R-${seq}`,
        email: "buyer@x.com",
        subtotalCents: 120000,
        totalCents: 120000,
        netCents: 98361,
        vatCents: 21639,
        shippingVatInclusive: true,
        giftPackaging: false,
        deliveryType: "HOME_DELIVERY",
        stateKey,
        lines: { create: [{ productEntryId: piece.id, title: "Piece", unitPriceCents: 120000 }] },
      },
    });
  }

  const events = (orderId: string, type: string) =>
    prisma.orderEvent.count({ where: { orderId, type } });

  it("eight concurrent moves out of one state produce one move and seven refusals", async () => {
    const order = await anOrder("pending_payment");

    const answers = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        transitionOrder(order.id, "cancelled", SYSTEM, { confirm: true }),
      ),
    );

    const won = answers.filter((a) => a.status === "fulfilled");
    expect(won, JSON.stringify(answers.map((a) => a.status))).toHaveLength(1);
    expect(await events(order.id, "cancelled"), "the transition was recorded more than once").toBe(
      1,
    );
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "cancelled",
    );
  });

  it("the losers say the state moved, rather than failing some other way", async () => {
    // A `toHaveLength(1)` above is satisfied by seven callers crashing for any
    // reason at all — a missing effect, a constraint, a bug in the fixture. The
    // refusal has to be the one the repair produces.
    const order = await anOrder("pending_payment");

    const answers = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        transitionOrder(order.id, "cancelled", SYSTEM, { confirm: true }),
      ),
    );

    const reasons = answers
      .filter((a): a is PromiseRejectedResult => a.status === "rejected")
      .map((a) => (a.reason as { messageKey?: string }).messageKey);
    expect(reasons).toHaveLength(7);
    expect([...new Set(reasons)]).toEqual(["order.state_moved"]);
  });

  it("a return leaves a state once too — the same claim, on the other workflow", async () => {
    // `transitionClaim` is the same sentence in a second file, and a repair made
    // in one of them is not a repair: the two share a shape, not a code path.
    const order = await anOrder("pending_payment");
    const claim = await prisma.claim.create({
      data: {
        claimNumber: `CLM-R-${seq}`,
        orderId: order.id,
        email: "buyer@x.com",
        reasonKey: "withdrawal",
        stateKey: "raised",
        stateSince: new Date(),
      },
    });

    const answers = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        transitionClaim(claim.id, "received", { kind: "system", reason: "test" }),
      ),
    );

    expect(answers.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    const reasons = answers
      .filter((a): a is PromiseRejectedResult => a.status === "rejected")
      .map((a) => (a.reason as { messageKey?: string }).messageKey);
    expect([...new Set(reasons)]).toEqual(["claim.state_moved"]);
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey).toBe(
      "received",
    );
  });

  it("🔴 non-vacuity — one caller alone still moves the order and records its event", async () => {
    // Without this, both scenarios above pass against a transition that refuses
    // everything.
    const order = await anOrder("pending_payment");

    await expect(
      transitionOrder(order.id, "cancelled", SYSTEM, { confirm: true }),
    ).resolves.toBeDefined();

    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "cancelled",
    );
    expect(await events(order.id, "cancelled")).toBe(1);
  });
});
