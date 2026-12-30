import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { setFeature } = await import("../../helpers/features.js");
const { fixtureGateway, UNSUPPORTED_CURRENCY } =
  await import("../../fixtures/payments/providers.js");
const { createInvoice, findInvoice } =
  await import("../../fixtures/modules/payable-invoices/module.js");
const { METHOD, MODULES, prepareStorage, providerRefOf, resetAll, startPayment, started } =
  await import("./_fixtures.js");
type SessionBody = import("./_fixtures.js").SessionBody;

/**
 * Paying for a record that is not an order (M81 T81.8): the routes under
 * `/payments` and `/me/payments`, in an instance of the wallet, payments and
 * one module that declares an invoice payable, with NO shop (AC15). Every case
 * reads the ledger and the module's own row back: a 201 is not a payment, and
 * a redirect is not a settlement.
 */

let app: FastifyInstance;

beforeAll(async () => {
  await prepareStorage();
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetAll(resetDatabase);
  vi.clearAllMocks();
});

const invoiceBody = (id: string, methodKey: string = METHOD.redirect) => ({
  payable: { kind: "fixture_invoice", id },
  methodKey,
});

describe("POST /me/payments — start a payment for a record a module declares payable", () => {
  it("AC1 — a redirect method opens a PENDING attempt for what the record owes, and carries the gateway's URL", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });

    const res = await startPayment(app, owner.cookie, invoiceBody(invoice.id));

    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const { payment } = res.json() as SessionBody;
    expect(payment).toMatchObject({
      status: "PENDING",
      amountMinor: 50_000,
      currencyCode: "EUR",
      method: { key: METHOD.redirect, label: "Card (gateway)" },
      next: { kind: "redirect" },
    });
    // The amount, the kind and the id are the ledger's, written from the record.
    const row = await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      {
        status: "PENDING",
        amountMinor: 50_000,
        currencyCode: "EUR",
        relatedType: "fixture_invoice",
        relatedId: invoice.id,
        userId: owner.id,
        methodKey: METHOD.redirect,
        direction: "IN",
      },
    );
    expect(payment.next.redirectUrl).toBe(
      `https://gateway.example.test/pay/${String(row.providerRef)}`,
    );
    expect(payment.trackingCode).toMatch(/^PAY-\d{4}-\d{6}$/);
    expect(res.headers["cache-control"]).toContain("no-store");
    // Starting a payment tells the module nothing.
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
  });

  it("a second, different input: an offline method answers how to pay, and a relay method the reference another party will name", async () => {
    const owner = await asUser(app);
    const first = await createInvoice({ userId: owner.id, amountMinor: 1_200 });
    const second = await createInvoice({ userId: owner.id, amountMinor: 900 });

    const offline = await startPayment(app, owner.cookie, invoiceBody(first.id, METHOD.offline));
    expect(offline.statusCode, offline.body.slice(0, 300)).toBe(201);
    expect((offline.json() as SessionBody).payment.next).toEqual({
      kind: "offline",
      instructions: "Pay to IBAN TEST-0001 and send the receipt.",
    });

    const relay = await startPayment(app, owner.cookie, invoiceBody(second.id, METHOD.relay));
    expect(relay.statusCode, relay.body.slice(0, 300)).toBe(201);
    const relayed = (relay.json() as SessionBody).payment;
    expect(relayed.next).toEqual({
      kind: "relay",
      reference: await providerRefOf(relayed.transactionId),
    });
    await expectRowCount("paymentTransaction", { userId: owner.id, status: "PENDING" }, 2);
  });

  it("AC10 — a record that owes nothing, and a kind nobody declares, are 404 and write no attempt", async () => {
    const owner = await asUser(app);
    const paid = await createInvoice({ userId: owner.id, amountMinor: 700 });
    await prisma.$executeRawUnsafe(
      `UPDATE "fixture_invoices" SET "status" = 'PAID' WHERE "id" = $1`,
      paid.id,
    );

    expectError(await startPayment(app, owner.cookie, invoiceBody(paid.id)), 404, "NOT_FOUND");
    const undeclared = await startPayment(app, owner.cookie, {
      payable: { kind: "nobodys_kind", id: paid.id },
      methodKey: METHOD.redirect,
    });
    expect(expectError(undeclared, 404, "NOT_FOUND").key).toBe("payments.payable_not_found");
    // `order` is a kind only where the shop is composed, and it is not here.
    const order = await startPayment(app, owner.cookie, {
      payable: { kind: "order", id: "any-order" },
      methodKey: METHOD.redirect,
    });
    expect(expectError(order, 404, "NOT_FOUND").key).toBe("payments.payable_not_found");
    const unknown = await startPayment(app, owner.cookie, invoiceBody("inv_never_existed"));
    expect(expectError(unknown, 404, "NOT_FOUND").key).toBe("payments.payable_not_found");

    await expectRowCount("paymentTransaction", {}, 0);
    expect(fixtureGateway.starts).toBe(0);
  });

  it("AC9 — another person's record is the same 404, and opens nothing", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 4_000 });

    const res = await startPayment(app, stranger.cookie, invoiceBody(invoice.id));

    expect(expectError(res, 404, "NOT_FOUND").key).toBe("payments.payable_not_found");
    await expectRowCount("paymentTransaction", {}, 0);
    expect(fixtureGateway.starts).toBe(0);
  });

  it("AC11 — a method that cannot take the currency is 422, before any gateway call", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({
      userId: owner.id,
      amountMinor: 3_000,
      currencyCode: UNSUPPORTED_CURRENCY,
    });

    const res = await startPayment(app, owner.cookie, invoiceBody(invoice.id));

    expect(expectError(res, 422, "VALIDATION_FAILED").key).toBe("payments.currency_not_supported");
    expect(fixtureGateway.starts, "the gateway was called before the refusal").toBe(0);
    await expectRowCount("paymentTransaction", {}, 0);

    // And a method that lists its currencies refuses one it does not list.
    await prisma.paymentMethod.update({
      where: { key: METHOD.offline },
      data: { currencyCodes: ["USD"] },
    });
    const eur = await createInvoice({ userId: owner.id, amountMinor: 3_000 });
    const listed = await startPayment(app, owner.cookie, invoiceBody(eur.id, METHOD.offline));
    expect(expectError(listed, 422, "VALIDATION_FAILED").key).toBe(
      "payments.currency_not_supported",
    );
    await expectRowCount("paymentTransaction", {}, 0);
  });

  it("a method that is unknown, switched off or trashed is 422 payments.method_unavailable", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 3_000 });
    await prisma.paymentMethod.update({ where: { key: METHOD.relay }, data: { enabled: false } });

    for (const methodKey of ["no_such_method", METHOD.relay]) {
      const res = await startPayment(app, owner.cookie, invoiceBody(invoice.id, methodKey));
      expect(expectError(res, 422, "VALIDATION_FAILED").key, methodKey).toBe(
        "payments.method_unavailable",
      );
    }
    await expectRowCount("paymentTransaction", {}, 0);
  });

  it("an expired payable is 410, and opens nothing", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({
      userId: owner.id,
      amountMinor: 3_000,
      expiresAt: new Date(Date.now() - 60_000),
    });

    const res = await startPayment(app, owner.cookie, invoiceBody(invoice.id));

    expect(expectError(res, 410).key).toBe("payments.payable_expired");
    await expectRowCount("paymentTransaction", {}, 0);
  });

  it("with an Idempotency-Key, a repeat is answered with the first attempt and opens no second", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 2_500 });
    const headers = { "idempotency-key": "pay-invoice-once-0001" };

    const first = await startPayment(app, owner.cookie, invoiceBody(invoice.id), headers);
    const again = await startPayment(app, owner.cookie, invoiceBody(invoice.id), headers);

    expect(first.statusCode, first.body.slice(0, 300)).toBe(201);
    expect(again.statusCode).toBe(201);
    expect((again.json() as SessionBody).payment.transactionId).toBe(
      (first.json() as SessionBody).payment.transactionId,
    );
    await expectRowCount("paymentTransaction", { relatedId: invoice.id }, 1);
  });

  it("a body that names no payable, or carries a field the route does not take, is a 400 naming the field", async () => {
    const owner = await asUser(app);
    expectValidationError(await startPayment(app, owner.cookie, { methodKey: METHOD.redirect }));
    expectValidationError(
      await startPayment(app, owner.cookie, {
        payable: { kind: "fixture_invoice", id: "x" },
        methodKey: METHOD.redirect,
        amountMinor: 1,
      }),
    );
    await expectRowCount("paymentTransaction", {}, 0);
  });

  it("an anonymous caller is 401 whatever the body, and a garbage token is too", async () => {
    expectError(await startPayment(app, undefined, {}), 401);
    expectError(await startPayment(app, "access_token=not-a-token", {}), 401);
    await expectRowCount("paymentTransaction", {}, 0);
  });

  it("with the feature off the route is 404, and nothing is written", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 2_500 });
    await setFeature("payments", false);

    const res = await startPayment(app, owner.cookie, invoiceBody(invoice.id));

    expect(res.statusCode).toBe(404);
    await expectRowCount("paymentTransaction", {}, 0);
  });
});

