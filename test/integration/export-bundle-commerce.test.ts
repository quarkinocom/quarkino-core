import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The half of the export that is about what a person DID (#547, T547.2b).
 *
 * The tension this half carries and the identity half does not: an order is
 * simultaneously the person's data and the shop's accounting record. So the
 * assertions are about the seam — history is reproduced rather than
 * recalculated, an instrument never appears, a file travels by reference, and a
 * guest order that later became theirs is theirs.
 */
const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { resolveMessage } = await import("../../src/i18n/message-catalog.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

let counter = 0;
const next = () => (counter += 1);

async function orderFor(
  owner: { id?: string; email: string },
  overrides: Record<string, unknown> = {},
) {
  const n = next();
  return prisma.order.create({
    data: {
      orderNumber: `ORD-${n}`,
      ...(owner.id ? { userId: owner.id } : {}),
      email: owner.email,
      subtotalCents: 10_000,
      discountCents: 1_000,
      shippingCents: 500,
      netCents: 7_787,
      vatCents: 1_713,
      // Deliberately NOT what today's arithmetic would produce from the parts
      // above (that would be 9,500). This is an order charged under rules that
      // have since changed, which is the only shape of fixture that can tell a
      // snapshot apart from a recalculation.
      totalCents: 8_888,
      currency: "EUR",
      paymentProviderKey: "stripe",
      paymentIntentId: `pi_${n}`,
      shipTo: { city: "Milan", address1: "1 Via Roma" },
      ...overrides,
      lines: {
        create: [
          { title: `A thing ${n}`, unitPriceCents: 10_000, netCents: 8_197, taxCents: 1_803 },
        ],
      },
    },
    include: { lines: true },
  });
}

const sectionsOf = async (userId: string) => (await buildExportBundle(userId)).sections;

describe("history is reproduced, not recalculated (AC1)", () => {
  it("carries the stored totals exactly", async () => {
    const user = await asUser(app);
    const order = await orderFor(user);

    const sections = await sectionsOf(user.id);

    const [exported] = sections.orders as {
      orderNumber: string;
      totals: Record<string, number>;
    }[];
    expect(exported!.orderNumber).toBe(order.orderNumber);
    // Every number is the snapshot. A bundle that recomputed a two-year-old
    // order with today's tax rules would disagree with the invoice that was
    // actually sent, and the invoice is the one that is true.
    expect(exported!.totals).toEqual({
      subtotalCents: order.subtotalCents,
      discountCents: order.discountCents,
      shippingCents: order.shippingCents,
      netCents: order.netCents,
      vatCents: order.vatCents,
      totalCents: order.totalCents,
      refundedCents: order.refundedCents,
      walletAppliedCents: order.walletAppliedCents,
    });
  });

  it("keeps the address as it was used, not as it is now", async () => {
    const user = await asUser(app);
    await orderFor(user, { shipTo: { city: "Rome", address1: "9 Old Street" } });
    // They moved afterwards.
    await prisma.address.create({
      data: {
        userId: user.id,
        address1: "1 New Street",
        city: "Milan",
        zip: "20100",
        countryCode: "IT",
      },
    });

    const sections = await sectionsOf(user.id);

    const [order] = sections.orders as { shipping: { shipTo: { city: string } } }[];
    expect(order!.shipping.shipTo.city).toBe("Rome");
  });
});

describe("🔒 nothing an operator typed about the order leaves by the export (F-065, #312)", () => {
  it("gives a transition's event as the label the person's tracker shows, never the note or the operator's reason", async () => {
    await seedOrderWorkflowForTest();
    const user = await asUser(app);
    await prisma.user.update({ where: { id: user.id }, data: { locale: "fa" } });
    const order = await orderFor(user);
    const NOTE = "Internal: the buyer argued with support, refuse any goodwill";
    const REASON = "Ops: flagged by the fraud desk";
    await transitionOrder(
      order.id,
      "cancelled",
      { kind: "system", reason: "test" },
      { confirm: true, note: NOTE, reason: REASON },
    );
    // What the stored rows hold, so the test proves the export filtered them.
    const stored = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { events: true },
    });
    expect(stored.cancelReason).toBe(REASON);
    // The note in a column of its own since #312, which the export never reads.
    expect(stored.events.map((event) => event.note)).toContain(NOTE);

    const [exported] = (await sectionsOf(user.id)).orders as {
      events: { type: string; label: string | null }[];
    }[];

    const body = JSON.stringify(exported);
    expect(body).not.toContain(NOTE);
    expect(body).not.toContain(REASON);
    // The system cancelled it: the reason is not the person's (#312).
    expect(exported).toHaveProperty("cancelReason", null);
    const cancelled = exported!.events.find((event) => event.type === "cancelled")!;
    // The label the person's own tracker shows, in their language.
    expect(cancelled).toEqual({
      type: "cancelled",
      label: resolveMessage("order_tracker.cancelled", "fa"),
      at: expect.any(String),
    });
  });
});

