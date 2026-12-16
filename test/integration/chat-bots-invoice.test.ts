import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { asDeveloper } = await import("../helpers/actors.js");
const { bustCurrencyConfigCache } = await import("../../src/lib/cache/currency-cache.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { paymentsApi } = await import("../../src/modules/payments/public/index.js");
const { settle } = await import("../../src/services/payments/payment-settlement.service.js");
const { chatBotApi, ChatBotInvoiceError } =
  await import("../../src/modules/chat_bots/public/index.js");
const { setChatBotTransportForTests } = await import("../../src/services/chat-bots/transport.js");
const { chatBotInvoiceProvider } = await import("../../src/services/chat-bots/invoice.js");
const { closeChatBotQueue, drainChatBotQueue } =
  await import("../../src/services/chat-bots/queue.js");
const { processChatTurnJob } = await import("../../src/services/chat-bots/updates.js");
const { setChatWebhook } = await import("../../src/services/chat-bots/webhook-registration.js");
const { chatGreeterModule, greeter, resetGreeter } =
  await import("../fixtures/modules/chat-greeter/module.js");
const { applyInvoiceMigration, clearInvoices, createInvoice, findInvoice, payableInvoicesModule } =
  await import("../fixtures/modules/payable-invoices/module.js");
const {
  ANSWERS,
  BALE_TEST_WALLET_TOKEN,
  FIXTURE_PROVIDER_TOKEN,
  FIXTURE_TOKEN,
  UPDATES,
  recordedApi,
} = await import("../fixtures/chat-bots/recorded.js");

/**
 * The messenger's in-chat invoice, paid (M81 T81.16 AC14, AC15), for each
 * dialect: an attempt started through the payments module's own contract
 * (T81.8), the invoice shown, the messenger's question answered, and its
 * notice relayed to the one settlement. What is paid for is a fixture module's
 * invoice, which counts how often it was told it was paid.
 */
const MODULES = [
  "wallet",
  "payments",
  "chat_bots",
  payableInvoicesModule,
  chatGreeterModule,
] as const;
const WITH = composeUnits(selectModules([...MODULES]).units);
const api = recordedApi();
const METHOD = "pay_in_chat";

let app: FastifyInstance;
let operator: { cookie: string };

beforeAll(async () => {
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
  await applyInvoiceMigration();
}, 60_000);
afterAll(async () => {
  setChatBotTransportForTests(null);
  await closeChatBotQueue();
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  await clearInvoices();
  await drainChatBotQueue();
  api.reset();
  resetGreeter();
  setChatBotTransportForTests(api.transport);
  await prisma.currency.createMany({
    data: [
      { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
      { code: "IRR", name: "Rial", symbol: "﷼", minorUnit: 0 },
    ],
  });
  await bustCurrencyConfigCache();
  await setFeature("payments", true);
  await setFeature("chat_notifications", true);
  await setFeature("chat_bots", true);
  await prisma.paymentMethod.create({
    data: { key: METHOD, title: "Pay in the chat", providerKey: "chat_bot_invoice" },
  });
  operator = await asDeveloper(app);
});

type Dialect = "telegram" | "bale";
const CURRENCY = { telegram: "EUR", bale: "IRR" } as const;
const WALLET = { telegram: FIXTURE_PROVIDER_TOKEN, bale: BALE_TEST_WALLET_TOKEN } as const;
const AMOUNT = 250_000;

async function bot(dialect: Dialect, walletToken: string | null = WALLET[dialect]) {
  const res = await app.inject({
    method: "POST",
    url: "/admin/notifications/channels",
    headers: { cookie: operator.cookie },
    payload: {
      name: `${dialect} bot`,
      type: "CHAT_BOT_API",
      config: { dialect, token: FIXTURE_TOKEN, ...(walletToken ? { walletToken } : {}) },
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = (res.json() as { id: string }).id;
  api.reply("setWebhook", ANSWERS.done());
  await runInComposition(WITH, () => setChatWebhook(id, { baseUrl: "https://bot.example.test" }));
  const told = api.calls("setWebhook").at(-1)!.params as { url: string; secret_token?: string };
  const secret = dialect === "telegram" ? told.secret_token! : told.url.split("/").at(-1)!;
  // The detail and the row: the wallet token is as hidden as the bot's.
  expect(res.body).not.toContain(WALLET[dialect]);
  return { id, secret };
}

function post(dialect: Dialect, channel: { id: string; secret: string }, update: unknown) {
  return app.inject(
    dialect === "telegram"
      ? {
          method: "POST",
          url: `/webhooks/chat/${channel.id}`,
          headers: { "x-telegram-bot-api-secret-token": channel.secret },
          payload: update as object,
        }
      : {
          method: "POST",
          url: `/webhooks/chat/${channel.id}/${channel.secret}`,
          payload: update as object,
        },
  );
}

/** A person, an invoice they owe, and an open attempt to pay it in the chat. */
async function owing(dialect: Dialect, amountMinor = AMOUNT) {
  const user = await prisma.user.create({
    data: { email: `payer-${Date.now()}-${Math.random()}@example.test`, locale: "en" },
  });
  await prisma.externalIdentity.create({
    data: { userId: user.id, provider: dialect, subject: "5001", verifiedAt: new Date() },
  });
  const invoice = await createInvoice({
    userId: user.id,
    amountMinor,
    currencyCode: CURRENCY[dialect],
  });
  const session = await runInComposition(WITH, () =>
    paymentsApi.start({
      payable: { kind: "fixture_invoice", id: invoice.id },
      methodKey: METHOD,
      actor: { userId: user.id },
    }),
  );
  if (session.next.kind !== "relay")
    throw new Error("the in-chat invoice did not start as a relay");
  return { user, invoice, session, reference: session.next.reference };
}

const turn = (channelId: string) =>
  runInComposition(WITH, () => processChatTurnJob({ channelId, chatId: "5001" }));
const attempt = (id: string) =>
  prisma.paymentTransaction.findUniqueOrThrow({
    where: { id },
    select: { status: true, opsFlag: true, bankRef: true, amountMinor: true, currencyCode: true },
  });
const updates = () =>
  prisma.chatBotUpdate.findMany({
    orderBy: { updateId: "asc" },
    select: { updateId: true, kind: true, status: true, reason: true, detail: true, userId: true },
  });

describe.each(["telegram", "bale"] as const)("an invoice paid in a %s chat", (dialect) => {
  it("the attempt starts as a relay, and the invoice is shown for the attempt's own amount under the channel's payment token", async () => {
    const channel = await bot(dialect);
    const { session, reference } = await owing(dialect);
    expect(session).toMatchObject({
      status: "PENDING",
      amountMinor: AMOUNT,
      next: { kind: "relay" },
    });
    expect(reference).toBe(`cbi_${session.transactionId}`);

    await runInComposition(WITH, () =>
      chatBotApi(channel.id).sendInvoice({
        chatId: "5001",
        reference,
        title: "Invoice 12",
        description: "What you owe",
      }),
    );

    const [sent] = api.calls("sendInvoice");
    expect(sent!.params).toEqual({
      chat_id: "5001",
      title: "Invoice 12",
      description: "What you owe",
      payload: reference,
      provider_token: WALLET[dialect],
      // Bale has no currency parameter: the amount is rials.
      ...(dialect === "telegram" ? { currency: "EUR" } : {}),
      prices: [{ label: "Invoice 12", amount: AMOUNT }],
    });
  });

  it("an invoice is not shown for a reference nobody started, for a closed attempt, or without a payment token", async () => {
    const channel = await bot(dialect);
    const { session, reference } = await owing(dialect);
    const send = (ref: string, on = channel.id) =>
      runInComposition(WITH, () =>
        chatBotApi(on).sendInvoice({
          chatId: "5001",
          reference: ref,
          title: "t",
          description: "d",
        }),
      ).then(
        () => "sent",
        (error: unknown) => (error instanceof ChatBotInvoiceError ? error.reason : String(error)),
      );

    expect(await send("cbi_nobody")).toBe("unknown_reference");
    await prisma.paymentTransaction.update({
      where: { id: session.transactionId },
      data: { status: "CANCELLED" },
    });
    expect(await send(reference)).toBe("attempt_closed");
    expect(api.calls("sendInvoice")).toHaveLength(0);
  });

  it("AC15: the question before the payment is answered yes for an open attempt of that amount and currency, at once and with no chat's turn taken", async () => {
    const channel = await bot(dialect);
    const { reference, session } = await owing(dialect);
    api.reply("answerPreCheckoutQuery", ANSWERS.done());

    const res = await post(
      dialect,
      channel,
      UPDATES.preCheckout(dialect, 1, 5001, reference, AMOUNT),
    );

    expect(res.statusCode).toBe(200);
    // Answered inside the request: no job, no handler, nothing waiting.
    expect(api.calls("answerPreCheckoutQuery").map((call) => call.params)).toEqual([
      { pre_checkout_query_id: "pcq-1", ok: true },
    ]);
    expect(greeter.turns).toEqual([]);
    expect(await updates()).toEqual([
      {
        updateId: 1n,
        kind: "pre_checkout",
        status: "HANDLED",
        reason: "answered: may be paid",
        detail: null,
        userId: null,
      },
    ]);
    // A question is not a payment: nothing is settled by it.
    expect(await attempt(session.transactionId)).toMatchObject({ status: "PENDING" });
  });

  it("AC15: a question for an attempt that is closed, unknown, of another amount or another currency is answered no, and nothing is charged", async () => {
    const channel = await bot(dialect);
    const { reference, session, invoice } = await owing(dialect);
    api.reply("answerPreCheckoutQuery", ANSWERS.done());
    const otherCurrency = dialect === "telegram" ? "USD" : "EUR";

    await post(dialect, channel, UPDATES.preCheckout(dialect, 1, 5001, "cbi_unknown", AMOUNT));
    await post(dialect, channel, UPDATES.preCheckout(dialect, 2, 5001, reference, AMOUNT - 1));
    await post(
      dialect,
      channel,
      UPDATES.preCheckout(dialect, 3, 5001, reference, AMOUNT, otherCurrency),
    );
    await prisma.paymentTransaction.update({
      where: { id: session.transactionId },
      data: { status: "CANCELLED" },
    });
    await post(dialect, channel, UPDATES.preCheckout(dialect, 4, 5001, reference, AMOUNT));

    const answers = api.calls("answerPreCheckoutQuery").map((call) => call.params);
    expect(answers.map((answer) => answer.ok)).toEqual([false, false, false, false]);
    // Why, in the payer's own language as the messenger reports it.
    for (const answer of answers) {
      expect(answer.error_message).toBe(
        dialect === "bale"
          ? "این صورت‌حساب دیگر قابل پرداخت نیست. لطفاً صورت‌حساب تازه‌ای بخواهید."
          : "This invoice can no longer be paid. Please ask for a new one.",
      );
    }
    expect((await updates()).map((row) => row.reason)).toEqual([
      "answered: may not be paid",
      "answered: may not be paid",
      "answered: may not be paid",
      "answered: may not be paid",
    ]);
    expect(await attempt(session.transactionId)).toMatchObject({ status: "CANCELLED" });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
  });

  it("AC14: the paid notice settles the attempt once, in the one settlement, and the same notice again settles nothing more", async () => {
    const channel = await bot(dialect);
    const { reference, session, invoice, user } = await owing(dialect);
    api.reply("inquireTransaction", ANSWERS.transaction("paid", AMOUNT));
    const notice = UPDATES.paid(dialect, 5, 5001, reference, AMOUNT);

    expect((await post(dialect, channel, notice)).statusCode).toBe(200);
    // Received is not settled: the settlement is the worker's.
    expect(await attempt(session.transactionId)).toMatchObject({ status: "PENDING" });
    await turn(channel.id);

    expect(await attempt(session.transactionId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: null,
      bankRef: "track-5",
    });
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "PAID",
      paidCount: 1,
      paidTransactionId: session.transactionId,
      paidBy: "relay",
    });
    // Bale is asked what became of the charge before anything is credited;
    // Telegram has no such call, and none is made.
    expect(api.calls("inquireTransaction").map((call) => call.params)).toEqual(
      dialect === "bale" ? [{ transaction_id: "charge-5" }] : [],
    );
    expect(await updates()).toEqual([
      {
        updateId: 5n,
        kind: "payment",
        status: "HANDLED",
        reason: null,
        detail: null,
        userId: user.id,
      },
    ]);
    // The project's handler is told of a payment only after it settled.
    expect(greeter.turns.map((seen) => seen.kind)).toEqual(["payment"]);

    // The same update again: dropped by its id.
    await post(dialect, channel, notice);
    await turn(channel.id);
    // And the same notice under a NEW update id: relayed, and settled once.
    await post(dialect, channel, { ...notice, update_id: 6 });
    await turn(channel.id);

    expect(await findInvoice(invoice.id)).toMatchObject({ paidCount: 1 });
    expect((await updates()).map((row) => [row.updateId, row.status])).toEqual([
      [5n, "HANDLED"],
      [6n, "HANDLED"],
    ]);
    expect(await prisma.paymentTransaction.count({ where: { status: "CONFIRMED" } })).toBe(1);
  });

  it("AC14: a paid notice whose amount is not the open attempt's settles nothing, an operator is told, and the notice is kept", async () => {
    const channel = await bot(dialect);
    const { reference, session, invoice, user } = await owing(dialect);
    // The messenger itself confirms the smaller charge: the comparison that
    // refuses it is the settlement's, with the attempt.
    api.reply("inquireTransaction", ANSWERS.transaction("paid", 1));

    await post(dialect, channel, UPDATES.paid(dialect, 5, 5001, reference, 1));
    await turn(channel.id);

    expect(await attempt(session.transactionId)).toMatchObject({
      status: "PENDING",
      opsFlag: "payments.amount_mismatch",
    });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
    expect(await updates()).toEqual([
      {
        updateId: 5n,
        kind: "payment",
        status: "KEPT",
        reason: "the amount or the currency is not the payment attempt's",
        detail: {
          reference,
          amountMinor: 1,
          currencyCode: CURRENCY[dialect],
          chargeId: "charge-5",
          providerChargeId: "track-5",
        },
        userId: user.id,
      },
    ]);
    // A notice that settled nothing is not a payment the handler is told of.
    expect(greeter.turns).toEqual([]);
  });

  it("AC14: a paid notice in another currency than the open attempt's settles nothing", async () => {
    const channel = await bot(dialect);
    const { reference, session, invoice } = await owing(dialect);
    api.reply("inquireTransaction", ANSWERS.transaction("paid", AMOUNT));
    const otherCurrency = dialect === "telegram" ? "USD" : "EUR";

    await post(dialect, channel, UPDATES.paid(dialect, 5, 5001, reference, AMOUNT, otherCurrency));
    await turn(channel.id);

    expect(await attempt(session.transactionId)).toMatchObject({
      status: "PENDING",
      opsFlag: "payments.amount_mismatch",
    });
    expect(await findInvoice(invoice.id)).toMatchObject({ paidCount: 0 });
    expect((await updates())[0]).toMatchObject({ status: "KEPT" });
  });

  it("a paid notice that names no attempt settles nothing and is kept for an operator", async () => {
    const channel = await bot(dialect);
    const { session, invoice } = await owing(dialect);
    api.reply("inquireTransaction", ANSWERS.transaction("paid", AMOUNT));

    await post(dialect, channel, UPDATES.paid(dialect, 5, 5001, "cbi_nobody", AMOUNT));
    await turn(channel.id);

    expect((await updates()).map((row) => [row.status, row.reason])).toEqual([
      ["KEPT", "the payment notice names no payment attempt"],
    ]);
    expect(await attempt(session.transactionId)).toMatchObject({ status: "PENDING" });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
  });

  it("review P2 — a paid notice for an attempt that had been closed is the messenger's word that the money arrived: the attempt is confirmed and the record paid", async () => {
    const channel = await bot(dialect);
    const { reference, session, invoice } = await owing(dialect);
    api.reply("inquireTransaction", ANSWERS.transaction("paid", AMOUNT));
    // The payer withdrew the payment, and paid the invoice in the chat all the same.
    await runInComposition(WITH, () =>
      settle(session.transactionId, "CANCELLED", { source: "payer-cancelled" }),
    );
    expect(await attempt(session.transactionId)).toMatchObject({ status: "CANCELLED" });

    await post(dialect, channel, UPDATES.paid(dialect, 6, 5001, reference, AMOUNT));
    await turn(channel.id);

    expect(await attempt(session.transactionId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: null,
    });
    expect(
      await findInvoice(invoice.id),
      "the messenger took the money and the invoice is unpaid: the notice was dropped",
    ).toMatchObject({ status: "PAID", paidCount: 1 });
    expect((await updates()).map((row) => [row.status, row.reason])).toEqual([["HANDLED", null]]);
  });

  it("review P3 — one paid charge presented for a second open invoice of the same amount pays one: the second attempt is refused, marked `payments.charge_reused`, and the notice kept", async () => {
    const channel = await bot(dialect);
    const { reference, session, invoice, user } = await owing(dialect);
    // A second invoice of the same amount, with an open attempt of its own.
    const other = await createInvoice({
      userId: user.id,
      amountMinor: AMOUNT,
      currencyCode: CURRENCY[dialect],
    });
    const otherSession = await runInComposition(WITH, () =>
      paymentsApi.start({
        payable: { kind: "fixture_invoice", id: other.id },
        methodKey: METHOD,
        actor: { userId: user.id },
      }),
    );
    if (otherSession.next.kind !== "relay") throw new Error("the second invoice is not a relay");
    // Where the messenger can be asked, it says the charge is paid: of the
    // ONE charge, both times. That answer names no invoice.
    api.reply(
      "inquireTransaction",
      ANSWERS.transaction("paid", AMOUNT),
      ANSWERS.transaction("paid", AMOUNT),
    );

    await post(dialect, channel, UPDATES.paid(dialect, 5, 5001, reference, AMOUNT));
    await turn(channel.id);
    // The same charge (`charge-5`), named for the other invoice.
    const replayed = UPDATES.paid(dialect, 6, 5001, otherSession.next.reference, AMOUNT);
    replayed.message.successful_payment.telegram_payment_charge_id = "charge-5";
    await post(dialect, channel, replayed);
    await turn(channel.id);

    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: session.transactionId } }),
    ).toMatchObject({ status: "CONFIRMED", providerChargeId: "charge-5", opsFlag: null });
    expect(await attempt(otherSession.transactionId)).toMatchObject({
      status: "PENDING",
      opsFlag: "payments.charge_reused",
    });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "PAID", paidCount: 1 });
    expect(await findInvoice(other.id), "one charge paid two invoices").toMatchObject({
      status: "OPEN",
      paidCount: 0,
    });
    const kept = (await updates())[1];
    expect(kept).toMatchObject({ updateId: 6n, status: "KEPT" });
    expect(kept?.reason).toMatch(/charge-5 already paid another payment/);
  });

  it("review P2 — a second attempt of an invoice already paid in the chat is paid too: confirmed, marked for an operator, and the notice is kept with why", async () => {
    const channel = await bot(dialect);
    const { reference, session, invoice, user } = await owing(dialect);
    const again = await runInComposition(WITH, () =>
      paymentsApi.start({
        payable: { kind: "fixture_invoice", id: invoice.id },
        methodKey: METHOD,
        actor: { userId: user.id },
      }),
    );
    if (again.next.kind !== "relay") throw new Error("the second invoice did not start as a relay");
    api.reply(
      "inquireTransaction",
      ANSWERS.transaction("paid", AMOUNT),
      ANSWERS.transaction("paid", AMOUNT),
    );

    await post(dialect, channel, UPDATES.paid(dialect, 5, 5001, reference, AMOUNT));
    await turn(channel.id);
    await post(dialect, channel, UPDATES.paid(dialect, 6, 5001, again.next.reference, AMOUNT));
    await turn(channel.id);

    expect(await attempt(session.transactionId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: null,
    });
    // The messenger holds the second payment: CONFIRMED, and the operator's.
    expect(await attempt(again.transactionId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: "payments.not_applied",
    });
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "PAID",
      paidTransactionId: session.transactionId,
    });
    expect((await updates()).map((row) => [row.status, row.reason])).toEqual([
      ["HANDLED", null],
      ["KEPT", "The invoice was already paid by another payment."],
    ]);
  });
});

