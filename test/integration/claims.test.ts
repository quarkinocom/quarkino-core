import { beforeEach, describe, expect, it, vi } from "vitest";
import { evidenceAssetFor } from "../helpers/claim-evidence.js";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const {
  raiseClaim,
  claimEligibility,
  decideClaimItem,
  inspectClaimItem,
  listClaimQueue,
  findOwnedClaim,
  deliveredAt,
} = await import("../../src/services/order/claim/claim.service.js");
const { transitionClaim, availableClaimTransitions } =
  await import("../../src/services/order/claim/claim-transition.service.js");
const { getClaimEffect, invalidClaimEffectKeys, listClaimEffects } =
  await import("../../src/services/order/claim/claim-effects.js");
// The registry is populated by IMPORTING the handlers, exactly as the order
// workflow's is. A reader of the registry has to load them; the transition
// service does it for the app.
await import("../../src/services/order/claim/effects.js");
const { getOrderEffect } = await import("../../src/services/order/workflow/effect-registry.js");
await import("../../src/services/order/workflow/effects.js");
const { bustClaimWorkflowCache } =
  await import("../../src/services/order/claim/claim-workflow.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The organisation these fixtures have always been in, now said out loud.
 *
 * `Order.organizationId` defaults to `org_root`, so every claim raised here has
 * been a root-organisation claim from the start. #692 did not change which rows
 * these tests see; it made the caller state the bound instead of leaving the
 * query unbounded and calling the result the same thing.
 */
const inRootOrg = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

/**
 * Returns and claims (M40 T40.1a–T40.1d).
 *
 * The properties that matter most here are the ones a second state machine
 * would have quietly lost: the lifecycle is ROWS, the reasons carry their own
 * rules, and the three statements about an item stay three.
 */
describe("the claim lifecycle as data (M40 T40.1a)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function deliveredOrder(number = "ORD-C001", lines = 2) {
    const user = await prisma.user.create({
      data: { email: `${number}@example.test`, firstName: "Giulia", lastName: "Rossi" },
    });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: Array.from({ length: lines }, (_, index) => ({
        title: `Piece ${index}`,
        reference: `P-${index}`,
        unitPriceMinor: 122_00,
        netMinor: 100_00,
        taxMinor: 22_00,
      })),
    });
    // Delivered, which is what a withdrawal window is measured from.
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    const reloaded = await findOrderById(order.id);
    return { user, order: reloaded! };
  }

  // --- AC1: an owner adds a state without a migration -----------------------

  it("lets an owner add a state and an edge into it, with no migration", async () => {
    await prisma.claimState.create({
      data: {
        key: "awaiting_carrier",
        name: "Awaiting the carrier",
        category: "PROCESSING",
        sortOrder: 15,
      },
    });
    await prisma.claimTransition.create({
      data: {
        key: "book_carrier",
        label: "Book the collection",
        fromKey: "raised",
        toKey: "awaiting_carrier",
        allowAdmin: true,
        sortOrder: 15,
      },
    });
    bustClaimWorkflowCache();

    const { user, order } = await deliveredOrder();
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });

    const { claim: moved } = await transitionClaim(
      claim.id,
      "awaiting_carrier",
      { kind: "system", reason: "test" },
      {},
    );
    expect(moved.stateKey).toBe("awaiting_carrier");
  });

  // --- AC2 / AC5: one engine, and its registry validates at save time -------

  it("shares the effect registry with the order workflow rather than duplicating it", () => {
    // Two instances of one mechanism, over two context types. The claim's
    // effects are not visible to the order's registry and vice versa — which is
    // what stops a claim effect being wired onto an order transition.
    expect(getClaimEffect("effect.restock_accepted")).toBeDefined();
    expect(getOrderEffect("effect.restock_accepted")).toBeUndefined();
    expect(getClaimEffect("effect.mark_pieces_sold")).toBeUndefined();
    expect(getOrderEffect("effect.mark_pieces_sold")).toBeDefined();
    expect(listClaimEffects("guard").length).toBeGreaterThan(0);
  });

  it("refuses an unknown effect key at save time, not at run time", () => {
    expect(invalidClaimEffectKeys(["effect.restock_accepted"], "effect")).toEqual([]);
    expect(invalidClaimEffectKeys(["effect.restock_acepted"], "effect")).toEqual([
      "effect.restock_acepted",
    ]);
    // Right key, wrong slot — also a configuration error.
    expect(invalidClaimEffectKeys(["effect.restock_accepted"], "guard")).toEqual([
      "effect.restock_accepted",
    ]);
  });

  // --- AC3 / AC4 / AC6: what a claim records --------------------------------

  it("records what the customer claimed, what the inspector found and why it was refused", async () => {
    const { user, order } = await deliveredOrder();
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [
        { orderLineId: order.lines[0]!.id, quantity: 1, reason: "Too large" },
        { orderLineId: order.lines[1]!.id, quantity: 1, reason: "Changed my mind" },
      ],
    });

    await transitionClaim(claim.id, "received", { kind: "system", reason: "test" }, {});
    await inspectClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      inspectedReason: "Scuffed at the corner",
      damaged: true,
      condition: "light wear",
    });
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: user.id,
    });
    const after = await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[1]!.id,
      outcome: "REJECTED",
      rejectedReason: "Returned outside its original packaging",
      actorId: user.id,
    });

    const [first, second] = after.items;
    // Three statements, three fields, all readable afterwards. Collapsing them
    // would lose the inspection record — the only thing that settles a dispute.
    expect(first!.claimedReason).toBe("Too large");
    expect(first!.inspectedReason).toBe("Scuffed at the corner");
    expect(first!.damaged).toBe(true);
    expect(first!.outcome).toBe("ACCEPTED");
    expect(second!.claimedReason).toBe("Changed my mind");
    expect(second!.rejectedReason).toBe("Returned outside its original packaging");
    expect(second!.outcome).toBe("REJECTED");
  });

  it("names the order and the specific lines it concerns", async () => {
    const { user, order } = await deliveredOrder();
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[1]!.id, quantity: 1 }],
    });

    expect(claim.orderId).toBe(order.id);
    expect(claim.items).toHaveLength(1);
    expect(claim.items[0]!.orderLineId).toBe(order.lines[1]!.id);
    // And a human reference, drawn from the shared numbering machinery.
    expect(claim.claimNumber).toMatch(/^RET-\d{4}-\d{6}$/);
  });

  it("carries its own requested and accepted quantity per item", async () => {
    const { user, order } = await deliveredOrder("ORD-C010", 1);
    await prisma.orderLine.update({ where: { id: order.lines[0]!.id }, data: { quantity: 5 } });
    const reloaded = await findOrderById(order.id);

    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: reloaded!.lines[0]!.id, quantity: 3 }],
    });
    await transitionClaim(claim.id, "received", { kind: "system", reason: "test" }, {});

    const after = await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      outcome: "ACCEPTED",
      // Partial acceptance is the NORMAL case.
      acceptedQty: 2,
      actorId: user.id,
    });
    expect(after.items[0]!.requestedQty).toBe(3);
    expect(after.items[0]!.acceptedQty).toBe(2);
  });
});

