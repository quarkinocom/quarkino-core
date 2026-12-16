import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { SYSTEM_ROLES } from "../../src/services/authz/system-roles.js";

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdmin, asAdminWithCapability, asDeveloper } = await import("../helpers/actors.js");

/**
 * `asAdmin(app, [...])` hands back an actor holding EXACTLY what was named (#1014).
 *
 * It used to assign the lowest SYSTEM role granting the list, and that role holds
 * whatever else it happens to hold. `ROLES_BY_PRIVILEGE` has a cliff in it — the
 * three narrow roles carry 4–6 capabilities between them and the next entry
 * carries 37 — so 25 of the 39 capabilities a system role holds resolved to an
 * actor carrying 35 or more nobody asked for. `users:manage`, `settings:manage`
 * and `notifications:manage` alone were 172 call sites, all landing on
 * `super_admin`.
 *
 * Why a guard and not just a fix: **an over-privileged actor and a missing
 * permission produce the same status code.** The benign direction is a 403 that
 * cannot fail. The dangerous one was nearly shipped as a security finding — a
 * lane got 201 where it expected 403 on the profile-field definitions, because
 * the `users:manage` actor was also carrying the `settings:manage` that surface
 * gates on. A guard red for the wrong reason, and in a QA programme a red looks
 * like success, so nobody audits it.
 *
 * The assertions read the ROWS, because since #537 an admin's capabilities come
 * from rows. Asserting what the helper was asked for would test the argument.
 */
describe("actor holdings (#1014)", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
  });

  async function held(userId: string): Promise<string[]> {
    const rows = await prisma.roleCapability.findMany({
      where: { role: { assignments: { some: { userId } } } },
      select: { capability: true },
    });
    return rows.map((r) => r.capability).sort();
  }

  it("gives exactly the capabilities named — not the role that happens to hold them", async () => {
    const actor = await asAdmin(app, ["users:manage"]);
    expect(await held(actor.id)).toEqual(["users:manage"]);
  });

  it("gives exactly the capabilities named when several are", async () => {
    const actor = await asAdmin(app, ["users:manage", "orders:manage"]);
    expect(await held(actor.id)).toEqual(["orders:manage", "users:manage"]);
  });

  it("still gives a super-admin when nothing is named — that case was always honest", async () => {
    const spec = SYSTEM_ROLES.find((r) => r.key === "super_admin")!;
    expect(await held((await asAdmin(app)).id)).toEqual([...spec.capabilities].sort());
    // The empty array is the same request written the other way, and 46 call
    // sites use it.
    expect(await held((await asAdmin(app, [])).id)).toEqual([...spec.capabilities].sort());
  });

  it("asDeveloper is the install TIER, not the developer-only list", async () => {
    // It used to ask for DEVELOPER_CAPABILITIES and arrive at the role by
    // resolution. A developer deleting a system role needs `roles.destroy`,
    // which comes from `users:manage` — not from anything developer-only.
    const spec = SYSTEM_ROLES.find((r) => r.key === "developer")!;
    expect(await held((await asDeveloper(app)).id)).toEqual([...spec.capabilities].sort());
  });

  it("agrees with asAdminWithCapability, which is what it now shares a minter with", async () => {
    const a = await asAdmin(app, ["media:manage"]);
    const b = await asAdminWithCapability(app, ["media:manage"]);
    expect(await held(a.id)).toEqual(await held(b.id));
  });

  it("🔴 the cliff this guards against is still in the role list", async () => {
    // Non-vacuity with teeth. If someone flattens ROLES_BY_PRIVILEGE so every
    // role holds a handful, the assertions above keep passing while the hazard
    // they exist for is gone — and the next person deletes them as redundant.
    // This fails instead, and says why.
    const sizes = ["editor", "fulfillment", "support", "super_admin", "developer"].map(
      (k) => SYSTEM_ROLES.find((r) => r.key === k)!.capabilities.length,
    );
    const narrow = Math.max(sizes[0]!, sizes[1]!, sizes[2]!);
    const broad = Math.min(sizes[3]!, sizes[4]!);
    expect(
      broad - narrow,
      `the privilege cliff is what makes resolving-to-a-role dangerous: the narrow roles hold at ` +
        `most ${narrow} and the broad ones at least ${broad}. If that gap has closed, re-read #1014 ` +
        `before assuming these tests are still about anything.`,
    ).toBeGreaterThan(20);
  });
});
