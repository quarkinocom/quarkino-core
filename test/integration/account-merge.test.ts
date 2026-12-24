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
const { changedTables, tableDigests } = await import("../helpers/table-fingerprint.js");
const { accountApi } = await import("../../src/modules/kernel/public/accounts.js");
const { identityApi } = await import("../../src/modules/kernel/public/identities.js");
const { USER_ABSORBED } = await import("../../src/modules/kernel/public/events.js");
const { absorbAccounts } = await import("../../src/services/account/merge/absorb.js");
const { moveRows } = await import("../../src/services/account/merge/move.js");
const { buildMergePlan, mergePlan, userKeysInSchema } =
  await import("../../src/services/account/merge/plan.js");
const { knownModels } = await import("../../src/data/models/known.js");
const { readSchemaSources } = await import("../../src/data/models/schema-source.js");
const { fixtureMessengerModule, MESSENGER, PARTNER } =
  await import("../fixtures/modules/fixture-messenger/module.js");
const {
  applyMergeProbeStorage,
  clearMergeProbe,
  MERGE_PROBE_ITEM,
  mergeProbe,
  mergeProbeModule,
  resetMergeProbe,
} = await import("../fixtures/modules/merge-probe/module.js");
const {
  AUTH_ACCOUNT_MERGE_KEY,
  AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY,
  AUTH_SETTINGS_GROUP,
} = await import("../../src/services/settings/auth-settings.js");
const { bustCurrencyConfigCache } = await import("../../src/lib/cache/currency-cache.js");
const { buildExportBundle } = await import("../../src/services/privacy/export-bundle.js");
const { eraseUserData } = await import("../../src/services/privacy/erasure.service.js");
const { AuditAction } = await import("../../src/services/audit/audit.service.js");
const { appendEntry, ensureWallet, findWalletMismatches, placeHold, setWalletStatus } =
  await import("../../src/repositories/wallet/wallet.repository.js");
const { reconcileWallets } = await import("../../src/services/wallet/reconciliation.service.js");

/**
 * One account from two (M81 T81.12, D81.10): `accountApi.absorb`, and the one
 * self-service way to it, `identityApi.attachVerifiedPhone` with `absorb`.
 *
 * The instance is the kernel, the wallet, a module that knows people through a
 * messenger, and a project's module with two tables that name a person. The
 * calls are the calls a module makes; the operator's route is
 * `test/endpoint/admin/user-absorb.test.ts`.
 *
 * Every case reads the rows back. The two that matter most assert that
 * NOTHING was written, table by table, after a merge that got as far as it
 * could before it was refused.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: ["wallet", fixtureMessengerModule, mergeProbeModule] });
  await app.ready();
  await applyMergeProbeStorage();
}, 60_000);
afterAll(async () => app.close());

async function setAuth(key: string, value: string) {
  await prisma.setting.upsert({
    where: { key },
    update: { value },
    create: { key, group: AUTH_SETTINGS_GROUP, label: key, type: "TEXT", value },
  });
}

beforeEach(async () => {
  await resetDatabase();
  await clearMergeProbe();
  resetMergeProbe();
  vi.clearAllMocks();
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyConfigCache();
  await setFeature("wallet", true);
  await setAuth(AUTH_IDENTITY_PROVIDERS_CREATING_ACCOUNTS_KEY, MESSENGER.key);
});

let sequence = 0;
const next = () => `${process.pid}-${++sequence}`;
const subject = () => `chat-${next()}`;
const phoneNumber = () => `+39340${String(1_000_000 + ++sequence).padStart(7, "0")}`;

const keyOf = (error: unknown) => (error as { messageKey?: string }).messageKey;
const refusal = (work: Promise<unknown>) =>
  work.then(
    () => ({ key: "resolved", status: 0, reason: undefined as string | undefined }),
    (error: unknown) => ({
      key: keyOf(error) ?? String((error as Error).message),
      status: (error as { statusCode?: number }).statusCode ?? 0,
      reason: (error as { messageParams?: { reason?: string } }).messageParams?.reason,
    }),
  );

/** An account that started from a messenger: no email, no phone, an identity. */
async function identityAccount(provider = MESSENGER.key) {
  const ref = { provider, subject: subject() };
  const { userId } = await identityApi.signIn(ref, { profile: { displayName: "Sara" } });
  return { userId, ref };
}

/** An account of the web: a verified phone, and an email where one is given. */
async function phoneAccount(overrides: Record<string, unknown> = {}) {
  const phone = phoneNumber();
  const user = await prisma.user.create({
    data: {
      phone,
      phoneVerifiedAt: new Date(),
      firstName: "Sara",
      lastName: "Rossi",
      ...overrides,
    },
  });
  return { userId: user.id, phone };
}

