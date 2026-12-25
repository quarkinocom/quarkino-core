import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  endWidgetChat,
  getWidgetConversation,
  listWidgetConversations,
  openWidgetConversation,
  rateWidgetChat,
  sendWidgetMessage,
  widgetReceipt,
  widgetThread,
  type OpenWidgetConversationInput,
  type ThreadWindow,
  type WidgetMessageInput,
} from "../../services/helpdesk/chat/widget-conversation.service.js";
import {
  emailWidgetTranscript,
  uploadWidgetFile,
  widgetFileLink,
  widgetRealtimeTicket,
  widgetTyping,
} from "../../services/helpdesk/chat/widget-extras.service.js";
import { widgetCall, type WidgetCall } from "../../services/helpdesk/chat/widget-call.js";
import {
  startOrResumeVisitor,
  widgetPage,
} from "../../services/helpdesk/chat/widget-page.service.js";
import { VISITOR_TOKEN_HEADER } from "../../services/helpdesk/chat/visitor-identity.service.js";
import { BadRequestError, MediaTooLargeError } from "../../utils/app-error.js";

/**
 * The chat widget's public routes (#183 D3). This file reads the request and
 * nothing else decides: the token from the `X-Helpdesk-Visitor` header only
 * (rule 3), and whether the request's session counts (rule 2). Every answer
 * but the widget's configuration is the visitor's own and never cached.
 */

type Key = { Params: { key: string } };
type Conv = { Params: { key: string; id: string } };

function noStore(reply: FastifyReply) {
  return reply.header("cache-control", "private, no-store");
}

/**
 * The account of the request's session, where it counts (rule 2 of the D2
 * security review): a live session (`authenticateOptional`), not a support
 * visit acting as the customer, from no browser page (no `Origin`) or from one
 * of the instance's own (`browserOriginAllowed`). A seller's site on the
 * widget's list is not one of them, so a cookie or a token a page there
 * carries never counts. Null otherwise.
 */
export function honouredSession(request: FastifyRequest): string | null {
  const userId = request.authUserId;
  if (!userId || request.impersonatorId) return null;
  const origin = request.headers.origin;
  if (origin !== undefined && !request.server.browserOriginAllowed(origin)) return null;
  return userId;
}

function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

declare module "fastify" {
  interface FastifyRequest {
    /** The widget call {@link resolveWidgetCall} decided for this request; null before it. */
    widgetCall: WidgetCall | null;
  }
}

/**
 * The visitor routes' `onRequest` hook, after `authenticateOptional`: the
 * widget, the visitor (the one 401, a ban included) and the counted session,
 * decided once, before the body is parsed or validated. A caller with no
 * token, or a refused or banned one, is the one 401 whatever it sent; the
 * handler reads the answer from the request and never asks again.
 */
export async function resolveWidgetCall(request: FastifyRequest): Promise<void> {
  const { key } = request.params as { key?: unknown };
  request.widgetCall = await widgetCall({
    key,
    origin: header(request, "origin"),
    token: request.headers[VISITOR_TOKEN_HEADER],
    ip: request.ip,
    sessionUserId: honouredSession(request),
    logger: request.log,
  });
}

/** The widget, the visitor and the counted session of this request, as the hook decided them. */
function callOf(request: FastifyRequest): Promise<WidgetCall> {
  const call = request.widgetCall;
  // A route mounted without the hook is a wiring fault, never a visitor's to see.
  if (!call) throw new Error("widget call not resolved: the route lacks resolveWidgetCall");
  return Promise.resolve(call);
}

export async function getWidget(request: FastifyRequest<Key>, reply: FastifyReply) {
  const page = await widgetPage(request.params.key, header(request, "origin"));
  // The same for every visitor of the page: shared caches may keep it briefly.
  // `Vary: Origin` is the CORS plugin's.
  return reply.header("cache-control", "public, max-age=15").send(page);
}