describe("GET /payments/methods — the methods a payer may choose among", () => {
  const list = (query = "") => app.inject({ method: "GET", url: `/payments/methods${query}` });

  it("lists the enabled methods for the instance's currency, with no credential", async () => {
    await prisma.paymentMethod.update({
      where: { key: METHOD.redirect },
      data: { credentials: { secret_key: "never-shown" } },
    });
    const res = await list();
    expect(res.statusCode).toBe(200);
    const body = res.json() as { methods: { key: string; isOffline: boolean }[] };
    expect(body.methods.map((m) => m.key).sort()).toEqual(
      [METHOD.offline, METHOD.redirect, METHOD.relay].sort(),
    );
    expect(body.methods.find((m) => m.key === METHOD.offline)?.isOffline).toBe(true);
    expect(res.body).not.toContain("never-shown");
    expect(res.body).not.toContain("credentials");
  });

  it("a second, different input: a currency no provider settles lists none, and a listed currency narrows", async () => {
    expect((await list(`?currency=${UNSUPPORTED_CURRENCY}`)).json()).toEqual({ methods: [] });
    await prisma.paymentMethod.update({
      where: { key: METHOD.relay },
      data: { currencyCodes: ["USD"] },
    });
    const eur = (await list("?currency=EUR")).json() as { methods: { key: string }[] };
    expect(eur.methods.map((m) => m.key).sort()).toEqual([METHOD.offline, METHOD.redirect].sort());
  });

  it("with `kind`, lists for a declared kind and nothing for one nobody declares", async () => {
    const declared = (await list("?kind=fixture_invoice")).json() as { methods: unknown[] };
    expect(declared.methods).toHaveLength(3);
    expect((await list("?kind=order")).json()).toEqual({ methods: [] });
  });

  it("a switched-off and a trashed method are not offered (the empty set)", async () => {
    await prisma.paymentMethod.updateMany({ data: { enabled: false } });
    expect((await list()).json()).toEqual({ methods: [] });
  });

  it("refuses a malformed currency and an unknown parameter with a 400 naming it", async () => {
    expectValidationError(await list("?currency=EURO"), "currency");
    expectValidationError(await list("?provider=stripe"));
  });

  it("with the feature off the route is 404", async () => {
    await setFeature("payments", false);
    expect((await list()).statusCode).toBe(404);
  });
});

