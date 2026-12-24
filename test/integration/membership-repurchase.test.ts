import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  buildRenewalWorld,
  DAY,
  actor,
  removeFakeGateway,
  type RenewalWorld,
} from "../helpers/renewal-world.js";

const { prisma } = await import("../helpers/db.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { createPlan } = await import("../../src/services/membership/plan.service.js");
const { addLineToCart } = await import("../../src/services/cart/cart.service.js");
const { createUserCart, findCartById } =
  await import("../../src/repositories/cart/cart.repository.js");
const { createOrderFromCart } = await import("../../src/services/checkout/checkout.service.js");
const { addTerm } = await import("../../src/services/membership/term.js");
const cacheModule = await import("../../src/lib/cache/entitlement-cache.js");
const quota = await import("../../src/services/membership/quota.service.js");
const notifyModule = await import("../../src/services/notifications/notify.js");
const { getOrderEffect } = await import("../../src/services/order/workflow/effect-registry.js");

const SYSTEM = { kind: "system", reason: "test" } as const;

/**
 * Buying a membership again (F-153, F-161): the same plan extends it, another
 * plan of its category is refused before money, an inactive plan is not sold,
 * and a race that gets past the door never refuses a payment.
 */
describe("buying a membership again (#11)", () => {
  let world: RenewalWorld;
  let silverProductId: string;
  let silverPlanId: string;
  let notify: MockInstance<typeof notifyModule.notify>;
  let seq = 0;

  beforeEach(async () => {
    world = await buildRenewalWorld({
      plan: { termUnit: "MONTH", termCount: 1 },
    });
    notify = vi
      .spyOn(notifyModule, "notify")
      .mockResolvedValue({ accepted: 1, duplicates: 0, skipped: [], notEnqueued: 0, failed: 0 });
    const type = await prisma.contentType.findFirstOrThrow({ where: { key: "product" } });
    silverProductId = (
      await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "Silver membership",
          slug: "silver-membership",
          status: "PUBLISHED",
          data: { price_cents: 6000, currency: "EUR", product_kind: "SERVICE" },
        },
      })
    ).id;
    silverPlanId = (
      await createPlan(actor, {
        key: "silver",
        name: "Silver",
        categoryId: world.categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 1,
        productEntryId: silverProductId,
        entitlements: ["content.read"],
      })
    ).plan.id;
    // The member is in good standing: ten days left.
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { endsAt: new Date(Date.now() + 10 * DAY), startsAt: new Date(Date.now() - 20 * DAY) },
    });
  });
  afterEach(() => {
    removeFakeGateway();
    vi.restoreAllMocks();
  });

  async function makeOrder(entryId: string, gross = 12000) {
    seq += 1;
    return prisma.order.create({
      data: {
        orderNumber: `REP-${seq}`,
        email: "a@example.com",
        userId: world.userId,
        organizationId: "org_root",
        stateKey: "pending_payment",
        currency: "EUR",
        subtotalCents: gross,
        totalCents: gross,
        netCents: Math.round(gross / 1.22),
        vatCents: gross - Math.round(gross / 1.22),
        paymentIntentId: `pi_REP-${seq}`,
        lines: {
          create: [
            {
              productEntryId: entryId,
              title: "Line",
              unitPriceCents: gross,
              netCents: Math.round(gross / 1.22),
              taxCents: gross - Math.round(gross / 1.22),
              taxClassKey: "standard",
              kind: "SERVICE",
            },
          ],
        },
      },
    });
  }
  const sub = () => prisma.subscription.findUniqueOrThrow({ where: { id: world.subscriptionId } });
  const cycles = () =>
    prisma.subscriptionCycle.findMany({ where: { subscriptionId: world.subscriptionId } });

  it("🔴 F-153: buying the same plan again extends the term from its end and records a paid cycle", async () => {
    const before = await sub();
    const order = await makeOrder(world.productId);

    await transitionOrder(order.id, "paid", SYSTEM);

    const after = await sub();
    expect(after.endsAt!.toISOString()).toBe(addTerm(before.endsAt!, "MONTH", 1).toISOString());
    expect(await prisma.subscription.count()).toBe(1);
    const [cycle, ...rest] = await cycles();
    expect(rest).toHaveLength(0);
    expect(cycle).toMatchObject({
      status: "PAID",
      orderId: order.id,
      cycleNumber: 1,
      grossMinor: 12000,
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "paid",
    );
  });

  it("🔴 F-153: the entitlement cache is busted after the commit, never before it", async () => {
    const before = await sub();
    const seen: { endsAt: string }[] = [];
    vi.spyOn(cacheModule, "bustEntitlements").mockImplementation(async () => {
      // Read from outside the settlement's transaction: what a request arriving
      // now would be told, and cache.
      seen.push({ endsAt: (await sub()).endsAt!.toISOString() });
    });
    const order = await makeOrder(world.productId);

    await transitionOrder(order.id, "paid", SYSTEM);

    const extended = addTerm(before.endsAt!, "MONTH", 1).toISOString();
    expect(seen.length, "the cache was never busted").toBeGreaterThan(0);
    expect(
      seen.every((read) => read.endsAt === extended),
      "the cache was busted while the new end was not yet committed",
    ).toBe(true);
  });

  it("🔴 F-153: with tax-exclusive prices the cycle's gross is net plus tax", async () => {
    seq += 1;
    const order = await prisma.order.create({
      data: {
        orderNumber: `REP-${seq}`,
        email: "a@example.com",
        userId: world.userId,
        organizationId: "org_root",
        stateKey: "pending_payment",
        currency: "EUR",
        subtotalCents: 10000,
        totalCents: 12200,
        netCents: 10000,
        vatCents: 2200,
        paymentIntentId: `pi_REP-${seq}`,
        lines: {
          create: [
            {
              productEntryId: world.productId,
              title: "Line",
              // The unit price EXCLUDES tax: it is the net.
              unitPriceCents: 10000,
              netCents: 10000,
              taxCents: 2200,
              taxClassKey: "standard",
              kind: "SERVICE",
            },
          ],
        },
      },
    });

    await transitionOrder(order.id, "paid", SYSTEM);

    const [cycle] = await cycles();
    expect(cycle).toMatchObject({ netMinor: 10000, taxMinor: 2200, grossMinor: 12200 });
  });

  it("🔴 F-153: a replayed payment effect extends nothing twice", async () => {
    const order = await makeOrder(world.productId);
    await transitionOrder(order.id, "paid", SYSTEM);
    const once = (await sub()).endsAt!.toISOString();

    const effect = getOrderEffect("effect.activate_subscription")!;
    const loaded = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: true },
    });
    await prisma.$transaction((tx) =>
      effect.run({
        order: loaded,
        tx,
        patch: {},
        afterCommit: [],
        input: {},
        actor: SYSTEM,
      } as never),
    );

    expect((await sub()).endsAt!.toISOString()).toBe(once);
    expect(await cycles()).toHaveLength(1);
  });

  it("F-153: in grace the term is extended from its end, as a renewal does", async () => {
    const ended = new Date(Date.now() - 3 * DAY);
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { endsAt: ended, graceEndsAt: new Date(Date.now() + 5 * DAY) },
    });
    const order = await makeOrder(world.productId);
    await transitionOrder(order.id, "paid", SYSTEM);
    const after = await sub();
    expect(after.endsAt!.toISOString()).toBe(addTerm(ended, "MONTH", 1).toISOString());
    expect(after.graceEndsAt).toBeNull();
  });

  it("F-153: a lapse past the threshold restarts the term from today", async () => {
    const ended = new Date(Date.now() - 60 * DAY);
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { startsAt: new Date(Date.now() - 90 * DAY), endsAt: ended },
    });
    const order = await makeOrder(world.productId);
    await transitionOrder(order.id, "paid", SYSTEM);
    const after = await sub();
    expect(after.endsAt!.getTime()).toBeGreaterThan(Date.now() + 25 * DAY);
  });

  it("F-153: the allowance is refilled by a second purchase", async () => {
    await prisma.membershipPlan.update({
      where: { id: world.planId },
      data: { volumeType: "BOTH", quotaAmount: 10, quotaUnit: "downloads" },
    });
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { quotaRemaining: 10 },
    });
    await quota.consumeQuota({ subscriptionId: world.subscriptionId, amount: 9, reason: "x" });

    await transitionOrder((await makeOrder(world.productId)).id, "paid", SYSTEM);

    expect((await quota.readBalance(world.subscriptionId)).remaining).toBe(10);
    expect((await quota.reconcileQuota()).drift).toEqual([]);
  });

  it("🔴 F-153: another plan of the category is refused at the cart, before money", async () => {
    const cart = await createUserCart(world.userId, "org_root");
    await expect(addLineToCart(cart, silverProductId)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.already_active_in_category",
    });
    // The same plan is allowed: it extends.
    const again = await addLineToCart(cart, world.productId);
    expect(again.lines).toHaveLength(1);
  });

  it("🔴 F-153: the same plan is refused at the cart and at checkout when the membership has no end and no allowance", async () => {
    // A membership that never ends and has no allowance: a second purchase would
    // extend nothing and refill nothing.
    const cart = await createUserCart(world.userId, "org_root");
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    await addLineToCart(cart, world.productId);
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { status: "ACTIVE", cancelledAt: null, endsAt: null },
    });

    await expect(addLineToCart(cart, world.productId)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.already_active_in_category",
    });
    await expect(
      createOrderFromCart((await findCartById(cart.id))!, { consentAccepted: true }, world.userId),
    ).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.already_active_in_category",
    });
  });

  it("🔴 F-153: another plan of the category is refused at checkout too", async () => {
    // Put the line in the cart while the member holds nothing, then they take a
    // membership in another tab: checkout is the second door.
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    const cart = await createUserCart(world.userId, "org_root");
    await addLineToCart(cart, silverProductId);
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { status: "ACTIVE", cancelledAt: null },
    });

    await expect(
      createOrderFromCart((await findCartById(cart.id))!, { consentAccepted: true }, world.userId),
    ).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.already_active_in_category",
    });
    expect(await prisma.order.count()).toBe(0);
  });

  it("🔴 F-153: past the doors, a paid order of another plan stays paid, says so, and tells operators", async () => {
    const order = await makeOrder(silverProductId, 6000);

    await transitionOrder(order.id, "paid", SYSTEM);

    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "paid",
    );
    expect(await prisma.subscription.count()).toBe(1);
    expect((await sub()).planId).toBe(world.planId);
    const events = await prisma.orderEvent.findMany({
      where: { orderId: order.id, type: "membership_not_activated" },
    });
    expect(events).toHaveLength(1);
    expect(notify.mock.calls.filter((c) => c[0] === "membership.not_activated.ops")).toHaveLength(
      1,
    );
  });

  it("🔴 F-161: the product of an inactive plan is refused at the cart", async () => {
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    await prisma.membershipPlan.update({ where: { id: silverPlanId }, data: { active: false } });
    const cart = await createUserCart(world.userId, "org_root");
    await expect(addLineToCart(cart, silverProductId)).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "membership.plan_not_on_sale",
    });
  });

  it("🔴 F-161: and at checkout, for a line that was in the cart when the plan was withdrawn", async () => {
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    const cart = await createUserCart(world.userId, "org_root");
    await addLineToCart(cart, silverProductId);
    await prisma.membershipPlan.update({ where: { id: silverPlanId }, data: { active: false } });

    await expect(
      createOrderFromCart((await findCartById(cart.id))!, { consentAccepted: true }, world.userId),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "membership.plan_not_on_sale" });
    expect(await prisma.order.count()).toBe(0);
  });

  it("🔴 F-153: a membership line has quantity 1 at checkout", async () => {
    await prisma.subscription.update({
      where: { id: world.subscriptionId },
      data: { status: "CANCELLED", cancelledAt: new Date() },
    });
    const cart = await createUserCart(world.userId, "org_root");
    await addLineToCart(cart, silverProductId);
    await prisma.cartLine.updateMany({ where: { cartId: cart.id }, data: { quantity: 2 } });

    await expect(
      createOrderFromCart((await findCartById(cart.id))!, { consentAccepted: true }, world.userId),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "membership.quantity_must_be_one" });
  });
});