describe("🔒 an operator's text is in the copy only where the person's own pages show it (#312)", () => {
  const cancelReasonOf = async (userId: string) =>
    ((await sectionsOf(userId)).orders as { cancelReason: string | null }[])[0]!.cancelReason;

  it("gives a cancellation's reason when the person cancelled, in their own words", async () => {
    await seedOrderWorkflowForTest();
    const user = await asUser(app);
    const order = await orderFor(user);
    await transitionOrder(
      order.id,
      "cancelled",
      { kind: "customer", userId: user.id },
      { confirm: true, reason: "Found it cheaper elsewhere" },
    );

    expect(await cancelReasonOf(user.id)).toBe("Found it cheaper elsewhere");
  });

  it("leaves it out when an operator cancelled", async () => {
    await seedOrderWorkflowForTest();
    const user = await asUser(app);
    const admin = await asUser(app);
    const order = await orderFor(user);
    await transitionOrder(
      order.id,
      "cancelled",
      { kind: "admin", adminUserId: admin.id, capabilities: new Set(["orders:manage"]) },
      { confirm: true, reason: "Ops: address looks fake" },
    );
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).cancelReason).toBe(
      "Ops: address looks fake",
    );

    expect(await cancelReasonOf(user.id)).toBeNull();
  });

  it("leaves it out when nothing says who cancelled", async () => {
    const user = await asUser(app);
    await orderFor(user, { cancelledAt: new Date(), cancelReason: "Written by somebody" });

    expect(await cancelReasonOf(user.id)).toBeNull();
  });

  it("gives a wallet entry's reason, which their wallet page shows, and no deposit's or hold's", async () => {
    const user = await asUser(app);
    await prisma.currency.upsert({
      where: { code: "EUR" },
      update: {},
      create: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2 },
    });
    const wallet = await prisma.wallet.create({
      data: { ownerUserId: user.id, code: "main", title: "Store credit", currencyCode: "EUR" },
    });
    await prisma.walletLedgerEntry.create({
      data: {
        walletId: wallet.id,
        direction: "CREDIT",
        amountMinor: 500,
        reason: "Goodwill for the late parcel",
      },
    });
    await prisma.walletDeposit.create({
      data: { walletId: wallet.id, amountMinor: 1000, currencyCode: "EUR", reason: "OPS-DEPOSIT" },
    });
    await prisma.walletHold.create({
      data: { walletId: wallet.id, amountMinor: 200, reason: "OPS-HOLD" },
    });

    const sections = await sectionsOf(user.id);

    const [exported] = sections.wallets as {
      ledger: { reason: string | null }[];
      deposits: { amountMinor: number }[];
      holds: { amountMinor: number }[];
    }[];
    expect(exported!.ledger.map((entry) => entry.reason)).toEqual(["Goodwill for the late parcel"]);
    expect(exported!.deposits).toEqual([expect.objectContaining({ amountMinor: 1000 })]);
    expect(exported!.holds).toEqual([expect.objectContaining({ amountMinor: 200 })]);
    const body = JSON.stringify(exported);
    expect(body).not.toContain("OPS-DEPOSIT");
    expect(body).not.toContain("OPS-HOLD");
  });

  it("gives a membership's use as what and when, without the reason whoever recorded it wrote", async () => {
    const user = await asUser(app);
    const category = await prisma.membershipPlanCategory.create({
      data: { key: `cat-${user.id}`, name: "Downloads" },
    });
    const plan = await prisma.membershipPlan.create({
      data: {
        key: `plan-${user.id}`,
        name: "Ten downloads",
        categoryId: category.id,
        volumeType: "QUOTA",
        quotaAmount: 10,
        quotaUnit: "download",
      },
    });
    const subscription = await prisma.subscription.create({
      data: {
        userId: user.id,
        planId: plan.id,
        planCategoryId: category.id,
        startsAt: new Date(),
        source: "GRANTED",
        status: "ACTIVE",
        quotaRemaining: 9,
        grantReason: "Promotion",
      },
    });
    await prisma.membershipUsage.create({
      data: { subscriptionId: subscription.id, amount: -1, kind: "CONSUME", reason: "OPS-USAGE" },
    });

    const sections = await sectionsOf(user.id);

    const [membership] = sections.memberships as {
      usage: { amount: number; kind: string; at: string }[];
    }[];
    expect(membership!.usage).toEqual([{ amount: -1, kind: "CONSUME", at: expect.any(String) }]);
    expect(JSON.stringify(membership)).not.toContain("OPS-USAGE");
  });

  it("gives a payment's reason only when it was refused, as their payments page does", async () => {
    const user = await asUser(app);
    for (const [status, reason] of [
      ["FAILED", "The receipt is unreadable"],
      ["CONFIRMED", "OPS-ONLY"],
    ] as const) {
      await prisma.paymentTransaction.create({
        data: {
          userId: user.id,
          providerKey: "offline",
          amountMinor: 9_500,
          currencyCode: "EUR",
          status,
          reason,
        },
      });
    }

    const payments = (await sectionsOf(user.id)).payments as { reason: string | null }[];

    // Oldest first: the refused one, then the confirmed one.
    expect(payments.map((payment) => payment.reason)).toEqual(["The receipt is unreadable", null]);
  });
});

