import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";

/** The evaluator's own source, read by the tiebreaker rule below (#759). */
const SIGNALS_SOURCE = join(import.meta.dirname, "../../src/services/security/sign-in-signals.ts");

/**
 * What makes a sign-in look unlike this account's past (M64 T64.4, #173).
 *
 * 🔴 The AC this file is really about is AC 5, and it is written first below.
 * Every signal here is "unlike this account's history", and the obvious
 * implementation of that fires HARDEST on an account with no history — which is
 * exactly backwards, and which would challenge every user on their first-ever
 * sign-in. A security feature that greets people by doubting them is one an
 * instance turns off in week one, and after that nobody is watching anything.
 *
 * The other thing worth stating: `failure_run` is the only signal that can cost
 * a real person a second factor, so it is the only one whose false-positive
 * shape is tested deliberately — a fumbled password on Tuesday and a clean
 * sign-in today must not fire it.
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
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asUser } = await import("../helpers/actors.js");
const { recordAttempt } = await import("../../src/services/security/login-attempt.service.js");
const {
  FAILURE_RUN_LENGTH,
  LOOKBACK_DAYS,
  LOOKBACK_ROWS,
  SIGNALS,
  evaluateSignals,
  hasStrongSignal,
  signalDefinition,
} = await import("../../src/services/security/sign-in-signals.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  written = 0;
});

const HOME_IP = "203.0.113.10";
const HOME_UA = "Mozilla/5.0 (the usual laptop)";

/**
 * 🔴 Every fixture row gets its OWN instant, and that is load-bearing.
 *
 * `login_attempts.created_at` is `TIMESTAMP(3)` defaulting to `CURRENT_TIMESTAMP`
 * — millisecond resolution, and Postgres's `CURRENT_TIMESTAMP` is the
 * transaction's start. A loop of inserts finishes several of them inside one
 * millisecond, and the evaluator orders by `created_at DESC` alone, so tied rows
 * come back in whatever order the plan produces.
 *
 * `failure_run` is a run at the HEAD of that list. Tie the leading success with
 * the first failures and it can sort to the front, breaking a run the fixture
 * plainly wrote — and the test fails, on some runs, having tested nothing. It
 * did exactly that on the post-merge gate of 2026-09-09 while passing alone.
 *
 * So the default is a strictly increasing instant, one second apart, starting an
 * hour ago: well inside `LOOKBACK_DAYS`, and ordered by the fixture rather than
 * by the clock. A caller that needs a specific age still passes `createdAt`.
 */
let written = 0;
const FIXTURE_EPOCH = () => Date.now() - 60 * 60 * 1000;

/** One historic attempt, written straight to the table. */
async function history(
  userId: string,
  email: string,
  over: Partial<{
    success: boolean;
    ipAddress: string;
    userAgent: string;
    createdAt: Date;
  }> = {},
) {
  return prisma.loginAttempt.create({
    data: {
      email,
      userId,
      success: over.success ?? true,
      method: "password",
      context: "customer",
      ipAddress: over.ipAddress ?? HOME_IP,
      userAgent: over.userAgent ?? HOME_UA,
      createdAt: over.createdAt ?? new Date(FIXTURE_EPOCH() + (written += 1) * 1000),
    },
  });
}

const ago = (ms: number) => new Date(Date.now() - ms);

/* --- 🔴 AC 5: an account with no past ------------------------------------ */

describe("🔴 a brand-new account is not suspicious — it is new (AC 5)", () => {
  it("fires nothing at all on a first-ever sign-in", async () => {
    const user = await asUser(app);
    const fired = await evaluateSignals({
      userId: user.id,
      success: true,
      ipAddress: HOME_IP,
      userAgent: HOME_UA,
    });
    // Every signal below would be trivially TRUE here: an address nobody has
    // used, a browser nobody has used, and a run of zero failures.
    expect(fired).toEqual([]);
  });

  it("…and the first sign-in through the real recorder stores no signals", async () => {
    const user = await asUser(app);
    await recordAttempt({
      email: user.email,
      userId: user.id,
      success: true,
      method: "password",
      context: "customer",
      ipAddress: HOME_IP,
      userAgent: HOME_UA,
    });
    const row = await prisma.loginAttempt.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.signals).toEqual([]);
  });
});

/* --- AC 2, AC 3: unlike this account's past ------------------------------ */