describe("what only Bale has: the charge is asked about before anything is credited", () => {
  it.each([
    ["is still pending", ANSWERS.transaction("pending", AMOUNT)],
    ["failed", ANSWERS.transaction("failed", AMOUNT)],
    ["was rejected by the bot", ANSWERS.transaction("rejected", AMOUNT)],
    ["is paid, for another amount than the notice says", ANSWERS.transaction("paid", AMOUNT - 1)],
  ])(
    "AC14: a notice whose charge Bale says %s settles nothing and is kept",
    async (_what, answer) => {
      const channel = await bot("bale");
      const { reference, session, invoice } = await owing("bale");
      api.reply("inquireTransaction", answer);

      await post("bale", channel, UPDATES.paid("bale", 5, 5001, reference, AMOUNT));
      await turn(channel.id);

      expect(await attempt(session.transactionId)).toMatchObject({
        status: "PENDING",
        opsFlag: null,
      });
      expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
      expect((await updates())[0]).toMatchObject({
        status: "KEPT",
        reason: "the messenger does not say the charge is paid for the notice's amount",
      });
    },
  );

  it("where Bale cannot be asked right now, the notice waits and is tried again: nothing is settled on its word alone", async () => {
    const channel = await bot("bale");
    const { reference, session, invoice } = await owing("bale");
    api.reply("inquireTransaction", ANSWERS.unavailable(), ANSWERS.transaction("paid", AMOUNT));

    await post("bale", channel, UPDATES.paid("bale", 5, 5001, reference, AMOUNT));
    expect(await turn(channel.id)).toBe("waiting");
    expect(await attempt(session.transactionId)).toMatchObject({ status: "PENDING" });
    expect((await updates())[0]).toMatchObject({ status: "PENDING" });

    await prisma.chatBotUpdate.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1) } });
    await turn(channel.id);
    expect(await attempt(session.transactionId)).toMatchObject({ status: "CONFIRMED" });
    expect(await findInvoice(invoice.id)).toMatchObject({ paidCount: 1 });
  });

  it("an invoice in a currency Bale's wallet does not take is refused before the messenger is asked", async () => {
    const channel = await bot("bale");
    const user = await prisma.user.create({ data: { email: "eur@example.test", locale: "en" } });
    const invoice = await createInvoice({ userId: user.id, amountMinor: 500, currencyCode: "EUR" });
    const session = await runInComposition(WITH, () =>
      paymentsApi.start({
        payable: { kind: "fixture_invoice", id: invoice.id },
        methodKey: METHOD,
        actor: { userId: user.id },
      }),
    );
    const reference = session.next.kind === "relay" ? session.next.reference : "";
    await expect(
      runInComposition(WITH, () =>
        chatBotApi(channel.id).sendInvoice({
          chatId: "5001",
          reference,
          title: "t",
          description: "d",
        }),
      ),
    ).rejects.toMatchObject({ reason: "currency_unsupported" });
    expect(api.calls("sendInvoice")).toHaveLength(0);
  });
});

describe("the provider, on the payments module's port", () => {
  it("moves no money itself, keeps no mandate, and says before it is asked that it cannot refund", async () => {
    expect(chatBotInvoiceProvider).toMatchObject({
      key: "chat_bot_invoice",
      supportsRefund: false,
      supportsMandates: false,
    });
    await expect(
      chatBotInvoiceProvider.refund({ providerRef: "cbi_x", currencyCode: "IRR" }),
    ).rejects.toMatchObject({ messageKey: "chat_bots.invoice.refund_unsupported" });
  });

  it("a channel with no payment token shows no invoice", async () => {
    const channel = await bot("bale", null);
    const { reference } = await owing("bale");
    await expect(
      runInComposition(WITH, () =>
        chatBotApi(channel.id).sendInvoice({
          chatId: "5001",
          reference,
          title: "t",
          description: "d",
        }),
      ),
    ).rejects.toMatchObject({ reason: "no_wallet_token" });
  });
});