describe("a payment is a reference and an amount (AC2)", () => {
  it("carries the provider's reference and nothing that could be replayed", async () => {
    const user = await asUser(app);
    await orderFor(user);
    await prisma.paymentTransaction.create({
      data: {
        userId: user.id,
        providerKey: "stripe",
        amountMinor: 9_500,
        currencyCode: "EUR",
        providerRef: "ch_reference",
        reason: "order",
      },
    });

    const sections = await sectionsOf(user.id);

    const [payment] = sections.payments as { provider: string; providerRef: string }[];
    expect(payment!.provider).toBe("stripe");
    expect(payment!.providerRef).toBe("ch_reference");
    // The recursive credential rule in `export-bundle.test.ts` covers the shape
    // generally; this names the specific words a payment section could leak.
    const serialised = JSON.stringify(sections);
    for (const forbidden of ["cardnumber", "cvv", "sk_live", "clientsecret", "card_number"]) {
      expect(serialised.toLowerCase(), forbidden).not.toContain(forbidden);
    }
  });

  it("never carries the basket's own access token", async () => {
    const user = await asUser(app);
    const cart = await prisma.cart.create({
      data: { userId: user.id, token: "A-CART-ACCESS-TOKEN", note: "for later" },
    });

    const sections = await sectionsOf(user.id);

    expect((sections.carts as { note: string }[])[0]?.note).toBe("for later");
    // The token reaches a guest basket. It is a credential, not a fact.
    expect(JSON.stringify(sections)).not.toContain(cart.token);
  });

  it("carries the wrapping the basket chose, by the shop's key and name", async () => {
    const user = await asUser(app);
    const cart = await prisma.cart.create({ data: { userId: user.id, giftPackaging: true } });
    const option = await prisma.giftPackagingOption.create({
      data: { key: "box", name: "Gift box" },
    });
    await prisma.cartGiftPackaging.create({ data: { cartId: cart.id, optionId: option.id } });

    const sections = await sectionsOf(user.id);

    const [exported] = sections.carts as {
      giftPackaging: boolean;
      giftPackagingChoice: { key: string; name: string; chosenAt: string }[];
    }[];
    expect(exported?.giftPackaging).toBe(true);
    expect(exported?.giftPackagingChoice).toEqual([
      { key: "box", name: "Gift box", chosenAt: expect.any(String) },
    ]);
  });
});

