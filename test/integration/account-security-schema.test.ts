import { beforeEach, describe, expect, it } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  countRecentFailures,
  createLoginAttempt,
  deleteAttemptsOlderThan,
  listLoginAttempts,
} from "../../src/repositories/security/login-attempt.repository.js";
import {
  bumpLastStep,
  clearTwoFactor,
  consumeRecoveryCode,
  countActiveRecoveryCodes,
  enableTwoFactor,
  replaceRecoveryCodes,
  setPendingSecret,
} from "../../src/repositories/security/two-factor.repository.js";

const NOW = new Date("2026-08-13T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
// Rows are inserted at the real clock, so the lockout-window bound is real-now-relative.
const minsAgo = (n: number) => new Date(Date.now() - n * 60_000);

beforeEach(resetDatabase);

async function makeUser(email: string) {
  const __u = await prisma.user.create({ data: { email, role: "ADMIN" } });
  await giveSystemRole(__u.id, "super_admin");
  return __u;
}

describe("M20 T20.1 — login-attempt repository", () => {
  it("persists and lists attempts filtered + paginated, newest-first", async () => {
    const u = await makeUser("a@x.com");
    await createLoginAttempt({
      email: "a@x.com",
      userId: u.id,
      success: true,
      method: "password",
      context: "admin",
    });
    await createLoginAttempt({
      email: "a@x.com",
      success: false,
      failureReason: "bad_password",
      method: "password",
      context: "admin",
    });
    await createLoginAttempt({
      email: "b@x.com",
      success: false,
      failureReason: "unknown_account",
      method: "password",
      context: "admin",
    });

    const all = await listLoginAttempts({ skip: 0, take: 20 });
    expect(all.total).toBe(3);
    expect(all.rows[0]?.createdAt.getTime()).toBeGreaterThanOrEqual(
      all.rows[1]!.createdAt.getTime(),
    );

    const failures = await listLoginAttempts({ success: false, skip: 0, take: 20 });
    expect(failures.total).toBe(2);

    const byEmail = await listLoginAttempts({ email: "A@X.com", skip: 0, take: 20 });
    expect(byEmail.total).toBe(2); // case-insensitive
  });

  it("countRecentFailures counts only failures for that (email, IP) in the window", async () => {
    await createLoginAttempt({
      email: "c@x.com",
      success: false,
      method: "password",
      context: "admin",
      ipAddress: "1.1.1.1",
    });
    await createLoginAttempt({
      email: "c@x.com",
      success: false,
      method: "password",
      context: "admin",
      ipAddress: "1.1.1.1",
    });
    await createLoginAttempt({
      email: "c@x.com",
      success: true,
      method: "password",
      context: "admin",
      ipAddress: "1.1.1.1",
    }); // success excluded
    await createLoginAttempt({
      email: "c@x.com",
      success: false,
      method: "password",
      context: "admin",
      ipAddress: "2.2.2.2",
    }); // other IP

    expect(await countRecentFailures("c@x.com", "1.1.1.1", minsAgo(15))).toBe(2);
    expect(await countRecentFailures("c@x.com", "2.2.2.2", minsAgo(15))).toBe(1);
    expect(await countRecentFailures("nobody@x.com", "1.1.1.1", minsAgo(15))).toBe(0);
    // What is no address counts as itself: a proxy that reports garbage is still locked.
    await createLoginAttempt({
      email: "c@x.com",
      success: false,
      method: "password",
      context: "admin",
      ipAddress: "unknown",
    });
    expect(await countRecentFailures("c@x.com", "unknown", minsAgo(15))).toBe(1);
    // One IPv4 client in its two spellings.
    expect(await countRecentFailures("c@x.com", "::ffff:1.1.1.1", minsAgo(15))).toBe(2);
  });

  it("deleteAttemptsOlderThan prunes only rows older than the cutoff", async () => {
    const old = await createLoginAttempt({
      email: "d@x.com",
      success: false,
      method: "password",
      context: "admin",
    });
    await prisma.loginAttempt.update({ where: { id: old.id }, data: { createdAt: daysAgo(200) } });
    await createLoginAttempt({
      email: "d@x.com",
      success: true,
      method: "password",
      context: "admin",
    });

    const res = await deleteAttemptsOlderThan(daysAgo(180));
    expect(res.count).toBe(1);
    expect((await listLoginAttempts({ skip: 0, take: 20 })).total).toBe(1);
  });
});

describe("M20 T20.1 — two-factor repository", () => {
  it("stores a pending secret then enables 2FA (clearing pending)", async () => {
    const u = await makeUser("e@x.com");
    await setPendingSecret(u.id, "enc-pending");
    let row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.twoFactorPendingSecret).toBe("enc-pending");
    expect(row.twoFactorEnabledAt).toBeNull();

    await enableTwoFactor(u.id, "enc-active", 42);
    row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.twoFactorSecret).toBe("enc-active");
    expect(row.twoFactorPendingSecret).toBeNull();
    expect(row.twoFactorEnabledAt).not.toBeNull();
    expect(row.twoFactorLastStep).toBe(42);

    await bumpLastStep(u.id, 43);
    row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.twoFactorLastStep).toBe(43);
  });

  it("replaces recovery codes and consumes each exactly once", async () => {
    const u = await makeUser("f@x.com");
    await replaceRecoveryCodes(u.id, ["h1", "h2", "h3"]);
    expect(await countActiveRecoveryCodes(u.id)).toBe(3);

    expect(await consumeRecoveryCode(u.id, "h2")).toBe(true);
    expect(await consumeRecoveryCode(u.id, "h2")).toBe(false); // single-use
    expect(await countActiveRecoveryCodes(u.id)).toBe(2);

    // regenerate replaces the set
    await replaceRecoveryCodes(u.id, ["n1", "n2"]);
    expect(await countActiveRecoveryCodes(u.id)).toBe(2);
    expect(await consumeRecoveryCode(u.id, "h1")).toBe(false); // old codes gone
  });

  it("clearTwoFactor wipes secret, pending, step, and recovery codes", async () => {
    const u = await makeUser("g@x.com");
    await enableTwoFactor(u.id, "enc", 1);
    await replaceRecoveryCodes(u.id, ["a", "b"]);

    await clearTwoFactor(u.id);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.twoFactorSecret).toBeNull();
    expect(row.twoFactorEnabledAt).toBeNull();
    expect(row.twoFactorLastStep).toBeNull();
    expect(await countActiveRecoveryCodes(u.id)).toBe(0);
  });

  it("cascades recovery codes and nulls attempt.userId on user delete", async () => {
    const u = await makeUser("h@x.com");
    await replaceRecoveryCodes(u.id, ["x"]);
    await createLoginAttempt({
      email: "h@x.com",
      userId: u.id,
      success: true,
      method: "password",
      context: "admin",
    });

    await prisma.user.delete({ where: { id: u.id } });
    expect(await prisma.recoveryCode.count()).toBe(0); // cascade
    const attempts = await prisma.loginAttempt.findMany();
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.userId).toBeNull(); // trail survives
  });
});
