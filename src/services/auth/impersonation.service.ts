import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { IMPERSONATION_TOKEN_TTL } from "../../config/constants.js";
import { parseDurationToMs } from "../../utils/duration.js";
import { prisma } from "../../database/prisma.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { assertMayImpersonate, resolveActorAuthority } from "../authz/guards.js";
import { actorFromUser, type ActorRef } from "../actor/actor.js";
import { markImpersonationsStopped } from "../../lib/cache/impersonation-cache.js";

/**
 * The impersonation session (M34 T34.1a).
 *
 * A support operator acting as a customer, with the fact carried by the session
 * itself rather than remembered somewhere else. This sub-task is the TOKEN and
 * its lifetime only — who may start one, against whom, and what the session may
 * then do are T34.1b and T34.1c. Nothing can mint one of these yet, which is
 * the point: the session type is provable in isolation before anything can
 * begin one.
 *
 * ## Two names, and neither of them is a permission
 *
 * The token carries `userId` — the customer the request resolves as — and
 * `impersonatorId`, the operator responsible for it. Both are NAMES. The
 * M33 T33.4d rule still holds in full: no roles, no capabilities, no
 * permissions, nothing that says what the holder may do. Every answer to that
 * question is still resolved from rows on each request, so revoking the
 * operator's right ends the session on their next one rather than whenever a
 * token happens to expire.
 *
 * `impersonatorId` earns its place in the payload for the same reason `userId`
 * does: it is the identity of the request, and an audit trail that had to look
 * it up somewhere else would be an audit trail that could disagree with the
 * session it describes.
 *
 * ## There is no refresh token
 *
 * Not "the refresh is refused" — there is none to present. An impersonation is
 * a bounded visit, and the strongest form of "this cannot become a long-lived
 * session" is that the machinery for extending it was never issued. The refusal
 * on `POST /auth/refresh` sits on top of that as the second line: an operator's
 * own refresh cookie is still in their browser, and rotating it mid-visit would
 * silently end the impersonation with a fresh operator session instead — a
 * surprising outcome dressed as success.
 */

/**
 * Which kind of visit this is (M64 T64.1).
 *
 * A property of the GRANT, fixed when the visit starts (D64.2). It travels in
 * the token because the token IS the session — there is no row to consult, and
 * a kind resolved from anywhere else could disagree with the session it
 * describes, which is the reason `impersonatorId` is in the payload too.
 *
 * There is no widening path by construction: nothing reads a kind off a header,
 * a body or a parameter, and the only way to obtain a writing token is to ask
 * the writing route for one and pass its gate.
 */
export type ImpersonationKind = "write" | "readonly";

/** The permission each kind depends on, for its whole life and not just to start. */
export const IMPERSONATION_PERMISSION_FOR: Readonly<Record<ImpersonationKind, string>> = {
  write: "impersonation.create",
  readonly: "impersonation.readonly.create",
};

export interface ImpersonationToken {
  /**
   * The VISIT this token is (M64 T64.2).
   *
   * Minted here rather than derived later, because a visit has no row: the
   * token IS the session, so the only moment at which "this visit" exists as a
   * nameable thing is the moment it is signed. Every audit row the visit
   * produces carries this, and the row that OPENS the visit carries it too —
   * that one is written from the operator's own session, where there is no
   * visit around it to be read from.
   */
  visitId: string;
  accessToken: string;
  /** For the cookie's `maxAge`, so the browser drops it when the token dies. */
  maxAgeSeconds: number;
  expiresAt: Date;
}

/**
 * Mint an access token that acts as `subjectUserId`, attributed to
 * `impersonatorId`.
 *
 * No refresh token, and no database row: the token IS the session. Ending it
 * early is a matter of the guards refusing it (T34.1d), not of revoking a row
 * that does not exist.
 */
export function issueImpersonationToken(
  fastify: FastifyInstance,
  subjectUserId: string,
  impersonatorId: string,
  kind: ImpersonationKind = "write",
): ImpersonationToken {
  const ttlMs = parseDurationToMs(IMPERSONATION_TOKEN_TTL);
  const visitId = randomUUID();
  // Synchronous, like `issueTokenPair` — no async signer is configured.
  //
  // The claim is written only for the narrow kind, and it is written as a
  // POSITIVE fact. A token with no claim is a writing visit, which is what
  // every token minted before M64 already is — so an old token keeps its
  // meaning, and the new one cannot be downgraded by dropping a field.
  const accessToken = fastify.jwt.sign(
    {
      userId: subjectUserId,
      impersonatorId,
      visitId,
      ...(kind === "readonly" ? { readOnly: true } : {}),
    },
    { expiresIn: IMPERSONATION_TOKEN_TTL },
  );
  return {
    visitId,
    accessToken,
    maxAgeSeconds: Math.floor(ttlMs / 1000),
    expiresAt: new Date(Date.now() + ttlMs),
  };
}

/** Is this visit the read-only kind (M64 T64.1)? */
export function isReadOnlyImpersonation(request: { impersonationReadOnly?: boolean }): boolean {
  return request.impersonationReadOnly === true;
}

/** Is this request being made by somebody acting as somebody else? */
export function isImpersonated(request: { impersonatorId?: string }): boolean {
  return typeof request.impersonatorId === "string" && request.impersonatorId.length > 0;
}

/**
 * Start an impersonation: the guards, then the token (M34 T34.1b).
 *
 * The guards are `assertMayImpersonate` (#154) and nothing new — "may A act on
 * B" already had an answer in this codebase, and inventing a second ranking for
 * this verb is the mistake that issue existed to prevent. What IS new here is
 * the subject lookup, and it refuses in the same shape as any unknown user so
 * the endpoint is not an existence oracle.
 */
export async function startImpersonation(
  fastify: FastifyInstance,
  operatorId: string,
  subjectUserId: string,
  kind: ImpersonationKind = "write",
): Promise<{ token: ImpersonationToken; subject: ActorRef }> {
  const subject = await prisma.user.findUnique({
    where: { id: subjectUserId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      deletedAt: true,
      status: true,
    },
  });
  // Deleted counts as absent: a tombstone is not somebody you can be.
  if (!subject || subject.deletedAt) {
    throw new NotFoundError({ messageKey: "user.not_found" });
  }

  const [actor, target] = await Promise.all([
    resolveActorAuthority(operatorId),
    resolveActorAuthority(subjectUserId),
  ]);
  assertMayImpersonate(actor, target);

  // A disabled account cannot be signed in as: every request of the session
  // would be refused, and the visit would be a row in the audit log and a
  // customer told for nothing (F-295). Refused before anything is issued or sent.
  if (subject.status !== "ACTIVE") {
    throw new ConflictError({ messageKey: "impersonation.subject_disabled" });
  }

  // A stop marker from a previous visit would kill the new token too — the
  // comparison is `iat <= stoppedAt` — so the marker is cleared as the session
  // begins. Failing to clear it is not an error: the worst outcome is a token
  // that is born dead, which is the safe direction.
  await markImpersonationsStopped(operatorId, new Date(Date.now() - 1000));

  return {
    token: issueImpersonationToken(fastify, subject.id, operatorId, kind),
    subject: actorFromUser(subject),
  };
}

/**
 * End every impersonation this operator is running.
 *
 * Returns whether the end was RECORDED. It is not a formality: the marker is
 * the only thing that ends a stateless token early, so a stop that could not be
 * written has not stopped anything and must not be reported as success.
 */
export async function stopImpersonations(operatorId: string): Promise<boolean> {
  return markImpersonationsStopped(operatorId);
}
