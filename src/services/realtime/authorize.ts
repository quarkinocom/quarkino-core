import type { FastifyRequest } from "fastify";
import { sessionIsLive } from "../../repositories/auth/refresh-token.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { resolveCapabilities } from "../authz/capability-resolver.js";
import { kindSwitchedOn } from "./api.js";
import type { AnyStreamKind, StreamSubject } from "./define.js";
import { parseTopic } from "./keys.js";
import { principalStillStands, type StreamPrincipal } from "./principals.js";
import { declaredKind } from "./registry.js";

/**
 * Who is asking for a topic, and whether they may read it (M81 T81.3).
 *
 * The check runs in this process against the session the request carries, so
 * no second token format exists for subscriptions. A topic is authorised by its
 * kind and by name; a topic that is refused and a topic that does not exist are
 * one answer, so asking is not a way to learn which ids exist.
 */

const NOBODY: StreamSubject = Object.freeze({
  userId: null,
  sessionId: null,
  isOperator: false,
  can: () => false,
  principal: null,
});

/** The subject a principal's ticket makes (D-011 K3): nobody's account, no capability. */
export function principalSubject(principal: StreamPrincipal): StreamSubject {
  return Object.freeze({
    userId: null,
    sessionId: null,
    isOperator: false,
    can: () => false,
    principal: Object.freeze({ type: principal.type, id: principal.id }),
  });
}

/** The subject of a request one of the auth guards has already looked at. */
export async function subjectOf(request: FastifyRequest): Promise<StreamSubject> {
  // `authenticateOptional` leaves the person in `authUserId`; a route behind
  // `authenticate` (a module's own, answering with a stream) has only the
  // verified token. A challenge token is nobody's session under either.
  const token = request.user as { userId?: string; purpose?: string; sid?: string } | undefined;
  const userId = request.authUserId ?? (token && !token.purpose ? token.userId : undefined);
  if (!userId) return NOBODY;
  return subjectFor(userId, token?.sid ?? null, {
    // An operator visiting as a customer reads what the customer reads, and
    // nothing an operator's capability would open.
    impersonated: request.impersonatorId !== undefined,
  });
}

/** The subject a user id and a session make, or nobody where the account is not active. */
export async function subjectFor(
  userId: string,
  sessionId: string | null,
  options: { impersonated?: boolean } = {},
): Promise<StreamSubject> {
  const user = await findUserById(userId);
  if (!user || user.deletedAt || user.status !== "ACTIVE") return NOBODY;
  const isOperator = user.role === "ADMIN" && !options.impersonated;
  const capabilities = new Set<string>(isOperator ? await resolveCapabilities(userId) : []);
  return Object.freeze({
    userId,
    sessionId,
    isOperator,
    can: (capability: string) => capabilities.has(capability),
    principal: null,
  });
}

/** Whether the account and the session a subject was made from still stand. */
export async function subjectStillStands(subject: StreamSubject): Promise<boolean> {
  // Before the account: a principal has none, and is asked of its own type.
  if (subject.principal !== null) return principalStillStands(subject.principal);
  if (subject.userId === null) return true;
  const user = await findUserById(subject.userId);
  if (!user || user.deletedAt || user.status !== "ACTIVE") return false;
  return subject.sessionId === null || sessionIsLive(subject.sessionId);
}

export async function mayRead(
  kind: AnyStreamKind,
  subject: StreamSubject,
  topicId: string,
): Promise<boolean> {
  if (!(await kindSwitchedOn(kind))) return false;
  const audience = kind.audience;
  switch (audience.type) {
    case "public":
      return true;
    // 🔒 Neither has a principal to compare: a principal is refused by both.
    case "owner":
      return subject.principal === null && subject.userId !== null && subject.userId === topicId;
    case "capability":
      return subject.principal === null && subject.isOperator && subject.can(audience.capability);
    case "authorize":
      try {
        return (await audience.authorize(subject, topicId)) === true;
      } catch {
        // 🔒 A module's check that failed is a refusal, never a way in.
        return false;
      }
  }
}

export interface Authorised {
  readonly topic: string;
  readonly kind: AnyStreamKind;
}

export interface TopicVerdicts {
  readonly allowed: Authorised[];
  /** Refused, unknown, or not a topic's name: one list, because it is one answer. */
  readonly denied: string[];
  /** Some topic asked for is of a kind nobody may read without signing in. */
  readonly needsSubject: boolean;
}

/** Sort the topics a subject asked for into what it may read and what it may not. */
export async function authoriseTopics(
  subject: StreamSubject,
  topics: readonly string[],
): Promise<TopicVerdicts> {
  const allowed: Authorised[] = [];
  const denied: string[] = [];
  let needsSubject = false;
  for (const topic of new Set(topics)) {
    const parsed = parseTopic(topic);
    const kind = parsed ? declaredKind(parsed.kind)?.kind : undefined;
    if (!parsed || !kind) {
      denied.push(topic);
      continue;
    }
    if (kind.audience.type !== "public" && subject.userId === null && subject.principal === null) {
      needsSubject = true;
    }
    if (await mayRead(kind, subject, parsed.id)) allowed.push({ topic, kind });
    else denied.push(topic);
  }
  return { allowed, denied, needsSubject };
}
