import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import { privateLinkResponseSchema } from "../../models/media/media.schemas.js";
import { multipartBody } from "../../models/openapi-extensions.js";
import {
  requesterAttachmentSchema,
  requesterMessageSchema,
  requesterThreadQuerySchema,
  requesterThreadSchema,
} from "../../models/helpdesk/requester.schemas.js";
import {
  openedWidgetConversationSchema,
  openWidgetConversationBodySchema,
  visitorConversationListQuerySchema,
  visitorConversationListSchema,
  visitorConversationSchema,
  visitorHeadersSchema,
  visitorStartBodySchema,
  visitorStartedSchema,
  widgetAcceptedSchema,
  widgetConversationParamsSchema,
  widgetFileParamsSchema,
  widgetKeyParamsSchema,
  widgetMessageBodySchema,
  widgetPageSchema,
  widgetRatingBodySchema,
  widgetRealtimeTicketSchema,
  widgetReceiptBodySchema,
  widgetReceiptResponseSchema,
  widgetTranscriptBodySchema,
  widgetTypingBodySchema,
} from "../../models/helpdesk/widget-api.schemas.js";
import {
  getAttachmentLink,
  getConversation,
  getConversations,
  getMessages,
  getWidget,
  postAttachment,
  postConversation,
  postEnd,
  postMessage,
  postRating,
  postRealtimeTicket,
  postReceipt,
  postTranscript,
  postTyping,
  postVisitor,
  resolveWidgetCall,
} from "../../controllers/helpdesk/widget-api.controller.js";
import { widgetOriginsFor } from "../../services/helpdesk/chat/widget-page.service.js";

/** `/helpdesk/widgets/<key>…`: the key the CORS answer is decided by. */
const WIDGET_PATH = /^\/helpdesk\/widgets\/([A-Za-z0-9_-]{1,64})(?:\/|$)/;

/**
 * The chat widget's public API (#183 D3, livechat-technical §3.1): what a
 * seller's site that embeds the widget calls, and nothing an operator does.
 * Every route is under the widget's public key, so each resolves the widget
 * (and its organisation) first; feature `helpdesk_chat`.
 *
 * 🔒 **Who is asking.** The visitor is the `X-Helpdesk-Visitor` header's
 * token (or, at a `jwt` widget, the site's signed token, #183 D9), and nothing
 * else: never a query, a body or a form field. A banned visitor, address or
 * /64 is answered as an unknown token is: a ban is never told. A session
 * the request carries counts only from no browser page or one of the
 * instance's own, and only where the widget offers linking; then an
 * account's conversations open beside it, never on the token alone.
 *
 * 🔒 **CORS.** The widget's sites read these answers: the CORS plugin answers
 * a page on the widget's `allowedOrigins` with exactly its origin and no
 * credentials (`allowPageOrigins`), and any other foreign page with nothing.
 * The instance's own pages keep their usual, credentialed answer.
 */
