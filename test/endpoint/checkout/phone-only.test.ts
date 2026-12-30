import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { setFeature } = await import("../../helpers/features.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { syncReferenceData } = await import("../../../src/data/reference/sync.js");
const { encryptSecret } = await import("../../../src/lib/crypto/secret-box.js");
const { buildExportBundle } = await import("../../../src/services/privacy/export-bundle.js");
const { recentOrders } =
  await import("../../../src/repositories/dashboard/dashboard-commerce.repository.js");
const { loadCustomerValue } =
  await import("../../../src/repositories/reports/people-report.repository.js");
const { seedShop, makeProduct, guestCartWith, setSetting, ADDRESS } =
  await import("./_fixtures.js");

/**
 * Buying with a phone and no email (#68), end to end: the sign-in code, the
 * delivery address, the order, its payment, its notices, its invoice, what an
 * operator sees of it and what an erasure leaves. And a guest, under each value
 * of `checkout_guest_contact`.
 *
 * `notify()` is real and only the queue is a double, so what is asserted is the
 * delivery each notice became, and to whom.
 */
const PHONE = "+15550100001";
const CODE = "246810";
type Shop = Awaited<ReturnType<typeof seedShop>>;
interface Order {
  id: string;
  orderNumber: string;
  email: string | null;
  phone: string | null;
}

let app: FastifyInstance;
let shop: Shop;
let n = 0;
const from = () => `10.68.${Math.floor(++n / 250)}.${n % 250}`;

beforeAll(async () => {
  process.env.SMS_TEST_NUMBERS = `${PHONE}=${CODE}`;
  app = await buildApp();
  await app.ready();
}, 120_000);
afterAll(async () => {
  delete process.env.SMS_TEST_NUMBERS;
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
  shop = await seedShop();
  await setFeature("sms_notifications", true);
  await syncReferenceData(prisma, {
    modules: "all",
    only: ["notifications.events", "notifications.routes", "notifications.templates"],
  });
  await prisma.notificationChannel.createMany({
    data: [
      { name: "Texts", type: "SMS_TWILIO", isActive: true, isDefault: true, config: {} },
      { name: "Inbox", type: "INBOX", isActive: true, config: {} },
      {
        name: "Mail",
        type: "EMAIL_SMTP",
        isActive: true,
        isDefault: true,
        config: {
          host: "smtp.test",
          port: 587,
          user: "u",
          password: encryptSecret("p"),
          fromEmail: "no-reply@example.test",
        },
      },
    ],
  });
});

const { recordAttempt } = await import("../../../src/services/security/login-attempt.service.js");

const textsOn = (eventKey: string) =>
  prisma.notificationEventChannel.updateMany({
    where: { eventKey, channelKind: "sms", audience: "USER" },
    data: { isEnabled: true },
  });
/** What each of an event's deliveries was: its kind, how it stands, and to whom. */
const deliveries = async (eventKey: string) =>
  (await prisma.notificationDelivery.findMany({ where: { eventKey } }))
    .map((row) => [row.channelKind, row.status, row.recipient])
    .sort();

/** Signs in with a code to a mobile and nothing else, as a new customer. */
async function signInByPhone() {
  await setSetting("auth_otp_identifiers", "email,phone");
  await setSetting("auth_required_identifiers", "phone");
  const asked = await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { identifier: PHONE },
    remoteAddress: from(),
  });
  expect(asked.statusCode, asked.body).toBe(200);
  const res = await app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    payload: { challengeId: (asked.json() as { challengeId: string }).challengeId, code: CODE },
    remoteAddress: from(),
  });
  expect(res.statusCode, res.body).toBe(200);
  const user = await prisma.user.findFirstOrThrow({ where: { phone: PHONE } });
  expect(user.email).toBeNull();
  const token = res.cookies.find((c) => c.name === "access_token")!.value;
  return { id: user.id, cookie: `access_token=${token}` };
}