async function defaultWallet(userId: string) {
  return ensureWallet({
    ownerUserId: userId,
    currencyCode: "EUR",
    code: "main-eur",
    title: "Main",
    isDefault: true,
  });
}

/** Credit a balance the only way a balance is made: an entry in the ledger. */
async function credit(userId: string, amountMinor: number) {
  const wallet = await defaultWallet(userId);
  await appendEntry({
    walletId: wallet.id,
    direction: "CREDIT",
    amountMinor,
    kind: "ADMIN_ADJUST",
    reason: "seed",
  });
  return wallet;
}

const balanceOf = async (walletId: string) =>
  (await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } })).balanceMinor;
const entriesOf = async (walletId: string) =>
  (await prisma.walletLedgerEntry.findMany({ where: { walletId }, orderBy: { code: "asc" } })).map(
    (entry) => `${entry.direction} ${entry.kindKey} ${entry.amountMinor}`,
  );

const OPERATOR = { kind: "admin", userId: "operator-1" } as const;
const absorb = (fromUserId: string, intoUserId: string) =>
  accountApi.absorb({ fromUserId, intoUserId, actor: OPERATOR, reason: "the person asked" });

/** Rows of the absorbed account that every kernel step and the wallet's will touch. */
async function furnish(userId: string) {
  await prisma.address.create({
    data: { userId, address1: "Via Roma 1", city: "Milano", zip: "20100", countryCode: "IT" },
  });
  await prisma.notificationPreference.create({
    data: { userId, groupKey: "order_updates", channelKind: "email", enabled: false },
  });
  await prisma.pushSubscription.create({
    data: { userId, transport: "fcm", endpoint: `token-${next()}` },
  });
  await prisma.userNotification.create({
    data: { userId, kind: "probe", title: "Hello", body: "A message in the inbox" },
  });
  await prisma.refreshToken.create({
    data: { userId, tokenHash: `hash-${next()}`, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  await prisma.recoveryCode.create({ data: { userId, codeHash: `code-${next()}` } });
  await prisma.$executeRaw`
    INSERT INTO "fixture_merge_items" ("id", "user_id", "label") VALUES (${next()}, ${userId}, 'item')`;
  await prisma.$executeRaw`
    INSERT INTO "fixture_merge_badges" ("id", "user_id", "slot", "label")
    VALUES (${next()}, ${userId}, 'gold', 'theirs')`;
}

describe("accountApi.absorb: one account, one balance, one history", () => {
  it("AC1: an identity's account with 1,500 absorbed into a phone's account with 10,000 leaves the survivor 11,500, the identity and both histories; the first is a tombstone that names it, with no session and a zero balance", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    const fromWallet = await credit(from.userId, 1_500);
    const intoWallet = await credit(into.userId, 10_000);
    await furnish(from.userId);

    const answer = await absorb(from.userId, into.userId);

    expect(answer).toMatchObject({
      fromUserId: from.userId,
      intoUserId: into.userId,
      absorbed: true,
    });
    // The money, through the ledger: each wallet keeps its own history, and
    // gains one entry of the pair.
    expect(await balanceOf(intoWallet.id)).toBe(11_500);
    expect(await balanceOf(fromWallet.id)).toBe(0);
    expect(await entriesOf(intoWallet.id)).toEqual([
      "CREDIT ADMIN_ADJUST 10000",
      "CREDIT ACCOUNT_MERGE_IN 1500",
    ]);
    expect(await entriesOf(fromWallet.id)).toEqual([
      "CREDIT ADMIN_ADJUST 1500",
      "DEBIT ACCOUNT_MERGE_OUT 1500",
    ]);
    const pair = await prisma.walletLedgerEntry.findMany({
      where: { transferId: `account-merge:${fromWallet.id}` },
      orderBy: { direction: "asc" },
    });
    expect(pair.map((entry) => [entry.walletId, entry.counterpartyWalletId])).toEqual([
      [intoWallet.id, fromWallet.id],
      [fromWallet.id, intoWallet.id],
    ]);
    // The wallet itself is still the absorbed account's: nothing was re-pointed.
    expect(
      (await prisma.wallet.findUniqueOrThrow({ where: { id: fromWallet.id } })).ownerUserId,
    ).toBe(from.userId);

    // The identity.
    const identity = await prisma.externalIdentity.findUniqueOrThrow({
      where: { provider_subject: from.ref },
    });
    expect(identity.userId).toBe(into.userId);

    // The tombstone.
    const tombstone = await prisma.user.findUniqueOrThrow({ where: { id: from.userId } });
    expect(tombstone.mergedIntoId).toBe(into.userId);
    expect(tombstone.status).toBe("DISABLED");
    expect(tombstone.deletedAt).toBeInstanceOf(Date);
    expect(tombstone).toMatchObject({ firstName: null, phone: null, passwordHash: null });
    expect(
      await prisma.refreshToken.count({ where: { userId: from.userId, revokedAt: null } }),
    ).toBe(0);
    expect(await prisma.refreshToken.count({ where: { userId: from.userId } })).toBe(1);
    expect(await prisma.recoveryCode.count({ where: { userId: from.userId } })).toBe(0);
    // And no credential of it became the survivor's.
    expect(await prisma.refreshToken.count({ where: { userId: into.userId } })).toBe(0);
    expect(await prisma.recoveryCode.count({ where: { userId: into.userId } })).toBe(0);

    // What is the person's moved.
    for (const count of [
      prisma.address.count({ where: { userId: into.userId } }),
      prisma.notificationPreference.count({ where: { userId: into.userId } }),
      prisma.pushSubscription.count({ where: { userId: into.userId } }),
      prisma.userNotification.count({ where: { userId: into.userId } }),
    ]) {
      expect(await count).toBe(1);
    }
    // The survivor is who it was.
    const survivor = await prisma.user.findUniqueOrThrow({ where: { id: into.userId } });
    expect(survivor).toMatchObject({
      phone: into.phone,
      status: "ACTIVE",
      deletedAt: null,
      mergedIntoId: null,
    });
  });

  it("DoD: the merge is audited with both ids, the actor and the reason, and states kernel.user.absorbed once", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 700);

    await absorb(from.userId, into.userId);

    const audits = await prisma.auditLog.findMany({ where: { action: AuditAction.UserAbsorbed } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: OPERATOR.userId, targetId: into.userId });
    expect(audits[0]!.metadata).toMatchObject({
      fromUserId: from.userId,
      intoUserId: into.userId,
      actorKind: "admin",
      reason: "the person asked",
      steps: {
        "kernel.identities": { identitiesMoved: [MESSENGER.key], identitiesDropped: [] },
        "wallet.balances": { balancesMoved: ["EUR:700"] },
      },
    });
    // A subject is personal, and is in no audit entry.
    expect(JSON.stringify(audits[0]!.metadata)).not.toContain(from.ref.subject);

    const stated = await prisma.domainEventOutbox.findMany({
      where: { eventKey: USER_ABSORBED.key },
    });
    expect(stated.map((row) => row.payload)).toEqual([
      { fromUserId: from.userId, intoUserId: into.userId },
    ]);
  });

  it("DoD: value is conserved per currency, over several wallets of the absorbed account and a currency the survivor had no wallet of", async () => {
    await prisma.currency.create({
      data: { code: "USD", name: "US dollar", symbol: "$", minorUnit: 2 },
    });
    await bustCurrencyConfigCache();
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 1_500);
    const gift = await ensureWallet({
      ownerUserId: from.userId,
      currencyCode: "EUR",
      code: "gift",
      title: "Gift",
    });
    await appendEntry({
      walletId: gift.id,
      direction: "CREDIT",
      amountMinor: 250,
      kind: "ADMIN_ADJUST",
    });
    const dollars = await ensureWallet({
      ownerUserId: from.userId,
      currencyCode: "USD",
      code: "main-usd",
      title: "Dollars",
      isDefault: true,
    });
    await appendEntry({
      walletId: dollars.id,
      direction: "CREDIT",
      amountMinor: 900,
      kind: "ADMIN_ADJUST",
    });
    const intoWallet = await credit(into.userId, 10_000);

    const totals = async () => {
      const rows = await prisma.wallet.groupBy({
        by: ["currencyCode"],
        where: { ownerUserId: { in: [from.userId, into.userId] } },
        _sum: { balanceMinor: true },
      });
      return Object.fromEntries(rows.map((row) => [row.currencyCode, row._sum.balanceMinor]));
    };
    const before = await totals();
    expect(before).toEqual({ EUR: 11_750, USD: 900 });

    await absorb(from.userId, into.userId);

    expect(await totals()).toEqual(before);
    // All of it is the survivor's, and none is left behind.
    const own = await prisma.wallet.findMany({ where: { ownerUserId: into.userId } });
    expect(
      Object.fromEntries(own.map((wallet) => [wallet.currencyCode, wallet.balanceMinor])),
    ).toEqual({ EUR: 11_750, USD: 900 });
    expect(await balanceOf(intoWallet.id)).toBe(11_750);
    const left = await prisma.wallet.aggregate({
      where: { ownerUserId: from.userId },
      _sum: { balanceMinor: true },
    });
    expect(left._sum.balanceMinor).toBe(0);
    // The wallet the survivor was given for the new currency is its default.
    expect(own.find((wallet) => wallet.currencyCode === "USD")).toMatchObject({ isDefault: true });
  });

  it("AC12: after a merge the drift guard lets both wallets be written to, and the reconciliation finds neither", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    const fromWallet = await credit(from.userId, 1_500);
    const intoWallet = await credit(into.userId, 10_000);

    await absorb(from.userId, into.userId);

    expect(await findWalletMismatches(50)).toEqual([]);
    expect((await reconcileWallets()).mismatched).toBe(0);
    // The drift guard runs on a write: one more entry on each wallet is
    // accepted, which it is only where counter, last entry and ledger agree.
    for (const wallet of [fromWallet, intoWallet]) {
      const written = await appendEntry({
        walletId: wallet.id,
        direction: "CREDIT",
        amountMinor: 1,
        kind: "ADMIN_ADJUST",
      });
      expect(written.created).toBe(true);
    }
    expect(await balanceOf(fromWallet.id)).toBe(1);
    expect(await balanceOf(intoWallet.id)).toBe(11_501);
    expect(await findWalletMismatches(50)).toEqual([]);
  });

  it("a top-up of the absorbed account follows its money to the survivor's wallet", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    const fromWallet = await credit(from.userId, 1_500);
    const intoWallet = await credit(into.userId, 100);
    const deposit = await prisma.walletDeposit.create({
      data: { walletId: fromWallet.id, amountMinor: 500, currencyCode: "EUR", status: "PENDING" },
    });

    await absorb(from.userId, into.userId);

    expect(
      (await prisma.walletDeposit.findUniqueOrThrow({ where: { id: deposit.id } })).walletId,
    ).toBe(intoWallet.id);
  });
});

