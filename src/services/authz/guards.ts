import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError, ForbiddenError, ServiceUnavailableError } from "../../utils/app-error.js";
import { parseScopedCapability, resolveCapabilities } from "./capability-resolver.js";
import { widestScope, type GrantScope } from "./actions.js";
import {
  isDeveloperCapability,
  UNASSIGNED_BY_DEFAULT,
  type AnyCapability,
  type Capability,
} from "./capabilities.js";
import { liveGrantFilter, UNBOUNDED_GRANT } from "./grant-expiry.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { whereForOrg } from "./scope.js";

/**
 * The four guards on the grant path (M33 T33.1d).
 *
 * "Edit roles" is one careless step away from "become a developer", so this is
 * the security of the milestone rather than a check attached to it. Every guard
 * is enforced **server-side, against the actor's state before their own edit** —
 * an operator widening the role they themselves hold is the subtle case, and a
 * subset check run against the post-edit set would wave it straight through.
 *
 * 1. **Self-grant** — the grants an actor hands out must be a subset of what
 *    they already hold. This subsumes the developer-tier case: a super-admin
 *    does not hold `instance:manage`, so they cannot grant it.
 * 2. **Level** — an actor may only act on a role ranked strictly BELOW their
 *    own. Strictly, not "at or below": two peers able to rewrite each other's
 *    role is the same escalation with an extra step.
 * 3. **System roles** are immutable in the ways code depends on — no delete, no
 *    re-key. Name and description stay editable, because those are labels.
 * 4. **The lock-out floor** — no change may leave the instance with nobody
 *    holding `instance:manage`. An instance that cannot administer itself is
 *    not recoverable through the API that locked it.
 */

/** Every role, and their grants, that this actor holds — the pre-edit truth. */
export interface ActorAuthority {
  userId: string;
  capabilities: ReadonlySet<AnyCapability>;
  /** The highest level among the actor's roles. Higher is more powerful. */
  level: number;
}

/**
 * The actor's authority, resolved from rows.
 *
 * An admin holding no role ranks at zero and can act on nothing — which is the
 * correct answer once roles are the only source (#537), and the reason every
 * admin is given one at creation.
 */
export async function resolveActorAuthority(userId: string): Promise<ActorAuthority> {
  const [capabilities, row] = await Promise.all([
    resolveCapabilities(userId),
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        // An expired assignment confers no rank (#150), exactly as it confers
        // no capability — otherwise a lapsed contractor would still outrank the
        // people they used to.
        roleAssignments: {
          where: liveGrantFilter(),
          select: { role: { select: { level: true } } },
        },
      },
    }),
  ]);

  const level =
    row && row.roleAssignments.length > 0
      ? Math.max(...row.roleAssignments.map((a) => a.role.level))
      : 0;
  return { userId, capabilities: new Set(capabilities), level };
}

/**
 * The actor's rank for an act INSIDE one organisation (#978).
 *
 * `resolveActorAuthority` above reads `RoleAssignment` rows, which are the
 * GLOBAL grant table. A membership's role is not one of them, so an operator
 * whose only power is `memberships:manage` inside their own company ranks at
 * **zero** by that reckoning — and `assertOutranks` would then refuse them
 * every act on the organisation they administer, which is the one place they
 * are supposed to be able to act.
 *
 * That is the second half of #978, and it is the half the issue does not name:
 * the reported defect is that no rank was checked at all, and the trap is that
 * checking the global rank produces the wrong answer for exactly the callers
 * the endpoint exists for.
 *
 * So the level is the higher of the two — global rank, and the rank of the role
 * this person holds inside THIS organisation. Deliberately a widening rather
 * than a replacement, and deliberately a separate function rather than an
 * option on the one above:
 *
 * - the widening reaches only acts scoped to `organizationId`. Nobody gains
 *   rank in root, in another organisation, or on the global role surface — a
 *   `PATCH /admin/roles/:id` still resolves through `resolveActorAuthority` and
 *   still sees the global number.
 * - it cannot narrow. A platform operator with no membership keeps their global
 *   rank, which is what makes the organisation list administrable from outside.
 *
 * `Role.level` is global and therefore comparable across organisations — the
 * property `scoped-tables.test.ts` pins for exactly this reason.
 */
