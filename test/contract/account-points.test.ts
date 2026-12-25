import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * Two moments on an account's way in, which the kernel declares and the
 * modules wrap (M76 T76.2): what a new account is given, and what else a sign-in
 * that issued a session does. The three doors that create an account called
 * commerce's wallet provisioning, and the sign-in controller content's visit
 * merge; each now calls the kernel's point and names neither. Held here with
 * the module composed and without it, over HTTP, since the claim is about
 * doors.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const engagementQueue = () => queues.contentEngagementQueue as { add: ReturnType<typeof vi.fn> };

/** `notify` is the instrument too: a registration's one-time code is read from it. */
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
const mockGoogle = vi.hoisted(() => ({ verifyGoogleIdToken: vi.fn() }));
vi.mock("../../src/lib/google/verify-id-token.js", () => mockGoogle);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin } = await import("../helpers/actors.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { FIRST_PARTY_UNITS } = await import("../../src/modules/first-party-units.js");
const { decorated } = await import("../../src/services/decoration/registry.js");
const { assertDecoratorCallsInner } = await import("../../src/services/decoration/contract.js");
const { ACCOUNT_PROVISION, SIGN_IN_COMPLETE } =
  await import("../../src/modules/kernel/public/accounts.js");
const { walletsForNewAccounts } =
  await import("../../src/services/wallet/new-account.decorator.js");
const { visitsFollowTheSignIn } = await import("../../src/services/content/sign-in.decorator.js");
const { VISIT_MERGE_JOB } = await import("../../src/services/content/visit.service.js");
const { bustFeatureStatesCache } = await import("../../src/lib/cache/feature-flags-cache.js");
const { bustCurrencyConfigCache } = await import("../../src/lib/cache/currency-cache.js");
const { defineDecorator } = await import("../../src/services/decoration/define.js");
const { provisionAccount, signInCompleted } =
  await import("../../src/services/auth/account-points.js");
const { logger } = await import("../../src/lib/logger.js");

/** A module that declares nothing, so an app can be built of the kernel alone. */
const bare = defineModule({
  id: "accounts_probe",
  label: "Accounts probe",
  description: "Declares nothing, so an app can be built without content and commerce.",
});

/** The modules named, with every other first-party unit known and off, as an instance runs them. */
/**
 * A module whose reaction to both moments fails, after calling what it wraps
 * as a decorator must: the door has already written the account, or issued the
 * session, when a module's reaction runs (#1332).
 */
const failing = defineModule({
  id: "accounts_failing",
  label: "Failing reactions",
  description: "Wraps both account points with a reaction that throws.",
  contributes: {
    decorators: [
      defineDecorator(ACCOUNT_PROVISION, {
        key: "accounts_failing.provision",
        // Inside the first-party decorator, whose order the known units hold.
        order: 200,
        decorate: (inner) => async (account) => {
          await inner(account);
          throw new Error("the module's store is unreachable");
        },
      }),
      defineDecorator(SIGN_IN_COMPLETE, {
        key: "accounts_failing.sign_in",
        // Inside the first-party decorator, whose order the known units hold.
        order: 200,
        decorate: (inner) => async (signIn) => {
          await inner(signIn);
          throw new Error("the module's queue is unreachable");
        },
      }),
    ],
  },
});

const compose = (...modules: [string, ...string[]]) =>
  composeSelection(selectModules(modules), undefined);
const kernelOnly = () => composeUnits(FIRST_PARTY_UNITS.filter((unit) => unit.id === "kernel"));

/** Who wraps `target` in a composition, as `owner:key`. */
const wrappers = (composition: ReturnType<typeof compose>, target: string) =>
  composition
    .slot<{ key: string; target: string }>("decorators")
    .owned.filter(({ entry }) => entry.target === target)
    .map(({ owner, entry }) => `${owner}:${entry.key}`);

/**
 * The wallet on, with a currency behind it. Both halves are needed: with no
 * flag provisioning returns at once, and with no currency `ensureWallet` throws
 * into a `catch` that only logs, so a comparison without them passes by finding
 * nothing on either side.
 */
async function enableWallets() {
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
  await bustCurrencyConfigCache();
  await prisma.featureFlag.upsert({
    where: { key: "wallet" },
    update: { enabled: true },
    create: { key: "wallet", enabled: true },
  });
  await bustFeatureStatesCache();
}

const unique = () => Math.random().toString(36).slice(2, 10);
let ipCounter = 0;
const nextIp = () => `198.51.100.${(++ipCounter % 250) + 1}`;

/** A sign-up through `POST /auth/otp/verify`, from `address`. */
async function signUpByOtp(app: FastifyInstance, address = nextIp()) {
  const email = `otp-${unique()}@example.test`;
  const requested = await app.inject({
    method: "POST",
    url: "/auth/otp/request",
    payload: { email },
    remoteAddress: address,
  });
  expect(requested.statusCode, requested.body.slice(0, 200)).toBe(200);
  const code = (
    mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.otp_code").at(-1)?.[1] as
      { code?: string } | undefined
  )?.code;
  const verified = await app.inject({
    method: "POST",
    url: "/auth/otp/verify",
    payload: { email, code },
    remoteAddress: address,
  });
  expect(verified.statusCode, verified.body.slice(0, 200)).toBe(200);
  expect(verified.json().isNewUser).toBe(true);
  return verified.json().user.id as string;
}

/** A first-time credential through `POST /auth/google`. */
async function signUpByGoogle(app: FastifyInstance) {
  const sub = `g-${unique()}`;
  mockGoogle.verifyGoogleIdToken.mockResolvedValueOnce({
    sub,
    email: `${sub}@example.test`,
    givenName: "Gina",
    familyName: "Ng",
  });
  const res = await app.inject({
    method: "POST",
    url: "/auth/google",
    payload: { idToken: "tok" },
    remoteAddress: nextIp(),
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  expect(res.json().isNewUser).toBe(true);
  return res.json().user.id as string;
}

/** An operator's `POST /admin/users/`. */
async function createdByOperator(app: FastifyInstance) {
  const admin = await asAdmin(app, ["users:manage"]);
  const res = await app.inject({
    method: "POST",
    url: "/admin/users/",
    headers: { cookie: admin.cookie },
    payload: { email: `made-${unique()}@example.test`, firstName: "Made" },
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  return res.json().user.id as string;
}

const walletsOf = async (userId: string) =>
  (await prisma.wallet.findMany({ where: { ownerUserId: userId }, orderBy: { code: "asc" } })).map(
    (w) => ({ code: w.code, currencyCode: w.currencyCode, isDefault: w.isDefault, title: w.title }),
  );

let all: FastifyInstance;
let kernel: FastifyInstance;
let withFailure: FastifyInstance;

beforeAll(async () => {
  all = await buildApp();
  kernel = await buildApp({ modules: [bare] });
  withFailure = await buildApp({ modules: [failing] });
  await Promise.all([all.ready(), kernel.ready(), withFailure.ready()]);
}, 90_000);
afterAll(async () => {
  await Promise.all([all.close(), kernel.close(), withFailure.close()]);
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  engagementQueue().add.mockResolvedValue(undefined);
});

describe("kernel.account.provision (T76.2)", () => {
  it("is the kernel's, and the wallet module wraps it only where the wallet is composed", async () => {
    const withCommerce = compose("content", "commerce");
    expect(withCommerce.slot("decoratables").owned).toContainEqual({
      owner: "kernel",
      entry: ACCOUNT_PROVISION,
    });
    // Commerce brings the wallet (M80 T80.2), and the wallet is what wraps the call.
    expect(wrappers(withCommerce, ACCOUNT_PROVISION.id)).toEqual(["wallet:wallet.new-accounts"]);
    expect(wrappers(compose("wallet"), ACCOUNT_PROVISION.id)).toEqual([
      "wallet:wallet.new-accounts",
    ]);
    // Content alone is the instance without a wallet: nothing wraps the call.
    expect(wrappers(compose("content"), ACCOUNT_PROVISION.id)).toEqual([]);
    const base = async () => {};
    runInComposition(kernelOnly(), () => {
      expect(decorated(ACCOUNT_PROVISION, base)).toBe(base);
    });
  });

  it("commerce's decorator calls the kernel's part it wraps (T76.6 AC3)", async () => {
    await runInComposition(compose("content", "commerce"), () =>
      assertDecoratorCallsInner(walletsForNewAccounts, {
        args: [{ userId: "no-such-account" }],
        returns: undefined,
      }),
    );
  });

  it("gives an account created at any of the three doors the same wallets, before the door answers", async () => {
    // A comparison, as AC4 of M29 T29.17 is: whatever the doors give, they
    // give alike. Read straight after each answer, with nothing in between
    // that could provision lazily.
    await enableWallets();
    const byOtp = await walletsOf(await signUpByOtp(all));
    const byGoogle = await walletsOf(await signUpByGoogle(all));
    const byOperator = await walletsOf(await createdByOperator(all));

    expect(byOtp).toEqual([
      { code: "main-eur", currencyCode: "EUR", isDefault: true, title: "Store credit" },
    ]);
    expect(byGoogle).toEqual(byOtp);
    expect(byOperator).toEqual(byOtp);
  });

  it("with commerce off, the three doors answer as before and write no wallet", async () => {
    // The same flag and currency as above, so an empty list is the module
    // being off and not the fixture being empty.
    await enableWallets();
    const accounts = [
      await signUpByOtp(kernel),
      await signUpByGoogle(kernel),
      await createdByOperator(kernel),
    ];
    expect(await prisma.user.count({ where: { id: { in: accounts } } })).toBe(3);
    expect(await prisma.wallet.count()).toBe(0);
  });
});

describe("kernel.auth.signIn (T76.2)", () => {
  const merges = () =>
    engagementQueue().add.mock.calls.filter(([name]) => name === VISIT_MERGE_JOB);

  it("is the kernel's, and content's visit merge wraps it only where content is composed", async () => {
    const withContent = compose("content");
    expect(withContent.slot("decoratables").owned).toContainEqual({
      owner: "kernel",
      entry: SIGN_IN_COMPLETE,
    });
    expect(wrappers(withContent, SIGN_IN_COMPLETE.id)).toEqual(["content:content.visit-merge"]);
    const base = async () => {};
    runInComposition(kernelOnly(), () => {
      expect(decorated(SIGN_IN_COMPLETE, base)).toBe(base);
    });
  });

  it("content's decorator calls the kernel's part it wraps (T76.6 AC3)", async () => {
    await assertDecoratorCallsInner(visitsFollowTheSignIn, {
      args: [{ userId: "someone", address: "203.0.113.9" }],
      returns: undefined,
    });
    expect(merges()).toHaveLength(1);
  });

  it("a sign-in that issues a session enqueues one merge of the visitor's reads, from its address", async () => {
    const address = "203.0.113.41";
    const userId = await signUpByOtp(all, address);

    expect(merges()).toHaveLength(1);
    expect(merges()[0]?.[1]).toEqual({ userId, address });
  });

  it("with content off, a sign-in enqueues nothing onto content's queue", async () => {
    // Before, the controller enqueued the merge onto content's queue whether
    // content ran or not, and no worker of an instance without content takes
    // from that queue.
    await signUpByOtp(kernel, "203.0.113.42");
    expect(engagementQueue().add).not.toHaveBeenCalled();
  });
});

describe("a module's reaction that fails (#1332)", () => {
  // Both points run after the door has done its work: the account's row is
  // written, the one-time code spent, the session issued. A throw from a
  // module's reaction answered 500 over that, and an operator retrying the
  // create met a 409 for an account they had been told was not made.
  const composition = () => composeSelection(selectModules([failing]), undefined);

  it("is logged against the account, and the kernel's call resolves", async () => {
    const doorLogger = { warn: vi.fn() };
    await runInComposition(composition(), async () => {
      await expect(
        provisionAccount({ userId: "u-1", logger: doorLogger as never }),
      ).resolves.toBeUndefined();
    });
    expect(doorLogger.warn).toHaveBeenCalledTimes(1);
    expect(doorLogger.warn.mock.calls[0]?.[0]).toMatchObject({ userId: "u-1" });

    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      await runInComposition(composition(), async () => {
        await expect(
          signInCompleted({ userId: "u-2", address: "203.0.113.5" }),
        ).resolves.toBeUndefined();
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toMatchObject({ userId: "u-2" });
    } finally {
      warn.mockRestore();
    }
  });

  it("does not fail the door: a sign-up answers with its session, and an operator's create with the account", async () => {
    const userId = await signUpByOtp(withFailure);
    expect(await prisma.user.count({ where: { id: userId } })).toBe(1);
    expect(await createdByOperator(withFailure)).toEqual(expect.any(String));
  });
});

describe("kernel.account.addressProved — what follows an address being proved (F-262, F-263)", () => {
  it("the decoratable is the kernel's and commerce's decorator calls what it wraps", async () => {
    const { ADDRESS_PROVED } = await import("../../src/modules/kernel/public/accounts.js");
    const { guestOrdersFollowTheAddress } =
      await import("../../src/services/order/guest-orders.decorator.js");
    expect(ADDRESS_PROVED.id).toBe("kernel.account.addressProved");
    expect(guestOrdersFollowTheAddress.target).toBe("kernel.account.addressProved");
  });
});

describe("kernel.account.standingChange — an account deactivated, reactivated or erased (#251)", () => {
  it("is the kernel's, and engagement wraps it only where engagement is composed", async () => {
    const { ACCOUNT_STANDING_CHANGE } = await import("../../src/modules/kernel/public/accounts.js");
    const withEngagement = compose("content", "engagement");
    expect(withEngagement.slot("decoratables").owned).toContainEqual({
      owner: "kernel",
      entry: ACCOUNT_STANDING_CHANGE,
    });
    expect(wrappers(withEngagement, ACCOUNT_STANDING_CHANGE.id)).toEqual([
      "engagement:ugc.author-pages",
    ]);
    expect(wrappers(compose("content"), ACCOUNT_STANDING_CHANGE.id)).toEqual([]);
  });

  it("engagement's decorator calls what it wraps, and its answer calls what that answered", async () => {
    const { pagesFollowTheAuthor } =
      await import("../../src/services/ugc/author-pages.decorator.js");
    const innerAfter = vi.fn(async () => {});
    await assertDecoratorCallsInner(pagesFollowTheAuthor, {
      args: [{ userId: "no-such-account", change: "deactivated" }],
      returns: innerAfter,
    });
    const after = await pagesFollowTheAuthor.decorate(async () => innerAfter)({
      userId: "no-such-account",
      change: "erased",
    });
    await after();
    expect(innerAfter).toHaveBeenCalledTimes(1);
  });

  it("a module's failure at either moment is logged, and the change stands", async () => {
    const { ACCOUNT_STANDING_CHANGE } = await import("../../src/modules/kernel/public/accounts.js");
    const { standingChanging, standingChanged } =
      await import("../../src/services/account/standing.js");
    const throwing = defineModule({
      id: "standing_failing",
      label: "Failing standing reaction",
      description: "Wraps the standing point with a preparation that throws.",
      contributes: {
        decorators: [
          defineDecorator(ACCOUNT_STANDING_CHANGE, {
            key: "standing_failing.prepare",
            order: 200,
            decorate: (inner) => async (change) => {
              await inner(change);
              throw new Error("the module's store is unreachable");
            },
          }),
        ],
      },
    });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    try {
      const change = { userId: "u-3", change: "deactivated" } as const;
      await runInComposition(composeSelection(selectModules([throwing]), undefined), async () => {
        const after = await standingChanging(change);
        await expect(after()).resolves.toBeUndefined();
      });
      await expect(
        standingChanged(async () => {
          throw new Error("the page cache is unreachable");
        }, change),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn.mock.calls.map((c) => c[0])).toEqual([
        expect.objectContaining({ userId: "u-3" }),
        expect.objectContaining({ userId: "u-3" }),
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});