describe("asked twice", () => {
  it("AC2: the absorb called twice is the result of once: the second answers `absorbed: false` and writes nothing", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 1_500);
    const intoWallet = await credit(into.userId, 10_000);

    await absorb(from.userId, into.userId);
    const once = await tableDigests(prisma);
    const again = await absorb(from.userId, into.userId);

    expect(again).toEqual({
      fromUserId: from.userId,
      intoUserId: into.userId,
      absorbed: false,
      moved: {},
      steps: {},
    });
    expect(changedTables(once, await tableDigests(prisma))).toEqual([]);
    expect(await balanceOf(intoWallet.id)).toBe(11_500);
    expect(await prisma.auditLog.count({ where: { action: AuditAction.UserAbsorbed } })).toBe(1);
  });

  it("AC2: twice at once is the result of once: the second waits outside the merge for the first, and then finds its work", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 1_500);
    const intoWallet = await credit(into.userId, 10_000);

    // A rendezvous inside the merge: the first call stops in a step, holding
    // its locks, until the test lets it go. Under a lock that holds, a second
    // call cannot arrive there, and the meeting NOT happening is the proof.
    let arrived = 0;
    let release!: () => void;
    let firstIn!: () => void;
    const firstInside = new Promise<void>((resolve) => (firstIn = resolve));
    mergeProbe.gate = new Promise<void>((resolve) => (release = resolve));
    mergeProbe.entered = () => {
      arrived += 1;
      firstIn();
    };

    const first = absorb(from.userId, into.userId);
    await firstInside;
    const second = absorb(from.userId, into.userId);
    const early = await Promise.race([
      second.then(() => "second finished"),
      new Promise<string>((resolve) => setTimeout(() => resolve("second is waiting"), 400)),
    ]);
    expect(early).toBe("second is waiting");
    expect(arrived).toBe(1);

    release();
    const answers = await Promise.all([first, second]);

    expect(answers.map((answer) => answer.absorbed)).toEqual([true, false]);
    expect(mergeProbe.runs).toBe(1);
    expect(await balanceOf(intoWallet.id)).toBe(11_500);
    expect(await prisma.walletLedgerEntry.count({ where: { kindKey: "ACCOUNT_MERGE_IN" } })).toBe(
      1,
    );
    expect(await prisma.auditLog.count({ where: { action: AuditAction.UserAbsorbed } })).toBe(1);
  });

  it("an account absorbed earlier follows its survivor when that one is absorbed", async () => {
    const first = await identityAccount();
    const middle = await phoneAccount();
    const last = await phoneAccount();

    await absorb(first.userId, middle.userId);
    await absorb(middle.userId, last.userId);

    const rows = await prisma.user.findMany({
      where: { id: { in: [first.userId, middle.userId] } },
      select: { mergedIntoId: true },
    });
    expect(rows.map((row) => row.mergedIntoId)).toEqual([last.userId, last.userId]);
    // And the identity that started on the first account signs in the last.
    expect((await identityApi.signIn(first.ref)).userId).toBe(last.userId);
  });
});

