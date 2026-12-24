import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => queues);
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { setFeature } = await import("../helpers/features.js");
const { identityApi } = await import("../../src/modules/kernel/public/identities.js");
const { USER_REGISTERED } = await import("../../src/modules/kernel/public/events.js");
const { fixtureMessengerModule, MESSENGER, PARTNER, GATED, GATED_FEATURE } =
  await import("../fixtures/modules/fixture-messenger/module.js");
const {
  AUTH_SETTINGS_GROUP,
  AUTH_DEFAULT_CALLING_CODE_KEY,
  AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY,
  AUTH_OTP_IDENTIFIERS_KEY,
  AUTH_REGISTRATION_OPEN_KEY,
  AUTH_REQUIRED_IDENTIFIERS_KEY,
} = await import("../../src/services/settings/auth-settings.js");
const { bustCurrencyConfigCache } = await import("../../src/lib/cache/currency-cache.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");
const { eraseUserData } = await import("../../src/services/privacy/erasure.service.js");
const { AuditAction } = await import("../../src/services/audit/audit.service.js");

/**
 * `identityApi` (M81 T81.11): what a module that has verified a person in
 * another system may do with that. The instance is the kernel, the wallet and
 * a fixture module that declares three providers and stands in for a
 * messenger's bot: the calls below are the calls that module would make, so
 * nothing here goes through an HTTP route, which is the point of the surface.
 *
 * Every case reads the rows back. An answer of `{ userId }` is not an account.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["wallet", fixtureMessengerModule] });
  await app.ready();
}, 60_000);
afterAll(async () => app.close());

async function setAuth(key: string, value: string) {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
  });
}
/** The operator's list: which providers may make an account here. */
const listed = (...keys: string[]) =>
  setAuth(AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY, keys.join(","));

/** `auth_registration_open`, stored as the settings save stores a boolean. */
async function registration(open: boolean) {
  await prisma.setting.upsert({
    where: { key: AUTH_REGISTRATION_OPEN_KEY },
    update: { value: open },
    create: {
      key: AUTH_REGISTRATION_OPEN_KEY,
      group: AUTH_SETTINGS_GROUP,
      label: AUTH_REGISTRATION_OPEN_KEY,
      type: "BOOLEAN",
      value: open,
    },
  });
}

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyConfigCache();
  await setFeature("wallet", true);
});

let sequence = 0;
const subject = () => `chat-${process.pid}-${++sequence}`;
const ref = (provider = MESSENGER.key, id = subject()) => ({ provider, subject: id });

const keyOf = (error: unknown) => (error as { messageKey?: string }).messageKey;
const statusOf = (error: unknown) => (error as { statusCode?: number }).statusCode;
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => ({ key: "resolved", status: 0 }),
    (error: unknown) => ({ key: keyOf(error), status: statusOf(error) }),
  );

const registrations = async (userId: string) =>
  (await prisma.domainEventOutbox.findMany({ where: { eventKey: USER_REGISTERED.key } })).filter(
    (row) => (row.payload as { userId?: string }).userId === userId,
  );
const audits = (userId: string, action: string) =>
  prisma.auditLog.findMany({ where: { targetId: userId, action } });

