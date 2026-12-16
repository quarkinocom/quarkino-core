import { createHash, randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { ServiceUnavailableError, UnauthorizedError } from "../../utils/app-error.js";
import { subjectFor, subjectOf, subjectStillStands } from "./authorize.js";
import type { StreamSubject } from "./define.js";
import { RealtimeStoreError, withStore } from "./log.js";

/**
 * A ticket (M81 T81.5, D81.2): what a client that cannot set a header presents
 * to open a connection as a person.
 *
 * A browser's `WebSocket` and `EventSource` take a URL and nothing else, so a
 * token session has no header to travel in. What is left is the URL, and a URL
 * is kept: in a proxy's access log, in a browser's history, in a `Referer`. So
 * what goes in it is not the session. It is a credential made for one
 * connection: asked for over HTTP with the session, 256 random bits, good for
 * sixty seconds and for the first connection that presents it, and worth
 * nothing to whoever reads it in a log afterwards. The alternatives, and why
 * not: the access token in the query (the session itself, in every log on the
 * way); the token as a `Sec-WebSocket-Protocol` value (a header after all, but
 * one proxies log and the server must echo, and a subprotocol's name is not a
 * place for a secret); the token as the first frame (the connection is open,
 * and counted, before anybody is known, and Server-Sent Events have no first
 * frame).
 *
 * The rules are the hand-off code's (T81.11, RFC 6749 §4.1.2): only its
 * SHA-256 is stored, it is spent by one operation that reads and removes it, so
 * two presentations cannot both find it, and a spent, a lapsed and an unknown
 * ticket are one answer. It lives in Redis and not in a table because it is
 * worth nothing after a minute and the layer it opens is Redis's: where the
 * store is down there is no stream to open either.
 */

export const TICKET_TTL_SECONDS = 60;
const TICKET_BYTES = 32;
const ticketKey = (ticket: string): string =>
  `rt:ticket:${createHash("sha256").update(ticket).digest("hex")}`;

/** Read and remove in one step: the first presentation finds it, and no other does. */
const SPEND_SCRIPT = `
local held = redis.call('GET', KEYS[1])
if held then redis.call('DEL', KEYS[1]) end
return held
`;

interface Held {
  readonly userId: string;
  readonly sessionId: string | null;
  /** An operator visiting as the person: the connection reads what the person reads. */
  readonly impersonated: boolean;
  /** When the session's access token runs out (epoch seconds): the connection ends no later. */
  readonly exp: number | null;
  readonly topics: readonly string[] | null;
}

/** Who a connection is, and what it was let in for. */
export interface Admission {
  readonly subject: StreamSubject;
  /** When the session's access token runs out, in epoch milliseconds. */
  readonly expiresAt: number | null;
  /** The topics a ticket was issued for: the connection reads no other. Null: no such limit. */
  readonly only: ReadonlySet<string> | null;
}

/** One answer for a spent, a lapsed and an unknown ticket, and for an account that may not connect. */
const invalid = () => new UnauthorizedError({ messageKey: "realtime.ticket_invalid" });
const unavailable = () => new ServiceUnavailableError({ messageKey: "realtime.unavailable" });

/**
 * Issue a ticket for the session this request carries. The ticket is answered
 * here and nowhere else: it is in no row, and in no log line.
 */
export async function issueTicket(
  request: FastifyRequest,
  topics: readonly string[] | undefined,
): Promise<{ ticket: string; expiresInSeconds: number }> {
  const subject = await subjectOf(request);
  if (subject.userId === null) {
    throw new UnauthorizedError({ messageKey: "auth.missing_or_invalid_access_token" });
  }
  const exp = (request.user as { exp?: number } | undefined)?.exp;
  const held: Held = {
    userId: subject.userId,
    sessionId: subject.sessionId,
    impersonated: request.impersonatorId !== undefined,
    exp: typeof exp === "number" ? exp : null,
    topics: topics ? [...new Set(topics)] : null,
  };
  const ticket = randomBytes(TICKET_BYTES).toString("base64url");
  try {
    await withStore((redis) =>
      redis.set(ticketKey(ticket), JSON.stringify(held), "EX", TICKET_TTL_SECONDS),
    );
  } catch (error) {
    if (!(error instanceof RealtimeStoreError)) throw error;
    throw unavailable();
  }
  return { ticket, expiresInSeconds: TICKET_TTL_SECONDS };
}

/**
 * Spend a ticket: the admission it stands for, once.
 *
 * Spent first, by the one step that removes it, and the account is asked
 * afterwards: a refusal leaves no live ticket behind, and an account that was
 * deactivated in the minute between is answered exactly as a wrong ticket is.
 */
export async function spendTicket(ticket: string): Promise<Admission> {
  let raw: unknown;
  try {
    raw = await withStore((redis) => redis.eval(SPEND_SCRIPT, 1, ticketKey(ticket)));
  } catch (error) {
    if (!(error instanceof RealtimeStoreError)) throw error;
    throw unavailable();
  }
  if (typeof raw !== "string") throw invalid();
  let held: Held;
  try {
    held = JSON.parse(raw) as Held;
  } catch {
    throw invalid();
  }
  const subject = await subjectFor(held.userId, held.sessionId, {
    impersonated: held.impersonated,
  });
  if (subject.userId === null || !(await subjectStillStands(subject))) throw invalid();
  return {
    subject,
    expiresAt: held.exp !== null ? held.exp * 1_000 : null,
    only: held.topics ? new Set(held.topics) : null,
  };
}

/**
 * Who a request to open a connection is: the ticket it presents, or else the
 * session one of the auth guards has already looked at.
 *
 * 🔒 A ticket is the only thing read from the query. An access token put in a
 * URL is not a credential here, whatever the parameter is called.
 */
export async function admissionOf(
  request: FastifyRequest,
  ticket: string | undefined,
): Promise<Admission> {
  if (ticket !== undefined) return spendTicket(ticket);
  const subject = await subjectOf(request);
  const exp = (request.user as { exp?: number } | undefined)?.exp;
  return {
    subject,
    expiresAt: subject.userId !== null && typeof exp === "number" ? exp * 1_000 : null,
    only: null,
  };
}

/** The topics an admission may ask about, and those its ticket was not issued for. */
export function withinTicket(
  admission: Admission,
  topics: readonly string[],
): { asked: string[]; outside: string[] } {
  const asked: string[] = [];
  const outside: string[] = [];
  for (const topic of new Set(topics)) {
    (admission.only === null || admission.only.has(topic) ? asked : outside).push(topic);
  }
  return { asked, outside };
}