describe("a merge that cannot finish changes nothing", () => {
  it("AC3: an active hold on the absorbed account's wallet refuses the merge with account.merge_blocked (wallet_hold), and no table changed", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    const fromWallet = await credit(from.userId, 1_500);
    await credit(into.userId, 10_000);
    await furnish(from.userId);
    await placeHold({ walletId: fromWallet.id, amountMinor: 300, reason: "a call being paid" });
    const before = await tableDigests(prisma);

    const refused = await refusal(absorb(from.userId, into.userId));

    expect(refused).toEqual({ key: "account.merge_blocked", status: 409, reason: "wallet_hold" });
    // The steps before the wallet's had written by then: the identity and the
    // address were the survivor's inside the transaction. None of it stands.
    expect(mergeProbe.runs).toBe(1);
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
    expect(
      (await prisma.externalIdentity.findUniqueOrThrow({ where: { provider_subject: from.ref } }))
        .userId,
    ).toBe(from.userId);
  });

  it("AC3: a frozen wallet of the absorbed account refuses it too (wallet_frozen), and no table changed", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    const fromWallet = await credit(from.userId, 1_500);
    await setWalletStatus(fromWallet.id, "FROZEN");
    const before = await tableDigests(prisma);

    const refused = await refusal(absorb(from.userId, into.userId));

    expect(refused).toEqual({
      key: "account.merge_blocked",
      status: 409,
      reason: "wallet_frozen",
    });
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
  });

  it("a frozen wallet of the SURVIVOR does not stop a merge: a credit still lands in one", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 1_500);
    const intoWallet = await credit(into.userId, 10_000);
    await setWalletStatus(intoWallet.id, "FROZEN");

    await absorb(from.userId, into.userId);

    expect(await balanceOf(intoWallet.id)).toBe(11_500);
  });

  it("AC4: a step that throws after every other step ran leaves no table changed", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 1_500);
    await credit(into.userId, 10_000);
    await furnish(from.userId);
    mergeProbe.failLast = true;
    const before = await tableDigests(prisma);

    const refused = await refusal(absorb(from.userId, into.userId));

    expect(refused.key).toBe("the probe's last step was told to fail");
    expect(mergeProbe.runs).toBe(1);
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
    // And it is not a state the merge cannot leave: asked again, it runs.
    mergeProbe.failLast = false;
    expect((await absorb(from.userId, into.userId)).absorbed).toBe(true);
  });
});

