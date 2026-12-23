import { createHash, randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { ServiceUnavailableError, UnauthorizedError } from "../../utils/app-error.js";
import { principalSubject, subjectFor, subjectOf, subjectStillStands } from "./authorize.js";
import type { StreamSubject } from "./define.js";
import { parseTopic } from "./keys.js";
import { RealtimeStoreError, withStore } from "./log.js";
import {
  declaredPrincipalType,
  PRINCIPAL_ID,
  principalStillStands,
  type StreamPrincipal,
} from "./principals.js";
import { TOPICS_CEILING } from "./settings.js";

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

/** A person's ticket, as it was always stored: a record without `principal` is one. */
interface HeldUser {
  readonly principal?: undefined;
  readonly userId: string;
  readonly sessionId: string | null;
  /** An operator visiting as the person: the connection reads what the person reads. */
  readonly impersonated: boolean;
  /** When the session's access token runs out (epoch seconds): the connection ends no later. */
  readonly exp: number | null;
  readonly topics: readonly string[] | null;
}

/** A principal's ticket (D-011 K3): its topics fixed, and the page it was asked for from. */
interface HeldPrincipal {
  readonly principal: StreamPrincipal;
  readonly topics: readonly string[];
  /** The `Origin` of the request that asked for it; null where it carried none. */
  readonly origin: string | null;
}

type Held = HeldUser | HeldPrincipal;

/** Who a connection is, and what it was let in for. */
export interface Admission {
  readonly subject: StreamSubject;
  /** When the session's access token runs out, in epoch milliseconds. */
  readonly expiresAt: number | null;
  /** The topics a ticket was issued for: the connection reads no other. Null: no such limit. */
  readonly only: ReadonlySet<string> | null;
  /**
   * For a principal's ticket: the `Origin` it was issued to, which the
   * connecting request must equal (null: one with no `Origin`). Undefined for
   * a person, whose page is held to the instance's allow-list instead.
   */
  readonly origin?: string | null;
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

const ORIGIN_MAX = 2_048;

/**
 * Issue a ticket for a principal (D-011 K3), from a module's own route: the
 * route has decided who the principal is (the widget's visitor header,
 * behind its CORS allow-list) and which topics it may ask for.
 *
 * The ticket opens one connection over either transport, for those topics and
 * no other, from a request whose `Origin` equals `origin`. That is what keeps
 * it from being ambient authority: it was handed to one page, and is good
 * only on that page, once, for a minute. `origin` is the asking request's
 * `Origin` header as it came, or null where it carried none (an app).
 *
 * A type no unit composed here declares, an id or a topic outside the
 * pattern, or an empty list is a mistake of the calling module: it throws.
 */
export async function issuePrincipalTicket(
  principal: StreamPrincipal,
  topics: readonly string[],
  options: { origin: string | null },
): Promise<{ ticket: string; expiresInSeconds: number }> {
  if (!declaredPrincipalType(principal?.type)) {
    throw new Error(`issuePrincipalTicket: no unit composed here declares "${principal?.type}".`);
  }
  if (typeof principal.id !== "string" || !PRINCIPAL_ID.test(principal.id)) {
    throw new Error("issuePrincipalTicket: a principal's id is 1 to 64 of [A-Za-z0-9_-].");
  }
  const unique = [...new Set(topics)];
  if (unique.length === 0 || unique.length > TOPICS_CEILING) {
    throw new Error(`issuePrincipalTicket: a ticket names 1 to ${TOPICS_CEILING} topics.`);
  }
  if (unique.some((topic) => parseTopic(topic) === null)) {
    throw new Error("issuePrincipalTicket: every topic is `<kind>:<id>`.");
  }
  const { origin } = options;
  if (
    origin !== null &&
    (typeof origin !== "string" || origin === "" || origin.length > ORIGIN_MAX)
  ) {
    throw new Error("issuePrincipalTicket: `origin` is the request's Origin header, or null.");
  }
  const held: HeldPrincipal = {
    principal: { type: principal.type, id: principal.id },
    topics: unique,
    origin,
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
  if (held.principal !== undefined) {
    // A type whose unit went off, and a principal that no longer stands, are
    // a wrong ticket: one answer.
    const subject = principalSubject(held.principal);
    if (!(await principalStillStands(held.principal))) throw invalid();
    return {
      subject,
      // No token: the connection ends at the instance's ceiling on its length.
      expiresAt: null,
      only: new Set(held.topics),
      origin: held.origin,
    };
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
