import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { CAPABILITIES } = await import("../../src/services/authz/capabilities.js");
const { expandAlias } = await import("../../src/services/authz/legacy-aliases.js");

/**
 * The fourteen endpoints nobody could reach (#691), from both sides.
 *
 * ## What was wrong
 *
 * `claims` and `membership_plans` were declared in the permission catalogue and
 * expanded to by no capability. Every route gated on them answered **403 to
 * everybody**, a super-admin included, from the day it shipped — and every test
 * around them passed, because "an unauthorised actor is refused" is what an
 * admin route gets asserted about and a gate shut against the world satisfies
 * it perfectly.
 *
 * ## So this file asserts BOTH directions, and that is the whole point
 *
 * A one-sided test cannot tell a working gate from a sealed one. Each endpoint
 * is therefore called twice: once by an operator built holding the capability
 * that grants it, and once by an operator holding nothing.
 *
 * The passing side is asserted as **not 403**, not as 200. Half of these
 * endpoints answer 404 or 422 for a record the fixture never created, and
 * insisting on 200 would mean building nine unrelated fixtures to learn one
 * thing. What is being measured is the gate, and a 404 is past it.
 *
 * ## The table cannot silently lose a row
 *
 * `ENDPOINTS` is hand-written — a URL and a method are not derivable from a
 * route file without parsing it — so the first test derives the PERMISSIONS the
 * two route files gate on and asserts the table covers exactly those. A row
 * deleted, or an endpoint added upstream, fails there rather than quietly
 * shrinking what this file measures.
 *
 * ## And the capability is derived, not looked up
 *
 * Which capability grants `claims.process` is exactly the question #691 is
 * about, so hand-writing the answer here would be asserting my own assumption.
 * `granterOf` searches the vocabulary for a capability that expands to the
 * permission, and a permission nothing grants makes the whole file fail loudly
 * rather than the endpoint quietly 403.
 */

const REPO_ROOT = new URL("../../", import.meta.url).pathname;

interface Endpoint {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  permission: string;
  body?: Record<string, unknown>;
}

/**
 * The fourteen #691 opened and the four added to `claims.routes.ts` since: nine
 * there, nine in `membership-plans.routes.ts`.
 */
const ENDPOINTS: Endpoint[] = [
  { method: "GET", url: "/admin/claims", permission: "claims.list" },
  { method: "GET", url: "/admin/claims/nope", permission: "claims.list" },
  {
    method: "POST",
    url: "/admin/claims/nope/inspect",
    permission: "claims.process",
    body: { claimItemId: "x" },
  },
  {
    method: "POST",
    url: "/admin/claims/nope/decide",
    permission: "claims.process",
    body: { claimItemId: "x", outcome: "ACCEPTED" },
  },
  {
    method: "POST",
    url: "/admin/claims/nope/transition",
    permission: "claims.process",
    body: { toStateKey: "received" },
  },
  {
    method: "POST",
    url: "/admin/claims",
    permission: "claims.create",
    body: { orderId: "nope", reasonKey: "x", items: [{ orderLineId: "x", quantity: 1 }] },
  },
  {
    method: "POST",
    url: "/admin/claims/reasons",
    permission: "claims.config",
    body: { key: "k", name: "N", deadlineDays: 14 },
  },
  {
    method: "PATCH",
    url: "/admin/claims/reasons/nope",
    permission: "claims.config",
    body: { name: "N" },
  },
  { method: "DELETE", url: "/admin/claims/reasons/nope", permission: "claims.config" },
  { method: "GET", url: "/admin/membership-plans/categories", permission: "membership_plans.list" },
  {
    method: "POST",
    url: "/admin/membership-plans/categories",
    permission: "membership_plans.create",
    body: { key: "k", name: "N" },
  },
  {
    method: "DELETE",
    url: "/admin/membership-plans/categories/nope",
    permission: "membership_plans.destroy",
  },
  {
    method: "GET",
    url: "/admin/membership-plans/entitlements",
    permission: "membership_plans.list",
  },
  { method: "GET", url: "/admin/membership-plans", permission: "membership_plans.list" },
  { method: "GET", url: "/admin/membership-plans/nope", permission: "membership_plans.view" },
  {
    method: "POST",
    url: "/admin/membership-plans",
    permission: "membership_plans.create",
    body: { key: "p", name: "P" },
  },
  {
    method: "PATCH",
    url: "/admin/membership-plans/nope",
    permission: "membership_plans.edit",
    body: { name: "P" },
  },
  { method: "DELETE", url: "/admin/membership-plans/nope", permission: "membership_plans.destroy" },
];

/** A capability in the vocabulary that expands to this permission. */
function granterOf(permission: string): string {
  const holder = CAPABILITIES.find((c) => expandAlias(c).includes(permission));
  if (!holder) {
    throw new Error(
      `no capability expands to \`${permission}\` — that is #691 itself, and this file ` +
        `cannot build an actor who may pass the gate`,
    );
  }
  return holder;
}

