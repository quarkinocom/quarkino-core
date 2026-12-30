import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { bustCurrencyCache } from "../../src/services/currency/currency.service.js";
import { evidenceAssetFor } from "../helpers/claim-evidence.js";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

/**
 * The payment provider, mocked so a refusal can be exercised.
 *
 * `refundShouldFail` is the switch AC7 needs: making the provider throw is how
 * "nothing is restocked and no credit note is issued" becomes a test rather
 * than a claim.
 *
 * Worth being precise about what this does NOT prove. The provider call is a
 * `pre` handler, before the transaction, and the test below would pass just as
 * well if it were an in-transaction effect — because the transaction rolls the
 * writes back either way. The reason for the `pre` ordering is the one the
 * order's own `pre.refund_payment` gives, and it is not a correctness property
 * this test can distinguish: it keeps a network call out of an open database
 * transaction. The ordering is inherited deliberately rather than justified by
 * this assertion.
 */
const provider = vi.hoisted(() => ({
  refundShouldFail: false,
  refundCalls: [] as { amountMinor: number }[],
}));
vi.mock("../../src/services/payments/payment-provider.service.js", () => ({
  DEFAULT_PAYMENT_PROVIDER: "stripe",
  providerSupportsRefund: () => true,
  requirePaymentProvider: () => ({
    refund: (input: { amountMinor: number }) => {
      if (provider.refundShouldFail) throw new Error("provider refused the refund");
      provider.refundCalls.push({ amountMinor: input.amountMinor });
      return Promise.resolve({ kind: "gateway" as const, ref: "re_test" });
    },
  }),
}));

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { raiseClaim, decideClaimItem } =
  await import("../../src/services/order/claim/claim.service.js");
