import type { StreamAudience, StreamSubject } from "../../../modules/kernel/public/realtime.js";
import {
  findConversationAccess,
  findDepartmentOrganization,
  type ConversationAccessRow,
} from "../../../repositories/helpdesk/realtime.repository.js";
import { resolveScopedCapabilities } from "../../authz/capability-resolver.js";
import { pickActingOrganization } from "../../organization/acting-organization.js";
import { resolveMemberships } from "../../organization/membership.service.js";
import { operatorScopeFor, type OperatorScope } from "../core/operator-scope.js";
import { canSee } from "../core/visibility.js";

/**
 * Who may read each of the helpdesk's topics (#182 C9, D-011 §5.3 and §8.2).
 *
 * Every operator audience decides with C2's predicate (`canSee`) over the same
 * scope the REST routes build (`operatorScopeFor`), so the socket and REST
 * cannot disagree on who sees a conversation. The scope is built in the
 * conversation's (or the queue's, or the topic's) organisation, from the
 * operator's ACTIVE membership there, through `pickActingOrganization`: the
 * capabilities are that membership's, never the account's global ones, and a
 * person with no membership there reads nothing of it. An overseer of every
 * organisation (`helpdesk:oversee@all_orgs`) therefore reads the desk of an
 * organisation only where they are a member: REST lets them read it there,
 * audited, from their own organisation; the socket does not (§8.6).
 *
 * The requester's audience (`thread`) is the conversation's own account, and
 * nobody else: not an operator, not an overseer, not a principal.
 *
 * ## The two caches (§5.3, "Audience cost")
 *
 * The layer asks every topic again every `realtime_recheck_seconds` (60) with
 * no cache of its own. Two in-process caches with a 30 s life answer from here:
 * the operator's scope per organisation, and a conversation's access fields.
 * Only an ADMISSION is answered from them. A refusal is asked again, fresh,
 * before it is given: a cache that is late on a grant (an operator handed a
 * conversation a moment ago) never shuts them out of it, while a revoked one
 * loses the topic within 30 s of cache and 60 s of recheck.
 */

/** How long one answer is kept. */
export const AUDIENCE_CACHE_MS = 30_000;
/** The most answers each cache holds; past it, the oldest go first. */
const CACHE_MAX = 5_000;

interface Held<T> {
  value: T;
  until: number;
}

class TtlCache<T> {
  readonly #entries = new Map<string, Held<T>>();

  get(key: string, now: number): T | undefined {
    const held = this.#entries.get(key);
    if (!held) return undefined;
    if (held.until <= now) {
      this.#entries.delete(key);
      return undefined;
    }
    return held.value;
  }