describe("a project's module", () => {
  it("AC6: after an absorb, the rows of a fixture's `moves` table and of a table its step handles are the survivor's", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await furnish(from.userId);
    await prisma.$executeRaw`
      INSERT INTO "fixture_merge_badges" ("id", "user_id", "slot", "label")
      VALUES (${next()}, ${from.userId}, 'silver', 'theirs')`;
    await prisma.$executeRaw`
      INSERT INTO "fixture_merge_badges" ("id", "user_id", "slot", "label")
      VALUES (${next()}, ${into.userId}, 'gold', 'own')`;

    // The fixture's table is not in the schema, so its declaration cannot be
    // composed (`models` refuses it). It is handed to the merge here, held to
    // the same plan builder, with the one statement that re-points it.
    const plan = buildMergePlan(
      [...knownModels(), { owner: "merge_probe", declaration: MERGE_PROBE_ITEM }],
      [...userKeysInSchema(readSchemaSources()), { model: "MergeProbeItem", column: "userId" }],
    );
    expect(plan.moves.map((planned) => planned.model)).toContain("MergeProbeItem");
    await absorbAccounts(
      { fromUserId: from.userId, intoUserId: into.userId, actor: OPERATOR, reason: "a test" },
      {
        plan,
        move: (tx, model, column, context) =>
          model === "MergeProbeItem"
            ? tx.$executeRaw`
                UPDATE "fixture_merge_items" SET "user_id" = ${context.intoUserId}
                 WHERE "user_id" = ${context.fromUserId}`
            : moveRows(tx, model, column, context),
      },
    );

    const items = await prisma.$queryRaw<{ user_id: string }[]>`
      SELECT "user_id" FROM "fixture_merge_items"`;
    expect(items).toEqual([{ user_id: into.userId }]);
    const badges = await prisma.$queryRaw<{ user_id: string; slot: string; label: string }[]>`
      SELECT "user_id", "slot", "label" FROM "fixture_merge_badges" ORDER BY "slot", "label"`;
    expect(badges).toEqual([
      // The survivor's own badge wins its slot; the absorbed account's stays.
      { user_id: into.userId, slot: "gold", label: "own" },
      { user_id: from.userId, slot: "gold", label: "theirs" },
      { user_id: into.userId, slot: "silver", label: "theirs" },
    ]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: AuditAction.UserAbsorbed },
    });
    expect(audit.metadata).toMatchObject({
      moved: { MergeProbeItem: 1 },
      steps: { "merge_probe.badges": { badgesMoved: 1 } },
    });
  });

  it("the plan composed here names only steps some unit contributes", () => {
    const plan = mergePlan();
    expect([...plan.stepKeys.keys()].sort()).toContain("wallet.balances");
  });
});

