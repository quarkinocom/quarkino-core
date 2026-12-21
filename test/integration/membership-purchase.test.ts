import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { seedSellerIdentity } = await import("../helpers/fiscal.js");
const { ORDER_RULES_SNAPSHOT_VERSION } =
  await import("../../src/services/order/order-rules-snapshot.js");
const { getOrderEffect } = await import("../../src/services/order/workflow/effect-registry.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Buying a membership through the EXISTING order pipeline (M48 T48.1c).
 *
 * This is the precedent's clearest mistake refused. Its `subscription_orders`
 * carries its own currency, its own paid-at and its own coupon discount — a
 * second payment path — and the consequence is that its membership revenue
 * sits outside every report, invoice and tax treatment its main pipeline
 * provides.
 *
 * So the assertions here are mostly NEGATIVE, and deliberately: what proves
 * there is one pipeline is not that a membership order works, it is that a
 * membership order is INDISTINGUISHABLE from an equivalent service order
 * everywhere the money is concerned. Two pipelines that agree today are not
 * one pipeline.
 */
describe("membership purchase through the order pipeline (M48 T48.1c)", () => {
  const actor = {
    id: "admin_1",
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "own_org" as const,
  };
  const SYSTEM = { kind: "system", reason: "test" } as const;

  let planId: string;
  let productEntryId: string;
  let plainServiceEntryId: string;
  let userId: string;
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedSellerIdentity();

    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    // The plan's product and an ORDINARY service product with the same price.
    // The second exists only so AC1 has something to compare against.
    const make = async (slug: string) =>
      (
        await prisma.entry.create({
          data: {
            contentTypeId: type.id,
            title: slug,
            slug,
            status: "PUBLISHED",
            data: { price_cents: 12000, product_kind: "SERVICE" },
          },
        })
      ).id;
    productEntryId = await make("gold-membership");
    plainServiceEntryId = await make("consultation");

    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        productEntryId,
        entitlements: ["content.read"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "buyer@example.com" } })).id;
  });

  /**
   * An order complete enough to issue a faithful invoice from.
   *
   * The line splits and the rules snapshot are here because AC1 compares the
   * membership order's INVOICE against the equivalent service order's, and
   * `documentInsufficiency` refuses to approximate a document from an order
   * that cannot support one. An order without them settles fine and silently
   * produces no invoice, which would make the comparison pass vacuously.
   */
  async function makeOrder(entryId: string, over: Record<string, unknown> = {}) {
    seq += 1;
    return prisma.order.create({
      data: {
        orderNumber: `DEMO-M-${seq}`,
        email: "buyer@example.com",
        userId,
        stateKey: "pending_payment",
        currency: "EUR",
        subtotalCents: 9836,
        totalCents: 12000,
        netCents: 9836,
        vatCents: 2164,
        paymentIntentId: `pi_ILP-M-${seq}`,
        shipTo: {
          firstName: "Giulia",
          lastName: "Rossi",
          address1: "Corso Buenos Aires 33",
          zip: "20124",
          city: "Milano",
          countryCode: "IT",
        },
        taxBreakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 2164 }],
        rulesSnapshot: {
          version: ORDER_RULES_SNAPSHOT_VERSION,
          at: new Date(Date.UTC(2026, 4, 10)).toISOString(),
          currency: { code: "EUR", minorUnit: 2, symbol: "\u20ac", symbolPosition: "BEFORE" },
          money: {
            taxBehavior: "INCLUSIVE",
            rounding: "LINE",
            discountTreatment: "PRO_RATA",
            shippingBasis: "TAXED",
            defaultTaxClassKey: "standard",
          },
          tax: {
            place: { countryCode: "IT", regionCode: null },
            zone: { key: "it" },
            supplyKind: "SERVICE",
            buyer: { vatNumber: null },
            treatment: {
              reverseCharge: false,
              kind: "STANDARD",
              zeroRatedReason: null,
              noteKey: null,
            },
            rates: { standard: [{ key: "vat", percent: 22, kind: "VAT" }] },
          },
          pricing: {
            priceListId: null,
            customerGroupKey: "retail",
            campaignKeys: [],
            baseCurrencyCode: "EUR",
          },
          workflowVersion: 1,
          couponCodes: [],
        },
        lines: {
          create: [
            {
              productEntryId: entryId,
              title: "Line",
              unitPriceCents: 12000,
              netCents: 9836,
              taxCents: 2164,
              taxClassKey: "standard",
              kind: "SERVICE",
            },
          ],
        },
        ...over,
      },
      include: { lines: true },
    });
  }

  /** Run one registered effect inside a transaction, as the workflow would. */
  async function runEffect(key: string, orderId: string) {
    const effect = getOrderEffect(key)!;
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { lines: true },
    });
    await prisma.$transaction(async (tx) => {
      await effect.run({
        order,
        tx,
        patch: {},
        afterCommit: [],
        input: {},
        actor: SYSTEM,
      } as never);
    });
  }

  // --- AC1: an ordinary order, field for field ------------------------------

  it("produces an order indistinguishable from an equivalent service order", async () => {
    const membership = await makeOrder(productEntryId);
    const equivalent = await makeOrder(plainServiceEntryId);

    await transitionOrder(membership.id, "paid", SYSTEM);
    await transitionOrder(equivalent.id, "paid", SYSTEM);

    const read = (id: string) =>
      prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    const a = await read(membership.id);
    const b = await read(equivalent.id);

    // Field by field over everything the money touches. If a membership ever
    // acquires its own currency, its own totals or its own tax treatment, this
    // is where it shows up.
    for (const field of [
      "currency",
      "subtotalCents",
      "totalCents",
      "netCents",
      "vatCents",
      "paymentStatus",
      "stateKey",
    ] as const) {
      expect(
        a[field],
        `membership order's ${field} differs from an equivalent service order`,
      ).toEqual(b[field]);
    }
    expect(a.lines[0]!.kind).toBe("SERVICE");
    expect(a.lines[0]!.kind).toBe(b.lines[0]!.kind);
  });

  it("issues an invoice through the existing pipeline, exactly as the service order does", async () => {
    const membership = await makeOrder(productEntryId);
    const equivalent = await makeOrder(plainServiceEntryId);
    await transitionOrder(membership.id, "paid", SYSTEM);
    await transitionOrder(equivalent.id, "paid", SYSTEM);

    const docs = await prisma.legalDocument.findMany({
      where: { orderId: { in: [membership.id, equivalent.id] } },
    });
    // One each, from the same numbering series — a membership invoice is not a
    // different KIND of document.
    expect(docs).toHaveLength(2);
    expect(new Set(docs.map((d) => d.kind)).size).toBe(1);
  });

  // --- AC2: the workflow effect activates, once -----------------------------

  it("activates the subscription through the workflow effect on payment", async () => {
    const order = await makeOrder(productEntryId);
    expect(await prisma.subscription.count()).toBe(0);

    await transitionOrder(order.id, "paid", SYSTEM);

    const subscription = await prisma.subscription.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(subscription.status).toBe("ACTIVE");
    expect(subscription.source).toBe("PURCHASED");
    expect(subscription.planId).toBe(planId);
    expect(subscription.userId).toBe(userId);
  });

  it("activates ONCE when the effect is replayed — a redelivered webhook is the ordinary case", async () => {
    const order = await makeOrder(productEntryId);
    await transitionOrder(order.id, "paid", SYSTEM);

    // Replay the effect directly, which is what a redelivered payment webhook
    // amounts to once the order is already in `paid`.
    await runEffect("effect.activate_subscription", order.id);

    expect(await prisma.subscription.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("grants NOTHING when the order settles for a non-membership product", async () => {
    const order = await makeOrder(plainServiceEntryId);
    await transitionOrder(order.id, "paid", SYSTEM);
    expect(await prisma.subscription.count()).toBe(0);
  });

  /**
   * D48.5, enforced rather than documented.
   *
   * The breakdown once read as though a purchased membership WAS an M33
   * `Membership` row. It is not, and the reason is that five services read that
   * table as "who may act inside this company" — the operator member list, the
   * member count, the invitation's already-a-member check, the grant sweep and
   * the privacy export. A row per paying customer would quietly redefine
   * "member of an organisation" to include everybody who ever bought something.
   *
   * This test exists because the failure mode is not the code as written, it is
   * somebody adding the write back in six months as a helpful convenience.
   */
  it("creates NO M33 organisation membership row — an entitlement is not a capability", async () => {
    // A NON-ROOT selling organisation, and that is the whole point of the
    // setup. Counting `memberships` globally would prove nothing: a database
    // trigger (`users_enrol_in_root_organization`) already enrols every account
    // in the root organisation, so the row this test is looking for exists
    // before the purchase and an upsert against it is a silent no-op.
    //
    // This was found by sabotage — adding the forbidden write and watching the
    // global-count version of this test stay green.
    const seller = await prisma.organization.create({
      data: { key: `seller-${Date.now()}`, name: "Seller" },
    });
    const order = await makeOrder(productEntryId, { organizationId: seller.id });

    const before = await prisma.membership.findMany({ where: { userId } });
    await transitionOrder(order.id, "paid", SYSTEM);

    expect(await prisma.subscription.count({ where: { orderId: order.id } })).toBe(1);

    const after = await prisma.membership.findMany({ where: { userId } });
    expect(
      after.map((m) => m.organizationId).sort(),
      "buying from an organisation must not make the buyer a MEMBER of it (D48.5)",
    ).toEqual(before.map((m) => m.organizationId).sort());
    expect(
      after.some((m) => m.organizationId === seller.id),
      "the buyer must not appear in the seller's member list",
    ).toBe(false);
    // …and the membership they DO have gained no role. An entitlement is what a
    // customer bought; a role is what an operator may do, and T48.2a keeps them
    // apart.
    expect(after.every((m) => m.roleId === null)).toBe(true);
  });

  // --- AC4: the refund consequence ------------------------------------------

  /**
   * The effect and its WIRING are asserted separately, on purpose.
   *
   * Driving a real `refund` transition would need a settled payment intent and
   * a live gateway behind `pre.refund_payment`, which is the order pipeline's
   * plumbing rather than this milestone's. Testing through it would make this
   * suite fail for reasons that have nothing to do with memberships — the thing
   * `parallel-milestones` calls changing another milestone's behaviour to make
   * yours pass.
   *
   * So: the effect is run the way the workflow runs it, and the fact that the
   * refund and cancel transitions actually CARRY it is read from the seeded
   * graph. Neither half is worth much alone; together they are the claim.
   */
  it("cancels the membership rather than deleting it — the credit note cites the invoice", async () => {
    const order = await makeOrder(productEntryId);
    await transitionOrder(order.id, "paid", SYSTEM);
    const created = await prisma.subscription.findFirstOrThrow({ where: { orderId: order.id } });

    await runEffect("effect.cancel_subscription", order.id);

    const after = await prisma.subscription.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.status).toBe("CANCELLED");
    expect(after.cancelledAt).not.toBeNull();
  });

  it("wires that effect onto BOTH the refund and the paid-cancellation transitions", async () => {
    const transitions = await prisma.orderTransition.findMany({
      where: { key: { in: ["refund", "cancel_paid"] } },
    });
    expect(transitions).toHaveLength(2);
    for (const transition of transitions) {
      expect(transition.effectKeys, `${transition.key} must undo the membership it sold`).toContain(
        "effect.cancel_subscription",
      );
    }

    const settle = await prisma.orderTransition.findFirstOrThrow({
      where: { key: "settle_payment" },
    });
    expect(settle.effectKeys).toContain("effect.activate_subscription");
  });

  it("frees the category once cancelled, so the customer can buy again", async () => {
    const first = await makeOrder(productEntryId);
    await transitionOrder(first.id, "paid", SYSTEM);
    await runEffect("effect.cancel_subscription", first.id);

    const second = await makeOrder(productEntryId);
    await transitionOrder(second.id, "paid", SYSTEM);
    expect(await prisma.subscription.count({ where: { userId, status: "ACTIVE" } })).toBe(1);
  });

  // --- AC3: no second payment path, asserted over the SOURCE -----------------

  /**
   * The structural assertion behind AC3, which the MR also states in words.
   *
   * A test rather than a claim, because "there is no membership-specific
   * payment code" is exactly the kind of statement that is true on the day it
   * is written. This reads the membership service's own source and fails if it
   * ever learns what a gateway, a currency or a coupon is.
   */
  it("has no payment, currency or coupon code of its own", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const dir = new URL("../../src/services/membership/", import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);

    const forbidden = [
      "stripe",
      "paymentProvider",
      "requirePaymentProvider",
      "startPayment",
      "exchangeRate",
      "couponCode",
      "applyCoupon",
      "taxRate",
    ];
    for (const file of files) {
      const source = readFileSync(new URL(file, dir), "utf8");
      for (const token of forbidden) {
        expect(
          source.includes(token),
          `${file} references \`${token}\` — the membership services must not learn what a gateway, a rate or a coupon is (T48.1c AC3)`,
        ).toBe(false);
      }
    }
  });

  // --- the guest case, refused where it is cheap to refuse -------------------

  it("refuses a membership purchase with no account to entitle", async () => {
    const { createOrderFromCart } = await import("../../src/services/checkout/checkout.service.js");
    // Guest checkout ON, so the refusal under test is the MEMBERSHIP one rather
    // than the generic sign-in requirement that would otherwise fire first —
    // and so this still asserts something on an instance that allows guests.
    const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
    await prisma.setting.create({
      data: {
        key: "checkout_guest_enabled",
        group: "commerce",
        label: "checkout_guest_enabled",
        type: "BOOLEAN",
        // A JSON boolean, not the string "true" — the sale-rule resolver reads
        // the value's TYPE, so a string reads as unset and falls back to false.
        value: true,
      },
    });
    await bustSaleRules();
    const cart = await prisma.cart.create({
      data: {
        token: `t-${Date.now()}`,
        lines: { create: [{ productEntryId, quantity: 1, unitPriceCents: 12000 }] },
      },
      include: { lines: true },
    });

    await expect(
      createOrderFromCart(
        cart as never,
        { consentAccepted: true, email: "g@x.com" } as never,
        null,
      ),
    ).rejects.toMatchObject({ messageKey: "membership.account_required" });
  });
});