async function fill(cookie: string, slug = "lamp") {
  const product = await makeProduct(slug, 50_000);
  const res = await app.inject({
    method: "POST",
    url: "/cart/lines",
    headers: { cookie },
    payload: { productId: product.id },
  });
  expect(res.statusCode, res.body).toBeLessThan(300);
}
const checkout = (cookie: string, over: Record<string, unknown> = {}) =>
  app.inject({
    method: "POST",
    url: "/checkout",
    headers: { cookie },
    remoteAddress: from(),
    payload: {
      shippingMethodId: shop.homeMethodId,
      address: ADDRESS,
      consentAccepted: true,
      ...over,
    },
  });
const orderOf = (res: { json: () => unknown }) => (res.json() as { order: Order }).order;
const stored = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });

async function paidAtTheDesk(adminCookie: string, id: string) {
  const { totalCents } = await stored(id);
  const res = await app.inject({
    method: "POST",
    url: `/admin/orders/${id}/payments`,
    headers: { cookie: adminCookie },
    payload: { amountCents: totalCents, method: "cash" },
  });
  expect(res.statusCode, res.body).toBe(201);
}

describe("POST /checkout/ — an account with a phone and no email (#68)", () => {
  it("🔴 signs in by a code, gives an address, buys, and is told, invoiced, found and forgotten by its phone", async () => {
    const buyer = await signInByPhone();
    await textsOn("order.confirmation");
    await fill(buyer.cookie);

    const placed = await checkout(buyer.cookie);
    expect(placed.statusCode, placed.body.slice(0, 400)).toBe(201);
    const order = orderOf(placed);
    expect(order).toMatchObject({ email: null, phone: PHONE });

    // Paid: told by text at the order's number and in the inbox, and by nothing else.
    const admin = await asAdmin(app);
    await paidAtTheDesk(admin.cookie, order.id);
    expect(await deliveries("order.confirmation")).toEqual([
      ["inbox", "QUEUED", buyer.id],
      ["sms", "QUEUED", PHONE],
    ]);
    // An event no text is routed for is an inbox row, and nothing refused or failed.
    const refused = await prisma.notificationDelivery.findMany({
      where: { status: { in: ["FAILED", "SKIPPED"] }, eventKey: { startsWith: "order." } },
      select: { eventKey: true, audience: true, channelKind: true, recipient: true, error: true },
    });
    expect(refused).toEqual([]);

    // The invoice names the phone, and its hash covers it.
    const document = await prisma.legalDocument.findFirstOrThrow({ where: { orderId: order.id } });
    expect(document).toMatchObject({ buyerEmail: null, buyerPhone: PHONE, hashVersion: 2 });
    const invoice = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/invoice`,
      headers: { cookie: buyer.cookie },
    });
    expect(invoice.statusCode, invoice.body).toBe(200);
    expect((invoice.json() as { invoice: { customer: unknown } }).invoice.customer).toMatchObject({
      email: null,
      phone: PHONE,
    });

    // The operator's page, list and search.
    const get = (url: string) =>
      app.inject({ method: "GET", url, headers: { cookie: admin.cookie } });
    expect(orderOf(await get(`/admin/orders/${order.id}`))).toMatchObject({
      email: null,
      phone: PHONE,
    });
    const found = (await get(`/admin/orders?q=${encodeURIComponent(PHONE)}`)).json() as {
      orders: Order[];
    };
    expect(found.orders.map((row) => row.id)).toEqual([order.id]);
    const search = await get(`/admin/search?q=${encodeURIComponent("5550100001")}`);
    expect(search.statusCode, search.body).toBe(200);
    expect(search.body).toContain(order.orderNumber);
    expect(search.body).not.toContain("null ·");
    expect(await recentOrders(5, "org_root")).toMatchObject([{ email: null, phone: PHONE }]);

    // The person's own export has it.
    const bundle = JSON.stringify(await buildExportBundle(buyer.id));
    expect(bundle).toContain(order.orderNumber);

    // Erased: the account no longer reaches or names them. The order is an
    // accounting record and keeps its contact, a phone as it keeps an email.
    const erased = await app.inject({
      method: "DELETE",
      url: `/admin/users/${buyer.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(erased.statusCode, erased.body).toBe(204);
    const account = await prisma.user.findUniqueOrThrow({ where: { id: buyer.id } });
    expect(account.phone).toBeNull();
    expect(await stored(order.id)).toMatchObject({ email: null, phone: PHONE });
  });

  it("🔴 the order keeps its number when the account's changes", async () => {
    const buyer = await signInByPhone();
    await fill(buyer.cookie);
    const order = orderOf(await checkout(buyer.cookie));
    await textsOn("order.confirmation");
    await prisma.user.update({ where: { id: buyer.id }, data: { phone: "+15550100777" } });

    await paidAtTheDesk((await asAdmin(app)).cookie, order.id);
    expect((await stored(order.id)).phone).toBe(PHONE);
    expect((await deliveries("order.confirmation")).filter(([kind]) => kind === "sms")).toEqual([
      ["sms", "QUEUED", PHONE],
    ]);
  });

  it("🔒 a phone nobody confirmed is not a contact: 422 names the field", async () => {
    const buyer = await asUser(app, { email: null, phone: "+15550100002" });
    await fill(buyer.cookie);
    const envelope = expectError(await checkout(buyer.cookie), 422);
    expect(envelope.key).toBe("checkout.account_email_required");
    expect(await prisma.order.count()).toBe(0);
  });

  it("an email typed for the order is kept beside the phone, and both are told", async () => {
    const buyer = await signInByPhone();
    await textsOn("order.confirmation");
    await fill(buyer.cookie);
    const order = orderOf(await checkout(buyer.cookie, { email: "for-this@example.com" }));
    expect(order).toMatchObject({ email: "for-this@example.com", phone: PHONE });
    await paidAtTheDesk((await asAdmin(app)).cookie, order.id);
    expect((await deliveries("order.confirmation")).map(([kind, , to]) => [kind, to])).toEqual(
      expect.arrayContaining([
        ["email", "for-this@example.com"],
        ["sms", PHONE],
      ]),
    );
  });
});

describe("an account with a phone alone hears of its own account by text (#356)", () => {
  const ACCOUNT_TEXTS = ["account.welcome", "auth.new_device", "invoice.overdue"];
  const attempt = (userId: string, userAgent: string) =>
    recordAttempt({
      email: PHONE,
      userId,
      success: true,
      failureReason: null,
      method: "password",
      context: "customer",
      ipAddress: "192.0.2.7",
      userAgent,
    });

  it("🔴 is seeded off and in the pattern form, and nothing is texted until an operator routes it", async () => {
    const routes = await prisma.notificationEventChannel.findMany({
      where: { eventKey: { in: ACCOUNT_TEXTS }, channelKind: "sms" },
    });
    expect(routes.map((row) => [row.eventKey, row.isEnabled]).sort()).toEqual(
      ACCOUNT_TEXTS.map((key) => [key, false]),
    );
    const forms = await prisma.notificationEvent.findMany({
      where: { key: { in: ACCOUNT_TEXTS } },
    });
    expect(new Set(forms.map((event) => event.smsForm))).toEqual(new Set(["pattern"]));
    await signInByPhone();
    for (const key of ACCOUNT_TEXTS) {
      expect((await deliveries(key)).filter(([kind]) => kind === "sms")).toEqual([]);
    }
  });

  it("🔴 is welcomed, and told of a new device, once routed", async () => {
    for (const key of ACCOUNT_TEXTS) await textsOn(key);
    const { id } = await signInByPhone();
    expect(await deliveries("account.welcome")).toContainEqual(["sms", "QUEUED", PHONE]);
    await attempt(id, "Browser/1");
    expect(await deliveries("auth.new_device")).toContainEqual(["sms", "QUEUED", PHONE]);
  });

  it("🔴 a new user agent on every sign-in is one text a day, not one each", async () => {
    await textsOn("auth.new_device");
    const user = await prisma.user.create({ data: { phone: PHONE } });
    for (let i = 0; i < 6; i += 1) await attempt(user.id, `Browser/${i}`);
    const texts = async () =>
      (await deliveries("auth.new_device")).filter(
        ([kind, status]) => kind === "sms" && status === "QUEUED",
      );
    expect(await texts()).toHaveLength(1);
    const tomorrow = Date.now() + 86_400_000;
    vi.spyOn(Date, "now").mockReturnValue(tomorrow);
    try {
      await attempt(user.id, "Browser/7");
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
    expect(await texts()).toHaveLength(2);
  });
});

describe("what a phone-only buyer is told, by text, once an operator routes it (#69)", () => {
  const texts = async () =>
    (
      await prisma.notificationDelivery.findMany({
        where: { channelKind: "sms", status: "QUEUED" },
        orderBy: { createdAt: "asc" },
      })
    )
      .filter((row) => !row.eventKey.startsWith("auth."))
      .map((row) => [row.eventKey, row.recipient]);

  it("🔴 seeds every route of the two new events off, and a return's and a step's text off", async () => {
    const on = await prisma.notificationEventChannel.findMany({
      where: { eventKey: { in: ["order.placed", "order.refunded"] }, isEnabled: true },
    });
    expect(on).toEqual([]);
    const routes = await prisma.notificationEventChannel.findMany({
      where: {
        channelKind: "sms",
        eventKey: {
          in: [
            "claim.raised",
            "claim.received",
            "claim.finalised",
            "claim.rejected",
            "timeline.node_confirmed",
          ],
        },
      },
    });
    expect(routes.map((route) => route.isEnabled)).toEqual([false, false, false, false, false]);
  });

  it("🔴 the order placed and the order refunded, at the order's number", async () => {
    const buyer = await signInByPhone();
    await fill(buyer.cookie);
    await textsOn("order.placed");
    await textsOn("order.refunded");
    const order = orderOf(await checkout(buyer.cookie));
    expect(await texts()).toEqual([["order.placed", PHONE]]);

    const admin = await asAdmin(app);
    await paidAtTheDesk(admin.cookie, order.id);
    const { totalCents } = await stored(order.id);
    const back = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/payments/returns`,
      headers: { cookie: admin.cookie },
      payload: { amountCents: totalCents, method: "cash", reason: "Changed their mind" },
    });
    expect(back.statusCode, back.body).toBe(201);
    expect((await stored(order.id)).paymentStatus).toBe("REFUNDED");
    expect(await texts()).toEqual([
      ["order.placed", PHONE],
      ["order.refunded", PHONE],
    ]);
  });

  it("with no route on, neither is sent, and an order marked silent says nothing", async () => {
    const buyer = await signInByPhone();
    await fill(buyer.cookie);
    const order = orderOf(await checkout(buyer.cookie));
    expect(await deliveries("order.placed")).toEqual([]);

    await textsOn("order.placed");
    const { notifyOrderPlaced } = await import("../../../src/services/order/order-contact.js");
    const row = await stored(order.id);
    await notifyOrderPlaced({ ...row, notificationsSuppressed: true });
    expect(await deliveries("order.placed")).toEqual([]);
  });

  it("🔴 a return raised for them, and a step confirmed on their order", async () => {
    const buyer = await signInByPhone();
    await fill(buyer.cookie);
    const order = orderOf(await checkout(buyer.cookie));
    await textsOn("claim.raised");
    const { recordRecipients } =
      await import("../../../src/services/notifications/record-contact.js");
    const { notify } = await import("../../../src/services/notifications/notify.js");
    const row = await stored(order.id);
    await notify(
      "claim.raised",
      { claimNumber: "CL-1", orderNumber: row.orderNumber, reasonName: "Damaged" },
      { ...recordRecipients(row), dedupeKey: "claim-1" },
    );
    expect(await deliveries("claim.raised")).toEqual([["sms", "QUEUED", PHONE]]);
  });
});

describe("the migration that lets a return's notices go as a pattern (#69)", () => {
  it("sets the form of the five that had no text", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync(
      "prisma/migrations/20270213090100_commerce__order_refunded_notice/migration.sql",
      "utf8",
    );
    await prisma.notificationEvent.updateMany({
      where: { key: "claim.raised" },
      data: { smsForm: "either" },
    });
    await prisma.$executeRawUnsafe(
      sql.split(";").find((part) => part.includes('UPDATE "notification_events"'))!,
    );
    const claim = await prisma.notificationEvent.findUniqueOrThrow({
      where: { key: "claim.raised" },
    });
    expect(claim.smsForm).toBe("pattern");
  });
});

describe("POST /checkout/ — a guest, by `checkout_guest_contact` (#68)", () => {
  beforeEach(() => setSetting("checkout_guest_enabled", true));
  const guest = async (contact: string | null, body: Record<string, unknown>) => {
    if (contact) await setSetting("checkout_guest_contact", contact);
    const { cookie } = await guestCartWith(app, `g-${++n}`);
    return { cookie, res: await checkout(cookie, body) };
  };

  it("unset, or `email`: an email, as before; a phone beside it is not kept, and one alone is refused", async () => {
    for (const contact of [null, "email"]) {
      const { res } = await guest(contact, { email: "g@example.com", phone: PHONE });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
      expect(orderOf(res)).toMatchObject({ email: "g@example.com", phone: null });
      expect(expectError((await guest(contact, { phone: PHONE })).res, 400).key).toBe(
        "checkout.email_required",
      );
    }
  });

  it("🔴 `phone`: a phone, completed to E.164; an email alone is refused by the field", async () => {
    await setSetting("auth_default_calling_code", "39");
    const { res } = await guest("phone", { phone: "0333 123 4567" });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(orderOf(res)).toMatchObject({ email: null, phone: "+393331234567" });

    const refused = expectError((await guest("phone", { email: "g@example.com" })).res, 422);
    expect(refused.details?.fieldKeys).toEqual({ phone: "checkout.phone_required" });
    const malformed = expectError((await guest("phone", { phone: "call me" })).res, 422);
    expect(malformed.details?.fieldKeys).toEqual({ phone: "contact.phone_malformed" });
  });

  it("🔴 `either`: one is enough, both are kept, neither names both fields", async () => {
    expect(orderOf((await guest("either", { phone: PHONE })).res)).toMatchObject({
      email: null,
      phone: PHONE,
    });
    expect(orderOf((await guest("either", { email: "g@example.com" })).res)).toMatchObject({
      email: "g@example.com",
      phone: null,
    });
    const both = { email: "g@example.com", phone: PHONE };
    expect(orderOf((await guest("either", both)).res)).toMatchObject(both);
    expect(expectError((await guest("either", {})).res, 422).details?.fieldKeys).toEqual({
      email: "checkout.contact_required",
      phone: "checkout.contact_required",
    });
  });

  it("🔴 a guest with a phone is told by text at it, and there is no row for what cannot reach them", async () => {
    await textsOn("order.confirmation");
    const { res } = await guest("phone", { phone: PHONE });
    await paidAtTheDesk((await asAdmin(app)).cookie, orderOf(res).id);
    expect(await deliveries("order.confirmation")).toEqual([["sms", "QUEUED", PHONE]]);
  });

  it("with no text routed, a guest with a phone is told nothing, and nothing failed", async () => {
    const { res } = await guest("phone", { phone: PHONE });
    await paidAtTheDesk((await asAdmin(app)).cookie, orderOf(res).id);
    expect(await deliveries("order.confirmation")).toEqual([]);
  });

  it("two phone-only customers are two customers in the customer value report", async () => {
    const admin = await asAdmin(app);
    for (const phone of [PHONE, PHONE, "+15550100003"]) {
      await paidAtTheDesk(admin.cookie, orderOf((await guest("phone", { phone })).res).id);
    }
    const rows = await loadCustomerValue({
      from: new Date(Date.now() - 86_400_000),
      to: new Date(Date.now() + 86_400_000),
      scope: { orgScope: "own_org", organizationId: "org_root", recordWhere: {} },
      limit: 10,
    });
    expect(rows.map((row) => [row.email, row.phone, row.orders])).toEqual([
      [null, PHONE, 2],
      [null, "+15550100003", 1],
    ]);
  });
});