describe("what the survivor is reached by", () => {
  it("AC9: where both accounts have an identity of one provider the survivor keeps its own, the other is dropped, and the audit entry says so", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    const own = { provider: MESSENGER.key, subject: subject() };
    await identityApi.link(into.userId, own);
    const partner = { provider: PARTNER.key, subject: subject() };
    await identityApi.link(from.userId, partner);

    await absorb(from.userId, into.userId);

    const identities = await prisma.externalIdentity.findMany({
      where: { userId: into.userId },
      orderBy: { provider: "asc" },
    });
    expect(identities.map((row) => [row.provider, row.subject])).toEqual([
      [MESSENGER.key, own.subject],
      [PARTNER.key, partner.subject],
    ]);
    expect(
      await prisma.externalIdentity.findUnique({ where: { provider_subject: from.ref } }),
    ).toBeNull();
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: AuditAction.UserAbsorbed },
    });
    expect(audit.metadata).toMatchObject({
      steps: {
        "kernel.identities": {
          identitiesMoved: [PARTNER.key],
          identitiesDropped: [MESSENGER.key],
        },
      },
    });
  });

  it("AC10: the survivor's data export holds the moved rows, and a sign-in by the absorbed account's old identity signs in the survivor", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 1_500);
    await credit(into.userId, 10_000);
    await furnish(from.userId);

    await absorb(from.userId, into.userId);

    const bundle = JSON.stringify(await buildExportBundle(into.userId));
    expect(bundle).toContain(from.ref.subject);
    expect(bundle).toContain("Via Roma 1");
    expect(bundle).toContain("ACCOUNT_MERGE_IN");
    // The absorbed account is not an account any more.
    await expect(buildExportBundle(from.userId)).rejects.toMatchObject({
      messageKey: "user.not_found",
    });

    const signedIn = await identityApi.signIn(from.ref);
    expect(signedIn).toEqual({ userId: into.userId, isNewUser: false });
  });

  it("🔒 the survivor gains a VERIFIED email it lacks, and never one the absorbed account merely carried", async () => {
    const verified = await prisma.user.create({
      data: { email: `proved-${next()}@example.test`, emailVerifiedAt: new Date() },
    });
    const typed = await prisma.user.create({ data: { email: `typed-${next()}@example.test` } });
    const first = await phoneAccount();
    const second = await phoneAccount();

    await absorb(verified.id, first.userId);
    await absorb(typed.id, second.userId);

    expect(await prisma.user.findUniqueOrThrow({ where: { id: first.userId } })).toMatchObject({
      email: verified.email,
      phone: first.phone,
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: second.userId } })).email).toBe(
      null,
    );
    // Neither tombstone still holds an address a code could be sent to.
    for (const id of [verified.id, typed.id]) {
      const tombstone = await prisma.user.findUniqueOrThrow({ where: { id } });
      expect(tombstone.email).toBe(`deleted+${id}@deleted.invalid`);
    }
  });

  it("an erasure of the survivor reaches what a merge left with the absorbed account", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await furnish(from.userId);
    await absorb(from.userId, into.userId);
    // A row that stays with the absorbed account on purpose: its ended session.
    expect(await prisma.refreshToken.count({ where: { userId: from.userId } })).toBe(1);

    await prisma.$transaction((tx) =>
      eraseUserData(tx, { id: into.userId, email: null, verifiedEmail: null }),
    );

    // `RefreshToken` is erased by deletion: the absorbed account's went too.
    expect(await prisma.refreshToken.count({ where: { userId: from.userId } })).toBe(0);
  });
});

