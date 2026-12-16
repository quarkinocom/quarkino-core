import type { FastifyInstance } from "fastify";
import { prisma } from "../../src/database/prisma.js";
import { issueTokenPair } from "../../src/services/auth/token.service.js";
import { invalidateUser } from "../../src/services/authz/capability-resolver.js";
import { SYSTEM_ROLES } from "../../src/services/authz/system-roles.js";

/**
 * Who a benchmark acts as (M30 T30.6, #1134).
 *
 * Shared by `bench.ts` and `bench-all.ts`. The batch runner used to ignore the
 * manifest's `actor` altogether and send every request without a session, so
 * any `/admin` or `/me` entry would have measured a 401.
 */

export { PERF_ADMIN_EMAIL, PERF_MEMBER_EMAIL } from "./accounts.js";
import { PERF_MEMBER_EMAIL } from "./accounts.js";

/**
 * An admin session for the bench, assembled the way the app resolves one (#762).
 *
 * 540 of the 748 endpoints are under `/admin`, and every one of them was
 * unmeasurable while the harness could only mint a customer: T30.43 had to
 * declare all seven of its endpoints `notBenchable` for this reason alone, and
 * a budget nobody can measure is not enforced.
 *
 * The cookie is the ordinary `access_token` — admins are not a separate
 * credential here. What makes one is `role: "ADMIN"` plus **role rows**: since
 * #537 an admin's capabilities come from `RoleCapability`, so a user with the
 * column and no assignment resolves to nothing and every gated route answers
 * 403. A bench that measured that 403 would report a fast endpoint and have
 * measured the refusal.
 *
 * Written against `SYSTEM_ROLES` rather than imported from `test/helpers`, so
 * the harness does not depend on the test tree; the seeding is the same shape
 * `ensureSystemRole` uses.
 */
export async function ensureAdmin(email: string, roleKey = "super_admin"): Promise<string> {
  const spec = SYSTEM_ROLES.find((role) => role.key === roleKey);
  if (!spec) {
    throw new Error(
      `unknown system role "${roleKey}" — expected one of ${SYSTEM_ROLES.map((r) => r.key).join(", ")}`,
    );
  }

  const role = await prisma.role.upsert({
    where: { key: spec.key },
    update: {},
    create: {
      id: spec.id,
      key: spec.key,
      name: spec.name,
      description: spec.description,
      level: spec.level,
      sortOrder: spec.sortOrder,
      isSystem: true,
    },
  });
  await prisma.roleCapability.createMany({
    data: spec.capabilities.map((capability) => ({ roleId: role.id, capability })),
    skipDuplicates: true,
  });

  const user = await prisma.user.upsert({
    where: { email },
    update: { role: "ADMIN" },
    create: { email, role: "ADMIN", emailVerifiedAt: new Date() },
  });
  await prisma.roleAssignment.upsert({
    where: { userId_roleId: { userId: user.id, roleId: role.id } },
    update: {},
    create: { userId: user.id, roleId: role.id },
  });
  // The resolver caches per user, and a bench re-run against a database whose
  // rows changed would otherwise drive the old answer.
  await invalidateUser(user.id);

  return user.id;
}

/** The perf member's id. Refuses, rather than benchmarking an account with no history. */
export async function findMember(email = PERF_MEMBER_EMAIL): Promise<string> {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) {
    throw new Error(`No ${email}. Give the member a history first: npm run perf:seed -- --member`);
  }
  return user.id;
}

/**
 * A session cookie the server accepts, minted the way sign-in mints one.
 *
 * Through `issueTokenPair`, so the access token carries a `sid` and every
 * request pays the session-liveness read a real one pays (#864). A token signed
 * as `{ userId }` alone is still honoured, but it skips that read, and a bench
 * using it measured a cheaper path than production takes.
 *
 * Minted per entry, not once per batch: the access token lives for
 * `ACCESS_TOKEN_TTL`, and a batch of three hundred entries outlives it.
 */
export async function sessionCookie(app: FastifyInstance, userId: string): Promise<string> {
  const pair = await issueTokenPair(app, userId, { userAgent: "quarkino-perf-bench" });
  return `access_token=${pair.accessToken}`;
}