export async function resolveActorLevelIn(userId: string, organizationId: string): Promise<number> {
  const global = (await resolveActorAuthority(userId)).level;
  if (organizationId === ROOT_ORGANIZATION_ID) return global;

  const membership = await prisma.membership.findFirst({
    // Through the helper rather than a literal `organizationId`, so the read is
    // narrowed by the same mechanism every other scoped read uses — and so the
    // tenancy registry can see that it is. It caught this one on the way in.
    where: { userId, ...whereForOrg("own_org", organizationId), ...liveGrantFilter() },
    select: { role: { select: { level: true } } },
  });
  return Math.max(global, membership?.role?.level ?? 0);
}

/**
 * Whoever acts on an organisation's members, as the request resolved them.
 *
 * `capabilities` is the set the acting organisation gives them
 * (`request.adminUser.capabilities`, from `scopedCapabilitiesForContext`), and
 * it is passed rather than looked up again (#302). Read from their global roles
 * and their membership together, it let an operator hand out here, through a
 * role, what they could not use here themselves.
 */
export interface OrganizationActor {
  id: string;
  capabilities: ReadonlySet<string>;
}

/** That actor's authority over one organisation's members: what they act with, and their rank there. */
export async function actorAuthorityIn(
  actor: OrganizationActor,
  organizationId: string,
): Promise<ActorAuthority> {
  return {
    userId: actor.id,
    capabilities: actor.capabilities as ReadonlySet<AnyCapability>,
    level: await resolveActorLevelIn(actor.id, organizationId),
  };
}

const UNASSIGNED: ReadonlySet<string> = new Set(UNASSIGNED_BY_DEFAULT);

/**
 * Guard 1 — nobody grants what they do not hold.
 *
 * `held` is the actor's set as it stood BEFORE this request. Passing a
 * post-edit set here would let an operator widen their own role in one call.
 */
export function assertMayGrant(actor: ActorAuthority, requested: readonly string[]): void {
  // F-232: a capability of `UNASSIGNED_BY_DEFAULT` is held by no role when the
  // instance is provisioned (#560), so "only what you hold" made it a gate
  // nobody could ever open. The install tier, which holds `instance:manage`,
  // is the one that decides to hand one out: it may grant these without
  // holding them. Everybody else still grants only what they hold, so once
  // given, such a capability is passed on by its holders like any other.
  const decidesUnassigned = actor.capabilities.has("instance:manage");
  const beyond = requested.filter(
    (c) => !actor.capabilities.has(c as Capability) && !(decidesUnassigned && UNASSIGNED.has(c)),
  );
  if (beyond.length > 0) {
    throw new ForbiddenError({
      messageKey: "role.cannot_grant_capability_you_lack",
      params: { capabilities: beyond.join(", ") },
    });
  }
}

/**
 * Guard 1, for a role handed to somebody (F-026, #249): the actor must hold
 * every capability the role carries, by bare name, as `setUserRoles` asks.
 * The rank (`assertOutranks`) says whose role it may be; this says what it may
 * carry. A role at or below the actor's level can still carry what the actor
 * does not hold, and handing it out is escalation by proxy.
 */
export function assertMayHandOutRole(
  actor: ActorAuthority,
  role: { capabilities: readonly { capability: string }[] },
): void {
  assertMayGrant(
    actor,
    role.capabilities.map((row) => parseScopedCapability(row.capability).capability),
  );
}

/**
 * Whether the actor may give this role to somebody: both rules above and below,
 * as a question. What a picker offers (#349) is then what the write accepts.
 */