describe("reason rules and eligibility (M40 T40.1b)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function orderDeliveredAt(number: string, deliveredOn: Date | null) {
    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [{ title: "Piece", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    if (deliveredOn) {
      await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
      await prisma.orderEvent.create({
        data: { orderId: order.id, type: "delivered", createdAt: deliveredOn },
      });
    }
    return { user, order: (await findOrderById(order.id))! };
  }

  // --- AC1 / AC7: today's behaviour survives the move into data -------------

  it("accepts a withdrawal inside the seeded fourteen-day window", async () => {
    const { user, order } = await orderDeliveredAt("ORD-D001", new Date());
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(claim.stateKey).toBe("raised");
    // Frozen at raise time, so an owner shortening the window later cannot
    // re-litigate a claim already accepted.
    expect(claim.deadlineAt).not.toBeNull();
  });

  it("reproduces the fourteen-day figure the constant used to hold", async () => {
    const reason = await prisma.claimReason.findUniqueOrThrow({ where: { key: "withdrawal" } });
    expect(reason.deadlineDays).toBe(14);

    const delivered = new Date(Date.UTC(2026, 4, 1));
    const { order } = await orderDeliveredAt("ORD-D002", delivered);
    const verdict = claimEligibility(order, reason, "COMPLETED", new Date(Date.UTC(2026, 4, 10)));
    expect(verdict.ok).toBe(true);
    expect(verdict.deadlineAt?.toISOString()).toBe(new Date(Date.UTC(2026, 4, 15)).toISOString());
  });

  // --- AC2: outside the window, and a reason with no window ----------------

  it("refuses a withdrawal outside the window with a keyed message naming the deadline", async () => {
    const long_ago = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    const { user, order } = await orderDeliveredAt("ORD-D003", long_ago);

    await expect(
      raiseClaim(user.id, {
        orderId: order.id,
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      }),
      // The storefront reads `days` — the existing withdrawal refusal carried
      // it, and T40.1f keeps that contract.
    ).rejects.toMatchObject({ messageKey: "claim.window_closed", messageParams: { days: 14 } });
  });

  it("accepts an authenticity claim with no deadline at all, whenever it is raised", async () => {
    const long_ago = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    const { user, order } = await orderDeliveredAt("ORD-D004", long_ago);

    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "authenticity",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      // A real evidence asset since #1022: the ids are resolved and owner-
      // checked now, so a fixture string would be refused — which is the point.
      evidenceAssetIds: [await evidenceAssetFor({ orderId: order.id, userId: user.id })],
    });
    // A piece does not become authentic because a fortnight passed. The
    // constant this replaces could not express that at all.
    expect(claim.deadlineAt).toBeNull();
  });

  // --- AC3 / AC4: the deadline comes from a defined event -------------------

  it("refuses a withdrawal on an order that was never delivered", async () => {
    const { user, order } = await orderDeliveredAt("ORD-D005", null);
    await expect(
      raiseClaim(user.id, {
        orderId: order.id,
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ messageKey: "claim.not_delivered" });
  });

  it("computes the window from the DELIVERY event, not from the order date", async () => {
    const { order } = await orderDeliveredAt("ORD-D006", null);
    // No delivery event: no window, rather than a window from an approximated
    // date. The difference only surfaces in a dispute, which is when it matters.
    expect(deliveredAt(order)).toBeNull();

    const reason = await prisma.claimReason.findUniqueOrThrow({ where: { key: "withdrawal" } });
    expect(claimEligibility(order, reason, "COMPLETED").ok).toBe(false);
  });

  it("🔴 a reason without a window still needs an order that was sold (F-127)", async () => {
    // A reason with no deadline answered before the order's state was asked,
    // so an authenticity claim could be raised on an order never paid, or one
    // already cancelled or refunded.
    const { order } = await orderDeliveredAt("ORD-D00P", null);
    const reason = await prisma.claimReason.findUniqueOrThrow({ where: { key: "authenticity" } });

    expect(claimEligibility(order, reason, "PENDING")).toMatchObject({
      ok: false,
      reasonKey: "claim.order_not_paid",
    });
    for (const ended of ["CANCELLED", "REFUNDED"]) {
      expect(claimEligibility(order, reason, ended), ended).toMatchObject({
        ok: false,
        reasonKey: "claim.not_eligible",
      });
    }
    expect(claimEligibility(order, reason, undefined).ok).toBe(false);
    // Paid and on its way, or delivered: no delivery is needed for this one.
    for (const sold of ["PROCESSING", "COMPLETED"]) {
      expect(claimEligibility(order, reason, sold), sold).toEqual({ ok: true, deadlineAt: null });
    }
  });

  // --- AC5: evidence ---------------------------------------------------------

  it("refuses a claim under a reason that requires evidence when none is attached", async () => {
    const { user, order } = await orderDeliveredAt("ORD-D007", new Date());
    await expect(
      raiseClaim(user.id, {
        orderId: order.id,
        reasonKey: "damaged",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ details: { fields: { evidence: "claim.evidence_required" } } });
    expect(await prisma.claim.count()).toBe(0);
  });

  // --- AC6: an owner's own reason works without a code change --------------

  it("accepts a reason an owner added, with its own rules", async () => {
    await prisma.claimReason.create({
      data: {
        key: "gift_unwanted",
        name: "Unwanted gift",
        // Its own window, longer than the statutory one — the thing a shop
        // could not do at all while the figure was a constant.
        deadlineDays: 60,
        restocks: true,
        sortOrder: 90,
      },
    });
    const delivered = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    const { user, order } = await orderDeliveredAt("ORD-D008", delivered);

    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "gift_unwanted",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(claim.reasonKey).toBe("gift_unwanted");
  });

  // --- AC8: a damaged return is withdrawn, never restocked -----------------

  it("declares the damaged reason as one that does NOT restock", async () => {
    const damaged = await prisma.claimReason.findUniqueOrThrow({ where: { key: "damaged" } });
    // D40.3, and it is a decision rather than a default: there is no
    // "returned, reduced" channel, and the rule is expressed as data so a
    // reader can see it was chosen.
    expect(damaged.restocks).toBe(false);
    expect(damaged.refundsShipping).toBe(true);

    const withdrawal = await prisma.claimReason.findUniqueOrThrow({ where: { key: "withdrawal" } });
    expect(withdrawal.restocks).toBe(true);
    // The customer changed their mind, so the outbound carriage is not ours.
    expect(withdrawal.refundsShipping).toBe(false);
  });

  it("refuses an inactive reason", async () => {
    await prisma.claimReason.update({
      where: { key: "withdrawal" },
      data: { isActive: false },
    });
    const { user, order } = await orderDeliveredAt("ORD-D009", new Date());
    await expect(
      raiseClaim(user.id, {
        orderId: order.id,
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ messageKey: "claim.reason_not_found" });
  });
});

describe("raising, viewing and cancelling a return (M40 T40.1c)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function delivered(number: string) {
    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [
        { title: "Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 },
        { title: "Scarf", unitPriceMinor: 61_00, netMinor: 50_00, taxMinor: 11_00 },
      ],
    });
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    return { user, order: (await findOrderById(order.id))! };
  }

  // --- AC1 ------------------------------------------------------------------

  it("raises a claim for one line, leaves the order alone, and shows it to the customer", async () => {
    const { user, order } = await delivered("ORD-E001");
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });

    expect(claim.stateKey).toBe("raised");
    const unchanged = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(unchanged.stateKey).toBe("delivered");
    expect(unchanged.refundedCents).toBe(0);

    const seen = await findOwnedClaim(user.id, claim.id);
    expect(seen.id).toBe(claim.id);
  });

  // --- AC2: ownership is a 404, never a 403 --------------------------------

  it("is a 404 for another customer, never a 403 that confirms it exists", async () => {
    const { user, order } = await delivered("ORD-E002");
    const other = await prisma.user.create({ data: { email: "other@example.test" } });
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });

    await expect(findOwnedClaim(other.id, claim.id)).rejects.toMatchObject({
      messageKey: "claim.not_found",
    });
    await expect(
      raiseClaim(other.id, {
        orderId: order.id,
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ messageKey: "order.not_found" });
  });

  // --- AC3: the same item twice --------------------------------------------

  it("refuses a second claim for an item already coming back", async () => {
    const { user, order } = await delivered("ORD-E003");
    await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });

    await expect(
      raiseClaim(user.id, {
        orderId: order.id,
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ messageKey: "claim.item_already_claimed" });
  });

  it("lets a cancelled claim's item be claimed again", async () => {
    const { user, order } = await delivered("ORD-E004");
    const first = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    await transitionClaim(
      first.id,
      "cancelled",
      { kind: "customer", userId: user.id },
      {
        confirm: true,
      },
    );

    // A withdrawn return does not permanently consume the item: the customer
    // changed their mind about changing their mind.
    const second = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    expect(second.id).not.toBe(first.id);
  });

  it("🔴 counts what is still coming back, not the line: a part, then the rest (F-126)", async () => {
    // Any claim that was not cancelled closed the WHOLE line: a return of one
    // of three left the other two unreturnable, and a refused return closed
    // the line for good.
    const user = await prisma.user.create({ data: { email: "ORD-E00Q@example.test" } });
    const made = await makeFiscalOrder({
      number: "ORD-E00Q",
      userId: user.id,
      email: "ORD-E00Q@example.test",
      lines: [
        { title: "Socks", unitPriceMinor: 12_20, netMinor: 10_00, taxMinor: 2_20, quantity: 3 },
      ],
    });
    await prisma.order.update({ where: { id: made.id }, data: { stateKey: "delivered" } });
    await prisma.orderEvent.create({ data: { orderId: made.id, type: "delivered" } });
    const line = (await findOrderById(made.id))!.lines[0]!;
    const ask = (quantity: number) =>
      raiseClaim(user.id, {
        orderId: made.id,
        reasonKey: "withdrawal",
        items: [{ orderLineId: line.id, quantity }],
      });

    const first = await ask(1);
    const second = await ask(1);
    // One pair left: two more is more than is left.
    await expect(ask(2)).rejects.toMatchObject({
      messageKey: "claim.quantity_exceeds_unclaimed",
      messageParams: { item: "Socks", remaining: 1 },
    });

    // A refused return gives its pair back.
    await transitionClaim(
      first.id,
      "rejected",
      { kind: "system", reason: "t" },
      { note: "Not eligible" },
    );
    const third = await ask(2);
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    await expect(ask(1)).rejects.toMatchObject({ messageKey: "claim.item_already_claimed" });
  });

  // --- AC5: cancelling is only possible while raised ------------------------

  it("lets the customer withdraw a raised claim, with explicit confirmation", async () => {
    const { user, order } = await delivered("ORD-E005");
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });

    await expect(
      transitionClaim(claim.id, "cancelled", { kind: "customer", userId: user.id }, {}),
    ).rejects.toMatchObject({ details: { fields: { status: "claim.cancel_must_confirm" } } });

    const { claim: cancelled } = await transitionClaim(
      claim.id,
      "cancelled",
      { kind: "customer", userId: user.id },
      { confirm: true },
    );
    expect(cancelled.stateKey).toBe("cancelled");
  });

  it("offers the customer no way out once the goods are with us", async () => {
    const { user, order } = await delivered("ORD-E006");
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    await transitionClaim(claim.id, "received", { kind: "system", reason: "test" }, {});

    const options = await availableClaimTransitions("received", {
      kind: "customer",
      userId: user.id,
    });
    // Finishing the decision is ours once we hold the pieces.
    expect(options).toEqual([]);
  });

  // --- AC7 ------------------------------------------------------------------

  it("refuses a claim for more than the ordered quantity", async () => {
    const { user, order } = await delivered("ORD-E007");
    await expect(
      raiseClaim(user.id, {
        orderId: order.id,
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 9 }],
      }),
    ).rejects.toMatchObject({
      details: { fields: { quantity: "claim.quantity_exceeds_ordered" } },
    });
  });

  it("refuses a line that is not on the order, writing nothing", async () => {
    const { user, order } = await delivered("ORD-E008");
    await expect(
      raiseClaim(user.id, {
        orderId: order.id,
        reasonKey: "withdrawal",
        items: [
          { orderLineId: order.lines[0]!.id, quantity: 1 },
          { orderLineId: "not-a-line", quantity: 1 },
        ],
      }),
    ).rejects.toMatchObject({ messageKey: "claim.line_not_on_order" });
    // Everything is checked BEFORE anything is written: a claim half-created
    // because the second line failed is worse than a refusal.
    expect(await prisma.claim.count()).toBe(0);
  });

  // --- notifications (T40.1g) ------------------------------------------------

  it("tells the customer and ops when a claim is raised", async () => {
    const { user, order } = await delivered("ORD-E009");
    await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });

    const events = notifyMock.notify.mock.calls.map((call) => call[0]);
    expect(events).toContain("claim.raised");
    expect(events).toContain("claim.raised.ops");
  });

  it("keeps the ops copy on a suppressed order but not the customer's", async () => {
    const { user, order } = await delivered("ORD-E010");
    await prisma.order.update({
      where: { id: order.id },
      data: { notificationsSuppressed: true },
    });
    const reloaded = await findOrderById(order.id);

    await raiseClaim(user.id, {
      orderId: reloaded!.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: reloaded!.lines[0]!.id, quantity: 1 }],
    });

    const events = notifyMock.notify.mock.calls.map((call) => call[0]);
    // Suppressing what the CUSTOMER hears is a different decision from
    // suppressing what the business is told, and a return nobody is told about
    // sits in the queue.
    expect(events).not.toContain("claim.raised");
    expect(events).toContain("claim.raised.ops");
  });
});