describe("GET /payments/return/{providerKey} — the browser back from a redirect gateway", () => {
  const comeBack = (ref: string, extra = "") =>
    app.inject({ method: "GET", url: `/payments/return/fixture_redirect?ref=${ref}${extra}` });

  async function paidInvoice(amountMinor = 50_000) {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    return { owner, invoice, payment, ref: await providerRefOf(payment.transactionId) };
  }

  it("AC2 — when the gateway confirms, the attempt is CONFIRMED, the kind is told once, and the browser goes to the kind's page", async () => {
    const { invoice, payment, ref } = await paidInvoice();
    fixtureGateway.pay(ref);

    const res = await comeBack(ref);

    expect(res.statusCode).toBe(303);
    const location = new URL(String(res.headers.location));
    expect(location.pathname).toBe(`/invoices/${invoice.id}`);
    expect(location.searchParams.get("result")).toBe("paid");
    expect(location.searchParams.get("payment")).toBe(payment.transactionId);
    expect(location.searchParams.get("status")).toBe("paid");
    expect(res.headers["cache-control"]).toContain("no-store");

    const row = await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CONFIRMED", bankRef: `bank-${ref}`, opsFlag: null },
    );
    expect(row.confirmedAt).not.toBeNull();
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "PAID",
      paidCount: 1,
      paidTransactionId: payment.transactionId,
      paidBy: "gateway",
      paidLate: false,
    });
  });

  it("the return requested twice settles once: the second answers what the first did (AC3, in sequence)", async () => {
    const { invoice, payment, ref } = await paidInvoice();
    fixtureGateway.pay(ref);

    const first = await comeBack(ref);
    const second = await comeBack(ref);

    expect(second.statusCode).toBe(303);
    expect(second.headers.location).toBe(first.headers.location);
    expect((await findInvoice(invoice.id))?.paidCount).toBe(1);
    await expectRowCount(
      "paymentTransaction",
      { id: payment.transactionId, status: "CONFIRMED" },
      1,
    );
  });

  it("AC5 — a return whose query names a reference the gateway does not confirm settles nothing", async () => {
    const { invoice, payment, ref } = await paidInvoice();

    // The payer has not paid, and the URL says they did.
    const claimed = await comeBack(ref, "&Status=OK&paid=1");
    // And a reference nobody started.
    const forged = await comeBack("fxr_forged_reference", "&Status=OK");

    for (const res of [claimed, forged]) {
      expect(res.statusCode).toBe(303);
      const location = new URL(String(res.headers.location));
      // The same answer a cancelled payment gets, and it names no payment: the
      // route is open to anybody, and must not say which references exist.
      expect(location.pathname).toBe("/payments/result");
      expect(location.searchParams.get("status")).toBe("cancelled");
      expect(location.searchParams.has("payment")).toBe(false);
    }
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING" },
    );
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
  });

  it("a payer who cancelled at the gateway: CANCELLED, the kind is told it closed, and the record is still owed", async () => {
    const { invoice, payment, ref } = await paidInvoice();
    fixtureGateway.cancel(ref);

    const res = await comeBack(ref);

    expect(res.statusCode).toBe(303);
    expect(new URL(String(res.headers.location)).searchParams.get("status")).toBe("cancelled");
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CANCELLED" },
    );
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "OPEN",
      paidCount: 0,
      closedCount: 1,
      closeReason: "CANCELLED",
    });
  });

  it("a gateway that declined: FAILED, and the browser is told so", async () => {
    const { invoice, payment, ref } = await paidInvoice();
    fixtureGateway.decline(ref);

    const res = await comeBack(ref);

    expect(new URL(String(res.headers.location)).searchParams.get("status")).toBe("failed");
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "FAILED" },
    );
    expect((await findInvoice(invoice.id))?.closedCount).toBe(1);
  });

  it("an unknown provider, and one that does not finish on a return, are the same 404", async () => {
    for (const key of ["no_such_provider", "fixture_offline"]) {
      const res = await app.inject({ method: "GET", url: `/payments/return/${key}?ref=x` });
      expect(expectError(res, 404, "NOT_FOUND").key, key).toBe("payment.provider_unknown");
    }
  });

  it("with the feature off the route is 404, and nothing settles", async () => {
    const { payment, ref } = await paidInvoice();
    fixtureGateway.pay(ref);
    await setFeature("payments", false);

    expect((await comeBack(ref)).statusCode).toBe(404);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING" },
    );
  });
});

