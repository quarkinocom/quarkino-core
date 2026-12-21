import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { rootReach } = await import("../helpers/access.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { recordOrderHandover } = await import("../../src/services/order/order-desk.service.js");
const { raiseClaim } = await import("../../src/services/order/claim/claim.service.js");
const { DEFAULT_ORDER_BACKDATE_MAX_DAYS } =
  await import("../../src/services/commerce/commerce-settings.js");
const { isPersonalColumn } = await import("../../src/services/export/personal-columns.js");
const { ASSIST_CONTEXT_ITEMS } = await import("../../src/services/assist/types.js");
const { buildRecordSections } = await import("../../src/services/privacy/export-records.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The handover record (#280, M50 T50.7).
 *
 * 🔴 THE FEATURE IS A DISCLOSURE DECISION WEARING TWO COLUMNS.
 *
 * Storing a name and a timestamp is the easy half and would pass a suite that
 * proves nothing. What is actually at stake is that `handedOverTo` is usually
 * a THIRD PARTY's name — an assistant, a partner, a concierge — sitting on a
 * record the customer can read and the shop can export. So the assertions that
 * carry weight here are the absences: not in the customer's projection (D50.7),
 * not in their data export, not in the audit entry's metadata.
 *
 * 🔴 AND THE BACKDATING BOUND IS THE DESK'S, NOT A SECOND ONE.
 *
 * AC 3 asks for the existing rule rather than a new one, and "we called the
 * same function" is not testable. What is testable is the BOUNDARY: refused one
 * day beyond `DEFAULT_ORDER_BACKDATE_MAX_DAYS`, accepted one day inside it. A
 * copy of the rule with its own constant fails that the moment either moves.
 */
describe("recording who received the goods (#280)", () => {
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  const ACTOR = "admin-handover";
  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

  async function deliveredOrder(over: Record<string, unknown> = {}) {
    seq += 1;
    const user = await prisma.user.create({
      data: { email: `handover-${seq}@example.test`, firstName: "Giulia", lastName: "Rossi" },
    });
    const order = await makeFiscalOrder({
      number: `ORD-H${String(seq).padStart(3, "0")}`,
      userId: user.id,
      email: `handover-${seq}@example.test`,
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
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "delivered", ...over },
    });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    return { user, order };
  }

  // --- AC 1 & AC 2: three facts, not two ------------------------------------

  it("AC1/AC2 — stores the recipient, the time and the operator who gave it", async () => {
    const { order } = await deliveredOrder();

    const updated = await recordOrderHandover(
      order.id,
      { handedOverTo: "  Marco Bianchi  " },
      ACTOR,
      rootReach(),
    );

    expect(updated.handedOverTo).toBe("Marco Bianchi");
    expect(updated.handedOverByUserId).toBe(ACTOR);
    expect(updated.handedOverAt).toBeInstanceOf(Date);

    // Read back from the row rather than from the return value — the return
    // value is the same object the write produced and cannot show a column that
    // was never persisted.
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverTo).toBe("Marco Bianchi");
    expect(row.handedOverByUserId).toBe(ACTOR);
    expect(row.handedOverAt).not.toBeNull();
  });

  it("refuses an empty recipient, naming the field", async () => {
    const { order } = await deliveredOrder();
    await expect(
      recordOrderHandover(order.id, { handedOverTo: "   " }, ACTOR, rootReach()),
    ).rejects.toMatchObject({ messageKey: "order_desk.handover_recipient_required" });
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverAt).toBeNull();
  });

  it("refuses a draft — an order nobody has placed cannot have been given away", async () => {
    const { order } = await deliveredOrder();
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "draft" } });

    await expect(
      recordOrderHandover(order.id, { handedOverTo: "Marco" }, ACTOR, rootReach()),
    ).rejects.toMatchObject({ messageKey: "order_desk.handover_not_placed" });
  });

  it("refuses an order that does not exist", async () => {
    await expect(
      recordOrderHandover("nope", { handedOverTo: "Marco" }, ACTOR, rootReach()),
    ).rejects.toMatchObject({ messageKey: "order.not_found" });
  });

  // --- AC 3 / AC 10: the DESK's backdating rule, at its boundary -------------

  it("AC3/AC10 — bounded by the desk's own backdating window, at the boundary", async () => {
    const { order } = await deliveredOrder();

    const tooOld = daysAgo(DEFAULT_ORDER_BACKDATE_MAX_DAYS + 1);
    await expect(
      recordOrderHandover(
        order.id,
        { handedOverTo: "Marco", handedOverAt: tooOld.toISOString() },
        ACTOR,
        rootReach(),
      ),
    ).rejects.toMatchObject({ messageKey: "order_desk.handed_over_at_too_old" });

    // Forward-dating is refused outright rather than bounded, on the same
    // reasoning `effectiveAt` uses.
    await expect(
      recordOrderHandover(
        order.id,
        { handedOverTo: "Marco", handedOverAt: new Date(Date.now() + 86_400_000).toISOString() },
        ACTOR,
        rootReach(),
      ),
    ).rejects.toMatchObject({ messageKey: "order_desk.handed_over_at_future" });

    await expect(
      recordOrderHandover(
        order.id,
        { handedOverTo: "Marco", handedOverAt: "not-a-date" },
        ACTOR,
        rootReach(),
      ),
    ).rejects.toMatchObject({ messageKey: "order_desk.handed_over_at_invalid" });

    // Nothing above wrote anything.
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).handedOverAt,
    ).toBeNull();

    // One day INSIDE the same window is accepted. This pair is what makes the
    // rule shared rather than merely similar: a private constant would have to
    // land on the same number to pass both halves.
    const inside = daysAgo(DEFAULT_ORDER_BACKDATE_MAX_DAYS - 1);
    const ok = await recordOrderHandover(
      order.id,
      { handedOverTo: "Marco", handedOverAt: inside.toISOString() },
      ACTOR,
      rootReach(),
    );
    expect(ok.handedOverAt?.toISOString()).toBe(inside.toISOString());
  });

  it("refuses a backdate the shop's own refusal message names by its own field", async () => {
    const { order } = await deliveredOrder();
    // The desk's rule is shared; the FIELD in the refusal is not. A handover
    // rejected for `effectiveAt` is a refusal the operator cannot act on.
    await expect(
      recordOrderHandover(
        order.id,
        {
          handedOverTo: "Marco",
          handedOverAt: daysAgo(DEFAULT_ORDER_BACKDATE_MAX_DAYS + 5).toISOString(),
        },
        ACTOR,
        rootReach(),
      ),
    ).rejects.toMatchObject({ fields: { handedOverAt: "order_desk.handed_over_at_too_old" } });
  });

  // --- AC 4 / AC 11: amending is permitted and recorded ---------------------

  it("AC4/AC11 — amending records both readings and does not silently overwrite", async () => {
    const { order } = await deliveredOrder();

    await recordOrderHandover(order.id, { handedOverTo: "Marco Bianchi" }, ACTOR, rootReach());
    await recordOrderHandover(
      order.id,
      { handedOverTo: "Elena Conti" },
      "admin-second",
      rootReach(),
    );

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverTo).toBe("Elena Conti");
    expect(row.handedOverByUserId).toBe("admin-second");

    // THIS order's change records, not a global count: an order is a tracked
    // model and everything else in this test file writes to it too.
    const records = await prisma.changeRecord.findMany({
      where: { targetType: "order", targetId: order.id },
      include: { fields: true },
      orderBy: { occurredAt: "asc" },
    });
    expect(records).toHaveLength(2);

    const changed = records.map((record) => record.fields.map((field) => field.field).sort());
    expect(changed[0]).toEqual(["handedOverAt", "handedOverByUserId", "handedOverTo"]);
    expect(changed[1]).toEqual(["handedOverAt", "handedOverByUserId", "handedOverTo"]);

    // The registry records the RECIPIENT as changed-without-values and the
    // other two by value (D42.8's opt-in shape). A name is a third party's
    // personal datum, and a history table that keeps every reading of it is a
    // second, unclassified home for the column `personal-data.ts` governs.
    const second = records[1]!.fields;
    const recipient = second.find((field) => field.field === "handedOverTo")!;
    expect(recipient.valuesRecorded).toBe(false);
    expect([recipient.oldValue, recipient.newValue]).toEqual([null, null]);

    const when = second.find((field) => field.field === "handedOverAt")!;
    expect(when.valuesRecorded).toBe(true);
    expect(when.newValue).not.toBeNull();

    // And the amendment did not erase the first reading: the earlier record
    // still names the same three fields and is untouched.
    expect(records[0]!.occurredAt.getTime()).toBeLessThanOrEqual(records[1]!.occurredAt.getTime());
  });

  // --- AC 5 / AC 9: the classification, and where the name may not go -------

  it("AC5 — the recipient is a personal column of the order; the other two are not", async () => {
    const personal = (column: string) => isPersonalColumn({ model: "Order", column });
    expect(personal("handedOverTo")).toBe(true);
    // A timestamp identifies nobody and the operator id is the shop's own staff
    // attribution — the cut `createdByAdminId` beside them already makes.
    expect(personal("handedOverAt")).toBe(false);
    expect(personal("handedOverByUserId")).toBe(false);
  });

  it("AC9 — the never-send vocabulary cannot reach an order at all", async () => {
    // The provider egress list is a CLOSED vocabulary of facts about CONTENT
    // (D45.4), boot-checked against `personal-data.ts`. `handedOverTo` is not
    // on it and no member of it reaches an order, which is a stronger statement
    // than "the name is excluded": there is no shape in which it could be sent.
    // `candidateTerms` are the names of the terms a type may take (F-190): content too.
    expect([...ASSIST_CONTEXT_ITEMS]).toEqual([
      "title",
      "contentType",
      "terms",
      "candidateTerms",
      "locale",
    ]);
  });

  it("AC5/D50.7 — the person's own export carries the WHEN and not the WHO", async () => {
    const { user, order } = await deliveredOrder();
    await recordOrderHandover(order.id, { handedOverTo: "Marco Bianchi" }, ACTOR, rootReach());

    const sections = await buildRecordSections({
      id: user.id,
      email: user.email,
      emailVerifiedAt: user.emailVerifiedAt,
    });
    const exported = JSON.stringify(sections.orders);

    expect(exported).not.toContain("Marco Bianchi");
    expect(exported).toContain("handedOverAt");
  });

  // --- AC 7: readable from the claim context --------------------------------

  it("AC7 — a claim on a handed-over order can cite the handover", async () => {
    const { user, order } = await deliveredOrder();
    await recordOrderHandover(order.id, { handedOverTo: "Marco Bianchi" }, ACTOR, rootReach());

    const lines = await prisma.orderLine.findMany({ where: { orderId: order.id } });
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: lines[0]!.id, quantity: 1 }],
    });

    // The claim context carries the whole order row, which is what makes this
    // an AC about a JOIN rather than about a new field: a claim handler asking
    // "was this ever handed over, and to whom" has the answer without a query
    // of its own.
    const loaded = await prisma.claim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { order: { include: { lines: true } } },
    });
    expect(loaded.order.handedOverTo).toBe("Marco Bianchi");
    expect(loaded.order.handedOverAt).not.toBeNull();
  });
});
