import { beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { NO_CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { giveSystemRole } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { getWidget } from "../../src/services/dashboard/widgets/registry.js";
import { resolveRange } from "../../src/services/dashboard/range.js";
import type {
  WidgetData,
  WidgetResolveContext,
} from "../../src/services/dashboard/widgets/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The widgets are the modules' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

const NOW = new Date("2026-08-12T12:00:00Z");

function ctx(overrides: Partial<WidgetResolveContext> = {}): WidgetResolveContext {
  return {
    config: {},
    reach: { organizationId: ROOT_ORGANIZATION_ID, orgScope: "all_orgs" },
    range: resolveRange(30, NOW, "UTC"),
    admin: {
      id: "admin-self",
      capabilities: NO_CAPABILITIES,
      organizationId: ROOT_ORGANIZATION_ID,
    },
    now: NOW,
    ...overrides,
  };
}

async function resolve(key: string, context: WidgetResolveContext): Promise<WidgetData> {
  const def = getWidget(key);
  if (!def) throw new Error(`widget ${key} not registered`);
  return def.resolve(context);
}

function daysAgo(n: number): Date {
  return new Date(NOW.getTime() - n * 86_400_000);
}

beforeEach(resetDatabase);

async function seed(): Promise<{ selfAdminId: string; customerId: string }> {
  // 4 non-deleted customers spread across time + 1 deleted (must be excluded).
  await prisma.user.create({
    data: { email: "c1@x.com", role: "CUSTOMER", createdAt: daysAgo(0) },
  });
  const c2 = await prisma.user.create({
    data: { email: "c2@x.com", role: "CUSTOMER", createdAt: daysAgo(0) },
  });
  await prisma.user.create({
    data: { email: "c3@x.com", role: "CUSTOMER", createdAt: daysAgo(5) },
  });
  await prisma.user.create({
    data: { email: "c4@x.com", role: "CUSTOMER", createdAt: daysAgo(40) },
  });
  await prisma.user.create({
    data: { email: "deleted@x.com", role: "CUSTOMER", createdAt: daysAgo(0), deletedAt: NOW },
  });

  // 2 admins (one is the acting admin).
  const self = await prisma.user.create({
    data: { email: "self@x.com", role: "ADMIN" },
  });
  await giveSystemRole(self.id, "super_admin");
  await prisma.user.create({ data: { email: "admin2@x.com", role: "ADMIN" } });

  // Refresh-token rows = login history (IP + device). The acting admin has an
  // active session; a second admin token + a customer token add other logins.
  await prisma.refreshToken.create({
    data: {
      userId: self.id,
      tokenHash: "h-self-1",
      ipAddress: "203.0.113.7",
      userAgent: "Firefox/130",
      createdAt: daysAgo(0),
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    },
  });
  await prisma.refreshToken.create({
    data: {
      userId: self.id,
      tokenHash: "h-self-expired",
      ipAddress: "203.0.113.8",
      userAgent: "Firefox/129",
      createdAt: daysAgo(10),
      expiresAt: daysAgo(1), // expired → not an active session
    },
  });
  await prisma.refreshToken.create({
    data: {
      userId: c2.id,
      tokenHash: "h-cust-1",
      ipAddress: "198.51.100.5",
      userAgent: "Safari/17",
      createdAt: daysAgo(1),
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    },
  });

  // Login-attempt log = what security.recent_logins now reads (T20.14): the
  // newest is a success (IP/device carried over from the old refresh-token
  // seed), plus an older failed attempt with a reason.
  await prisma.loginAttempt.createMany({
    data: [
      {
        email: "self@x.com",
        userId: self.id,
        success: true,
        method: "password",
        context: "admin",
        ipAddress: "203.0.113.7",
        userAgent: "Firefox/130",
        createdAt: daysAgo(0),
      },
      {
        email: "attacker@x.com",
        success: false,
        failureReason: "bad_password",
        method: "password",
        context: "admin",
        ipAddress: "10.0.0.9",
        userAgent: "curl/8",
        createdAt: daysAgo(1),
      },
    ],
  });

  return { selfAdminId: self.id, customerId: c2.id };
}

describe("Users & Security widgets (M19 T19.3)", () => {
  it("users.signups counts the range, builds a per-day series, and a prior-period delta", async () => {
    await seed();
    const data = await resolve("users.signups", ctx());
    if (data.kind !== "stat") throw new Error("expected stat");
    // c1, c2 (today) + c3 (5d) are in the 30d window; c4 (40d) is not; deleted excluded.
    expect(data.value).toBe(3);
    // c4 (40d ago) falls in the previous 30d window → delta 3 - 1 = 2.
    expect(data.delta).toBe(2);
    expect(data.spark).toHaveLength(30);
    expect(data.spark?.reduce((a, b) => a + b, 0)).toBe(3);
  });

  it("users.count scopes by the role config option (same widget, different result)", async () => {
    await seed();
    const admins = await resolve("users.count", ctx({ config: { role: "ADMIN" } }));
    const customers = await resolve("users.count", ctx({ config: { role: "CUSTOMER" } }));
    const all = await resolve("users.count", ctx({ config: { role: "all" } }));
    if (admins.kind !== "stat" || customers.kind !== "stat" || all.kind !== "stat") {
      throw new Error("expected stat");
    }
    expect(admins.value).toBe(2);
    expect(customers.value).toBe(4); // deleted customer excluded
    expect(all.value).toBe(6);
  });

  it("users.totals reports total / active / admins", async () => {
    await seed();
    const data = await resolve("users.totals", ctx());
    if (data.kind !== "list") throw new Error("expected list");
    // The resolver's rows carry the message of each label (#20 D14); the cache holds them so,
    // and the label is put in the reader's language when the tile is answered.
    expect(data.items).toEqual([
      { label: "Total", labelKey: "dashboard_widget.users_totals.item.total", value: 6 },
      { label: "Active", labelKey: "dashboard_widget.users_totals.item.active", value: 6 },
      { label: "Admins", labelKey: "dashboard_widget.users_totals.item.admins", value: 2 },
    ]);
  });

  it("users.recent_signups is newest-first and excludes soft-deleted", async () => {
    await seed();
    const data = await resolve("users.recent_signups", ctx());
    if (data.kind !== "list") throw new Error("expected list");
    const emails = data.items.map((i) => i.email);
    expect(emails).not.toContain("deleted@x.com");
    expect(emails.slice(0, 2)).toEqual(expect.arrayContaining(["c1@x.com", "c2@x.com"]));
    expect(emails[emails.length - 1]).toBe("c4@x.com"); // oldest last
  });

  it("security.recent_logins shows attempts (success + failure) newest-first, no token hash", async () => {
    await seed();
    const data = await resolve("security.recent_logins", ctx());
    if (data.kind !== "list") throw new Error("expected list");
    // newest = the successful sign-in
    expect(data.items[0]).toMatchObject({
      ip: "203.0.113.7",
      device: "Firefox/130",
      success: true,
    });
    // failed attempts are included, with a reason
    const failed = data.items.find((i) => i.success === false);
    expect(failed).toMatchObject({ failureReason: "bad_password" });
    for (const item of data.items) {
      expect(item).not.toHaveProperty("tokenHash");
      expect(item).toHaveProperty("ip");
    }
  });

  it("security.my_account returns ONLY the acting admin's active sessions", async () => {
    const { selfAdminId } = await seed();
    const data = await resolve(
      "security.my_account",
      ctx({
        admin: {
          id: selfAdminId,
          capabilities: NO_CAPABILITIES,
          organizationId: ROOT_ORGANIZATION_ID,
        },
      }),
    );
    if (data.kind !== "list") throw new Error("expected list");
    // Only the one non-expired session for self (the expired one + customer's are excluded).
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({ ip: "203.0.113.7" });
  });

  it("an out-of-range ?range clamps to the 30-day default", async () => {
    await seed();
    const clamped = await resolve("users.signups", ctx({ range: resolveRange(999, NOW, "UTC") }));
    if (clamped.kind !== "stat") throw new Error("expected stat");
    expect(clamped.spark).toHaveLength(30);
  });
});
