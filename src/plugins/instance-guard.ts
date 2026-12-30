import type { FastifyInstance, FastifyRequest } from "fastify";
import { adminAccess, grantsSpeakForTheInstance } from "../services/authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../services/authz/org-reach.js";
import { assertPlatformAdmin } from "../services/organization/organization-access.js";
import { ROOT_ORGANIZATION_ID } from "../services/organization/constants.js";
import { assertPersonInReach } from "../services/user/person-reach.js";

/** Who is asking, as far as these guards read them. */
export interface Asker {
  organizationId: string;
  grants: readonly string[];
}

/** Where a guard of the instance answers "would you refuse them?" without a request. */
const REFUSES = "quarkinoInstanceRefuses";

/** Where the same guard says whom it lets through, for the document. */
const SPEAKS = "quarkinoInstanceSpeaker";

/**
 * Who may send an operation that is the instance's (`x-instance-only`, #368).
 *
 * - `all_orgs`: an operator acting in the root organisation, or holding the
 *   operation's permission for every organisation.
 * - `root`: only one acting in the root organisation.
 */
export type InstanceSpeaker = "all_orgs" | "root";

declare module "fastify" {
  interface FastifySchema {
    /**
     * Declared by a route whose refusal comes from a controller or a service,
     * and by no other: a guard of the route says it by itself. Only where the
     * refusal is the same whatever is sent; one that depends on the request is
     * told in the operation's description. Held to the real answers, both ways,
     * by `test/endpoint/_meta/instance-writes.test.ts`.
     */
    "x-instance-only"?: InstanceSpeaker;
  }
}

/** What a route's guards ask of its caller, the narrower of them; undefined when none asks. */
export function instanceSpeakerOf(hooks: readonly unknown[]): InstanceSpeaker | undefined {
  const asked = hooks.map((hook) => (hook as Record<string, unknown>)[SPEAKS]);
  return asked.includes("root") ? "root" : asked.includes("all_orgs") ? "all_orgs" : undefined;
}

/**
 * Whether a route's guards refuse this operator as somebody who does not speak
 * for the instance. The menu asks it (`nav.service.ts`), so that what it calls
 * read only is what the route refuses, and not a list kept beside it.
 */
export function refusesAsker(hooks: readonly unknown[]): ((asker: Asker) => boolean) | undefined {
  const asked = hooks
    .map((hook) => (hook as Record<string, unknown>)[REFUSES])
    .filter((refuses): refuses is (asker: Asker) => boolean => typeof refuses === "function");
  return asked.length === 0 ? undefined : (asker) => asked.some((refuses) => refuses(asker));
}

/**
 * A route that is the instance's whatever an organisation's role grants: what
 * it reads or changes belongs to no organisation. Goes after
 * `requirePermission`, with the permission that one asks for, since holding it
 * with `:all_orgs` is one way of speaking for the instance.
 */
export function instanceOnly(permission: string, messageKey: string) {
  const guard = (request: FastifyRequest): Promise<void> => {
    assertSpeaksForTheInstance(adminAccess(request.adminUser!, permission), messageKey);
    return Promise.resolve();
  };
  const refuses = (asker: Asker) => !grantsSpeakForTheInstance(asker, permission);
  const speaker: InstanceSpeaker = "all_orgs";
  return Object.assign(guard, { [REFUSES]: refuses, [SPEAKS]: speaker });
}

/**
 * A route that acts on everybody's data and is asked from the root on purpose:
 * from inside one organisation it is refused by name, even to who holds the
 * permission for every one. Goes after `requirePermission`, and before a step-up.
 */
export function rootOnly(messageKey: string) {
  const guard = (request: FastifyRequest): Promise<void> => {
    const { organization } = request.adminUser!;
    assertSpeaksForTheInstance(
      { organizationId: organization.id, orgScope: organization.isRoot ? "all_orgs" : "own_org" },
      messageKey,
    );
    return Promise.resolve();
  };
  const refuses = (asker: Asker) => asker.organizationId !== ROOT_ORGANIZATION_ID;
  const speaker: InstanceSpeaker = "root";
  return Object.assign(guard, { [REFUSES]: refuses, [SPEAKS]: speaker });
}

/**
 * A route only the root answers, even to who holds the permission for every
 * organisation: making an organisation. Goes after `requirePermission`.
 */
export function platformOnly(permission: string) {
  const guard = (request: FastifyRequest): Promise<void> => {
    assertPlatformAdmin(request.adminUser!, permission);
    return Promise.resolve();
  };
  const refuses = (asker: Asker) => asker.organizationId !== ROOT_ORGANIZATION_ID;
  const speaker: InstanceSpeaker = "root";
  return Object.assign(guard, { [REFUSES]: refuses, [SPEAKS]: speaker });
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
