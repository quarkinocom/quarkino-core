import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { raiseClaim, decideClaimItem } =
  await import("../../src/services/order/claim/claim.service.js");
const { transitionClaim } =
  await import("../../src/services/order/claim/claim-transition.service.js");
const { createPlan, createPlanCategory } =
  await import("../../src/services/membership/plan.service.js");
const { getOrderEffect } = await import("../../src/services/order/workflow/effect-registry.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { addTestPaymentProvider, removeTestPaymentProvider } =
  await import("../../src/services/payments/providers/registry.js");

import { composeFirstParty } from "../helpers/composition.js";

await composeFirstParty();

const inRootOrg = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };
const SYSTEM = { kind: "system", reason: "t" } as const;

/**
 * A return takes back what the returned line granted, and only that (#9: F-195).
 *
 * `effect.revoke_downloads` and `effect.cancel_subscription` hang on the
 * ORDER's moves, so a claim that paid back a file or a membership left the
 * downloads working and the membership running. A claim names its lines, so
 * it ends exactly what those lines granted: a file bought on another line of
 * the same order keeps working.
 */
describe("a return ends what its lines granted (#9: F-195)", () => {
  let userId: string;
  let planId: string;
  let membershipEntryId: string;
  let albumEntryId: string;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
    addTestPaymentProvider({
      key: "fake",
      label: "Fake gateway",
      startPayment: () =>
        Promise.resolve({ kind: "none" as const, providerRef: "pi", status: "succeeded" }),
      refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_fake" }),
    });

    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const make = async (slug: string, kind: string) =>
      (
        await prisma.entry.create({
          data: {
            contentTypeId: type.id,
            title: slug,
            slug,
            status: "PUBLISHED",
            data: { price_cents: 1000, product_kind: kind },
          },
        })
      ).id;
    membershipEntryId = await make("gold-membership", "SERVICE");
    albumEntryId = await make("album", "DIGITAL");
    const actor = { id: "admin_1", ...inRootOrg };
    const categoryId = (await createPlanCategory(actor, { key: "tier", name: "Tier" })).category.id;
    planId = (
      await createPlan(actor, {
        key: "gold",
        name: "Gold",
        categoryId,
        volumeType: "TIME",
        termUnit: "MONTH",
        termCount: 12,
        productEntryId: membershipEntryId,
        entitlements: ["content.read"],
      })
    ).plan.id;
    userId = (await prisma.user.create({ data: { email: "buyer@example.test" } })).id;
  });

  afterEach(() => {
    removeTestPaymentProvider("fake");
  });

  /**
   * A delivered order of three lines: a file, a membership, another file. Each
   * file line has its download grant, and the membership is active.
   */
  async function deliveredOrder(number: string) {
    const made = await makeFiscalOrder({
      number,
      userId,
      email: "buyer@example.test",
      lines: [
        { title: "Track", unitPriceMinor: 1220, netMinor: 1000, taxMinor: 220, kind: "DIGITAL" },
        { title: "Gold", unitPriceMinor: 1220, netMinor: 1000, taxMinor: 220, kind: "SERVICE" },
        { title: "Booklet", unitPriceMinor: 1220, netMinor: 1000, taxMinor: 220, kind: "DIGITAL" },
      ],
    });
    const lines = await prisma.orderLine.findMany({
      where: { orderId: made.id },
      orderBy: { id: "asc" },
    });
    await prisma.orderLine.update({
      where: { id: lines[1]!.id },
      data: { productEntryId: membershipEntryId },
    });
    await prisma.order.update({
      where: { id: made.id },
      data: { stateKey: "delivered", paymentProviderKey: "fake" },
    });
    await prisma.orderEvent.create({ data: { orderId: made.id, type: "delivered" } });

    for (const line of [lines[0]!, lines[2]!]) {
      await prisma.downloadGrant.create({
        data: {
          entryId: albumEntryId,
          fieldKey: "files",
          itemIndex: 0,
          email: "buyer@example.test",
          tokenHash: `hash-${line.id}`,
          expiresAt: new Date(Date.now() + 86_400_000),
          orderId: made.id,
          orderLineId: line.id,
        },
      });
    }
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: made.id },
      include: { lines: true },
    });
    await prisma.$transaction((tx) =>
      getOrderEffect("effect.activate_subscription")!.run({
        order,
        tx,
        patch: {},
        afterCommit: [],
        input: {},
        actor: SYSTEM,
      } as never),
    );
    return { orderId: made.id, lines };
  }

  async function returnLine(orderId: string, lineId: string) {
    const claim = await raiseClaim(userId, {
      orderId,
      reasonKey: "withdrawal",
      items: [{ orderLineId: lineId, quantity: 1 }],
    });
    await transitionClaim(claim.id, "received", SYSTEM, {});
    const stored = await prisma.claim.findUniqueOrThrow({
      where: { id: claim.id },
      include: { items: true },
    });
    await decideClaimItem(claim.id, {
      ...inRootOrg,
      claimItemId: stored.items[0]!.id,
      outcome: "ACCEPTED",
      actorId: userId,
    });
    await transitionClaim(claim.id, "inspected", SYSTEM, {});
    await transitionClaim(claim.id, "finalised", SYSTEM, {});
    return claim;
  }

  const grantOf = (orderLineId: string) =>
    prisma.downloadGrant.findFirstOrThrow({ where: { orderLineId } });
  const subscription = (orderId: string) =>
    prisma.subscription.findFirstOrThrow({ where: { orderId, planId } });

  it("🔴 a returned file's download is revoked, and the other file's is not", async () => {
    const { orderId, lines } = await deliveredOrder("ORD-F195-1");

    await returnLine(orderId, lines[0]!.id);

    expect((await grantOf(lines[0]!.id)).revokedAt).not.toBeNull();
    expect((await grantOf(lines[2]!.id)).revokedAt, "another line's file").toBeNull();
    expect((await subscription(orderId)).status, "another line's membership").toBe("ACTIVE");
  });

  it("🔴 a returned membership ends, and the files bought with it keep working", async () => {
    const { orderId, lines } = await deliveredOrder("ORD-F195-2");

    await returnLine(orderId, lines[1]!.id);

    expect((await subscription(orderId)).status).toBe("CANCELLED");
    expect((await grantOf(lines[0]!.id)).revokedAt).toBeNull();
    expect((await grantOf(lines[2]!.id)).revokedAt).toBeNull();
  });

  it("a returned physical line touches no grant and no membership", async () => {
    const { orderId, lines } = await deliveredOrder("ORD-F195-3");
    const extra = await prisma.orderLine.create({
      data: {
        orderId,
        title: "Poster",
        unitPriceCents: 1220,
        netCents: 1000,
        taxCents: 220,
        quantity: 1,
        kind: "PHYSICAL",
      },
    });

    await returnLine(orderId, extra.id);

    for (const line of [lines[0]!, lines[2]!]) {
      expect((await grantOf(line.id)).revokedAt).toBeNull();
    }
    expect((await subscription(orderId)).status).toBe("ACTIVE");
  });
});