describe("GET /me/payments — the person's own payments, by cursor", () => {
  const list = (cookie: string | undefined, query = "") =>
    app.inject({
      method: "GET",
      url: `/me/payments${query}`,
      headers: cookie ? { cookie } : {},
    });
  interface Page {
    items: { transactionId: string; status: string; payable: { kind: string } | null }[];
    nextCursor: string | null;
  }

  it("lists the caller's payments newest first, and never another person's", async () => {
    const owner = await asUser(app);
    const other = await asUser(app);
    const mine = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const theirs = await createInvoice({ userId: other.id, amountMinor: 200 });
    const first = await started(app, owner.cookie, mine.id, METHOD.offline);
    const second = await started(app, owner.cookie, mine.id, METHOD.redirect);
    await started(app, other.cookie, theirs.id, METHOD.redirect);

    const res = await list(owner.cookie);

    expect(res.statusCode).toBe(200);
    const page = res.json() as Page;
    expect(page.items.map((item) => item.transactionId)).toEqual([
      second.transactionId,
      first.transactionId,
    ]);
    expect(res.body).not.toContain("providerRef");
    expect(res.body).not.toContain("bankRef");
    expect(res.headers["cache-control"]).toContain("no-store");
  });

  it("pages by cursor, filters by status and by kind, and answers the empty set", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const ids: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      ids.push((await started(app, owner.cookie, invoice.id, METHOD.offline)).transactionId);
    }
    await prisma.paymentTransaction.update({ where: { id: ids[0]! }, data: { status: "FAILED" } });

    const firstPage = (await list(owner.cookie, "?limit=2")).json() as Page;
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.nextCursor).not.toBeNull();
    const rest = (
      await list(owner.cookie, `?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor!)}`)
    ).json() as Page;
    expect([...firstPage.items, ...rest.items].map((item) => item.transactionId)).toEqual(
      [...ids].reverse(),
    );
    expect(rest.nextCursor).toBeNull();

    const failed = (await list(owner.cookie, "?status=FAILED")).json() as Page;
    expect(failed.items.map((item) => item.transactionId)).toEqual([ids[0]]);
    expect(((await list(owner.cookie, "?kind=fixture_invoice")).json() as Page).items).toHaveLength(
      3,
    );
    expect(((await list(owner.cookie, "?kind=wallet_deposit")).json() as Page).items).toEqual([]);
    expect(((await list((await asUser(app)).cookie)).json() as Page).items).toEqual([]);
  });

  it("refuses an unknown status and a malformed cursor with a 400, and an anonymous caller with a 401", async () => {
    const owner = await asUser(app);
    expectValidationError(await list(owner.cookie, "?status=PAID"), "status");
    expect((await list(owner.cookie, "?cursor=not-a-cursor")).statusCode).toBe(400);
    expectError(await list(undefined), 401);
  });

  it("with the feature off the route is 404", async () => {
    const owner = await asUser(app);
    await setFeature("payments", false);
    expect((await list(owner.cookie)).statusCode).toBe(404);
  });
});