export function mayGiveRole(
  actor: ActorAuthority,
  role: { key: string; level: number; capabilities: readonly { capability: string }[] },
): boolean {
  try {
    assertOutranks(actor, role.level, role.key);
    assertMayHandOutRole(actor, role);
    return true;
  } catch (error) {
    if (error instanceof ForbiddenError) return false;
    throw error;
  }
}

/**
 * Guard 1, for a role whose grants are being REPLACED (F-304).
 *
 * Judges what the change ADDS, not the whole body. A role that already holds a
 * capability the operator lacks keeps it through their edit, because keeping
 * is not granting: judging the whole set meant such a role could not be edited
 * at all by anyone who did not hold everything in it, and the edit that was
 * refused was often one that added nothing they lacked.
 *
 * Two things are granted by a change: a capability the role did not hold, and
 * a scope WIDER than the one it held. Both are judged as `assertMayGrant`
 * judges a grant, by the capability's name: authority is about what a role may
 * do, never how far it reaches (#989), so the operator is asked to hold the
 * capability, not a particular scope of it. A scope that stays or narrows is
 * not judged.
 *
 * `held` is what the role has now, by bare capability name.
 */
export function assertMayChangeGrants(
  actor: ActorAuthority,
  held: ReadonlyMap<string, GrantScope | null>,
  requested: readonly { capability: string; scope: GrantScope | null }[],
): void {
  const judged = requested.filter(
    ({ capability, scope }) =>
      !held.has(capability) ||
      (scope !== (held.get(capability) ?? null) &&
        widestScope(scope, held.get(capability)) === scope),
  );
  assertMayGrant(
    actor,
    judged.map(({ capability }) => capability),
  );
}

/**
 * Guard 2 — an actor may only act on a role ranked strictly below their own.
 *
 * Applies to editing a role, changing its grants, deleting it, and assigning it
 * to somebody. Also applies to the level an actor sets when creating a role,
 * which is the same escalation wearing a different verb.
 */
export function assertOutranks(
  actor: Pick<ActorAuthority, "level">,
  targetLevel: number,
  roleKey?: string,
): void {
  if (actor.level <= targetLevel) {
    throw new ForbiddenError({
      messageKey: "role.cannot_act_on_role_at_or_above_your_level",
      params: { role: roleKey ?? String(targetLevel), level: String(targetLevel) },
    });
  }
}

/**
 * An operator may only act on somebody every one of whose roles they outrank
 * (#817 AC 3; M81 T81.20 for the two acts on an account's status; the M81
 * review's A1 and #1418 for its email, its phone, its sessions and its erasure).
 *
 * The same rule `setUserRoles` applies when a grant is REMOVED, and for the same
 * reason: an operator who cannot strip a super-admin's role must not be able to
 * reach the same end by ending their admin access altogether. Expired
 * assignments are excluded — a role somebody no longer holds is not authority
 * they have, and counting it would let a lapsed grant protect an account
 * forever.
 *
 * An account holding no role passes: a customer's account is anybody's to act
 * on who holds the permission the route asks for. That is read from the GRANTS
 * and not from `User.role`, because a demoted account keeps its grants (#817)
 * and is still somebody's senior the day it is promoted again.
 */
export async function assertOutranksEveryRoleOf(id: string, actorId: string): Promise<void> {
  const held = await prisma.roleAssignment.findMany({
    where: { userId: id, ...liveGrantFilter() },
    select: { role: { select: { key: true, level: true } } },
  });
  if (held.length === 0) return;
  const actor = await resolveActorAuthority(actorId);
  for (const { role } of held) assertOutranks(actor, role.level, role.key);
}

/** Guard 3 — a system role's key is an address the code and seeds use. */
export function assertNotSystemRole(isSystem: boolean, what: "delete" | "rekey"): void {
  if (!isSystem) return;
  throw new ConflictError({
    messageKey:
      what === "delete"
        ? "role.system_role_cannot_be_deleted"
        : "role.system_role_cannot_be_rekeyed",
  });
}

/** The capability whose disappearance would lock the instance out of itself. */
export const FLOOR_CAPABILITY = "instance:manage";