export default function widgetApiRoutes(fastify: FastifyInstance) {
  fastify.allowPageOrigins({
    matches: (path) => WIDGET_PATH.test(path),
    originsFor: (path) => widgetOriginsFor(WIDGET_PATH.exec(path)![1]!),
  });

  const tags = ["helpdesk"];
  const stability = { "x-stability": "experimental" } as const;
  // The visitor's token is the credential; a session is read beside it where one counts.
  const optional: Record<string, string[]>[] = [{}, { cookieAuth: [] }];

  fastify.get(
    "/widgets/:key",
    {
      schema: {
        tags,
        summary: "Read a chat widget for a page",
        operationId: "getHelpdeskWidgetForPage",
        description:
          "The widget's configuration as the page renders it (appearance, texts, pre-chat form), the teams it offers, and whether anybody is online. The same for every visitor: cacheable for 15 s, and no session or token is read. A widget that is unknown, revoked, switched off or of a suspended organisation is one 404; a browser page whose origin is not on the widget's list is 403.",
        ...stability,

        params: widgetKeyParamsSchema,
        response: { 200: widgetPageSchema, 400: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getWidget,
  );

  fastify.post(
    "/widgets/:key/visitors",
    {
      schema: {
        tags,
        summary: "Start or resume a widget visitor",
        operationId: "startHelpdeskWidgetVisitor",
        description:
          "Without `X-Helpdesk-Visitor`: a new visitor and its token, answered this once (201). With it: the same visitor resumed (200, no token); a token refused for any reason is one 401, and the widget starts afresh without it. Never links an account: that happens when the visitor acts. At a widget whose `identityMode` is `jwt`, the header may carry the site's signed token instead: the site user's one visitor is started on their first arrival and resumed on every later one, from any browser (200, no token: the signed token is the credential on every call); a signed token refused for any reason is the one 401. At most ten new visitors a minute from one address (an IPv6 /64 counts as one), and 600 a minute for the widget from every address together; a returning visitor is never counted. A visitor, address or /64 the organisation banned is answered exactly as these refusals are: the 401 where a token was presented, the 429 where none was.",
        ...stability,

        params: widgetKeyParamsSchema,
        headers: visitorHeadersSchema,
        body: visitorStartBodySchema,
        response: {
          200: visitorStartedSchema,
          201: visitorStartedSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          429: errorRef,
        },
      },
    },
    postVisitor,
  );

  // Every route below names a visitor, and reads the request's session beside
  // its token (whether it counts is `honouredSession`'s and the widget's to say).
  // The visitor is decided in `onRequest`, after the session and before the
  // body is read: no token, a refused one and a ban are the one 401 whatever
  // the body is, and the handler takes the call the hook resolved.
  void fastify.register((scoped, _options, done) => {
    scoped.decorateRequest("widgetCall", null);
    scoped.addHook("onRequest", scoped.authenticateOptional);
    scoped.addHook("onRequest", resolveWidgetCall);

    scoped.get(
      "/widgets/:key/conversations",
      {
        schema: {
          tags,
          summary: "List my widget conversations",
          operationId: "listHelpdeskWidgetConversations",
          description:
            "The visitor's conversations in this organisation, newest activity first. A conversation that names an account is listed only when the request carries that account's session from one of the instance's own pages; with the token alone, only the ones that name nobody.",
          ...stability,
          security: optional,
          params: widgetKeyParamsSchema,
          headers: visitorHeadersSchema,
          querystring: visitorConversationListQuerySchema,
          response: {
            200: visitorConversationListSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
          },
        },
      },
      getConversations,
    );

    scoped.post(
      "/widgets/:key/conversations",
      {
        schema: {
          tags,
          summary: "Start a widget conversation",
          operationId: "openHelpdeskWidgetConversation",
          description:
            "Opens a conversation with its first message. Online, it is a queued chat and routing is asked to hand it out; nobody online, the widget's offline mode says: a ticket (an `email` in `preChat` is then required) or a chat queued for whoever comes. One chat not ended per visitor (409 `helpdesk.chat_already_open`, with its id). Signed in on one of the instance's own pages, the visitor is linked to the account first and the conversation is the account's. A retry with the same `clientMessageId` answers the first (200).",
          ...stability,
          security: optional,
          params: widgetKeyParamsSchema,
          headers: visitorHeadersSchema,
          body: openWidgetConversationBodySchema,
          response: {
            200: openedWidgetConversationSchema,
            201: openedWidgetConversationSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            409: errorRef,
            422: errorRef,
            429: errorRef,
          },
        },
      },
      postConversation,
    );

    scoped.get(
      "/widgets/:key/conversations/:id",
      {
        schema: {
          tags,
          summary: "Read one of my widget conversations",
          operationId: "getHelpdeskWidgetConversation",
          description:
            "One of the visitor's conversations: where its chat is (queued with its place, served, ended), who serves it where the widget shows names, its ticket if it became one, and what is unread. Another visitor's, another widget's, a missing one and an account's without its session are one 404.",
          ...stability,
          security: optional,
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          response: {
            200: visitorConversationSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
          },
        },
      },
      getConversation,
    );

    scoped.get(
      "/widgets/:key/conversations/:id/messages",
      {
        schema: {
          tags,
          summary: "Read my widget conversation's thread",
          operationId: "listHelpdeskWidgetMessages",
          description:
            "The public messages in order, by their `seq`: `afterSeq` pages forward (the catch-up after a reconnect), `beforeSeq` scrolls back. Never an internal note or an event.",
          ...stability,
          security: optional,
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          querystring: requesterThreadQuerySchema,
          response: {
            200: requesterThreadSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
          },
        },
      },
      getMessages,
    );

    scoped.post(
      "/widgets/:key/conversations/:id/messages",
      {
        schema: {
          tags,
          summary: "Write in my widget conversation",
          operationId: "sendHelpdeskWidgetMessage",
          description:
            "Appends the visitor's message. A chat takes it while it has not ended, and an ended one within `helpdesk_chat_reopen_minutes` continues in a new session on the same conversation; past that window, or once the conversation closed, it is 409 `helpdesk.chat_ended` (start a new conversation), and with another chat of the visitor live 409 `helpdesk.chat_already_open` naming it; a ticket takes it as a reply, which reopens it where the ticket's rules say. Files uploaded to the conversation are sent by naming them in `attachmentIds`. A retry with the same `clientMessageId` answers the stored message (200). Twenty a minute per visitor.",
          ...stability,
          security: optional,
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          body: widgetMessageBodySchema,
          response: {
            200: requesterMessageSchema,
            201: requesterMessageSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            409: errorRef,
            422: errorRef,
            429: errorRef,
          },
        },
      },
      postMessage,
    );

    scoped.post(
      "/widgets/:key/conversations/:id/receipts",
      {
        schema: {
          tags,
          summary: "Tell how far I received and read",
          operationId: "markHelpdeskWidgetReceipt",
          description:
            "Raises the visitor's delivered and read places (each only rises, and never past the thread's end; reading implies receiving) and answers both.",
          ...stability,
          security: optional,
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          body: widgetReceiptBodySchema,
          response: {
            200: widgetReceiptResponseSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            429: errorRef,
          },
        },
      },
      postReceipt,
    );

    scoped.post(
      "/widgets/:key/conversations/:id/typing",
      {
        schema: {
          tags,
          summary: "Say I am typing",
          operationId: "setHelpdeskWidgetTyping",
          description:
            "Tells the operators the visitor is typing, or stopped. Never stored. Once per two seconds per conversation; the rest are dropped without an error. Only while the chat has not ended.",
          ...stability,
          security: optional,
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          body: widgetTypingBodySchema,
          response: {
            204: { type: "null", description: "Taken." },
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            409: errorRef,
          },
        },
      },
      postTyping,
    );

    scoped.post(
      "/widgets/:key/conversations/:id/end",
      {
        schema: {
          tags,
          summary: "End my chat",
          operationId: "endHelpdeskWidgetChat",
          description:
            "The visitor ends the chat. The thread takes a public `chat_ended` event, and the conversation stays open for `helpdesk_chat_reopen_minutes`: a message within that window continues it in a new session; after it the conversation closes. A chat already ended is answered as it stands; a ticket, or a conversation that never had a chat, has no chat to end (409 `helpdesk.not_a_chat`).",
          ...stability,
          security: optional,
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          response: {
            200: visitorConversationSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            409: errorRef,
          },
        },
      },
      postEnd,
    );

    scoped.post(
      "/widgets/:key/conversations/:id/rating",
      {
        schema: {
          tags,
          summary: "Rate my chat",
          operationId: "rateHelpdeskWidgetChat",
          description:
            "Thumbs up or down for a chat that ended, with an optional comment. Once (409 `helpdesk.already_rated`); before the end, 409 `helpdesk.chat_not_ended`; where the widget offers no rating, 403.",
          ...stability,
          security: optional,
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          body: widgetRatingBodySchema,
          response: {
            200: visitorConversationSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            409: errorRef,
          },
        },
      },
      postRating,
    );

    scoped.post(
      "/widgets/:key/conversations/:id/transcript",
      {
        schema: {
          tags,
          summary: "Email me my chat",
          operationId: "emailHelpdeskWidgetTranscript",
          description:
            "Emails the public thread to the visitor's own address: the one they gave, kept on the visitor, or (none yet) the one in the body, which is then kept. Another address once one is kept is 409. Once per conversation an hour, five a day per visitor.",
          ...stability,
          security: optional,
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          body: widgetTranscriptBodySchema,
          response: {
            202: widgetAcceptedSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            409: errorRef,
            422: errorRef,
            429: errorRef,
          },
        },
      },
      postTranscript,
    );

    scoped.post(
      "/widgets/:key/conversations/:id/attachments",
      {
        schema: {
          tags,
          summary: "Upload a file to send in my widget conversation",
          operationId: "uploadHelpdeskWidgetAttachment",
          description:
            "Accepts one file under the `helpdesk_attachment` policy (private; JPEG, PNG, WebP or PDF; at most 10 MB), bound to this conversation. Send it by naming its id in a message's `attachmentIds`. Twenty an hour per visitor; where the widget offers no files, 403.",
          ...stability,
          security: optional,
          consumes: ["multipart/form-data"],
          "x-multipart": multipartBody({
            file: { name: "file", description: "The file: an image or a PDF." },
          }),
          params: widgetConversationParamsSchema,
          headers: visitorHeadersSchema,
          response: {
            201: requesterAttachmentSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            409: errorRef,
            413: errorRef,
            415: errorRef,
            422: errorRef,
            429: errorRef,
          },
        },
      },
      postAttachment,
    );

    scoped.get(
      "/widgets/:key/attachments/:id/link",
      {
        schema: {
          tags,
          summary: "Get a short-lived link to a file of my widget conversation",
          operationId: "getHelpdeskWidgetAttachmentLink",
          description:
            "A signed link, valid for a few minutes, to a file on a public message of one of the visitor's conversations. A note's file, another visitor's and a missing one are one 404.",
          ...stability,
          security: optional,
          params: widgetFileParamsSchema,
          headers: visitorHeadersSchema,
          response: {
            200: privateLinkResponseSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
          },
        },
      },
      getAttachmentLink,
    );

    scoped.post(
      "/widgets/:key/realtime-tickets",
      {
        schema: {
          tags,
          summary: "Get a realtime ticket for my open conversations",
          operationId: "issueHelpdeskWidgetRealtimeTicket",
          description:
            "A one-use ticket, good for 60 seconds, to open the realtime stream as this visitor: the thread topics of the visitor's open conversations that name no account (an account's are followed with the account's own ticket), bound to this page's origin. None open is 409.",
          ...stability,
          security: optional,
          params: widgetKeyParamsSchema,
          headers: visitorHeadersSchema,
          response: {
            200: widgetRealtimeTicketSchema,
            400: errorRef,
            401: errorRef,
            403: errorRef,
            404: errorRef,
            409: errorRef,
            429: errorRef,
          },
        },
      },
      postRealtimeTicket,
    );
    done();
  });
}