export async function postVisitor(request: FastifyRequest<Key>, reply: FastifyReply) {
  const started = await startOrResumeVisitor(
    request.params.key,
    header(request, "origin"),
    header(request, VISITOR_TOKEN_HEADER),
    {
      ip: request.ip,
      userAgent: header(request, "user-agent"),
      locale: await resolveRequestLocale(request),
    },
  );
  return noStore(reply)
    .code(started.created ? 201 : 200)
    .send(
      started.created
        ? { visitorId: started.visitorId, token: started.token }
        : { visitorId: started.visitorId },
    );
}

export async function getConversations(
  request: FastifyRequest<Key & { Querystring: { page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(await listWidgetConversations(await callOf(request), request.query));
}

export async function postConversation(
  request: FastifyRequest<Key & { Body: OpenWidgetConversationInput }>,
  reply: FastifyReply,
) {
  const opened = await openWidgetConversation(await callOf(request), request.body);
  return noStore(reply)
    .code(opened.created ? 201 : 200)
    .send({ conversation: opened.conversation, message: opened.message });
}

export async function getConversation(request: FastifyRequest<Conv>, reply: FastifyReply) {
  return noStore(reply).send(await getWidgetConversation(await callOf(request), request.params.id));
}

export async function getMessages(
  request: FastifyRequest<Conv & { Querystring: ThreadWindow }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(
    await widgetThread(await callOf(request), request.params.id, request.query),
  );
}

export async function postMessage(
  request: FastifyRequest<Conv & { Body: WidgetMessageInput }>,
  reply: FastifyReply,
) {
  const { message, created } = await sendWidgetMessage(
    await callOf(request),
    request.params.id,
    request.body,
  );
  return noStore(reply)
    .code(created ? 201 : 200)
    .send(message);
}

export async function postReceipt(
  request: FastifyRequest<Conv & { Body: { deliveredSeq?: number; readSeq?: number } }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(
    await widgetReceipt(await callOf(request), request.params.id, request.body),
  );
}

export async function postTyping(
  request: FastifyRequest<Conv & { Body: { active: boolean } }>,
  reply: FastifyReply,
) {
  await widgetTyping(await callOf(request), request.params.id, request.body.active);
  return noStore(reply).code(204).send();
}

export async function postEnd(request: FastifyRequest<Conv>, reply: FastifyReply) {
  return noStore(reply).send(await endWidgetChat(await callOf(request), request.params.id));
}

export async function postRating(
  request: FastifyRequest<Conv & { Body: { up: boolean; comment?: string } }>,
  reply: FastifyReply,
) {
  return noStore(reply).send(
    await rateWidgetChat(await callOf(request), request.params.id, request.body),
  );
}

export async function postTranscript(
  request: FastifyRequest<Conv & { Body: { email?: string } }>,
  reply: FastifyReply,
) {
  await emailWidgetTranscript(
    await callOf(request),
    request.params.id,
    request.body ?? {},
    await resolveRequestLocale(request),
  );
  return noStore(reply).code(202).send({ accepted: true });
}

export async function postAttachment(request: FastifyRequest<Conv>, reply: FastifyReply) {
  // The visitor first: a file is never read from somebody the token does not name.
  const call = await callOf(request);
  const file = await request.file();
  if (!file) throw new BadRequestError({ messageKey: "media.file_required" });
  const body = await file.toBuffer();
  if (file.file.truncated) throw new MediaTooLargeError({ messageKey: "media.file_too_large" });
  const attachment = await uploadWidgetFile(call, request.params.id, {
    body,
    contentType: file.mimetype,
    originalName: file.filename,
  });
  return noStore(reply).code(201).send(attachment);
}

export async function getAttachmentLink(request: FastifyRequest<Conv>, reply: FastifyReply) {
  return noStore(reply).send(await widgetFileLink(await callOf(request), request.params.id));
}

export async function postRealtimeTicket(request: FastifyRequest<Key>, reply: FastifyReply) {
  return noStore(reply).send(await widgetRealtimeTicket(await callOf(request)));
}