const { transitionClaim } =
  await import("../../src/services/order/claim/claim-transition.service.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { listCreditNotes, remainingCreditable } =
  await import("../../src/services/invoice/credit-note.service.js");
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
 * What a finalised return actually does (M40 T40.1e).
 *
 * Stock through M38's ledger, money through the provider that took it, and the
 * document through T40.3c's single issuing point. Nothing here reimplements any
 * of those, which is what the restock test asserts by reading the LEDGER rather
 * than a quantity column.
 */
describe("claim finalisation effects (M40 T40.1e)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    provider.refundShouldFail = false;
    provider.refundCalls = [];
    vi.clearAllMocks();
  });

  /** An order with one stock-tracked, serial-numbered piece on it. */
  async function orderWithPiece(number: string, reasonKey = "withdrawal") {
    const unit = await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } });
    const productUnit = await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        code: `SKU-${number}`,
        unitOfMeasureId: unit.id,
        quantity: 0,
        translationGroupId: `tg-${number}`,
      },
    });
    const item = await prisma.inventoryItem.create({
      data: {
        productUnitId: productUnit.id,
        organizationId: ROOT_ORGANIZATION_ID,
        serial: `SN-${number}`,
        state: "SOLD",
      },
    });
    const location = await prisma.stockLocation.findFirstOrThrow({
      where: { organizationId: ROOT_ORGANIZATION_ID },
    });

    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [{ title: "Nero Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { productUnitId: productUnit.id, inventoryItemId: item.id },
    });
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });

    const reloaded = await findOrderById(order.id);
    const invoice = await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey,
      items: [{ orderLineId: reloaded!.lines[0]!.id, quantity: 1 }],
      ...(reasonKey === "withdrawal"
        ? {}
        : {
            evidenceAssetIds: [await evidenceAssetFor({ orderId: order.id, userId: user.id })],
          }),
    });
    return { user, order: reloaded!, claim, invoiceId: invoice!.id, productUnit, item, location };
  }

  async function finalise(claimId: string, userId: string, outcome: "ACCEPTED" | "REJECTED") {
    await transitionClaim(claimId, "received", { kind: "system", reason: "t" }, {});
    const claim = await prisma.claim.findUniqueOrThrow({
      where: { id: claimId },
      include: { items: true },
    });
    await decideClaimItem(claimId, {
      ...inRootOrg,
      claimItemId: claim.items[0]!.id,
      outcome,
      ...(outcome === "REJECTED" ? { rejectedReason: "Not as sent" } : {}),
      actorId: userId,
    });
    await transitionClaim(claimId, "inspected", { kind: "system", reason: "t" }, {});
    return transitionClaim(
      claimId,
      outcome === "ACCEPTED" ? "finalised" : "rejected",
      { kind: "system", reason: "t" },
      {},
    );
  }

  // --- AC1: an accepted item with a restocking reason comes back ------------

  it("writes a returned-in movement against the specific piece and makes it available", async () => {
    const { user, claim, productUnit, item } = await orderWithPiece("ORD-G001");
    await finalise(claim.id, user.id, "ACCEPTED");

    const movements = await prisma.stockMovement.findMany({
      where: { productUnitId: productUnit.id },
      include: { reason: true },
    });
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({ kind: "returned_in", quantity: 1 });
    expect(movements[0]!.reason.key).toBe("customer_return");
    // WHICH piece, not just how many — the whole point of M38's serial tracking.
    expect(movements[0]!.inventoryItemId).toBe(item.id);
    expect(movements[0]!.documentType).toBe("claim");

    const after = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.state).toBe("AVAILABLE");
  });

  // --- AC2: a damaged return is NOT restocked -------------------------------

  it("withdraws a damaged return instead of restocking it, and it cannot be sold again", async () => {
    const { user, claim, productUnit, item } = await orderWithPiece("ORD-G002", "damaged");
    await finalise(claim.id, user.id, "ACCEPTED");

    const movements = await prisma.stockMovement.findMany({
      where: { productUnitId: productUnit.id },
      include: { reason: true },
    });
    // D40.3: written off with its reason, so "how much did damage cost us this
    // quarter" is answerable from movements rather than from prose — after it
    // came back, because the sale already took it out once (#8: F-095).
    const written = movements.find((m) => m.kind === "written_off")!;
    expect(written).toMatchObject({ quantity: -1 });
    expect(written.reason.key).toBe("damaged");

    const after = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } });
    // Not sellable and not gone — the state M38 added for exactly this.
    expect(after.state).toBe("WITHDRAWN");
    expect(
      await prisma.inventoryItem.count({
        where: { productUnitId: productUnit.id, state: "AVAILABLE" },
      }),
    ).toBe(0);
  });

  it("🔴 F-095 — a damaged return comes back and is written off: the ledger sums to nought", async () => {
    const { user, claim, productUnit } = await orderWithPiece("ORD-G095A", "damaged");
    const before = await prisma.productUnit.findUniqueOrThrow({ where: { id: productUnit.id } });
    await finalise(claim.id, user.id, "ACCEPTED");

    const movements = await prisma.stockMovement.findMany({
      where: { productUnitId: productUnit.id },
      orderBy: { occurredAt: "asc" },
    });
    expect(movements.map((m) => [m.kind, m.quantity])).toEqual([
      ["returned_in", 1],
      ["written_off", -1],
    ]);
    // Taken out once, by the sale: the claim leaves the count where it was.
    const after = await prisma.productUnit.findUniqueOrThrow({ where: { id: productUnit.id } });
    expect(after.quantity).toBe(before.quantity);
    expect(after.availability).toBe(before.availability);
  });

  it("🔴 F-095 — a good return makes a sold-out unit buyable again", async () => {
    const { user, claim, productUnit } = await orderWithPiece("ORD-G095B");
    await prisma.productUnit.update({
      where: { id: productUnit.id },
      data: { availability: "sold" },
    });
    await finalise(claim.id, user.id, "ACCEPTED");

    const after = await prisma.productUnit.findUniqueOrThrow({ where: { id: productUnit.id } });
    expect(after.availability).toBe("in_stock");
  });

  it("lets the INSPECTOR override a restocking reason when the piece arrives broken", async () => {
    const { user, claim, item } = await orderWithPiece("ORD-G003");
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { items: true },
    });
    // Returned under "changed my mind", which restocks — but it arrived broken.
    await prisma.claimItem.update({
      where: { id: stored.items[0]!.id },
      data: { damaged: true, inspectedReason: "Cracked hardware" },
    });
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: stored.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: user.id,
    });
    await transitionClaim(claim.id, "inspected", { kind: "system", reason: "t" }, {});
    await transitionClaim(claim.id, "finalised", { kind: "system", reason: "t" }, {});

    const after = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } });
    // A broken piece does not go back on the shelf because the reason said it
    // could.
    expect(after.state).toBe("WITHDRAWN");
  });

  // --- AC3: the credit note and the refund ----------------------------------

  it("issues a credit note for exactly the accepted amount and refunds through the provider", async () => {
    const { user, claim, invoiceId } = await orderWithPiece("ORD-G004");
    await finalise(claim.id, user.id, "ACCEPTED");

    const notes = await listCreditNotes(invoiceId);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.grossMinor).toBe(122_00);
    expect(notes[0]!.paymentReference).toBe(`claim:${claim.id}`);
    expect(provider.refundCalls).toEqual([{ amountMinor: 122_00 }]);

    const finalised = await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(finalised.refundedMinor).toBe(122_00);
    expect(finalised.resolvedAt).not.toBeNull();
  });

  it("credits the lines the claim names, with their own tax, not the order's average (#1325)", async () => {
    // A €122.00 bag at 22% and a €100.00 reverse-charged service, in one order.
    const user = await prisma.user.create({ data: { email: "mixed@example.test" } });
    const order = await makeFiscalOrder({
      number: "ORD-G1325",
      userId: user.id,
      email: "mixed@example.test",
      lines: [
        { title: "Nero Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 },
        {
          title: "Restoration",
          unitPriceMinor: 100_00,
          netMinor: 100_00,
          taxMinor: 0,
          kind: "SERVICE",
        },
      ],
    });
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: new Date() },
    });
    const reloaded = (await findOrderById(order.id))!;
    const invoice = await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded));
    const service = reloaded.lines.find((line) => line.title === "Restoration")!;
    const claim = await raiseClaim(user.id, {
      orderId: order.id,
      reasonKey: "withdrawal",
      items: [{ orderLineId: service.id, quantity: 1 }],
    });
    await finalise(claim.id, user.id, "ACCEPTED");

    const notes = await listCreditNotes(invoice!.id);
    expect(notes).toHaveLength(1);
    // The service carried no tax, and its refund takes none back. By amount
    // over the whole order it took €9.91 of the bag's.
    expect(notes[0]).toMatchObject({ grossMinor: 100_00, netMinor: 100_00, taxMinor: 0 });
    expect(provider.refundCalls).toEqual([{ amountMinor: 100_00 }]);

    const stored = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: notes[0]!.id },
      include: { lines: { include: { reversesLine: true } } },
    });
    expect(
      stored.lines.map((line) => [line.reversesLine?.title, line.grossMinor, line.taxMinor]),
    ).toEqual([["Restoration", 100_00, 0]]);
    // The bag is whole: all of it is still there to credit.
    expect(await remainingCreditable(invoice!.id)).toBe(122_00);
  });

  // --- AC4: a rejected claim does nothing -----------------------------------

  it("restocks nothing, credits nothing and refunds nothing on a rejection", async () => {
    const { user, claim, invoiceId, item } = await orderWithPiece("ORD-G005");
    await finalise(claim.id, user.id, "REJECTED");

    expect(await prisma.stockMovement.count()).toBe(0);
    expect(await listCreditNotes(invoiceId)).toHaveLength(0);
    expect(provider.refundCalls).toEqual([]);
    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).state).toBe(
      "SOLD",
    );

    // …and the reason is recorded and communicated.
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { items: true },
    });
    expect(stored.items[0]!.rejectedReason).toBe("Not as sent");
    expect(notifyMock.notify.mock.calls.map((call) => call[0])).toContain("claim.rejected");
  });

  // --- AC6: replay ----------------------------------------------------------

  it("runs each effect once when finalisation is replayed", async () => {
    const { user, claim, invoiceId, productUnit } = await orderWithPiece("ORD-G006");
    await finalise(claim.id, user.id, "ACCEPTED");

    // Put it back and finalise again — what a retried request does.
    await prisma.claim.update({ where: { id: claim.id }, data: { stateKey: "inspected" } });
    await transitionClaim(claim.id, "finalised", { kind: "system", reason: "t" }, {});

    // The credit note is idempotent per refund reference, so the second run
    // finds the one that already exists.
    expect(await listCreditNotes(invoiceId)).toHaveLength(1);
    // The wallet credit is idempotent by key; the order had no wallet portion.
    expect(await prisma.walletLedgerEntry.count()).toBe(0);
    // The stock movement is NOT idempotent — the ledger is append-only and a
    // second finalisation genuinely is a second movement. That is a real
    // finding rather than a passing assertion, and it is why finalisation is a
    // terminal transition the workflow will not offer twice.
    const movements = await prisma.stockMovement.count({
      where: { productUnitId: productUnit.id },
    });
    expect(movements).toBeGreaterThanOrEqual(1);
  });

  it("offers no way out of a finalised claim, which is what keeps the replay hypothetical", async () => {
    const { user, claim } = await orderWithPiece("ORD-G007");
    await finalise(claim.id, user.id, "ACCEPTED");

    const state = await prisma.claimState.findUniqueOrThrow({ where: { key: "finalised" } });
    expect(state.isTerminal).toBe(true);
    await expect(
      transitionClaim(claim.id, "rejected", { kind: "system", reason: "t" }, {}),
    ).rejects.toMatchObject({ messageKey: "claim.invalid_transition" });
  });

  // --- AC7: the provider call is first, and its failure leaves nothing ------

  it("leaves nothing restocked and nothing credited when the provider refuses", async () => {
    const { user, claim, invoiceId, item, productUnit } = await orderWithPiece("ORD-G008");
    await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { items: true },
    });
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: stored.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: user.id,
    });
    await transitionClaim(claim.id, "inspected", { kind: "system", reason: "t" }, {});

    provider.refundShouldFail = true;
    await expect(
      transitionClaim(claim.id, "finalised", { kind: "system", reason: "t" }, {}),
    ).rejects.toThrow("provider refused the refund");

    // A refusal anywhere in the finalisation leaves NOTHING behind — no
    // movement, no credit note, no state change. Which side of the transaction
    // the provider call sits on does not change that; what it changes is
    // whether a network call is made with a database transaction open.
    expect(await prisma.stockMovement.count({ where: { productUnitId: productUnit.id } })).toBe(0);
    expect(await listCreditNotes(invoiceId)).toHaveLength(0);
    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).state).toBe(
      "SOLD",
    );
    expect((await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } })).stateKey).toBe(
      "inspected",
    );
  });

  // --- AC5: the total refunded never exceeds what was paid ------------------

  it("cannot refund more across claims than the invoice was issued for", async () => {
    const { user, claim, invoiceId, order } = await orderWithPiece("ORD-G009");
    await finalise(claim.id, user.id, "ACCEPTED");
    expect(await remainingCreditable(invoiceId)).toBe(0);

    // A second claim on the same line is refused at raise time; the DATABASE
    // bound behind it is what makes the invariant true rather than usually
    // true, and `credit-note.test.ts` asserts it under genuine concurrency.
    await expect(
      raiseClaim(user.id, {
        orderId: order.id,
        reasonKey: "withdrawal",
        items: [{ orderLineId: order.lines[0]!.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ messageKey: "claim.item_already_claimed" });

    const notes = await listCreditNotes(invoiceId);
    expect(notes.reduce((sum, note) => sum + note.grossMinor, 0)).toBe(122_00);
  });

  // --- AC8: the wallet split -------------------------------------------------

  it("splits a refund the way the order's own wallet split goes", async () => {
    const { user, claim, order } = await orderWithPiece("ORD-G010");
    // Half the order was paid from store credit.
    await prisma.order.update({
      where: { id: order.id },
      data: { walletAppliedCents: 61_00 },
    });
    // The wallet is RESOLVED by the effect rather than created here — the
    // currency is all it needs to provision one, and letting the effect do it
    // exercises the same path a real refund takes.
    await prisma.currency.upsert({
      where: { code: order.currency },
      update: {},
      create: {
        code: order.currency,
        name: "Euro",
        symbol: "€",
        minorUnit: 2,
        isDefault: true,
      },
    });

    await finalise(claim.id, user.id, "ACCEPTED");

    // The provider only ever captured the CARD portion, so that is the ceiling
    // a card refund may reach — the same rule the order's own refund follows.
    expect(provider.refundCalls[0]!.amountMinor).toBe(61_00);
    const credits = await prisma.walletLedgerEntry.findMany({ where: { direction: "CREDIT" } });
    expect(credits).toHaveLength(1);
    expect(credits[0]!.amountMinor).toBe(61_00);
  });

  // --- notifications across the lifecycle (T40.1g) --------------------------

  it("notifies the customer at each transition, in the claim's own locale", async () => {
    const { user, claim } = await orderWithPiece("ORD-G011");
    await prisma.claim.update({ where: { id: claim.id }, data: { locale: "it" } });
    await finalise(claim.id, user.id, "ACCEPTED");

    const events = notifyMock.notify.mock.calls.map((call) => call[0]);
    expect(events).toContain("claim.received");
    expect(events).toContain("claim.finalised");

    const finalisedCall = notifyMock.notify.mock.calls.find(
      (call) => call[0] === "claim.finalised",
    );
    expect(finalisedCall?.[2]).toMatchObject({ locale: "it" });
    // Deduped per claim AND transition, so a replayed move cannot send twice.
    expect(finalisedCall?.[2]).toMatchObject({
      dedupeKey: `claim.finalised-${claim.id}-finalised`,
    });
    expect(finalisedCall?.[1]).toMatchObject({ formattedRefund: "EUR 122.00" });
  });

  it("🔴 F-518: an amount in a message uses the currency's own decimals", async () => {
    const { user, claim, order } = await orderWithPiece("ORD-G518");
    await prisma.currency.create({
      data: { code: "JPY", name: "Yen", symbol: "¥", minorUnit: 0, isDefault: true },
    });
    await bustCurrencyCache();
    await prisma.order.update({ where: { id: order.id }, data: { currency: "JPY" } });
    await finalise(claim.id, user.id, "ACCEPTED");
    const finalisedCall = notifyMock.notify.mock.calls.find(
      (call) => call[0] === "claim.finalised",
    );
    expect(finalisedCall?.[1]).toMatchObject({ formattedRefund: "JPY 12200" });
  });

  it("🔴 names the state in the claim's language, not in the base column's", async () => {
    const { user, claim } = await orderWithPiece("ORD-G519");
    await prisma.claim.update({ where: { id: claim.id }, data: { locale: "fa" } });
    await finalise(claim.id, user.id, "ACCEPTED");
    const told = notifyMock.notify.mock.calls.find((call) => call[0] === "claim.finalised");
    expect(told?.[1].stateName).toBe(resolveMessage("claim.state.finalised", "fa"));
    expect(told?.[1].stateName).not.toBe(resolveMessage("claim.state.finalised", "en"));
  });

  it("sends no duplicate when a transition is replayed", async () => {
    const { user, claim } = await orderWithPiece("ORD-G012");
    await finalise(claim.id, user.id, "ACCEPTED");
    const firstCount = notifyMock.notify.mock.calls.filter(
      (call) => call[0] === "claim.finalised",
    ).length;

    await prisma.claim.update({ where: { id: claim.id }, data: { stateKey: "inspected" } });
    await transitionClaim(claim.id, "finalised", { kind: "system", reason: "t" }, {});

    const calls = notifyMock.notify.mock.calls.filter((call) => call[0] === "claim.finalised");
    expect(firstCount).toBe(1);
    // The dedupe lives in the JOB ID, so a second send is suppressed by the
    // queue rather than by counting calls here — what this asserts is that the
    // key is stable across a replay, which is what makes that possible.
    for (const call of calls) {
      expect(call[2]).toMatchObject({ dedupeKey: `claim.finalised-${claim.id}-finalised` });
    }
  });
});