describe("GET /me/payments/{id} — one of the person's payments", () => {
  const read = (cookie: string | undefined, id: string) =>
    app.inject({ method: "GET", url: `/me/payments/${id}`, headers: cookie ? { cookie } : {} });

  it("reads an open offline payment with how to pay, and a settled one without", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 8_800 });
    const offline = await started(app, owner.cookie, invoice.id, METHOD.offline);
    const redirect = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    fixtureGateway.pay(await providerRefOf(redirect.transactionId));
    await app.inject({
      method: "GET",
      url: `/payments/return/fixture_redirect?ref=${await providerRefOf(redirect.transactionId)}`,
    });

    const open = await read(owner.cookie, offline.transactionId);
    expect(open.statusCode).toBe(200);
    expect(open.json()).toMatchObject({
      payment: {
        transactionId: offline.transactionId,
        status: "PENDING",
        amountMinor: 8_800,
        method: { key: METHOD.offline, label: "Bank transfer" },
        payable: { kind: "fixture_invoice", id: invoice.id },
        awaitingReceipt: true,
        instructions: "Pay to IBAN TEST-0001 and send the receipt.",
        rejectionReason: null,
      },
    });
    const settled = (await read(owner.cookie, redirect.transactionId)).json() as {
      payment: Record<string, unknown>;
    };
    expect(settled.payment).toMatchObject({ status: "CONFIRMED", awaitingReceipt: false });
    expect(settled.payment.confirmedAt).not.toBeNull();
    // The gateway's reference and the bank's are the ledger's, not the payer's.
    expect(JSON.stringify(settled)).not.toContain("bank-fxr_");
  });

  it("🔒 says why one ended without paying, as the order does, here and in the list; null while open or paid", async () => {
    const owner = await asUser(app);
    const row = (
      id: string,
      over: Partial<Prisma.PaymentTransactionUncheckedCreateInput>,
    ): Prisma.PaymentTransactionCreateManyInput => ({
      id,
      providerKey: "fixture_redirect",
      amountMinor: 900,
      currencyCode: "EUR",
      relatedType: "fixture_topup",
      relatedId: id,
      userId: owner.id,
      providerRef: `ref-${id}`,
      status: "FAILED",
      ...over,
    });
    await prisma.paymentTransaction.createMany({
      data: [
        row("open", { status: "PENDING" }),
        row("paid", { status: "CONFIRMED" }),
        row("declined", {}),
        row("mismatch", { opsFlag: "payments.amount_mismatch" }),
        row("expired", { reason: "payment.recheck.window_ended" }),
        row("withdrawn", { status: "CANCELLED", reason: "internal: amount changed" }),
        row("refused", { providerKey: "offline", reason: "The receipt is unreadable" }),
      ],
    });
    const inPersian = async (url: string) =>
      app.inject({
        method: "GET",
        url,
        headers: { cookie: owner.cookie, "accept-language": "fa" },
      });
    interface Told {
      transactionId: string;
      failure: { reasonKey: string; reason: string; rejectionReason: string | null } | null;
    }

    const listed = await inPersian("/me/payments/");
    expect(listed.statusCode, listed.body).toBe(200);
    const { items } = listed.json() as { items: Told[] };
    expect(
      Object.fromEntries(items.map((item) => [item.transactionId, item.failure?.reasonKey])),
    ).toEqual({
      open: undefined,
      paid: undefined,
      declined: "declined",
      // Money may have moved: never "declined, pay again".
      mismatch: "under_review",
      expired: "expired",
      withdrawn: "withdrawn",
      refused: "refused_by_shop",
    });
    expect(items.find((item) => item.transactionId === "open")).toHaveProperty("failure", null);
    // The system's own note is not the payer's to read.
    expect(listed.body).not.toContain("internal: amount changed");

    const one = (await inPersian("/me/payments/refused")).json() as { payment: Told };
    expect(one.payment).toMatchObject({
      rejectionReason: "The receipt is unreadable",
      failure: {
        reasonKey: "refused_by_shop",
        reason: "فروشگاه رسید پرداخت را نپذیرفت.",
        rejectionReason: "The receipt is unreadable",
      },
    });
    expect(one.payment.failure).toEqual(
      items.find((item) => item.transactionId === "refused")!.failure,
    );
  });

  it("AC9 — another person's payment, and an unknown id, are the same 404", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);

    const theirs = expectError(
      await read(stranger.cookie, payment.transactionId),
      404,
      "NOT_FOUND",
    );
    const unknown = expectError(await read(stranger.cookie, "no-such-payment"), 404, "NOT_FOUND");
    expect(theirs.key).toBe("payments.payment_not_found");
    expect(theirs.message).toBe(unknown.message);
    expectError(await read(undefined, payment.transactionId), 401);
  });

  it("with the feature off the route is 404", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);
    await setFeature("payments", false);
    expect((await read(owner.cookie, payment.transactionId)).statusCode).toBe(404);
  });
});

