import type { FastifyBaseLogger } from "fastify";
import { logger as processLogger } from "../../../lib/logger.js";
import { LockBusyError, limitsApi } from "../../../modules/kernel/public/limits.js";
import {
  findAgentProfiles,
  touchLastAssigned,
} from "../../../repositories/helpdesk/agent-profile.repository.js";
import {
  countOpenOwned,
  findConversationPlace,
  findDepartmentSettings,
  findDepartmentsToRoute,
  findQueuedConversations,
  findRoutingDepartment,
  findTeamMemberIds,
  inRoutingTransaction,
  type QueuedConversation,
} from "../../../repositories/helpdesk/routing.repository.js";
import { AppError } from "../../../utils/app-error.js";
import { assign, canWorkIn, settleMove } from "./assignment.service.js";
import { presentAmong, releasersOf } from "./presence.service.js";
import {
  MANUAL_ROUTING,
  routingStrategyFor,
  type RoutingCandidate,
  type RoutingStrategy,
} from "./strategies.js";
import type { RouteTarget } from "./triggers.js";
import { routeChatQueue } from "../chat/routing/chat-routing.service.js";

/**
 * The routing engine (#182 C8, `shared-foundations.md` §9, D-011 §10): hands a
 * department's waiting conversations to its available operators, by the
 * strategy its settings name. Runs in the worker, as the `helpdesk.route` job.
 *
 * ## One pass per department at a time
 *
 * A pass holds `helpdesk:route:<departmentId>` for its length. A second pass
 * over the same department, whatever triggered it, finds the lock taken and
 * does nothing (`busy`): the first is already handing that queue out, and the
 * 30 s sweep passes again after it. So two passes never pick for one
 * conversation at once, and round robin never hands two conversations to the
 * same person because two passes read the same `lastAssignedAt`.
 *
 * ## And the write refuses a second owner anyway
 *
 * Every hand-out is `assign(…, { by: "system", onlyIfUnassigned: true })`: the
 * assignment service locks the conversation and writes only if nobody owns it,
 * else 409 `helpdesk.already_claimed`. An operator who claimed it while the
 * pass was choosing keeps it, and a lock that outlived its lifetime cannot
 * produce a second owner. The pass reads that 409 as "taken", not as a failure.
 *
 * ## Who is a candidate
 *
 * A member of the conversation's team who has declared themselves ONLINE, has
 * a live heartbeat (`hd:presence`, one `MGET` per pass), and may work the
 * conversation there: an ACTIVE membership holding `helpdesk:work`, and the
 * team active (`canWorkIn`, the same test the assignment makes). Nobody: the
 * conversation stays in the team's queue, where every member sees it and may
 * claim it.
 */

/** Long enough for a pass over {@link PASS_LIMIT} conversations; a pass that outlives it is stopped by nothing, and the write still refuses a second owner. */
export const ROUTE_LOCK_TTL_MS = 60_000;
/** The most conversations one pass hands out; the rest wait for the next. */
export const PASS_LIMIT = 200;

export const routeLockKey = (departmentId: string) => `helpdesk:route:${departmentId}`;

export type PassOutcome =
  | { kind: "routed"; assigned: number; waiting: number }
  /** Another pass holds the department. */
  | { kind: "busy" }
  /** Nothing to route: manual, no settings, an inactive or unknown team, a strategy nobody composes. */
  | { kind: "skipped"; reason: string };

/** A pass's seam for the race test: called once the candidates are chosen, before the first write. */
export interface PassHooks {
  afterPick?: () => Promise<void>;
}

interface Pass {
  organizationId: string;
  departmentId: string;
  only?: string;
  notTo?: string;
}

const EXPECTED_REFUSALS = new Set(["helpdesk.already_claimed", "helpdesk.assignee_not_eligible"]);

/** A refusal the pass expects: somebody took it first, or lost the right to it meanwhile. */
function isExpectedRefusal(error: unknown): boolean {
  return error instanceof AppError && EXPECTED_REFUSALS.has(error.messageKey ?? "");
}

/** The candidates of one team now, with their load and when they were last handed one. */
export async function candidatesFor(
  organizationId: string,
  departmentId: string,
): Promise<RoutingCandidate[]> {
  const members = await findTeamMemberIds(departmentId);
  const online = (await findAgentProfiles(organizationId, members)).filter(
    (p) => p.status === "ONLINE",
  );
  const present = await presentAmong(
    organizationId,
    online.map((p) => p.userId),
  );
  const eligible: typeof online = [];
  for (const profile of online) {
    if (!present.has(profile.userId)) continue;
    if (await canWorkIn(profile.userId, organizationId, departmentId)) eligible.push(profile);
  }
  const load = await countOpenOwned(
    organizationId,
    eligible.map((p) => p.userId),
  );
  return eligible.map((p) => ({
    userId: p.userId,
    lastAssignedAt: p.lastAssignedAt,
    load: load.get(p.userId) ?? 0,
  }));
}

