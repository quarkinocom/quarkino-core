import { beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { NO_CAPABILITIES } from "../../src/services/authz/capabilities.js";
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

// T20.14 — the security dashboard widgets (failed_logins + lockouts) read the
// login-attempt log; both are audit:read-gated.

const NOW = new Date("2026-08-12T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

function ctx(): WidgetResolveContext {
  return {
    config: {},
    range: resolveRange(30, NOW, "UTC"),
    admin: {
      id: "a",
      capabilities: NO_CAPABILITIES,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: [],
    },
    reach: { organizationId: ROOT_ORGANIZATION_ID, orgScope: "all_orgs" },
    now: NOW,
  };
}
async function resolve(key: string): Promise<WidgetData> {
  const def = getWidget(key);
  if (!def) throw new Error(`widget ${key} not registered`);
  return def.resolve(ctx());
}

beforeEach(resetDatabase);

async function seed() {
  const mk = (overrides: Record<string, unknown>) => ({
    email: "x@x.com",
    success: false,
    method: "password",
    context: "admin",
    ...overrides,
  });
  await prisma.loginAttempt.createMany({
    data: [
      mk({ failureReason: "bad_password", createdAt: daysAgo(0) }),
      mk({ failureReason: "bad_password", createdAt: daysAgo(1) }),
      mk({ failureReason: "locked", createdAt: daysAgo(1) }),
      mk({ failureReason: "locked", createdAt: daysAgo(2) }),
      mk({ success: true, failureReason: null, createdAt: daysAgo(0) }), // a success — not a failure
      mk({ failureReason: "bad_password", createdAt: daysAgo(40) }), // outside the 30d window
    ],
  });
}

describe("Security dashboard widgets (M20 T20.14)", () => {
  it("security.failed_logins counts failures in range with a zero-filled per-day spark", async () => {
    await seed();
    const data = await resolve("security.failed_logins");
    if (data.kind !== "stat") throw new Error("expected stat");
    // 4 failures in the 30d window (2 bad_password + 2 locked); the success and
    // the 40d-old failure are excluded.
    expect(data.value).toBe(4);
    expect(data.spark).toHaveLength(30);
  });

  it("security.lockouts counts only lockout events in range", async () => {
    await seed();
    const data = await resolve("security.lockouts");
    if (data.kind !== "stat") throw new Error("expected stat");
    expect(data.value).toBe(2);
  });

  it("both widgets are audit:read-gated", () => {
    expect(getWidget("security.failed_logins")?.capability).toBe("audit:read");
    expect(getWidget("security.lockouts")?.capability).toBe("audit:read");
  });
});