describe("a file travels by reference (AC3)", () => {
  it("points at the route that already guards it, and embeds no bytes", async () => {
    const user = await asUser(app);
    const type = await prisma.contentType.create({
      data: { key: `case-type-${next()}`, name: "Visa", kind: "COLLECTION" },
    });
    const record = await prisma.case.create({
      data: { userId: user.id, contentTypeId: type.id, trackingCode: `TRK-${next()}` },
    });
    const asset = await prisma.asset.create({
      data: {
        storageKey: `passports/${next()}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 1024,
        originalName: "passport.pdf",
        kind: "RAW",
        checksum: `sum-${next()}`,
      },
    });
    await prisma.caseDocument.create({
      data: { userId: user.id, caseId: record.id, type: "passport", assetId: asset.id },
    });

    const sections = await sectionsOf(user.id);

    const [exported] = sections.cases as { documents: { downloadPath: string }[] }[];
    expect(exported!.documents[0]!.downloadPath).toBe(
      `/me/cases/${record.id}/documents/${exported!.documents[0]!.downloadPath.split("/")[5]}/download`,
    );
    // No storage key, no bucket path, no bytes: a bundle that embedded a
    // passport scan would be a second, unguarded way to read one.
    const serialised = JSON.stringify(sections);
    expect(serialised).not.toContain(asset.storageKey);
  });

  it("that reference does not resolve for anybody else", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const type = await prisma.contentType.create({
      data: { key: `case-type-${next()}`, name: "Visa", kind: "COLLECTION" },
    });
    const record = await prisma.case.create({
      data: { userId: owner.id, contentTypeId: type.id, trackingCode: `TRK-${next()}` },
    });
    const asset = await prisma.asset.create({
      data: {
        storageKey: `passports/${next()}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 10,
        originalName: "p.pdf",
        kind: "RAW",
        checksum: `sum-${next()}`,
      },
    });
    const document = await prisma.caseDocument.create({
      data: { userId: owner.id, caseId: record.id, type: "passport", assetId: asset.id },
    });

    // The file itself is fetched by first minting a single-use, IP-bound grant
    // at the sibling route, and THAT is where ownership is decided — so that is
    // what gets asserted. A reference is only ever as safe as the route behind
    // it.
    const mint = (cookie: string) =>
      app.inject({
        method: "POST",
        url: `/me/cases/${record.id}/documents/${document.id}/download-token`,
        headers: { cookie },
      });

    expect((await mint(stranger.cookie)).statusCode).toBe(404);
    // And the owner can, or the refusal above would prove only that the route
    // is broken.
    expect((await mint(owner.cookie)).statusCode).toBe(201);
  });
});

describe("a return's photographs are named, not linked (#1022)", () => {
  it("lists what the customer sent with the return, and nothing filed under another owner", async () => {
    const user = await asUser(app);
    const order = await orderFor(user);
    await seedClaimWorkflowForTest();
    const reason = await prisma.claimReason.findFirstOrThrow();
    const state = await prisma.claimState.findFirstOrThrow({ where: { isInitial: true } });
    const claim = await prisma.claim.create({
      data: {
        claimNumber: `RMA-${next()}`,
        orderId: order.id,
        userId: user.id,
        email: user.email,
        reasonKey: reason.key,
        stateKey: state.key,
      },
    });
    const photo = (name: string) =>
      prisma.asset.create({
        data: {
          storageKey: `evidence/${next()}.jpg`,
          mimeType: "image/jpeg",
          sizeBytes: 10,
          originalName: name,
          kind: "IMAGE",
          checksum: `sum-${next()}`,
        },
      });
    const sent = await photo("dent.jpg");
    const other = await photo("inspection.jpg");
    // The stored vocabulary, as the raise path writes it: the claim's own
    // `evidence`. The second row has the claim's id under the per-line owner
    // type, so a read that forgot the owner type would list it too.
    await prisma.attachment.createMany({
      data: [
        {
          assetId: sent.id,
          ownerType: "claim",
          ownerId: claim.id,
          group: "evidence",
          sortOrder: 0,
        },
        {
          assetId: other.id,
          ownerType: "claim_item",
          ownerId: claim.id,
          group: "evidence",
          sortOrder: 0,
        },
      ],
    });

    const sections = await sectionsOf(user.id);

    const [exported] = sections.orders as {
      returns: { claimNumber: string; evidence: { originalName: string; uploadedAt: string }[] }[];
    }[];
    expect(exported!.returns.map((r) => r.claimNumber)).toEqual([claim.claimNumber]);
    // By name and date: a customer has no read of their own return evidence,
    // so a link would 404 (export-records.ts).
    expect(exported!.returns[0]!.evidence).toEqual([
      { originalName: "dent.jpg", uploadedAt: sent.createdAt.toISOString() },
    ]);
    expect(JSON.stringify(sections)).not.toContain(sent.storageKey);
  });
});