  set(key: string, value: T, now: number): void {
    this.#entries.delete(key);
    if (this.#entries.size >= CACHE_MAX) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(key, { value, until: now + AUDIENCE_CACHE_MS });
  }

  delete(key: string): void {
    this.#entries.delete(key);
  }

  clear(): void {
    this.#entries.clear();
  }
}

const scopes = new TtlCache<OperatorScope | null>();
const accesses = new TtlCache<ConversationAccessRow | null>();
const departments = new TtlCache<string | null>();

/** For tests: forget every cached answer. */
export function resetAudienceCachesForTests(): void {
  scopes.clear();
  accesses.clear();
  departments.clear();
}

/**
 * Forget a conversation's access fields: called by the writes that move them
 * (an assignment), so this process's next admission reads them fresh.
 */
export function forgetConversationAccess(conversationId: string): void {
  accesses.delete(conversationId);
}

/**
 * The operator's scope in one organisation, built as a request of theirs
 * acting there would build it: null when they hold no active membership there.
 */
async function freshScope(userId: string, organizationId: string): Promise<OperatorScope | null> {
  const [globalScoped, memberships] = await Promise.all([
    resolveScopedCapabilities(userId),
    resolveMemberships(userId),
  ]);
  const membership = memberships.find(
    (m) => m.organizationId === organizationId && m.effective === "ACTIVE",
  );
  if (!membership) return null;
  const acting = pickActingOrganization(membership.organizationKey, memberships);
  return operatorScopeFor(userId, acting, globalScoped);
}

async function scopeOf(
  userId: string,
  organizationId: string,
  fresh: boolean,
): Promise<OperatorScope | null> {
  const key = `${userId}:${organizationId}`;
  const now = Date.now();
  if (!fresh) {
    const held = scopes.get(key, now);
    if (held !== undefined) return held;
  }
  const scope = await freshScope(userId, organizationId);
  scopes.set(key, scope, now);
  return scope;
}

async function accessOf(conversationId: string, fresh: boolean) {
  const now = Date.now();
  if (!fresh) {
    const held = accesses.get(conversationId, now);
    if (held !== undefined) return held;
  }
  const access = await findConversationAccess(conversationId);
  accesses.set(conversationId, access, now);
  return access;
}

async function departmentOrganization(departmentId: string): Promise<string | null> {
  // A department never changes organisation: only its existence is cached.
  const now = Date.now();
  const held = departments.get(departmentId, now);
  if (held !== undefined) return held;
  const organizationId = await findDepartmentOrganization(departmentId);
  departments.set(departmentId, organizationId, now);
  return organizationId;
}

/** A person, signed in: no principal (a visitor is no operator and no account). */
const personOf = (subject: StreamSubject): string | null =>
  subject.principal === null && subject.userId !== null ? subject.userId : null;

/** Ask from the caches; ask a refusal again, fresh, before giving it. */
async function admitted(decide: (fresh: boolean) => Promise<boolean>): Promise<boolean> {
  if (await decide(false)) return true;
  return decide(true);
}

/** `helpdesk.desk:<conversationId>`: the operators who can see the conversation (§8.2). */
export function mayReadDesk(subject: StreamSubject, conversationId: string): Promise<boolean> {
  const userId = personOf(subject);
  if (userId === null) return Promise.resolve(false);
  return admitted(async (fresh) => {
    const access = await accessOf(conversationId, fresh);
    if (!access) return false;
    const scope = await scopeOf(userId, access.organizationId, fresh);
    return scope !== null && canSee(scope, access);
  });
}

/** `helpdesk.thread:<conversationId>`: the conversation's own signed-in requester, only. */
export function mayReadThread(subject: StreamSubject, conversationId: string): Promise<boolean> {
  const userId = personOf(subject);
  if (userId === null) return Promise.resolve(false);
  return admitted(async (fresh) => {
    const access = await accessOf(conversationId, fresh);
    return access !== null && access.requesterUserId === userId;
  });
}

/** The prefix of an organisation's unrouted queue: `org_<organizationId>`. */
export const UNROUTED_QUEUE_PREFIX = "org_";

/**
 * `helpdesk.queue:<departmentId>` or `helpdesk.queue:org_<organizationId>`:
 * whoever would see a conversation that waits there, unassigned. The same
 * predicate as the desk's, over the queue's place: its team's members with
 * `helpdesk:work`, the organisation's overseers, and for the unrouted queue
 * whoever `helpdesk_unrouted_visible_to` lets see it.
 */
export function mayReadQueue(subject: StreamSubject, queueId: string): Promise<boolean> {
  const userId = personOf(subject);
  if (userId === null) return Promise.resolve(false);
  return admitted(async (fresh) => {
    const unrouted = queueId.startsWith(UNROUTED_QUEUE_PREFIX);
    const organizationId = unrouted
      ? queueId.slice(UNROUTED_QUEUE_PREFIX.length)
      : await departmentOrganization(queueId);
    if (!organizationId) return false;
    const scope = await scopeOf(userId, organizationId, fresh);
    return (
      scope !== null &&
      canSee(scope, { organizationId, departmentId: unrouted ? null : queueId, assigneeId: null })
    );
  });
}

/** `<organizationId>_<userId>`, split; null for anything else. Neither id is a cuid with `_`. */
export function agentTopicParts(
  topicId: string,
): { organizationId: string; userId: string } | null {
  const parts = topicId.split("_");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { organizationId: parts[0], userId: parts[1] };
}

/**
 * `helpdesk.agent:<organizationId>_<userId>`: that person, while an active
 * membership of theirs there holds `helpdesk:work`.
 */
export function mayReadAgent(subject: StreamSubject, topicId: string): Promise<boolean> {
  const userId = personOf(subject);
  const parts = agentTopicParts(topicId);
  if (userId === null || parts === null || parts.userId !== userId) return Promise.resolve(false);
  return admitted(async (fresh) => {
    const scope = await scopeOf(userId, parts.organizationId, fresh);
    return scope !== null && scope.work;
  });
}

const audience = (
  authorize: (subject: StreamSubject, topicId: string) => Promise<boolean>,
): StreamAudience => ({ type: "authorize", authorize });

export const DESK_AUDIENCE = audience(mayReadDesk);
export const THREAD_AUDIENCE = audience(mayReadThread);
export const QUEUE_AUDIENCE = audience(mayReadQueue);
export const AGENT_AUDIENCE = audience(mayReadAgent);
