import type { FastifyInstance, FastifyRequest } from "fastify";
import { adminAccess } from "../services/authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../services/authz/org-reach.js";
import { assertPersonInReach } from "../services/user/person-reach.js";

/**
 * A route that is the instance's whatever an organisation's role grants: what
 * it reads or changes belongs to no organisation. Goes after
 * `requirePermission`, with the permission that one asks for, since holding it
 * with `:all_orgs` is one way of speaking for the instance.
 */
export function instanceOnly(permission: string, messageKey: string) {
  return (request: FastifyRequest): Promise<void> => {
    assertSpeaksForTheInstance(adminAccess(request.adminUser!, permission), messageKey);
    return Promise.resolve();
  };
}

/**
 * A write of something every organisation shares: a role, a tax class, a
 * redirect, a shipping rate (#222). The permission first, then who is asking.
 * One key for all of them, since the answer is about the caller and not about
 * the record. `test/endpoint/_meta/instance-writes.test.ts` finds a write that
 * goes without it.
 */
export function instanceWrite(fastify: FastifyInstance, permission: string, where: string) {
  return [
    fastify.requirePermission(permission, where),
    instanceOnly(permission, "organization.instance_only"),
  ];
}

/**
 * A read that shows what every organisation did, or how the instance is set up:
 * failed jobs, service clients, a channel's account, the addresses visitors
 * asked for. Most shared records are open to read, since an organisation's
 * screens need them; `READS` in the same test says which, and why.
 */
export const instanceRead = instanceWrite;

/**
 * A route about one person, named by `userId` in its path: 404 as for nobody
 * where that person has done nothing in the acting organisation
 * (`person-reach.ts`). Goes after `requirePermission`.
 */
export function ownPersonOnly(permission: string) {
  return (request: FastifyRequest): Promise<void> =>
    assertPersonInReach(
      (request.params as { userId: string }).userId,
      adminAccess(request.adminUser!, permission),
    );
}