describe("identityApi.signIn: an account that starts from an identity", () => {
  it("AC1: for a listed provider and a new subject makes an account with no email and no phone, links the identity, emits kernel.user.registered once and provisions the wallets", async () => {
    await listed(MESSENGER.key);
    const who = ref();

    const answer = await identityApi.signIn(who, {
      profile: { displayName: "Sara", handle: "sara_m" },
      locale: "fa",
    });

    expect(answer.isNewUser).toBe(true);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: answer.userId } });
    expect(user).toMatchObject({ email: null, phone: null, locale: "fa", status: "ACTIVE" });
    const identity = await prisma.externalIdentity.findUniqueOrThrow({
      where: { provider_subject: who },
    });
    expect(identity.userId).toBe(user.id);
    expect(identity.profile).toEqual({ displayName: "Sara", handle: "sara_m" });
    expect(identity.verifiedAt).toBeInstanceOf(Date);
    expect(identity.lastSeenAt).toBeInstanceOf(Date);
    expect(await registrations(user.id)).toHaveLength(1);
    expect(await prisma.wallet.count({ where: { ownerUserId: user.id } })).toBeGreaterThan(0);
    expect(await audits(user.id, AuditAction.IdentityLinked)).toHaveLength(1);
  });

  it("AC2: the same subject again answers the same account and creates nothing", async () => {
    await listed(MESSENGER.key);
    const who = ref();
    const first = await identityApi.signIn(who);
    const users = await prisma.user.count();
    const events = await prisma.domainEventOutbox.count();

    const again = await identityApi.signIn(who, { profile: { displayName: "Sara M." } });

    expect(again).toEqual({ userId: first.userId, isNewUser: false });
    expect(await prisma.user.count()).toBe(users);
    expect(await prisma.externalIdentity.count()).toBe(1);
    expect(await prisma.domainEventOutbox.count()).toBe(events);
    // What the provider said this time replaces what it said before.
    const identity = await prisma.externalIdentity.findFirstOrThrow();
    expect(identity.profile).toEqual({ displayName: "Sara M." });
    expect(await identityApi.find(who)).toEqual({ userId: first.userId });
  });

  it("AC3: a provider that is not listed is refused identity.account_creation_closed for a new subject and writes no row, and answers for a known one", async () => {
    // Nothing listed: the default. Composing the module opened nothing.
    const who = ref();
    expect(await refusal(identityApi.signIn(who))).toEqual({
      key: "identity.account_creation_closed",
      status: 403,
    });
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.externalIdentity.count()).toBe(0);
    expect(await prisma.domainEventOutbox.count()).toBe(0);
    expect(await identityApi.find(who)).toBeNull();

    // Listed, the person comes in; the list is closed again; they still answer.
    await listed(MESSENGER.key);
    const made = await identityApi.signIn(who);
    await listed();
    expect(await identityApi.signIn(who)).toEqual({ userId: made.userId, isNewUser: false });
    expect(await refusal(identityApi.signIn(ref()))).toMatchObject({
      key: "identity.account_creation_closed",
    });
  });

  it("review Q1: with auth_registration_open off a listed provider makes no account for a new subject (403 identity.account_creation_closed, no row), a known subject still signs in, and reopening lets the new one in", async () => {
    await listed(MESSENGER.key);
    const known = ref();
    const made = await identityApi.signIn(known);
    const before = {
      users: await prisma.user.count(),
      identities: await prisma.externalIdentity.count(),
      events: await prisma.domainEventOutbox.count(),
    };

    await registration(false);
    const stranger = ref();
    expect(await refusal(identityApi.signIn(stranger))).toEqual({
      key: "identity.account_creation_closed",
      status: 403,
    });
    expect(await prisma.user.count()).toBe(before.users);
    expect(await prisma.externalIdentity.count()).toBe(before.identities);
    expect(await prisma.domainEventOutbox.count()).toBe(before.events);
    expect(await identityApi.find(stranger)).toBeNull();
    // Closing stops new people, not the ones who came while it was open.
    expect(await identityApi.signIn(known)).toEqual({ userId: made.userId, isNewUser: false });

    // The other direction: the same subject, the same list, registration open.
    await registration(true);
    const answer = await identityApi.signIn(stranger);
    expect(answer.isNewUser).toBe(true);
    expect(await prisma.user.count()).toBe(before.users + 1);
    expect(
      await prisma.externalIdentity.findUniqueOrThrow({ where: { provider_subject: stranger } }),
    ).toMatchObject({ userId: answer.userId });
  });

  it("AC3: a provider that declares it makes no accounts is refused even where an operator lists it", async () => {
    await listed(MESSENGER.key, PARTNER.key);
    expect(await refusal(identityApi.signIn(ref(PARTNER.key)))).toMatchObject({
      key: "identity.account_creation_closed",
    });
    expect(await prisma.user.count()).toBe(0);
  });

  it("refuses a provider no composed unit declares, one whose feature is off, and a subject no provider can have given", async () => {
    await listed(MESSENGER.key, GATED.key, "nobody_declares_this");
    expect(await refusal(identityApi.signIn(ref("nobody_declares_this")))).toEqual({
      key: "identity.unknown_provider",
      status: 400,
    });
    expect(await refusal(identityApi.signIn(ref(GATED.key)))).toMatchObject({
      key: "identity.unknown_provider",
    });
    await setFeature(GATED_FEATURE, true);
    expect((await identityApi.signIn(ref(GATED.key))).isNewUser).toBe(true);

    for (const bad of ["", " padded ", "a\nb", "x".repeat(256)]) {
      expect(await refusal(identityApi.signIn(ref(MESSENGER.key, bad))), bad).toMatchObject({
        key: "identity.invalid_reference",
      });
    }
    expect(
      await refusal(identityApi.signIn(ref(), { profile: { bio: "x".repeat(5000) } })),
    ).toMatchObject({ key: "identity.invalid_reference" });
    expect(await prisma.user.count()).toBe(1);
  });

  it("AC4: two concurrent first sign-ins for one subject leave one account (the unique index decides, staged with an open transaction)", async () => {
    await listed(MESSENGER.key);
    const who = ref();

    // The lane contract's recipe: the losing case needs a row that exists and
    // is NOT YET COMMITTED, which two awaited calls never produce. A holder
    // inserts the account and its identity and waits; the call under test
    // finds nothing, inserts, and blocks on the unique index; the holder
    // commits; the blocked insert fails and the call answers the holder's row.
    let inserted!: (userId: string) => void;
    const holderInserted = new Promise<string>((resolve) => (inserted = resolve));
    let release!: () => void;
    const mayCommit = new Promise<void>((resolve) => (release = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        const user = await tx.user.create({ data: {} });
        await tx.externalIdentity.create({
          data: { userId: user.id, ...who, verifiedAt: new Date() },
        });
        inserted(user.id);
        await mayCommit;
      },
      { timeout: 20_000 },
    );
    const winner = await holderInserted;

    let settled = false;
    const second = identityApi.signIn(who).finally(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 400));
    // It is waiting on the index, not answering from a read that saw nothing.
    expect(settled).toBe(false);
    release();
    await holder;

    expect(await second).toEqual({ userId: winner, isNewUser: false });
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.externalIdentity.count()).toBe(1);
    // The loser's registration went back with its transaction.
    expect(await prisma.domainEventOutbox.count({ where: { eventKey: USER_REGISTERED.key } })).toBe(
      0,
    );
  });

  it("AC4: the guarantee is the database's: (provider, subject) and (user, provider) are unique indexes", async () => {
    const indexes = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'external_identities'`;
    const unique = indexes.map((row) => row.indexdef).filter((def) => def.includes("UNIQUE"));
    expect(unique.some((def) => /\(provider, subject\)/.test(def))).toBe(true);
    expect(unique.some((def) => /\(user_id, provider\)/.test(def))).toBe(true);
  });

  it("AC5: a deactivated account, and a deleted one, is refused identity.account_disabled", async () => {
    await listed(MESSENGER.key);
    const who = ref();
    const { userId } = await identityApi.signIn(who);

    await prisma.user.update({ where: { id: userId }, data: { status: "DISABLED" } });
    expect(await refusal(identityApi.signIn(who))).toEqual({
      key: "identity.account_disabled",
      status: 403,
    });
    expect(await refusal(identityApi.createSessionHandoff(userId))).toMatchObject({
      key: "identity.account_disabled",
    });

    await prisma.user.update({
      where: { id: userId },
      data: { status: "ACTIVE", deletedAt: new Date() },
    });
    expect(await refusal(identityApi.signIn(who))).toMatchObject({
      key: "identity.account_disabled",
    });
    expect(await identityApi.find(who)).toEqual({ userId });
  });
});

describe("identityApi.signIn: a new subject owes what registration requires (#1377)", () => {
  /** `terms`, required at registration, with version 1 in force. */
  const termsInForce = () =>
    prisma.termsDocument.create({
      data: {
        key: "terms",
        title: "Terms",
        requiredAtRegistration: true,
        versions: {
          create: {
            version: 1,
            bodies: { en: "Terms." },
            publishedAt: new Date(Date.now() - 60_000),
            effectiveAt: new Date(Date.now() - 60_000),
          },
        },
      },
    });

  it("AC1/AC4: refuses a new subject without the acceptance, naming it, and makes nothing", async () => {
    await listed(MESSENGER.key);
    await termsInForce();
    const who = ref();
    const users = await prisma.user.count();

    const error = await identityApi.signIn(who).then(
      () => null,
      (caught: unknown) => caught as { statusCode: number; messageKey: string; details: unknown },
    );
    expect(error).toMatchObject({
      statusCode: 422,
      messageKey: "documents.acceptance_required_at_registration",
      details: { documents: [{ key: "terms", version: 1 }] },
    });
    expect(await prisma.user.count()).toBe(users);
    expect(await prisma.externalIdentity.count({ where: who })).toBe(0);
  });

  it("AC2: with it, makes the account, the identity and the acceptance together", async () => {
    await listed(MESSENGER.key);
    await termsInForce();
    const answer = await identityApi.signIn(ref(), {
      acceptedDocuments: [{ key: "terms", version: 1 }],
    });
    expect(answer.isNewUser).toBe(true);
    const rows = await prisma.termsAcceptance.findMany({
      where: { userId: answer.userId },
      select: { version: { select: { version: true } }, ipAddress: true },
    });
    // Nothing came from a request at this door, so no address is claimed.
    expect(rows).toEqual([{ version: { version: 1 }, ipAddress: null }]);
  });

  it("AC3: never refuses a known subject", async () => {
    await listed(MESSENGER.key);
    const who = ref();
    const first = await identityApi.signIn(who);
    await termsInForce();
    const again = await identityApi.signIn(who);
    expect(again).toEqual({ userId: first.userId, isNewUser: false });
  });
});

describe("identityApi.link and unlink", () => {
  it("links an identity to an account that exists, once, and refuses what the two unique indexes refuse with 409 identity.already_linked", async () => {
    const user = await prisma.user.create({ data: { email: "linked@example.com" } });
    const other = await prisma.user.create({ data: { email: "other@example.com" } });
    const who = ref(PARTNER.key);

    await identityApi.link(user.id, who, { profile: { handle: "p" } });
    // The same link again is the same link.
    await identityApi.link(user.id, who);
    expect(await prisma.externalIdentity.count()).toBe(1);
    expect(await audits(user.id, AuditAction.IdentityLinked)).toHaveLength(1);

    // The subject is another account's.
    expect(await refusal(identityApi.link(other.id, who))).toEqual({
      key: "identity.already_linked",
      status: 409,
    });
    // This account already has another subject of the provider.
    expect(await refusal(identityApi.link(user.id, ref(PARTNER.key)))).toMatchObject({
      key: "identity.already_linked",
    });
    expect(await prisma.externalIdentity.count()).toBe(1);
    expect((await prisma.externalIdentity.findFirstOrThrow()).userId).toBe(user.id);
  });

  it("AC9: an account whose only identifier is one identity cannot unlink it: 409 identity.last_identifier", async () => {
    await listed(MESSENGER.key);
    const who = ref();
    const { userId } = await identityApi.signIn(who);

    expect(await refusal(identityApi.unlink(userId, MESSENGER.key))).toEqual({
      key: "identity.last_identifier",
      status: 409,
    });
    expect(await prisma.externalIdentity.count({ where: { userId } })).toBe(1);

    // With a second identity either one may go, and then the last one may not.
    await identityApi.link(userId, ref(PARTNER.key));
    await identityApi.unlink(userId, MESSENGER.key);
    expect(await identityApi.find(who)).toBeNull();
    expect(await audits(userId, AuditAction.IdentityUnlinked)).toHaveLength(1);
    expect(await refusal(identityApi.unlink(userId, PARTNER.key))).toMatchObject({
      key: "identity.last_identifier",
    });

    // With an email address the last identity may go.
    await prisma.user.update({ where: { id: userId }, data: { email: "now@example.com" } });
    await identityApi.unlink(userId, PARTNER.key);
    expect(await prisma.externalIdentity.count({ where: { userId } })).toBe(0);
    expect(await refusal(identityApi.unlink(userId, PARTNER.key))).toEqual({
      key: "identity.not_linked",
      status: 404,
    });
  });
});

describe("identityApi.attachVerifiedPhone", () => {
  const phoneInstance = async () => {
    await setAuth(AUTH_OTP_IDENTIFIERS_KEY, "email,phone");
    await setAuth(AUTH_REQUIRED_IDENTIFIERS_KEY, "phone");
    await setAuth(AUTH_DEFAULT_CALLING_CODE_KEY, "98");
    await setFeature("sms_notifications", true);
    await prisma.notificationChannel.create({
      data: { name: "sms-fixture", type: "SMS_TWILIO", isActive: true, config: {} },
    });
  };

  it("AC7: a number nobody holds is put on the account, verified and normalised as the sign-in door normalises it, and a code sent to it signs that account in", async () => {
    await phoneInstance();
    await listed(MESSENGER.key);
    const { userId } = await identityApi.signIn(ref());

    // Typed the national way: the door reads it under the instance's calling code.
    const answer = await identityApi.attachVerifiedPhone(userId, "0912 555 0142", {
      provider: MESSENGER.key,
    });

    expect(answer).toEqual({ outcome: "attached" });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.phone).toBe("+989125550142");
    expect(user.phoneVerifiedAt).toBeInstanceOf(Date);
    expect(await audits(userId, AuditAction.IdentityPhoneAttached)).toHaveLength(1);

    const asked = await app.inject({
      method: "POST",
      url: "/auth/otp/request",
      payload: { identifier: "+989125550142" },
      remoteAddress: "10.81.11.1",
    });
    expect(asked.statusCode, asked.body).toBe(200);
    const send = notifyMock.notify.mock.calls.find((call) =>
      String(call[0]).startsWith("auth.otp_code"),
    );
    expect(send, "no code was sent").toBeDefined();
    const verified = await app.inject({
      method: "POST",
      url: "/auth/otp/verify",
      payload: {
        challengeId: asked.json().challengeId,
        code: (send![1] as { code: string }).code,
      },
      remoteAddress: "10.81.11.2",
    });
    expect(verified.statusCode, verified.body).toBe(200);
    expect(verified.json()).toMatchObject({ isNewUser: false, user: { id: userId } });
    expect(await prisma.user.count()).toBe(1);

    // The same number again changes nothing.
    expect(
      await identityApi.attachVerifiedPhone(userId, "+989125550142", { provider: MESSENGER.key }),
    ).toEqual({ outcome: "unchanged" });
  });

  it("AC8: a number another account holds changes nothing and answers held_by_other with that account's id", async () => {
    await listed(MESSENGER.key);
    const holder = await prisma.user.create({
      data: { phone: "+989125550199", phoneVerifiedAt: new Date() },
    });
    const { userId } = await identityApi.signIn(ref());

    const answer = await identityApi.attachVerifiedPhone(userId, "+989125550199", {
      provider: MESSENGER.key,
    });

    expect(answer).toEqual({ outcome: "held_by_other", otherUserId: holder.id });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user).toMatchObject({ phone: null, phoneVerifiedAt: null });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: holder.id } })).phone).toBe(
      "+989125550199",
    );
    expect(await audits(userId, AuditAction.IdentityPhoneAttached)).toHaveLength(0);
  });

  it("only a provider the account has an identity of may vouch, only for a phone number, and never over a different number the account has", async () => {
    await listed(MESSENGER.key);
    const { userId } = await identityApi.signIn(ref());

    expect(
      await refusal(
        identityApi.attachVerifiedPhone(userId, "+989125550111", { provider: PARTNER.key }),
      ),
    ).toEqual({ key: "identity.not_linked", status: 404 });
    expect(
      await refusal(
        identityApi.attachVerifiedPhone(userId, "not a number", { provider: MESSENGER.key }),
      ),
    ).toEqual({ key: "account.phone_invalid", status: 400 });

    await prisma.user.update({
      where: { id: userId },
      data: { phone: "+989125550122", phoneVerifiedAt: new Date() },
    });
    expect(
      await identityApi.attachVerifiedPhone(userId, "+989125550133", { provider: MESSENGER.key }),
    ).toEqual({ outcome: "unchanged" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).phone).toBe(
      "+989125550122",
    );
  });
});

describe("what the account's data says of its identities", () => {
  it("AC12: the export has an identities section with provider, subject and times, and an erasure leaves no identity", async () => {
    await listed(MESSENGER.key);
    const who = ref();
    const { userId } = await identityApi.signIn(who, { profile: { handle: "sara_m" } });
    await identityApi.createSessionHandoff(userId);

    const bundle = await buildExportBundle(userId);
    const identities = bundle.sections.identities as Record<string, unknown>[];
    expect(identities).toHaveLength(1);
    expect(identities[0]).toMatchObject({
      provider: MESSENGER.key,
      subject: who.subject,
      profile: { handle: "sara_m" },
    });
    for (const time of ["linkedAt", "verifiedAt", "lastSeenAt"]) {
      expect(identities[0]![time], time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: userId, email: null, verifiedEmail: null }),
    );
    expect(await prisma.externalIdentity.count()).toBe(0);
    expect(await prisma.sessionHandoff.count()).toBe(0);
    // The subject is free again: the person may come back as somebody new.
    expect(await identityApi.find(who)).toBeNull();
  });
});
