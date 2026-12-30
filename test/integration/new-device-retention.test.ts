import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { recordAttempt, pruneOldLoginAttempts } =
  await import("../../src/services/security/login-attempt.service.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T20.13 — new-device alert (first-seen device) + retention prune.

describe("M20 T20.13 — new-device alert + retention", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });
  afterEach(() => vi.clearAllMocks());

  const newDeviceCalls = () =>
    mockNotify.notify.mock.calls.filter((c) => c[0] === "auth.new_device");

  const success = (userId: string, email: string, userAgent: string) =>
    recordAttempt({
      email,
      userId,
      success: true,
      failureReason: null,
      method: "password",
      context: "admin",
      ipAddress: "1.2.3.4",
      userAgent,
    });

  it("🔴 an attempt that cannot be written is logged without the address (#356)", async () => {
    const warn = vi.fn();
    const spy = vi
      .spyOn(prisma.loginAttempt, "create")
      .mockRejectedValueOnce(new Error("refused: { email: 'nobody@x.com' }"));
    await recordAttempt(
      {
        email: "nobody@x.com",
        userId: null,
        success: false,
        failureReason: "unknown_account",
        method: "password",
        context: "admin",
        ipAddress: null,
        userAgent: null,
      },
      { warn } as never,
    );
    spy.mockRestore();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("nobody@x.com");
    expect(warn.mock.calls[0]![0]).toMatchObject({ error: "Error" });
  });

  it("fires auth.new_device once per first-seen device, not on repeats", async () => {
    const user = await prisma.user.create({ data: { email: "nd@x.com" } });

    await success(user.id, "nd@x.com", "Chrome/UA-1");
    expect(newDeviceCalls()).toHaveLength(1);
    expect(newDeviceCalls()[0]![1]).toMatchObject({ device: "Chrome/UA-1", ip: "1.2.3.4" });

    // same device again → no new alert
    await success(user.id, "nd@x.com", "Chrome/UA-1");
    expect(newDeviceCalls()).toHaveLength(1);

    // a different device → a fresh alert
    await success(user.id, "nd@x.com", "Safari/UA-2");
    expect(newDeviceCalls()).toHaveLength(2);
  });

  it("does not fire for failures or when the user-agent is absent", async () => {
    const user = await prisma.user.create({ data: { email: "q@x.com" } });
    await recordAttempt({
      email: "q@x.com",
      userId: user.id,
      success: false,
      failureReason: "bad_password",
      method: "password",
      context: "admin",
      ipAddress: "1.2.3.4",
      userAgent: "UA",
    });
    await success(user.id, "q@x.com", ""); // no UA → skip (empty string is falsy)
    expect(newDeviceCalls()).toHaveLength(0);
  });

  it("prunes attempts older than the retention window, keeping newer ones", async () => {
    await prisma.setting.create({
      data: {
        key: "security_log_retention_days",
        group: "security",
        label: "r",
        type: "NUMBER",
        value: 30,
      },
    });
    const day = 24 * 60 * 60 * 1000;
    await prisma.loginAttempt.createMany({
      data: [
        {
          email: "old@x.com",
          success: false,
          method: "password",
          context: "admin",
          createdAt: new Date(Date.now() - 40 * day),
        },
        {
          email: "old2@x.com",
          success: false,
          method: "password",
          context: "admin",
          createdAt: new Date(Date.now() - 31 * day),
        },
        {
          email: "new@x.com",
          success: false,
          method: "password",
          context: "admin",
          createdAt: new Date(Date.now() - 10 * day),
        },
      ],
    });

    const pruned = await pruneOldLoginAttempts();
    expect(pruned).toBe(2);
    const remaining = await prisma.loginAttempt.findMany();
    expect(remaining.map((r) => r.email)).toEqual(["new@x.com"]);

    // idempotent — a second run prunes nothing
    expect(await pruneOldLoginAttempts()).toBe(0);
  });
});