describe("🔒 who is never merged", () => {
  it("refuses the same account, a closed one, and one absorbed elsewhere, with account.merge_refused, writing nothing", async () => {
    const one = await phoneAccount();
    const other = await phoneAccount();
    const closed = await phoneAccount({ status: "DISABLED" });
    const gone = await identityAccount();
    await absorb(gone.userId, other.userId);
    const before = await tableDigests(prisma);

    expect(await refusal(absorb(one.userId, one.userId))).toMatchObject({
      key: "account.merge_refused",
      status: 403,
      reason: "same_account",
    });
    for (const [from, into] of [
      [closed.userId, one.userId],
      [one.userId, closed.userId],
      [gone.userId, one.userId],
      [one.userId, gone.userId],
    ] as const) {
      expect(await refusal(absorb(from, into)), `${from} into ${into}`).toMatchObject({
        key: "account.merge_refused",
        reason: "account_closed",
      });
    }
    expect(await refusal(absorb("nobody", one.userId))).toMatchObject({
      key: "user.not_found",
      status: 404,
    });
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
  });

  it("refuses an administrator on either side, by its role or by a role assignment", async () => {
    const customer = await phoneAccount();
    const admin = await phoneAccount({ role: "ADMIN" });
    const assigned = await phoneAccount();
    const role = await prisma.role.create({ data: { key: `probe-${next()}`, name: "Probe" } });
    await prisma.roleAssignment.create({ data: { userId: assigned.userId, roleId: role.id } });
    const before = await tableDigests(prisma);

    for (const [from, into] of [
      [admin.userId, customer.userId],
      [customer.userId, admin.userId],
      [assigned.userId, customer.userId],
      [customer.userId, assigned.userId],
    ] as const) {
      expect(await refusal(absorb(from, into))).toMatchObject({
        key: "account.merge_refused",
        status: 403,
        reason: "administrator",
      });
    }
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
  });

  it("refuses a merge with no reason, or one longer than 500 characters", async () => {
    const one = await phoneAccount();
    const other = await phoneAccount();
    for (const reason of ["", "   ", "x".repeat(501)]) {
      expect(
        await refusal(
          accountApi.absorb({
            fromUserId: one.userId,
            intoUserId: other.userId,
            actor: OPERATOR,
            reason,
          }),
        ),
      ).toMatchObject({ key: "account.merge_reason_required", status: 400 });
    }
  });
});