describe("the gates #691 sealed, opened and asserted both ways", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const uid = () => Math.random().toString(36).slice(2, 10);

  /** An admin holding exactly `capabilities`, and nothing else. */
  async function admin(capabilities: string[]): Promise<string> {
    const user = await prisma.user.create({
      data: { email: `gate-${uid()}@x.com`, role: "ADMIN" },
    });
    const role = await prisma.role.create({
      data: { key: `gate_${uid()}`, name: "Gate", level: 30 },
    });
    if (capabilities.length > 0) {
      await prisma.roleCapability.createMany({
        data: capabilities.map((capability) => ({ roleId: role.id, capability })),
      });
    }
    await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
    await invalidateUser(user.id);
    return `access_token=${app.jwt.sign({ userId: user.id })}`;
  }

  const call = (endpoint: Endpoint, cookie: string) =>
    app.inject({
      method: endpoint.method,
      url: endpoint.url,
      headers: { cookie },
      ...(endpoint.body ? { payload: endpoint.body } : {}),
    });

  // --- the corpus, before any verdict ---------------------------------------

  it("🔒 the table covers exactly the permissions those two route files gate on", () => {
    const gated = new Set<string>();
    for (const file of ["claims.routes.ts", "membership-plans.routes.ts"]) {
      const source = readFileSync(join(REPO_ROOT, "src/routes/admin", file), "utf8");
      for (const match of source.matchAll(/requirePermission\(\s*"([a-z0-9_.]+)"/g)) {
        gated.add(match[1]!);
      }
    }
    const covered = new Set(ENDPOINTS.map((e) => e.permission));
    // Both directions. A permission the routes gate on and the table does not
    // exercise is an endpoint this file silently stopped measuring; a
    // permission in the table that no route gates on is a row asserting
    // nothing.
    expect([...gated].sort()).toEqual([...covered].sort());
    expect(ENDPOINTS.length).toBe(18);
  });

  it("🔒 every permission in the table has a capability that grants it", () => {
    // The precondition of the whole file, stated as its own assertion so a
    // regression reads as "#691 came back" rather than as fourteen 403s.
    for (const endpoint of ENDPOINTS) {
      expect(() => granterOf(endpoint.permission), endpoint.permission).not.toThrow();
    }
  });

  // --- both directions ------------------------------------------------------

  it("🔒 an operator holding the grant is not refused by the gate", async () => {
    const refused: string[] = [];
    for (const endpoint of ENDPOINTS) {
      const cookie = await admin([granterOf(endpoint.permission)]);
      const res = await call(endpoint, cookie);
      // Past the gate is the claim. A 404 for a record the fixture never made
      // is past it; a 403 is not.
      if (res.statusCode === 403) {
        refused.push(`${endpoint.method} ${endpoint.url}  (${endpoint.permission})`);
      }
    }
    expect(
      refused,
      "these are gated on a permission their holder's capability expands to, and still refused " +
        "them — the gate and the alias table disagree:\n  " +
        refused.join("\n  "),
    ).toEqual([]);
  });

  it("🔒 an operator holding nothing IS refused by the gate", async () => {
    // The other half, and the half that was passing all along. Without it,
    // opening the gates too far reads exactly like opening them correctly.
    const cookie = await admin([]);
    const allowed: string[] = [];
    for (const endpoint of ENDPOINTS) {
      const res = await call(endpoint, cookie);
      if (res.statusCode !== 403) {
        allowed.push(`${endpoint.method} ${endpoint.url} → ${res.statusCode}`);
      }
    }
    expect(
      allowed,
      "these let an operator with no capabilities through:\n  " + allowed.join("\n  "),
    ).toEqual([]);
  });

  it("🔒 a super-admin reaches every one — which is what #691 asked for", async () => {
    // Through the SEEDED role rather than a hand-built one: #691's headline is
    // that a super-admin was refused, and `SUPER_ADMIN_CAPABILITIES` is derived
    // from `CAPABILITIES`, so this is the assertion that the derivation and the
    // gate now agree.
    const { giveSystemRole } = await import("../helpers/actors.js");
    const user = await prisma.user.create({
      data: { email: `su-${uid()}@x.com`, role: "ADMIN" },
    });
    await giveSystemRole(user.id, "super_admin");
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;

    const refused: string[] = [];
    for (const endpoint of ENDPOINTS) {
      const res = await call(endpoint, cookie);
      if (res.statusCode === 403) refused.push(`${endpoint.method} ${endpoint.url}`);
    }
    expect(refused, "a super-admin is still refused:\n  " + refused.join("\n  ")).toEqual([]);
  });
});