describe("the operator queue and its decisions (M40 T40.1d)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function claimOn(number: string, lines = 2) {
    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: Array.from({ length: lines }, (_, index) => ({
        title: `Piece ${index}`,
        unitPriceMinor: 122_00,
        netMinor: 100_00,
        taxMinor: 22_00,
      })),
    });
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    const reloaded = await findOrderById(order.id);
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: reloaded!.lines.map((line) => ({ orderLineId: line.id, quantity: 1 })),
    });
    return { user, order: reloaded!, claim };
  }

  // --- AC1 / AC2 -------------------------------------------------------------

  it("records an accept and a reject on one claim, each with its own reason", async () => {
    const { user, claim } = await claimOn("ORD-F001");
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});

    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: user.id,
    });
    const after = await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[1]!.id,
      outcome: "REJECTED",
      rejectedReason: "Worn",
      actorId: user.id,
    });

    // Looked up by id rather than by position: the decisions above name items
    // by id, so asserting by index only works while the read happens to come
    // back in the same order — which is what #809 was.
    const accepted = after.items.find((i) => i.id === claim.items[0]!.id);
    const rejected = after.items.find((i) => i.id === claim.items[1]!.id);
    expect(accepted?.outcome).toBe("ACCEPTED");
    expect(accepted?.acceptedQty).toBe(1);
    expect(rejected?.outcome).toBe("REJECTED");
    expect(rejected?.rejectedReason).toBe("Worn");
    expect(rejected?.acceptedQty).toBe(0);
  });

  it("refuses to finalise while an item is undecided, and NAMES it", async () => {
    const { user, claim } = await claimOn("ORD-F002");
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: user.id,
    });
    await transitionClaim(claim.id, "inspected", { kind: "system", reason: "t" }, {});

    await expect(
      transitionClaim(claim.id, "finalised", { kind: "system", reason: "t" }, {}),
    ).rejects.toMatchObject({
      // Naming the item is the point: "some item is undecided" on a claim with
      // nine lines is not something an operator can act on.
      details: { fields: { status: "claim.item_undecided" } },
    });
  });

  // --- AC7: a decision cannot be made twice ---------------------------------

  it("refuses a second decision on an item rather than overwriting it", async () => {
    const { user, claim } = await claimOn("ORD-F003", 1);
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: user.id,
    });

    // Re-deciding after the effects have run would restock or refund twice.
    await expect(
      decideClaimItem(claim.id, {
        ...inRootOrg,
        claimItemId: claim.items[0]!.id,
        outcome: "REJECTED",
        rejectedReason: "changed my mind",
        actorId: user.id,
      }),
    ).rejects.toMatchObject({ messageKey: "claim.item_already_decided" });
  });

  it("requires a reason on a rejection", async () => {
    const { user, claim } = await claimOn("ORD-F004", 1);
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    await expect(
      decideClaimItem(claim.id, {
        ...inRootOrg,
        claimItemId: claim.items[0]!.id,
        outcome: "REJECTED",
        actorId: user.id,
      }),
      // The reason travels to the customer; a refusal without one is the worst
      // possible message to receive.
    ).rejects.toMatchObject({
      details: { fields: { rejectedReason: "claim.rejection_reason_required" } },
    });
  });

  it("refuses a decision once the claim has left the deciding states", async () => {
    const { user, claim } = await claimOn("ORD-F005", 1);
    await expect(
      decideClaimItem(claim.id, {
        ...inRootOrg,
        claimItemId: claim.items[0]!.id,
        outcome: "ACCEPTED",
        actorId: user.id,
      }),
      // `raised` is before the goods arrived: there is nothing to inspect yet.
    ).rejects.toMatchObject({ messageKey: "claim.decisions_closed" });
  });

  // --- AC5: change history ---------------------------------------------------

  it("records the actor, the item and the outcome in the change history", async () => {
    const { user, claim } = await claimOn("ORD-F006", 1);
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    await inspectClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      inspectedReason: "Scuffed",
      damaged: true,
    });
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: user.id,
    });

    const records = await prisma.changeRecord.findMany({
      where: { targetType: "claim_item", targetId: claim.items[0]!.id },
      include: { fields: true },
    });
    expect(records.length).toBeGreaterThanOrEqual(2);
    const fields = records.flatMap((record) => record.fields.map((field) => field.field));
    expect(fields).toContain("outcome");
    expect(fields).toContain("damaged");
    // The customer's own words are deliberately NOT copied into the history:
    // the erasure clears them on the item, and a history row keeping the old
    // text would be the copy the erasure missed.
    expect(fields).not.toContain("claimedReason");
  });

  // --- AC6: the queue --------------------------------------------------------

  it("lists the queue oldest first, filtered by state, reason and age", async () => {
    const { claim: older } = await claimOn("ORD-F010", 1);
    await prisma.claim.update({
      where: { id: older.id },
      data: { raisedAt: new Date(Date.now() - 20 * 24 * 60 * 60 * 1000) },
    });
    const { claim: newer } = await claimOn("ORD-F011", 1);

    const all = await listClaimQueue({ ...inRootOrg, skip: 0, take: 25 });
    expect(all.total).toBe(2);
    // A return queue is worked from the top, and the claim at risk is the one
    // that has been sitting longest.
    expect(all.rows[0]!.id).toBe(older.id);

    const aged = await listClaimQueue({ ...inRootOrg, minAgeDays: 7, skip: 0, take: 25 });
    expect(aged.rows.map((row) => row.id)).toEqual([older.id]);

    const byState = await listClaimQueue({ ...inRootOrg, stateKey: "raised", skip: 0, take: 25 });
    expect(byState.total).toBe(2);
    const byOtherState = await listClaimQueue({
      ...inRootOrg,
      stateKey: "finalised",
      skip: 0,
      take: 25,
    });
    expect(byOtherState.total).toBe(0);
    expect(newer.stateKey).toBe("raised");
  });

  it("gives a total that describes the same set as the page", async () => {
    for (const number of ["ORD-F020", "ORD-F021", "ORD-F022"]) await claimOn(number, 1);
    const page = await listClaimQueue({ ...inRootOrg, skip: 0, take: 2 });
    expect(page.rows).toHaveLength(2);
    expect(page.total).toBe(3);
  });
});
