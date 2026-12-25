import type { FastifyBaseLogger } from "fastify";
import type { VisitorKey } from "../../../repositories/helpdesk/widget-api.repository.js";
import {
  linkingOffered,
  linkVisitorOnSignIn,
  resolveVisitor,
  tokenInvalid,
  widgetForPage,
  type PageWidget,
  type PresentedVisitor,
} from "./visitor-identity.service.js";

/**
 * Who a call to the widget's visitor routes is (#183 D3): the widget the page
 * named, the visitor its token opens there, and the account of a session the
 * request carries, where that session counts.
 *
 * ## The rules this file holds (the D2 security review)
 *
 * - **The token comes from the header only** (rule 3). The controller reads
 *   `X-Helpdesk-Visitor` and nothing else; every route's query and body are
 *   closed schemas with no `token`, so beside a header a token there is a
 *   400, never a door; with no header it is never read at all (the one 401,
 *   decided before the body).
 * - **A session counts only from the instance's own pages** (rule 2). The
 *   controller passes `sessionUserId` only for a request with no `Origin` (no
 *   browser page: an app, a server) or one the instance's CORS list names
 *   (`browserOriginAllowed`), and never for a support visit acting as the
 *   customer. A widget site's origin, on the widget's own list, never makes a
 *   session count. Here a session counts further only where the widget offers
 *   linking (`instance_session`, and the organisation's switch on).
 * - **Origin is not authentication** (rule 8). An absent `Origin` passes
 *   `widgetForPage`, and nothing here grants anything for an `Origin`: what
 *   opens a conversation is the token, and what opens an account's is the
 *   session itself.
 * - **Linking happens on an act** (rule 4): {@link actingAccount}, called by
 *   opening a conversation, sending a message or uploading a file, never by a
 *   read, the config or the visitor's start.
 */

/** What the controller hands over from one request. */
export interface WidgetCallInput {
  key: unknown;
  /** The `Origin` header, as sent. */
  origin: string | undefined;
  /** The `X-Helpdesk-Visitor` header; nothing else is read for it. */
  token: unknown;
  ip: string;
  /** The account of a session the controller honoured (rule 2); null otherwise. */
  sessionUserId: string | null;
  logger?: FastifyBaseLogger;
}

/** A resolved call. */
export interface WidgetCall {
  widget: PageWidget;
  visitor: PresentedVisitor;
  token: string;
  ip: string;
  origin: string | undefined;
  /** The session's account, where the widget offers linking; null otherwise. */
  sessionUserId: string | null;
  logger?: FastifyBaseLogger;
}

/**
 * Resolve the widget, then the visitor (the one 401: an unknown token, a
 * site's refused signed token, a ban), then whether the session counts here.
 *
 * No token at all is that same 401 before the widget is looked up: nobody
 * can be answered as a visitor without one, at any widget, so a caller with
 * none learns nothing about the key, the page's origin or the body it sent.
 */
export async function widgetCall(input: WidgetCallInput): Promise<WidgetCall> {
  if (typeof input.token !== "string" || input.token === "") throw tokenInvalid();
  const widget = await widgetForPage(input.key, input.origin);
  // The address too: a ban of the visitor, the address or its bucket is the one 401 (#183 D9).
  const visitor = await resolveVisitor(widget, input.token, input.ip);
  const sessionUserId =
    input.sessionUserId !== null && (await linkingOffered(widget)) ? input.sessionUserId : null;
  return {
    widget,
    visitor,
    token: input.token,
    ip: input.ip,
    origin: input.origin,
    sessionUserId,
    ...(input.logger ? { logger: input.logger } : {}),
  };
}

/**
 * The key a conversation read takes (rule 1 and rule 6): the visitor, its
 * widget and organisation, and the account a counted session proved. The
 * session's account opens a conversation naming it; the token alone opens only
 * the ones naming no account.
 */
export function readKey(call: WidgetCall): VisitorKey {
  return {
    organizationId: call.widget.organizationId,
    widgetId: call.widget.id,
    visitorId: call.visitor.id,
    userId: call.sessionUserId,
  };
}

/**
 * The account an act in the widget is done as (rule 4): with a counted
 * session, the visitor is linked to it first (stamping its conversations that
 * name nobody, D2's `linkVisitorOnSignIn`) and the act is the account's; with
 * none, the visitor's alone (null). A visitor linked to another account is
 * D2's 409 `helpdesk.visitor_linked_elsewhere`: the widget drops its token and
 * starts a new visitor.
 */
export async function actingAccount(call: WidgetCall): Promise<string | null> {
  if (call.sessionUserId === null) return null;
  const outcome = await linkVisitorOnSignIn(
    call.widget,
    call.token,
    call.sessionUserId,
    call.logger,
  );
  return outcome.linked ? call.sessionUserId : null;
}
