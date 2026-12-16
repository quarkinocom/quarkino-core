import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty, firstPartyI18n } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { buildOrderTracker } = await import("../../src/services/order/order-tracker.service.js");
const { raiseClaim } = await import("../../src/services/order/claim/claim.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { CUSTOMER_VISIBLE_ORDER_ENTRIES, customerVisibleOrderEntry } =
  await import("../../src/services/timeline/customer-projection.js");

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();
// What the core ships: the first-party units' messages (M76 D76.4).
const { messages: firstPartyMessages } = await firstPartyI18n();

/**
 * The customer's order tracker (#229, M50 T50.8).
 *
 * 🔴 THE ONLY ASSERTIONS THAT MATTER HERE ARE ABSENCES.
 *
 * A tracker that renders is not the feature. The feature is that a fact the
 * shop records about an order does NOT reach the customer unless somebody wrote
 * it into the allow-list. So the load-bearing case registers an event kind that
 * has never existed and asserts it does not surface — and that case is the only
 * one in this file a DENYLIST would fail. Every other test here passes against
 * a projection built the wrong way round, which is precisely why AC 2 names
 * this one.
 *
 * 🔴 AND THE LABEL NEVER COMES FROM THE ROW.
 *
 * `OrderEvent.message` is free text an operator wrote for colleagues. The
 * projection renders `labelKey` through the catalogue, so the test seeds an
 * event whose message is a sentence nobody should ever read and asserts the
 * sentence is nowhere in the output.
 */
describe("the customer's order tracker (#229)", () => {
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function deliveredOrder() {
    seq += 1;
    const user = await prisma.user.create({
      data: { email: `tracker-${seq}@example.test`, firstName: "Giulia", lastName: "Rossi" },
    });
    const order = await makeFiscalOrder({
      number: `ORD-T${String(seq).padStart(3, "0")}`,
      userId: user.id,
      email: `tracker-${seq}@example.test`,
      lines: [
        {
          title: "Piece",
          reference: `P-${seq}`,
          unitPriceMinor: 122_00,
          netMinor: 100_00,
          taxMinor: 22_00,
        },
      ],
    });
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
    // `makeFiscalOrder` writes the row directly, so the `created` event a real
    // order gets from `createOrder` has to be added here for the fixture to
    // look like one.
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "created", message: `Order placed (${order.orderNumber}).` },
    });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", message: "Delivered by hand." },
    });
    return { user, order: (await findOrderById(order.id))! };
  }

  const node = (orderId: string, kind: string, type: string) =>
    prisma.timelineNode.create({
      data: {
        targetType: "order",
        targetId: orderId,
        kind,
        type,
        actorId: "admin-1",
        actorKind: "ADMIN",
      },
    });

  // --- AC 1: one source, and it is the timeline -----------------------------

  it("AC1 — every entry comes from the order's own events and nodes", async () => {
    const { order } = await deliveredOrder();
    await node(order.id, "fulfilment", "packed");

    const tracker = await buildOrderTracker(order, "en");

    expect(tracker.orderNumber).toBe(order.orderNumber);
    expect(tracker.entries.map((entry) => `${entry.kind}.${entry.type}`)).toEqual([
      "workflow.created",
      "workflow.delivered",
      "fulfilment.packed",
    ]);
    // Oldest first. A tracker read newest-first tells the story backwards, and
    // a client cannot fix an order it was given.
    const times = tracker.entries.map((entry) => entry.occurredAt);
    expect([...times].sort()).toEqual(times);
  });

  it("AC5 — an order with nothing but its creation event still renders", async () => {
    seq += 1;
    const order = await makeFiscalOrder({
      number: `ORD-T9${seq}`,
      lines: [{ title: "Piece", unitPriceMinor: 100_00, netMinor: 100_00, taxMinor: 0 }],
    });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "created", message: `Order placed (${order.orderNumber}).` },
    });
    const loaded = (await findOrderById(order.id))!;

    const tracker = await buildOrderTracker(loaded, "en");
    expect(tracker.entries).toHaveLength(1);
    expect(tracker.entries[0]!.type).toBe("created");
  });

  // --- AC 2: the allow-list, and the test a denylist fails ------------------

  it("🔒 AC2 — an event kind that has never existed does not surface", async () => {
    const { order } = await deliveredOrder();

    // Two shapes of "new", because they arrive by different routes. A workflow
    // state an OWNER adds through the panel becomes an event type nobody
    // reviewed; a node kind a future MILESTONE declares becomes a new pair in
    // the timeline registry. Neither passes through a person's judgement about
    // disclosure, so neither may show by default.
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "awaiting_authentication_check", message: "Flagged." },
    });
    await node(order.id, "fraud", "screened");

    const reloaded = (await findOrderById(order.id))!;
    const tracker = await buildOrderTracker(reloaded, "en");

    const keys = tracker.entries.map((entry) => `${entry.kind}.${entry.type}`);
    expect(keys).not.toContain("workflow.awaiting_authentication_check");
    expect(keys).not.toContain("fraud.screened");
    // And the ordinary entries are still there, so the filter is a filter and
    // not an outage.
    expect(keys).toContain("workflow.delivered");
  });

  it("🔒 AC2 — an internal note is invisible while the node beside it is not", async () => {
    const { order } = await deliveredOrder();
    await node(order.id, "note", "recorded");
    await node(order.id, "fulfilment", "packed");

    const tracker = await buildOrderTracker(order, "en");
    const keys = tracker.entries.map((entry) => `${entry.kind}.${entry.type}`);

    // Same table, same target, same shape — so a filter that keyed on the
    // SOURCE rather than on the kind would pass one of these and fail the
    // other. Both are asserted for that reason.
    expect(keys).toContain("fulfilment.packed");
    expect(keys).not.toContain("note.recorded");
  });

  it("🔒 the allow-list refuses everything it does not name", async () => {
    expect(customerVisibleOrderEntry("workflow", "delivered")).toBeDefined();
    // A draft is an order the customer has not agreed to yet.
    expect(customerVisibleOrderEntry("workflow", "draft")).toBeUndefined();
    expect(customerVisibleOrderEntry("note", "recorded")).toBeUndefined();
    expect(customerVisibleOrderEntry("anything", "at_all")).toBeUndefined();
  });

  // --- AC 3 / AC 10: the words are the catalogue's ---------------------------

  it("🔒 AC3/AC10 — an operator's free text never reaches the customer", async () => {
    const { order } = await deliveredOrder();
    await prisma.orderEvent.create({
      data: {
        orderId: order.id,
        type: "cancelled",
        message: "Customer sounded annoyed; refunded to keep the peace.",
      },
    });

    const reloaded = (await findOrderById(order.id))!;
    const tracker = await buildOrderTracker(reloaded, "en");

    // Over the whole serialised tracker, not over one field: the claim is that
    // there is no path, not that one property was cleared.
    expect(JSON.stringify(tracker)).not.toContain("annoyed");
    expect(tracker.entries.find((entry) => entry.type === "cancelled")?.label).toBe("Cancelled");
  });

  it("AC3 — renders in the caller's locale, and both catalogues carry every key", async () => {
    const { order } = await deliveredOrder();

    const fa = await buildOrderTracker(order, "fa");
    expect(fa.entries.find((entry) => entry.type === "delivered")?.label).toBe("تحویل داده شد");

    // Every key the allow-list can render, in both catalogues — a missing one
    // would surface as the key itself on a customer's screen.
    for (const entry of CUSTOMER_VISIBLE_ORDER_ENTRIES) {
      expect(
        firstPartyMessages("en")[entry.labelKey],
        `en is missing ${entry.labelKey}`,
      ).toBeDefined();
      expect(
        firstPartyMessages("fa")[entry.labelKey],
        `fa is missing ${entry.labelKey}`,
      ).toBeDefined();
    }
  });

  // --- AC 4: returns ---------------------------------------------------------

  it("AC4 — a claim on the order appears with its own milestones and its number", async () => {
    const { user, order } = await deliveredOrder();
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });
    await prisma.claim.update({
      where: { id: claim.id },
      data: { receivedAt: new Date(), resolvedAt: new Date() },
    });

    const tracker = await buildOrderTracker(order, "en");
    const claimEntries = tracker.entries.filter((entry) => entry.kind === "claim");

    expect(claimEntries.map((entry) => entry.type)).toEqual(["raised", "received", "resolved"]);
    // The claim NUMBER, which the customer already has, so two returns on one
    // order can be told apart.
    expect(new Set(claimEntries.map((entry) => entry.reference))).toEqual(
      new Set([claim.claimNumber]),
    );
    expect(claimEntries.every((entry) => entry.label.length > 0)).toBe(true);
  });

  it("AC4 — a milestone that has not happened is not shown as having happened", async () => {
    const { user, order } = await deliveredOrder();
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
    });

    const tracker = await buildOrderTracker(order, "en");
    const types = tracker.entries.filter((entry) => entry.kind === "claim").map((e) => e.type);
    // `receivedAt` and `resolvedAt` are null on a claim just raised. A null
    // timestamp is a milestone that has not happened, not a missing one.
    expect(types).toEqual(["raised"]);
  });
});