describe("identityApi.attachVerifiedPhone with `absorb`", () => {
  const attach = (userId: string, phone: string, absorbIt = true) =>
    identityApi.attachVerifiedPhone(userId, phone, { provider: MESSENGER.key, absorb: absorbIt });

  it("AC7: with the setting off it answers held_by_other and merges nothing", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 1_500);
    const before = await tableDigests(prisma);

    const answer = await attach(from.userId, into.phone);

    expect(answer).toEqual({ outcome: "held_by_other", otherUserId: into.userId });
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);

    // And an unreadable value is off, not on.
    await setAuth(AUTH_ACCOUNT_MERGE_KEY, "yes");
    expect((await attach(from.userId, into.phone)).outcome).toBe("held_by_other");
  });

  it("with the setting on, the account holding the identity is absorbed into the account holding the phone, and the answer names the survivor", async () => {
    await setAuth(AUTH_ACCOUNT_MERGE_KEY, "on_verified_identifier");
    const from = await identityAccount();
    const into = await phoneAccount();
    await credit(from.userId, 1_500);
    const intoWallet = await credit(into.userId, 10_000);

    const answer = await attach(from.userId, into.phone);

    expect(answer).toEqual({ outcome: "absorbed", userId: into.userId });
    expect(await balanceOf(intoWallet.id)).toBe(11_500);
    expect((await identityApi.find(from.ref))?.userId).toBe(into.userId);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: AuditAction.UserAbsorbed },
    });
    expect(audit).toMatchObject({ actorId: from.userId, targetId: into.userId });
    expect(audit.metadata).toMatchObject({
      actorKind: "module",
      via: `identity:${MESSENGER.key}`,
    });
  });

  it("with the setting on and no `absorb`, nothing is merged: the caller asks", async () => {
    await setAuth(AUTH_ACCOUNT_MERGE_KEY, "on_verified_identifier");
    const from = await identityAccount();
    const into = await phoneAccount();

    expect(await attach(from.userId, into.phone, false)).toEqual({
      outcome: "held_by_other",
      otherUserId: into.userId,
    });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: from.userId } })).mergedIntoId).toBe(
      null,
    );
  });

  it("🔒 with the setting on, a number the other account never verified merges nothing", async () => {
    await setAuth(AUTH_ACCOUNT_MERGE_KEY, "on_verified_identifier");
    const from = await identityAccount();
    const into = await phoneAccount({ phoneVerifiedAt: null });
    const before = await tableDigests(prisma);

    expect(await attach(from.userId, into.phone)).toEqual({
      outcome: "held_by_other",
      otherUserId: into.userId,
    });
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
  });

  it("🔴 review A3: with the setting on, an account that has a second factor is not merged into on a provider's word: held_by_other, no table changed, nobody told, and it is logged; the same call once the factor is gone is the merge", async () => {
    await setAuth(AUTH_ACCOUNT_MERGE_KEY, "on_verified_identifier");
    const from = await identityAccount();
    const into = await phoneAccount({
      twoFactorEnabledAt: new Date(),
      twoFactorSecret: "boxed-totp-secret",
    });
    await credit(from.userId, 1_500);
    const { logger } = await import("../../src/lib/logger.js");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const refusals = () =>
      warn.mock.calls.filter(([, message]) => String(message).includes("second factor"));
    const vouch = () => attach(from.userId, into.phone);
    const before = await tableDigests(prisma);

    const answer = await vouch();

    // The answer an account with no merge switched on gives: the caller is
    // not told that the other account has a second factor.
    expect(answer).toEqual({ outcome: "held_by_other", otherUserId: into.userId });
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
    expect((await identityApi.find(from.ref))?.userId).toBe(from.userId);
    expect(notifyMock.notify).not.toHaveBeenCalled();
    expect(refusals()).toHaveLength(1);
    expect(refusals()[0]![0]).toEqual({
      fromUserId: from.userId,
      intoUserId: into.userId,
      provider: MESSENGER.key,
    });

    // The other direction, by the same call on the same two accounts.
    await prisma.user.update({
      where: { id: into.userId },
      data: { twoFactorEnabledAt: null, twoFactorSecret: null },
    });
    expect(await vouch()).toEqual({ outcome: "absorbed", userId: into.userId });
    expect((await identityApi.find(from.ref))?.userId).toBe(into.userId);
    expect(refusals()).toHaveLength(1);
    warn.mockRestore();
  });

  it("🔴 review A3: the surviving account is told, once the merge has committed, which provider's identity was added and no subject; a merge that did not happen tells nobody", async () => {
    await setAuth(AUTH_ACCOUNT_MERGE_KEY, "on_verified_identifier");
    const from = await identityAccount();
    const into = await phoneAccount();

    // Not merged (the caller did not ask): nobody is told.
    await attach(from.userId, into.phone, false);
    expect(notifyMock.notify).not.toHaveBeenCalled();

    expect((await attach(from.userId, into.phone)).outcome).toBe("absorbed");

    const told = notifyMock.notify.mock.calls.filter(
      ([event]) => event === "account.absorbed_another",
    );
    expect(told).toHaveLength(1);
    const [, context, options] = told[0]!;
    expect(context).toMatchObject({ firstName: "Sara", identities: MESSENGER.key });
    expect(Number.isNaN(Date.parse(String((context as { at: string }).at)))).toBe(false);
    // By account, so a survivor with a phone and no email is reached by what
    // can reach it; and once per absorbed account.
    expect(options).toEqual({
      accounts: into.userId,
      dedupeKey: `account-absorbed-${from.userId}`,
    });
    // A provider's key says which messenger. The subject says who, and is not said.
    expect(JSON.stringify(told)).not.toContain(from.ref.subject);

    // Asked again: the first merge stands, and there is nothing new to tell.
    await absorb(from.userId, into.userId);
    expect(
      notifyMock.notify.mock.calls.filter(([event]) => event === "account.absorbed_another"),
    ).toHaveLength(1);
  });

  it("review A3: a merge that is refused, or blocked, tells nobody", async () => {
    const from = await identityAccount();
    const into = await phoneAccount();
    const admin = await phoneAccount({ role: "ADMIN" });
    const wallet = await credit(from.userId, 1_500);
    await placeHold({ walletId: wallet.id, amountMinor: 300 });

    expect((await refusal(absorb(from.userId, admin.userId))).key).toBe("account.merge_refused");
    expect((await refusal(absorb(from.userId, into.userId))).key).toBe("account.merge_blocked");

    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("AC8: with the setting on and a phone held by an administrator, nothing is merged (account.merge_refused)", async () => {
    await setAuth(AUTH_ACCOUNT_MERGE_KEY, "on_verified_identifier");
    const from = await identityAccount();
    const admin = await phoneAccount({ role: "ADMIN" });
    await credit(from.userId, 1_500);
    const before = await tableDigests(prisma);

    const refused = await refusal(attach(from.userId, admin.phone));

    expect(refused).toEqual({ key: "account.merge_refused", status: 403, reason: "administrator" });
    expect(changedTables(before, await tableDigests(prisma))).toEqual([]);
    expect((await identityApi.find(from.ref))?.userId).toBe(from.userId);
  });
});