type TxClient = Omit<
  PrismaClient,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

/**
 * Take the instance-administrator lock for the rest of the transaction (#1078).
 *
 * ## Why a lock at all
 *
 * Every guard over this invariant is a COUNT and then a write, and a
 * transaction is not serialisability. Under READ COMMITTED two callers removing
 * the last two administrators both count two, both pass, and both write — and
 * the instance is left with nobody who can undo it, because the same guard now
 * refuses every attempt to promote somebody back. Measured, not reasoned about:
 * eight concurrent demotions of eight administrators left **zero**.
 *
 * ## Why an advisory lock and not `SELECT … FOR UPDATE`
 *
 * The set this protects is defined by **two tables**. An administrator stops
 * being one when their `users` row changes (demoted, disabled, erased) *or*
 * when a `role_assignments` row changes (the grant revoked, or given an end
 * date). Locking the admin rows serialises the first mechanism and does nothing
 * about the second, so the two halves of one invariant would still race each
 * other. What has to be serialised is the QUESTION — "who can administer this
 * instance" — and a question is a name rather than a row.
 *
 * It is transaction-scoped, so the commit or the rollback releases it and there
 * is nothing to unlock by hand. One key for the whole instance, deliberately:
 * unlike a per-admin lock (#808) the invariant here really is global — it is
 * about the size of a set, not about one row — so a narrower key would be a
 * lock that does not hold. The cost is that administrator removals serialise
 * with each other, which is a handful of operations in a system's lifetime.
 *
 * 🔴 **Take it before the first count, in every path that can remove an
 * administrator.** A path that skips it is not slightly weaker; it is the whole
 * defect, because it never waits for the paths that do.
 */
