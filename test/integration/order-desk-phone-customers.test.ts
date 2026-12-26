import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { makeProduct, seedShop } = await import("../endpoint/checkout/_fixtures.js");
const { setFeature } = await import("../helpers/features.js");
const { asAdmin, asOperatorIn } = await import("../helpers/actors.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_OTP_IDENTIFIERS_KEY,
  AUTH_REQUIRED_IDENTIFIERS_KEY,
  AUTH_DEFAULT_CALLING_CODE_KEY,
} = await import("../../src/services/settings/auth-settings.js");

/**
 * A customer made at the desk in a shop that signs in by phone: a name and a
 * number, held to `auth_required_identifiers` as sign-up and the import are.
 * The number is what the operator heard, so it is nobody's until a code sent to
 * it comes back, and whoever proves it finds the account that waits for them.
 */

const TYPED = "0912 123 4567";
const PHONE = "+989121234567";

let app: FastifyInstance;
let desk: Record<string, string>;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app?.close());

async function shopSignsInBy(identifiers: string) {
  await setFeature("sms_notifications", true);
  await prisma.notificationChannel.create({
    data: { name: "sms", type: "SMS_TWILIO", isActive: true, destinationMatch: [], config: {} },
  });
  for (const [key, value] of [
    [AUTH_OTP_IDENTIFIERS_KEY, "email,phone"],
    [AUTH_REQUIRED_IDENTIFIERS_KEY, identifiers],
    [AUTH_DEFAULT_CALLING_CODE_KEY, "98"],
  ] as const) {
    await prisma.setting.create({
      data: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
    });
  }
}

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedShop();
  vi.clearAllMocks();
  desk = { cookie: (await asAdmin(app)).cookie! };
});

const create = (payload: Record<string, unknown>, headers = desk) =>
  app.inject({ method: "POST", url: "/admin/orders/drafts/customers", headers, payload });

/** Asks for a code for what the person typed, and sends it back. */
async function signIn(identifier: string) {
  mockNotify.notify.mockClear();
  const asked = await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { identifier },
  });
  expect(asked.statusCode, asked.body).toBe(200);
  const sent = mockNotify.notify.mock.calls.find(([event]) => event === "auth.otp_code_sms");
  const { code } = sent![1] as { code: string };
  return {
    sentTo: (sent![2] as { user: string }).user,
    code,
    verify: (typed = code) =>
      app.inject({
        method: "POST",
        url: "/auth/otp/verify",
        payload: { challengeId: asked.json().challengeId, code: typed },
      }),
  };
}

describe("a customer with a name and a phone, made at the desk", () => {
  it("🔴 is made, unproved, and the first sign-in by that phone finds it", async () => {
    await shopSignsInBy("phone");
    const made = await create({ firstName: "Sara", phone: TYPED });
    expect(made.statusCode, made.body).toBe(201);
    const { userId } = made.json().customer;
    expect(made.json().customer).toEqual({ userId, email: null, phone: PHONE });
    const read = () => prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await read()).toMatchObject({ phone: PHONE, phoneVerifiedAt: null, email: null });

    // A code that is not the one sent proves nothing and opens nothing.
    const attempt = await signIn("0912-123-4567");
    expect(attempt.sentTo).toBe(PHONE);
    const wrong = await attempt.verify(attempt.code === "000000" ? "111111" : "000000");
    expect(wrong.statusCode, wrong.body).toBe(400);
    expect(wrong.cookies).toHaveLength(0);
    expect((await read()).phoneVerifiedAt).toBeNull();

    const right = await attempt.verify();
    expect(right.statusCode, right.body).toBe(200);
    expect(right.json().user.id).toBe(userId);
    expect((await read()).phoneVerifiedAt).not.toBeNull();
    expect(await prisma.user.count({ where: { phone: { not: null } } })).toBe(1);
  });

  it("🔴 a number typed beside an email is kept as sign-in reads it, so no second account is made", async () => {
    await shopSignsInBy("email,phone");
    const made = await create({ email: "sara@example.test", phone: TYPED });
    expect(made.statusCode, made.body).toBe(201);
    const people = await prisma.user.count();
    const signedIn = await (await signIn(TYPED)).verify();
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    expect(signedIn.json().user.id).toBe(made.json().customer.userId);
    expect(await prisma.user.count()).toBe(people);
  });

  it("🔴 the draft takes the typed phone, and never the account's unproved one by itself", async () => {
    await shopSignsInBy("phone");
    const { userId } = (await create({ firstName: "Sara", phone: TYPED })).json().customer;
    const product = await makeProduct("phone-bag", 1000);
    const draft = (extra: Record<string, unknown>) =>
      app.inject({
        method: "POST",
        url: "/admin/orders/drafts",
        headers: desk,
        payload: { userId, lines: [{ productEntryId: product.id }], ...extra },
      });
    expect((await draft({})).json().error.key).toBe("order_desk.email_required");
    const opened = await draft({ phone: TYPED });
    expect(opened.statusCode, opened.body).toBe(201);
    expect(opened.json().order).toMatchObject({ email: null, phone: PHONE });
  });

  it("🔴 a number that has an account is said so, however it was written, and no second one is made", async () => {
    await shopSignsInBy("phone");
    await create({ firstName: "Sara", phone: TYPED });
    for (const phone of [PHONE, "۰۹۱۲۱۲۳۴۵۶۷"]) {
      const again = await create({ firstName: "Other", phone });
      expect(again.statusCode, again.body).toBe(409);
      expect(again.json().error.key).toBe("order_desk.phone_customer_exists");
      expect(again.json().error.message).toContain(PHONE);
    }
    expect(await prisma.user.count({ where: { phone: PHONE } })).toBe(1);
  });

  it("🔒 an operator of one organisation is told no more than that, and the question is recorded", async () => {
    await shopSignsInBy("phone");
    const { userId } = (await create({ firstName: "Sara", phone: TYPED })).json().customer;
    const org = await prisma.organization.create({ data: { key: "phone-org", name: "A" } });
    const operator = await asOperatorIn(app, org, ["order_desk:manage"]);

    const taken = await create({ phone: TYPED }, operator.headers);
    expect(taken.statusCode, taken.body).toBe(409);
    expect(taken.json().error.key).toBe("order_desk.phone_has_account");
    expect(taken.body).not.toContain(userId);
    const row = await prisma.auditLog.findFirstOrThrow({
      where: { action: "order_desk.customer_search" },
    });
    expect(row.metadata).toMatchObject({ query: TYPED, hits: 1, via: "create" });

    // Somebody nobody had: theirs to serve, by the number they typed.
    const made = await create({ firstName: "Reza", phone: "09351234567" }, operator.headers);
    expect(made.statusCode, made.body).toBe(201);
    const found = await app.inject({
      method: "GET",
      url: "/admin/orders/drafts/lookup/customers?q=Reza",
      headers: operator.headers,
    });
    expect(found.json().customers).toMatchObject([{ email: null, phone: "+989351234567" }]);
  });

  it.each([
    ["phone", { email: "sara@example.test" }, "account.phone_required"],
    ["email", { phone: TYPED }, "account.email_required"],
    ["email,phone", { phone: TYPED }, "account.email_required"],
    ["phone", {}, "account.phone_required"],
    ["phone", { phone: "12" }, "account.phone_invalid"],
  ])("where %s is required, %j is 422 %s", async (required, body, key) => {
    await shopSignsInBy(required);
    const before = await prisma.user.count();
    const res = await create({ firstName: "Sara", ...body });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.key).toBe(key);
    expect(await prisma.user.count()).toBe(before);
  });
});
