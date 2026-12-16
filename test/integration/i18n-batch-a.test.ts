import { readdirSync, readFileSync, statSync } from "node:fs";
import { giveSystemRole } from "../helpers/actors.js";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/lib/cache/locale-cache.js", () => ({
  getCachedLocaleConfig: vi.fn(async () => null),
  setCachedLocaleConfig: vi.fn(async () => {}),
  bustLocaleConfigCache: vi.fn(async () => {}),
  LOCALE_CONFIG_TTL_SECONDS: 60,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

/** Batch A dirs migrated to message keys (M27 T27.6). */
const BATCH_A_DIRS = [
  "src/services/auth",
  "src/services/security",
  "src/services/account",
  "src/services/user",
  "src/controllers/auth",
];

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsFiles(full));
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

describe("M27 T27.6 — batch A is fully message-keyed", () => {
  it("has no literal-string throws left in auth/security/account/user", () => {
    // Matches `throw new SomethingError("…literal…")` — the pattern the migration removes.
    const literalThrow = /throw new [A-Za-z]+Error\("/;
    const offenders: string[] = [];
    for (const dir of BATCH_A_DIRS) {
      for (const file of tsFiles(dir)) {
        if (literalThrow.test(readFileSync(file, "utf8"))) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("M27 T27.6 — batch A errors localize", () => {
  let app: FastifyInstance;
  const adminCookie = async () => {
    const a = await prisma.user.create({
      data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(a.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: a.id })}`;
  };

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  it("a missing user is 'کاربر یافت نشد.' in fa and 'User not found.' in en", async () => {
    const cookie = await adminCookie();
    const fa = await app.inject({
      method: "GET",
      url: "/admin/users/does-not-exist?locale=fa",
      headers: { cookie },
    });
    expect(fa.statusCode).toBe(404);
    expect(fa.json().error).toMatchObject({ code: "NOT_FOUND", message: "کاربر یافت نشد." });
    expect(fa.headers["content-language"]).toBe("fa");

    const en = await app.inject({
      method: "GET",
      url: "/admin/users/does-not-exist?locale=en",
      headers: { cookie },
    });
    expect(en.json().error.message).toBe("User not found.");
  });
});