export async function lockAdministratorFloor(tx: TxClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('instance:administrators'))`;
}

/**
 * How long a transaction that takes the administrator lock may wait (#1379).
 *
 * The lock makes these transactions a queue, so the client's defaults measure
 * the wrong thing. Two seconds to be given a connection and five to finish are
 * right for a transaction that runs alone; the eighth in a queue spends that
 * long waiting for the seven before it, and on a slow database it gave up
 * before it started and the caller answered 500.
 */
export const ADMINISTRATOR_FLOOR_BUDGET = { maxWait: 15_000, timeout: 30_000 } as const;

/** Prisma's code for a transaction that could not start, or outlived its time. */
const TRANSACTION_OUT_OF_TIME = "P2028";

/**
 * The transaction every caller of `lockAdministratorFloor` runs in.
 *
 * It waits as long as a queue needs, and when even that is not enough it
 * refuses with a 503 the caller can retry. Nothing was written: the
 * transaction that ran out of time is rolled back.
 */
export async function administratorFloorTransaction<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  budget: { maxWait: number; timeout: number } = ADMINISTRATOR_FLOOR_BUDGET,
): Promise<T> {
  try {
    return await prisma.$transaction(work, budget);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === TRANSACTION_OUT_OF_TIME) {
      throw new ServiceUnavailableError({ messageKey: "authz.administrators_busy" });
    }
    throw error;
  }
}

/**
 * How many live accounts hold `instance:manage` right now.
 *
 * A live admin whose roles grant it. There is one source now (#537).
 *
 * **Only UNBOUNDED grants count** (#150). An instance whose sole
 * `instance:manage` holder holds it until Friday is an instance that locks
 * itself out on Friday, and a floor that counted them would call that change
 * safe. Because guard 4 runs this after every role write, one word here also
 * refuses the subtler act: putting an end date on the last holder's assignment
 * is a scheduled lock-out, and it is now refused at the moment it is scheduled
 * rather than discovered when it happens.
 */
export async function countFloorHolders(tx: TxClient): Promise<number> {
  const live: Prisma.UserWhereInput = { role: "ADMIN", deletedAt: null, status: "ACTIVE" };
  return tx.user.count({
    where: {
      ...live,
      roleAssignments: {
        some: {
          ...UNBOUNDED_GRANT,
          role: { capabilities: { some: { capability: FLOOR_CAPABILITY } } },
        },
      },
    },
  });
}

/**
 * Guard 4 — run INSIDE the transaction that made the change, after the write,
 * with the count taken BEFORE it.
 *
 * Checking afterwards rather than simulating is deliberate: a simulation has to
 * model every way a holder can disappear (a grant removed, a role deleted, an
 * assignment replaced) and will one day miss one. Counting the real state and
 * rolling back cannot.
 *
 * The `before` count is what makes this a guard rather than a blockade. The rule
 * is "no change may REMOVE the last holder", not "there must always be one":
 * an instance that never provisioned a developer — a fresh install, a test
 * database — would otherwise have every role write refused, which is a worse
 * lock-out than the one being prevented.
 */
export async function assertFloorSurvives(tx: TxClient, holdersBefore: number): Promise<void> {
  if (holdersBefore === 0) return;
  if ((await countFloorHolders(tx)) === 0) {
    throw new ConflictError({ messageKey: "role.would_lock_the_instance_out" });
  }
}

/**
 * The fifth guard: **may A impersonate B** (#154, for M34 T34.1b).
 *
 * Written here, next to the other four, and over the SAME `Role.level` — which
 * is the whole point of the issue. "May A act on B" already has an answer in
 * this codebase, and a second ranking invented for impersonation would be a
 * second thing to keep in step: the day somebody raised a role's level for the
 * grant path, the impersonation path would silently disagree.
 *
 * The rule is `assertOutranks`'s, restated for a different verb — **strictly**
 * below, not at or below. Two peers able to impersonate each other defeats
 * attribution, which is the only thing impersonation has going for it.
 *
 * ## The install tier is never impersonable
 *
 * Not "unless you outrank them": never, by anybody, including another holder.
 * A developer account is the one that can change what the instance is, so a
 * session that acts as one is an instance takeover with an audit trail that
 * says somebody was helping a customer.
 *
 * Keyed on the CAPABILITY rather than on the `developer` role key, because the
 * role key is a label and the capability is the tier. An operator who mints a
 * custom role granting `instance:manage` has created another install-tier
 * account, whatever they called it, and a check that read the key would wave it
 * through.
 *
 * ## One refusal, several reasons
 *
 * The verdict names WHY so the audit trail and the panel can, but
 * {@link assertMayImpersonate} throws a single keyed error. The other guards
 * name the target's level in their message; here that would tell an operator
 * who may not impersonate somebody exactly how far above them that account
 * ranks, and the refusal is not a place to disclose the org chart.
 */
export type ImpersonationVerdict =
  | "allowed"
  /** Impersonating yourself is not a session, it is a no-op with a token. */
  | "self"
  /** Equal rank counts as a refusal — see above. */
  | "not_outranked"
  /** The target holds the install tier. Refused whatever the actor holds. */
  | "install_tier_is_never_impersonable";

/**
 * May this actor impersonate this target?
 *
 * Both sides are an {@link ActorAuthority}, resolved by
 * {@link resolveActorAuthority} — one shape, one resolver, and no second
 * definition of "how powerful is this account".
 */
export function mayImpersonate(
  actor: ActorAuthority,
  target: ActorAuthority,
): ImpersonationVerdict {
  if (actor.userId === target.userId) return "self";
  for (const capability of target.capabilities) {
    if (isDeveloperCapability(capability)) return "install_tier_is_never_impersonable";
  }
  // Strictly below. `<=` is the guard; `<` would permit a peer.
  if (actor.level <= target.level) return "not_outranked";
  return "allowed";
}

/** The same answer as a refusal. Throws on anything but `allowed`. */
export function assertMayImpersonate(actor: ActorAuthority, target: ActorAuthority): void {
  if (mayImpersonate(actor, target) === "allowed") return;
  throw new ForbiddenError({ messageKey: "impersonation.not_permitted_against_this_account" });
}