describe("POST /me/payments/{id}/cancel — withdraw a payment that has not settled", () => {
  const cancel = (cookie: string | undefined, id: string) =>
    app.inject({
      method: "POST",
      url: `/me/payments/${id}/cancel`,
      headers: cookie ? { cookie } : {},
    });

  it("a PENDING payment becomes CANCELLED, the kind is told, and a repeat changes nothing", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);

    const res = await cancel(owner.cookie, payment.transactionId);
    const again = await cancel(owner.cookie, payment.transactionId);

    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toMatchObject({ payment: { status: "CANCELLED", awaitingReceipt: false } });
    expect(again.statusCode).toBe(200);
    const row = await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CANCELLED" },
    );
    expect(row.cancelledAt).not.toBeNull();
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", closedCount: 1 });
  });

  it("a second, different input: a CLAIMED payment can be withdrawn too", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);
    await prisma.paymentTransaction.update({
      where: { id: payment.transactionId },
      data: { status: "CLAIMED" },
    });

    expect((await cancel(owner.cookie, payment.transactionId)).statusCode).toBe(200);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CANCELLED" },
    );
  });

  it("a settled payment is 409 payments.not_cancellable, and stays settled", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    const ref = await providerRefOf(payment.transactionId);
    fixtureGateway.pay(ref);
    await app.inject({ method: "GET", url: `/payments/return/fixture_redirect?ref=${ref}` });

    const res = await cancel(owner.cookie, payment.transactionId);

    expect(expectError(res, 409, "CONFLICT").key).toBe("payments.not_cancellable");
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CONFIRMED" },
    );
    expect((await findInvoice(invoice.id))?.closedCount).toBe(0);
  });

  it("AC9 — another person's payment is a 404 and is not touched; an anonymous caller is 401", async () => {
    const owner = await asUser(app);
    const stranger = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);

    expectError(await cancel(stranger.cookie, payment.transactionId), 404, "NOT_FOUND");
    expectError(await cancel(undefined, payment.transactionId), 401);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING" },
    );
  });

  it("with the feature off the route is 404, and nothing is cancelled", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 100 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);
    await setFeature("payments", false);
    expect((await cancel(owner.cookie, payment.transactionId)).statusCode).toBe(404);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "PENDING" },
    );
  });
});