describe("a sign-in unlike the account's own past (AC 2, AC 3)", () => {
  it("fires `new_ip` for an address the account has not used", async () => {
    const user = await asUser(app);
    await history(user.id, user.email);
    const fired = await evaluateSignals({
      userId: user.id,
      success: true,
      ipAddress: "198.51.100.7",
      userAgent: HOME_UA,
    });
    expect(fired).toEqual(["new_ip"]);
  });

  it("does NOT fire for the address the account signs in from", async () => {
    const user = await asUser(app);
    await history(user.id, user.email);
    const fired = await evaluateSignals({
      userId: user.id,
      success: true,
      ipAddress: HOME_IP,
      userAgent: HOME_UA,
    });
    expect(fired).toEqual([]);
  });

  it("🔴 counts only SUCCESSFUL history for the address", async () => {
    // An attacker who failed from an address must not make that address
    // familiar. Otherwise the cheapest way to defeat `new_ip` is to get the
    // password wrong once first.
    const user = await asUser(app);
    await history(user.id, user.email); // the real one, from home
    await history(user.id, user.email, { success: false, ipAddress: "198.51.100.7" });
    const fired = await evaluateSignals({
      userId: user.id,
      success: true,
      ipAddress: "198.51.100.7",
      userAgent: HOME_UA,
    });
    expect(fired).toContain("new_ip");
  });

  it("fires `new_device` for a user agent the account has not used", async () => {
    const user = await asUser(app);
    await history(user.id, user.email);
    const fired = await evaluateSignals({
      userId: user.id,
      success: true,
      ipAddress: HOME_IP,
      userAgent: "Mozilla/5.0 (a phone bought yesterday)",
    });
    expect(fired).toEqual(["new_device"]);
  });

  it("fires both when both are new", async () => {
    const user = await asUser(app);
    await history(user.id, user.email);
    const fired = await evaluateSignals({
      userId: user.id,
      success: true,
      ipAddress: "198.51.100.7",
      userAgent: "Mozilla/5.0 (somewhere else entirely)",
    });
    expect(fired.sort()).toEqual(["new_device", "new_ip"]);
  });

  it("fires nothing when the request carries neither an address nor an agent", async () => {
    // A missing value is not a new one. Firing on absence would make every
    // server-to-server sign-in look like an intrusion.
    const user = await asUser(app);
    await history(user.id, user.email);
    expect(
      await evaluateSignals({ userId: user.id, success: true, ipAddress: null, userAgent: null }),
    ).toEqual([]);
  });
});

/* --- AC 4: the run ------------------------------------------------------- */

describe("a run of failures, then a success (AC 4)", () => {
  it("fires at the declared run length and not before", async () => {
    const user = await asUser(app);
    await history(user.id, user.email); // a past, so AC 5 does not short-circuit
    for (let i = 0; i < FAILURE_RUN_LENGTH - 1; i += 1) {
      await history(user.id, user.email, { success: false });
    }
    expect(
      await evaluateSignals({
        userId: user.id,
        success: true,
        ipAddress: HOME_IP,
        userAgent: HOME_UA,
      }),
      "one short of the run must not fire",
    ).toEqual([]);

    await history(user.id, user.email, { success: false });
    expect(
      await evaluateSignals({
        userId: user.id,
        success: true,
        ipAddress: HOME_IP,
        userAgent: HOME_UA,
      }),
    ).toEqual(["failure_run"]);
  });

  it("🔴 counts the run IMMEDIATELY before, not failures scattered in the window", async () => {
    // The false positive that would cost a real person a second factor: a
    // fumbled password last Tuesday, a clean sign-in today.
    const user = await asUser(app);
    for (let i = 0; i < FAILURE_RUN_LENGTH + 2; i += 1) {
      await history(user.id, user.email, { success: false, createdAt: ago(7 * 86_400_000 + i) });
    }
    // …and then they got in, days ago.
    await history(user.id, user.email, { createdAt: ago(6 * 86_400_000) });

    expect(
      await evaluateSignals({
        userId: user.id,
        success: true,
        ipAddress: HOME_IP,
        userAgent: HOME_UA,
      }),
    ).toEqual([]);
  });

  it("🔴 the history read breaks ties on a UNIQUE key, so the plan cannot decide (#759)", async () => {
    // Structural, and deliberately so — which is worth explaining, because a
    // behavioural test here would be the trap this file already warns about.
    //
    // `created_at` is `TIMESTAMP(3)`, so attempts written inside one
    // millisecond tie, and `failure_run` counts a run at the HEAD of the list.
    // With a single non-unique sort key the order of tied rows is the planner's
    // to choose: over 301 tied rows the same `ORDER BY created_at DESC` was
    // measured returning a failure at the head under a sequential scan and a
    // SUCCESS at the head under an index scan — the same rows, two answers.
    //
    // That difference could NOT be forced through `evaluateSignals` locally: its
    // window predicate and row cap change the plan back. So a behavioural
    // assertion here would pass with the tiebreaker and pass without it, which
    // is a guard that cannot fail. What CAN be asserted is the property that
    // makes the answer total — a unique column in the sort — and that is what
    // this checks, on the source, with comments stripped so the rule cannot be
    // satisfied by the paragraph above it.
    const source = stripComments(readFileSync(SIGNALS_SOURCE, "utf8"));
    const orderBy = /orderBy:\s*(\[[^\]]*\]|\{[^}]*\})/.exec(source)?.[1];

    expect(orderBy, "the history read must declare an orderBy").toBeTruthy();
    expect(
      orderBy,
      "`created_at` is TIMESTAMP(3) and ties; a head-of-list signal needs a UNIQUE tiebreaker",
    ).toContain("id");
  });

  it("is the only STRONG signal (D64.5)", () => {
    expect(hasStrongSignal(["failure_run"])).toBe(true);
    expect(hasStrongSignal(["new_ip", "new_device"])).toBe(false);
    expect(hasStrongSignal([])).toBe(false);
  });
});