/** Hand one conversation to `userId`, if nobody owns it; false when it was taken. */
async function handOut(
  conversation: QueuedConversation,
  userId: string,
  log: FastifyBaseLogger,
): Promise<boolean> {
  const at = new Date();
  try {
    const move = await inRoutingTransaction(async (tx) => {
      const made = await assign(tx, conversation.id, {
        assigneeId: userId,
        by: "system",
        onlyIfUnassigned: true,
      });
      if (made.changed) await touchLastAssigned(tx, conversation.organizationId, userId, at);
      return made;
    });
    await settleMove(move, log);
    return move.changed;
  } catch (error) {
    if (isExpectedRefusal(error)) return false;
    throw error;
  }
}

/** The pass itself, run under the department's lock. */
async function runPass(
  pass: Pass,
  strategy: RoutingStrategy,
  log: FastifyBaseLogger,
  hooks: PassHooks,
): Promise<PassOutcome> {
  // #183 D5: the team's live chats first, by chat capacity; the queue below leaves them out.
  const chats = await routeChatQueue(
    pass,
    strategy,
    () => candidatesFor(pass.organizationId, pass.departmentId),
    log,
    hooks,
  );
  const queue = await findQueuedConversations(pass.organizationId, pass.departmentId, {
    limit: PASS_LIMIT,
    ...(pass.only ? { only: pass.only } : {}),
  });
  if (queue.length === 0) return { kind: "routed", ...chats };
  const pool = new Map(
    (await candidatesFor(pass.organizationId, pass.departmentId)).map((c) => [c.userId, c]),
  );
  // Who gave each one back within the hold: never handed it straight back, by
  // this pass or by the sweep, even when they are the only one available.
  const releasers = await releasersOf(queue.map((c) => c.id));
  let assigned = 0;
  let waiting = 0;
  let first = true;
  for (const conversation of queue) {
    const releaser = releasers.get(conversation.id);
    const offered = [...pool.values()].filter(
      (c) => c.userId !== pass.notTo && c.userId !== releaser,
    );
    const picked = offered.length > 0 ? strategy.pick(offered, conversation) : null;
    if (picked === null || !pool.has(picked)) {
      waiting += 1;
      continue;
    }
    if (first) {
      first = false;
      await hooks.afterPick?.();
    }
    if (await handOut(conversation, picked, log)) {
      assigned += 1;
      const before = pool.get(picked)!;
      pool.set(picked, { ...before, load: before.load + 1, lastAssignedAt: new Date() });
    } else {
      waiting += 1;
    }
  }
  return { kind: "routed", assigned: assigned + chats.assigned, waiting: waiting + chats.waiting };
}

/** One department's pass: under its lock, by its strategy. */
export async function routeDepartment(
  pass: Pass,
  options: { logger?: FastifyBaseLogger; hooks?: PassHooks; lockTtlMs?: number } = {},
): Promise<PassOutcome> {
  const log = options.logger ?? processLogger;
  const department = await findRoutingDepartment(pass.organizationId, pass.departmentId);
  if (!department) return { kind: "skipped", reason: "department_not_found" };
  if (!department.isActive) return { kind: "skipped", reason: "department_inactive" };
  const key = (await findDepartmentSettings(pass.organizationId, pass.departmentId))
    ?.routingStrategy;
  if (!key || key === MANUAL_ROUTING) return { kind: "skipped", reason: "manual" };
  const strategy = routingStrategyFor(key);
  if (!strategy) {
    log.warn(
      { departmentId: pass.departmentId, strategy: key },
      "helpdesk routing strategy not composed",
    );
    return { kind: "skipped", reason: "strategy_not_composed" };
  }
  try {
    return await limitsApi.withLock(
      routeLockKey(pass.departmentId),
      { ttlMs: options.lockTtlMs ?? ROUTE_LOCK_TTL_MS },
      () => runPass(pass, strategy, log, options.hooks ?? {}),
    );
  } catch (error) {
    if (error instanceof LockBusyError) return { kind: "busy" };
    throw error;
  }
}

/**
 * Run one `helpdesk.route` job: one conversation's department narrowed to it,
 * one department's whole queue, or (empty) every routing department.
 */
export async function runRouteJob(
  target: RouteTarget,
  options: { logger?: FastifyBaseLogger; hooks?: PassHooks } = {},
): Promise<PassOutcome[]> {
  if (target.conversationId !== undefined) {
    const place = await findConversationPlace(target.conversationId);
    if (!place) return [{ kind: "skipped", reason: "not_routable" }];
    return [
      await routeDepartment(
        {
          ...place,
          only: target.conversationId,
          ...(target.notTo ? { notTo: target.notTo } : {}),
        },
        options,
      ),
    ];
  }
  if (target.departmentId !== undefined) {
    return [await routeDepartment(target, options)];
  }
  const out: PassOutcome[] = [];
  for (const place of await findDepartmentsToRoute(MANUAL_ROUTING)) {
    out.push(await routeDepartment(place, options));
  }
  return out;
}
