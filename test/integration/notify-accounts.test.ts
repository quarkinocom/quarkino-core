import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as ReturnType<typeof makeQueueMocks>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { syncReferenceData } = await import("../../src/data/reference/sync.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { MODULES } = await import("../../src/modules/index.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { accountRecipient, notify, NO_MARKETING_CONSENT } =
  await import("../../src/services/notifications/notify.js");
const { encryptSecret } = await import("../../src/lib/crypto/secret-box.js");
const { FIXTURE_CHAT_TYPE, FIXTURE_PINGED, MESSENGER, fixtureMessengerModule } =
  await import("../fixtures/modules/fixture-messenger/module.js");

/**
 * A recipient named by ACCOUNT, not by address (M81 T81.17).
 *
 * `notify()` named everybody by an address, and found an account from it. An
 * account that started from an outside identity (M81 T81.11) has neither an
 * email address nor a phone number, so nothing could name it, and the one
 * kind that reaches it without either, a chat, could not be used to. `accounts`
 * names it by id, and each kind takes from the account the address it can
 * deliver to.
 *
 * What must not change is what a recipient is asked: preferences and consent
 * are the same questions, of the same functions, and the same person named
 * both ways is one message.
 */
const UNITS = [...MODULES.modules, fixtureMessengerModule];
const COMPOSED = composeUnits(selectModules(UNITS).units);
const send: typeof notify = (...args) => runInComposition(COMPOSED, () => notify(...args));

const WELCOME = "account.welcome";
const CODE = "account.phone_change_confirm";
const MARKETING = "customer.dormant_reminder";

type Job = { to: string; channelKind: string };
const jobs = (): Job[] =>
  queues.notificationDeliveryQueue.add.mock.calls.map((call) => call[1] as Job);
const deliveries = (eventKey: string) =>
  prisma.notificationDelivery.findMany({
    where: { eventKey },
    orderBy: { createdAt: "asc" },
    select: { status: true, recipient: true, channelKind: true, error: true, userId: true },
  });

let app: FastifyInstance;
let n = 0;

beforeAll(async () => {
  app = await buildApp({ modules: UNITS });
  await app.ready();
}, 120_000);
afterAll(async () => {
  await app.close();
  await resetDatabase();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await syncReferenceData(prisma, {
    modules: UNITS,
    only: ["notifications.events", "notifications.routes", "notifications.templates"],
  });
  await setFeature("sms_notifications", true);
  await setFeature("chat_notifications", true);
  await prisma.notificationChannel.createMany({
    data: [
      { name: "Twilio", type: "SMS_TWILIO", isActive: true, isDefault: true, config: {} },
      {
        name: "SMTP",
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
      {
        name: "Fixture bot",
        type: FIXTURE_CHAT_TYPE,
        isActive: true,
        config: { identityProvider: MESSENGER.key },
      },
    ],
  });
});

const email = () => `named-${process.pid}-${++n}@example.test`;

describe("a recipient named by account", () => {
  it("an account with neither an email address nor a phone number is reached by a kind that needs none", async () => {
    const account = await prisma.user.create({ data: { locale: "en" } });
    await prisma.externalIdentity.create({
      data: { userId: account.id, provider: MESSENGER.key, subject: "s-1", verifiedAt: new Date() },
    });

    const outcome = await send(FIXTURE_PINGED, { what: "the release" }, { accounts: account.id });

    expect(outcome).toMatchObject({ accepted: 1, skipped: [] });
    // A chat delivery holds the account; the worker finds the subject per channel.
    expect(jobs()).toMatchObject([{ to: account.id, channelKind: "chat" }]);
    expect(await deliveries(FIXTURE_PINGED)).toEqual([
      {
        status: "QUEUED",
        recipient: account.id,
        channelKind: "chat",
        error: null,
        userId: account.id,
      },
    ]);
  });

  it("each kind takes the address of its own shape from the account: the email address, and the phone number", async () => {
    const account = await prisma.user.create({
      data: { email: email(), phone: "+393401234567", locale: "en" },
    });

    await send(WELCOME, { firstName: "Maya" }, { accounts: [account.id] });
    await send(
      CODE,
      { firstName: "Maya", code: "123456", expiresAt: "soon" },
      { accounts: account.id },
    );

    expect(await deliveries(WELCOME)).toMatchObject([
      { status: "QUEUED", recipient: account.email, channelKind: "email", userId: account.id },
    ]);
    expect(await deliveries(CODE)).toMatchObject([
      { status: "QUEUED", recipient: "+393401234567", channelKind: "sms", userId: account.id },
    ]);
    expect(jobs().map((job) => [job.channelKind, job.to])).toEqual([
      ["email", account.email],
      ["sms", "+393401234567"],
    ]);
  });

  it("an account with no address of the kind's shape is a recorded skip naming the kind, never an id handed to a gateway", async () => {
    const account = await prisma.user.create({ data: { locale: "en" } });

    const outcome = await send(WELCOME, { firstName: "Maya" }, { accounts: account.id });

    expect(outcome).toMatchObject({
      accepted: 0,
      skipped: ["no email address for the email kind"],
    });
    expect(jobs()).toEqual([]);
    expect(await deliveries(WELCOME)).toMatchObject([
      {
        status: "SKIPPED",
        recipient: accountRecipient(account.id),
        error: "no email address for the email kind",
      },
    ]);
  });

  it("an id that is no active account is a recorded skip: unknown, disabled or deleted", async () => {
    const disabled = await prisma.user.create({ data: { email: email(), status: "DISABLED" } });
    const deleted = await prisma.user.create({ data: { email: email(), deletedAt: new Date() } });

    const outcome = await send(
      WELCOME,
      { firstName: "Maya" },
      { accounts: ["nobody-has-this-id", disabled.id, deleted.id] },
    );

    expect(outcome.accepted).toBe(0);
    expect(outcome.skipped).toEqual(Array(3).fill("no active account with this id"));
    expect(jobs()).toEqual([]);
  });

  it("the same person named by their address and by their account is one message", async () => {
    const account = await prisma.user.create({ data: { email: email(), locale: "en" } });

    const outcome = await send(
      WELCOME,
      { firstName: "Maya" },
      { user: account.email!, accounts: [account.id, account.id] },
    );

    expect(outcome).toMatchObject({ accepted: 1, skipped: [] });
    expect(await deliveries(WELCOME)).toHaveLength(1);
    expect(jobs()).toHaveLength(1);
  });

  it("a replayed send with the same key is one delivery, and it is the delivery an address would have keyed", async () => {
    const account = await prisma.user.create({ data: { email: email(), locale: "en" } });

    const first = await send(
      WELCOME,
      { firstName: "Maya" },
      { accounts: account.id, dedupeKey: "w" },
    );
    const again = await send(
      WELCOME,
      { firstName: "Maya" },
      { accounts: account.id, dedupeKey: "w" },
    );
    const byAddress = await send(
      WELCOME,
      { firstName: "Maya" },
      { user: account.email!, dedupeKey: "w" },
    );

    expect(first).toMatchObject({ accepted: 1, duplicates: 0 });
    expect(again).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(byAddress).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(await deliveries(WELCOME)).toHaveLength(1);
  });

  it("an account's own preference is asked, as it is of an address", async () => {
    const account = await prisma.user.create({ data: { email: email(), locale: "en" } });
    await prisma.notificationPreference.create({
      data: {
        userId: account.id,
        groupKey: "account_updates",
        channelKind: "email",
        enabled: false,
      },
    });

    const outcome = await send(WELCOME, { firstName: "Maya" }, { accounts: account.id });

    expect(outcome.skipped).toEqual(["recipient switched off account_updates on email"]);
    expect(jobs()).toEqual([]);
  });

  it("consent is asked of the account's email address, and an account without one has given none", async () => {
    const consenting = await prisma.user.create({ data: { email: email(), locale: "en" } });
    await prisma.newsletterSubscriber.create({
      data: { email: consenting.email!, consentStatus: "SUBSCRIBED", confirmedAt: new Date() },
    });
    const silent = await prisma.user.create({ data: { email: email(), locale: "en" } });
    const noAddress = await prisma.user.create({ data: { phone: "+393409999999", locale: "en" } });

    const outcome = await send(
      MARKETING,
      { firstName: "Maya" },
      {
        accounts: [consenting.id, silent.id, noAddress.id],
        unsubscribeBaseUrl: "https://api.example.test",
        onlyKinds: ["email"],
      },
    );

    expect(outcome.accepted).toBe(1);
    const rows = await deliveries(MARKETING);
    expect(rows.find((row) => row.recipient === consenting.email)).toMatchObject({
      status: "QUEUED",
    });
    expect(rows.find((row) => row.recipient === silent.email)).toMatchObject({
      status: "SKIPPED",
      error: NO_MARKETING_CONSENT,
    });
    // No email address: skipped for the kind before consent is asked at all.
    expect(rows.find((row) => row.recipient === accountRecipient(noAddress.id))).toMatchObject({
      status: "SKIPPED",
      error: "no email address for the email kind",
    });
  });

  it("an event for the back office only is not sent to an account named this way", async () => {
    const account = await prisma.user.create({ data: { email: email(), locale: "en" } });
    await send(
      "payments.receipt_submitted",
      {
        transactionId: "t",
        trackingCode: "c",
        kind: "k",
        amount: "1",
        currency: "EUR",
        payer: "p",
      },
      { accounts: account.id, admin: "ops@example.test" },
    );
    const rows = await deliveries("payments.receipt_submitted");
    expect(rows.every((row) => row.recipient === "ops@example.test")).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
  });
});