/* --- AC 1: the set is declared, once, with reasons ----------------------- */

describe("the signal set is declared in one place (AC 1)", () => {
  it("every signal says what it means and why it is suspicious", () => {
    expect(SIGNALS.length).toBeGreaterThan(2);
    for (const signal of SIGNALS) {
      expect(signal.means.length, `${signal.key} needs a meaning`).toBeGreaterThan(20);
      expect(signal.why.length, `${signal.key} needs a reason`).toBeGreaterThan(60);
      expect(["weak", "strong"]).toContain(signal.strength);
    }
  });

  it("every key the evaluator can return is in the set", async () => {
    // The drift this refuses: a signal added to the evaluator and not to the
    // declaration, which is a challenge nobody can explain.
    const user = await asUser(app);
    await history(user.id, user.email);
    for (let i = 0; i < FAILURE_RUN_LENGTH; i += 1) {
      await history(user.id, user.email, { success: false });
    }
    const fired = await evaluateSignals({
      userId: user.id,
      success: true,
      ipAddress: "198.51.100.9",
      userAgent: "Mozilla/5.0 (new everything)",
    });
    expect(fired.length).toBe(SIGNALS.length);
    for (const key of fired) expect(signalDefinition(key), key).toBeDefined();
  });

  it("🔴 AC 6 — there is no country signal, and its absence is documented", () => {
    // #172 was declined and closed by the owner. D64.4 records that as a
    // DECISION so nobody re-plans it, and this is that record made executable.
    expect(SIGNALS.map((s) => s.key)).not.toContain("new_country");
    const source = SIGNALS.map((s) => `${s.means} ${s.why}`).join(" ");
    expect(source.toLowerCase()).not.toContain("country");
  });
});

/* --- AC 7, AC 8: bounded, and it stores nothing new ---------------------- */

describe("evaluation is bounded (AC 7)", () => {
  it("declares a window and a row cap, both finite", () => {
    expect(LOOKBACK_DAYS).toBeGreaterThan(0);
    expect(LOOKBACK_ROWS).toBeGreaterThan(0);
    // The window may not exceed what the retention policy keeps, or it would
    // scan for rows that have been deleted by design.
    expect(LOOKBACK_DAYS).toBeLessThanOrEqual(180);
  });

  it("ignores history older than the window", async () => {
    const user = await asUser(app);
    // The account's only past is outside the window, so as far as the signals
    // are concerned it has none — and AC 5 applies rather than every signal
    // firing at once.
    await history(user.id, user.email, {
      createdAt: ago((LOOKBACK_DAYS + 1) * 86_400_000),
    });
    expect(
      await evaluateSignals({
        userId: user.id,
        success: true,
        ipAddress: "198.51.100.7",
        userAgent: "Mozilla/5.0 (new)",
      }),
    ).toEqual([]);
  });

  it("🔒 AC 8 — writes nothing and records no location", async () => {
    const user = await asUser(app);
    await history(user.id, user.email);
    const before = await prisma.loginAttempt.count();
    await evaluateSignals({
      userId: user.id,
      success: true,
      ipAddress: "198.51.100.7",
      userAgent: HOME_UA,
    });
    expect(await prisma.loginAttempt.count()).toBe(before);
  });
});

/* --- AC 9: the decision is reviewable afterwards ------------------------- */

describe("a firing signal is recorded with the attempt (AC 9)", () => {
  it("stores the keys on the row, so a challenge can be explained later", async () => {
    const user = await asUser(app);
    await history(user.id, user.email);
    await recordAttempt({
      email: user.email,
      userId: user.id,
      success: true,
      method: "password",
      context: "customer",
      ipAddress: "198.51.100.7",
      userAgent: "Mozilla/5.0 (new everything)",
    });
    const row = await prisma.loginAttempt.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    });
    expect([...row.signals].sort()).toEqual(["new_device", "new_ip"]);
  });

  it("🔴 the attempt does not judge itself", async () => {
    // Evaluated BEFORE the insert. If the row were written first, its own
    // address would already be in the history and `new_ip` could never fire.
    const user = await asUser(app);
    await history(user.id, user.email);
    await recordAttempt({
      email: user.email,
      userId: user.id,
      success: true,
      method: "password",
      context: "customer",
      ipAddress: "198.51.100.7",
      userAgent: HOME_UA,
    });
    const row = await prisma.loginAttempt.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    });
    expect(row.signals).toEqual(["new_ip"]);
  });

  it("records nothing for a FAILED attempt", async () => {
    // The question is whether the person who got IN looks like the owner. A
    // failed attempt did not get in, and signals on it would be noise on the
    // busiest rows in the table.
    const user = await asUser(app);
    await history(user.id, user.email);
    await recordAttempt({
      email: user.email,
      userId: user.id,
      success: false,
      failureReason: "bad_password",
      method: "password",
      context: "customer",
      ipAddress: "198.51.100.7",
      userAgent: "Mozilla/5.0 (new)",
    });
    const row = await prisma.loginAttempt.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
    });
    expect(row.signals).toEqual([]);
  });
});
