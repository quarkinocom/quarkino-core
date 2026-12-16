import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The install's FIRST step, run the way a fresh instance runs it (#12; M71
 * T71.10 moved it from `seedInstance()` to `installInstance()`).
 *
 * ## Why this file exists
 *
 * The demo builds its instance with its own operator, given as an input, so
 * the path an operator takes, the environment's `ADMIN_EMAIL` and friends read
 * by `npm run data:install`, is executed by nothing else in this repository.
 * A path nobody runs is where a defect lives: `npm run prisma:seed` on a fresh
 * `.env` once died with `ENCRYPTION_KEY is not set` AFTER writing the admin row
 * and printing a one-time password (M53).
 *
 * ## What is asserted, and what would be a weaker version of it
 *
 * The weak version checks that a row appeared. This checks that the row is
 * USABLE: the stored hash is argon2id, it verifies against the password the
 * environment supplied, and it rejects a different one. An install that wrote
 * the password in the clear, or hashed the wrong string, produces a row either
 * way — and the operator finds out at the first login, on the instance, not
 * here.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { cli } = await import("../helpers/cli.js");
const { verifyPassword } = await import("../../src/utils/password.js");

/**
 * Deliberately mixed case and padded. Bootstrap trims and lower-cases before
 * it writes, and an operator who typed their address with a capital in `.env`
 * and then could not log in would have no way to see why.
 */
const ADMIN_EMAIL = "  Install.Admin@Example.Test  ";
const ADMIN_STORED = "install.admin@example.test";
const ADMIN_PASSWORD = "an-install-passphrase-not-in-any-fixture";
const DEVELOPER_EMAIL = "install.developer@example.test";
const DEVELOPER_PASSWORD = "a-developer-passphrase-not-in-any-fixture";

const OPERATOR_ENV = {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  DEVELOPER_EMAIL,
  DEVELOPER_PASSWORD,
} as const;

describe("the install, run the way a fresh instance runs it", () => {
  const printed: string[] = [];

  beforeAll(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    // The operator's variables, and nothing else from this process's environment.
    const installed = await cli(["install"], { env: { ...OPERATOR_ENV }, client: prisma });
    printed.push(...installed.lines);
    expect(installed.code, installed.lines.join("\n")).toBe(0);
  }, 240_000);

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const admin = () => prisma.user.findUnique({ where: { email: ADMIN_STORED } });

  it("creates the ADMIN from the environment, with the address normalised", async () => {
    const row = await admin();
    expect(row).not.toBeNull();
    expect(row?.role).toBe("ADMIN");
    // The untrimmed, mixed-case form must not have been stored verbatim.
    expect(await prisma.user.findFirst({ where: { email: ADMIN_EMAIL } })).toBeNull();
  });

  it("🔒 stores an argon2id hash that verifies — and rejects a different password", async () => {
    const row = await admin();
    expect(row?.passwordHash).toBeTruthy();
    // Not `toContain`: the algorithm is the FIRST field of the PHC string, and a
    // hash that merely mentions argon2id somewhere is not one produced by it.
    expect(row?.passwordHash?.split("$")[1]).toBe("argon2id");
    expect(await verifyPassword(row!.passwordHash!, ADMIN_PASSWORD)).toBe(true);
    expect(await verifyPassword(row!.passwordHash!, "not-the-password")).toBe(false);
  });

  it("grants the admin super_admin", async () => {
    // Since #537 an admin holding no role can do nothing at all, so an install
    // that creates the account and skips this leaves an operator locked out of
    // their own instance with a working password.
    const row = await admin();
    const grants = await prisma.roleAssignment.findMany({
      where: { userId: row!.id },
      include: { role: true },
    });
    expect(grants.map((g) => g.role.key)).toContain("super_admin");
  });

  it("gives the admin a starter dashboard", async () => {
    const row = await admin();
    const widgets = await prisma.dashboardWidget.count({ where: { adminId: row!.id } });
    expect(widgets).toBeGreaterThan(0);
  });

  it("provisions the developer account and grants it the developer role", async () => {
    const dev = await prisma.user.findUnique({ where: { email: DEVELOPER_EMAIL } });
    expect(dev).not.toBeNull();
    expect(await verifyPassword(dev!.passwordHash!, DEVELOPER_PASSWORD)).toBe(true);
    const grants = await prisma.roleAssignment.findMany({
      where: { userId: dev!.id },
      include: { role: true },
    });
    expect(grants.map((g) => g.role.key)).toContain("developer");
  });

  it("produced an INSTANCE, not just two accounts", async () => {
    // The cheap non-vacuity check. Every assertion above is about two rows,
    // and all of them would still pass if the install had stopped right after
    // writing them. These are what it does around them: the reference data
    // before, the secrets after.
    expect(await prisma.country.count()).toBeGreaterThanOrEqual(200);
    expect(await prisma.role.count()).toBe(5);
    expect(await prisma.notificationEvent.count()).toBeGreaterThan(0);
    expect(await prisma.setting.count({ where: { key: "content_preview_secret" } })).toBe(1);
  });

  it("🔒 prints no password the operator gave it, and says which variables to remove", () => {
    const output = printed.join("\n");
    expect(output).not.toContain(ADMIN_PASSWORD);
    expect(output).not.toContain(DEVELOPER_PASSWORD);
    expect(output).toContain("✓ Installed.");
    expect(output).toContain(
      "⚠ Bootstrap read ADMIN_EMAIL, ADMIN_PASSWORD, DEVELOPER_EMAIL, DEVELOPER_PASSWORD and " +
        "never reads them again: remove them from the environment, ADMIN_PASSWORD and " +
        "DEVELOPER_PASSWORD first, which hold a password.",
    );
  });

  it("leaves the admin and the developer as two distinct accounts", async () => {
    // An install that silently promoted the admin to developer would hand the
    // client's own operator the tier that can read every instance.
    const row = await admin();
    const dev = await prisma.user.findUnique({ where: { email: DEVELOPER_EMAIL } });
    expect(dev!.id).not.toBe(row!.id);
  });
});