describe("what they posted, including what was decided about it (AC4)", () => {
  it("says a post was rejected, and does not name who rejected it", async () => {
    const user = await asUser(app);
    const moderator = await asUser(app, { firstName: "Mod" });
    const type = await prisma.contentType.create({
      data: { key: `article-${next()}`, name: "Article", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: `an-entry-${next()}`,
        title: "An entry",
        locale: "en",
        data: {},
      },
    });
    await prisma.ugcPost.create({
      data: {
        entryId: entry.id,
        userId: user.id,
        kind: "REVIEW",
        bodySource: "my review",
        bodyHtml: "<p>my review</p>",
        status: "REJECTED",
        moderationNote: "off topic",
        moderatedById: moderator.id,
        moderatedAt: new Date(),
      },
    });

    const sections = await sectionsOf(user.id);

    const [post] = sections.posts as { body: string; moderationNote: string }[];
    // A decision made ABOUT a person is data about that person.
    expect(post!.body).toBe("my review");
    expect(post!.moderationNote).toBe("off topic");
    // The moderator is somebody else.
    expect(JSON.stringify(sections)).not.toContain(moderator.id);
  });
});

describe("a guest order that became theirs (AC5)", () => {
  it("includes an order placed with their address before they registered", async () => {
    const user = await asUser(app);
    // No userId: placed as a guest, with the address they later signed up with.
    const guestOrder = await orderFor({ email: user.email });
    const somebodyElse = await orderFor({ email: `stranger-${next()}@example.com` });

    const sections = await sectionsOf(user.id);

    const numbers = (sections.orders as { orderNumber: string }[]).map((o) => o.orderNumber);
    expect(numbers).toContain(guestOrder.orderNumber);
    // And one that was never theirs is not — the same clause decides both.
    expect(numbers).not.toContain(somebodyElse.orderNumber);
  });

  it("🔒 leaves a guest order out while the account's address is unproved (F-089)", async () => {
    const user = await asUser(app);
    await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: null } });
    const guestOrder = await orderFor({ email: user.email });

    const sections = await sectionsOf(user.id);

    const numbers = (sections.orders as { orderNumber: string }[]).map((o) => o.orderNumber);
    expect(numbers).not.toContain(guestOrder.orderNumber);
  });

  it("includes an enquiry sent before they had an account", async () => {
    const user = await asUser(app);
    const form = await prisma.form.create({
      data: { slug: `contact-${next()}`, title: "Contact", status: "PUBLISHED" },
    });
    await prisma.formSubmission.create({
      data: {
        formId: form.id,
        contactEmail: user.email,
        contactName: "Sara",
        valuesJson: [{ key: "message", value: "hello" }],
      },
    });

    const sections = await sectionsOf(user.id);

    expect(sections.enquiries).toHaveLength(1);
  });

  it("🔒 includes a phone-only enquiry through a verified phone, and never an unverified one", async () => {
    const user = await asUser(app);
    const phone = `+98912${String(next()).padStart(7, "0").slice(-7)}`;
    const form = await prisma.form.create({
      data: { slug: `call-${next()}`, title: "Call me", status: "PUBLISHED" },
    });
    await prisma.formSubmission.create({
      data: { formId: form.id, contactEmail: null, contactPhone: phone, valuesJson: [] },
    });

    await prisma.user.update({
      where: { id: user.id },
      data: { phone, phoneVerifiedAt: null },
    });
    expect((await sectionsOf(user.id)).enquiries, "an unproved phone claims nothing").toEqual([]);

    await prisma.user.update({ where: { id: user.id }, data: { phoneVerifiedAt: new Date() } });
    expect((await sectionsOf(user.id)).enquiries).toEqual([
      expect.objectContaining({ contactEmail: null, contactPhone: phone }),
    ]);
  });
});

describe("it finishes on a busy account (AC6)", () => {
  it("builds a bundle for an account with a thousand orders, and says how long it took", async () => {
    const user = await asUser(app);
    const orders = Array.from({ length: 1000 }, (_, index) => ({
      orderNumber: `BULK-${index}-${next()}`,
      userId: user.id,
      email: user.email,
      subtotalCents: 1_000,
      netCents: 820,
      vatCents: 180,
      totalCents: 1_000,
    }));
    await prisma.order.createMany({ data: orders });

    const started = Date.now();
    const bundle = await buildExportBundle(user.id);
    const elapsed = Date.now() - started;

    expect(bundle.sections.orders).toHaveLength(1000);
    // A measured number rather than a vague claim. A thousand orders is the
    // heaviest real account this shop is likely to see; the async job in
    // T547.3a is what makes the ceiling a budget rather than a request timeout.
    expect(
      elapsed,
      `building a 1000-order bundle took ${elapsed}ms — if this ever approaches the job budget, ` +
        "the section queries need paging rather than a bigger timeout",
    ).toBeLessThan(10_000);
    console.info(`[T547.2b] 1000-order bundle built in ${elapsed}ms`);
  });
});
