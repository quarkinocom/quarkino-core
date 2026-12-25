import type { FastifyInstance } from "fastify";
import { instanceRead, instanceWrite } from "../../plugins/instance-guard.js";
import {
  getNotFoundPaths,
  postNotFoundDismiss,
  postNotFoundRestore,
} from "../../controllers/admin/admin-not-found.controller.js";
import {
  notFoundIdParamsSchema,
  notFoundListQuerySchema,
  notFoundListResponseSchema,
  notFoundPathResponseSchema,
} from "../../models/seo/not-found.schemas.js";
import {
  deleteRedirectById,
  getRedirectById,
  getRedirects,
  patchRedirect,
  postRedirect,
  postRedirectFromNotFound,
} from "../../controllers/admin/admin-redirect.controller.js";
import {
  createRedirectBodySchema,
  redirectFromNotFoundBodySchema,
  redirectIdParamsSchema,
  redirectListQuerySchema,
  redirectListResponseSchema,
  redirectResponseSchema,
  updateRedirectBodySchema,
} from "../../models/seo/redirect.schemas.js";
import {
  deleteShortLinkById,
  getShortLinkById,
  getShortLinkClicks,
  getShortLinkQr,
  getShortLinks,
  patchShortLink,
  postShortLink,
} from "../../controllers/admin/admin-short-link.controller.js";
import {
  createShortLinkBodySchema,
  shortLinkClicksResponseSchema,
  shortLinkIdParamsSchema,
  shortLinkQrQuerySchema,
  shortLinkListQuerySchema,
  shortLinkListResponseSchema,
  shortLinkResponseSchema,
  updateShortLinkBodySchema,
} from "../../models/seo/short-link.schemas.js";
import {
  getLinkCheckById,
  getLinkCheckResults,
  getLinkChecks,
  postLinkCheck,
} from "../../controllers/admin/admin-link-check.controller.js";
import {
  linkCheckResultListQuerySchema,
  linkCheckResultListResponseSchema,
  linkCheckRunDetailResponseSchema,
  linkCheckRunIdParamsSchema,
  linkCheckRunListQuerySchema,
  linkCheckRunListResponseSchema,
  linkCheckRunResponseSchema,
} from "../../models/seo/link-check.schemas.js";
import type { LinkCheckOutcome } from "../../services/seo/link-check.service.js";
import { errorRef } from "../../models/common.schemas.js";
import type { NotFoundListQuery } from "../../services/seo/not-found.service.js";
import type { RedirectInput, RedirectListQuery } from "../../services/seo/redirect.service.js";
import type { ShortLinkInput, ShortLinkListQuery } from "../../services/seo/short-link.service.js";

/**
 * Where URLs go, and which ones are broken (M47).
 *
 * One admin surface for the whole of M47's link work — the not-found queue
 * (T47.1a), redirects (T47.1b) and short links (T47.2a) — because they are one
 * operator's job: a collected 404 becomes a redirect in a single action, and
 * splitting them across resources would make that action cross a permission
 * boundary for no reason.
 */
export default function adminLinkRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("links.list", "links.list");
  const can_view = fastify.requirePermission("links.view", "links.view");
  const can_create = fastify.requirePermission("links.create", "links.create");
  const can_edit = fastify.requirePermission("links.edit", "links.edit");
  const can_destroy = fastify.requirePermission("links.destroy", "links.destroy");
  // A redirect and a path not found are the site's; a short link and a check are
  // the organisation's own.
  const site_create = instanceWrite(fastify, "links.create", "links.create");
  const site_edit = instanceWrite(fastify, "links.edit", "links.edit");
  const site_destroy = instanceWrite(fastify, "links.destroy", "links.destroy");

  fastify.get<{ Querystring: NotFoundListQuery }>(
    "/not-found",
    {
      // The addresses asked for on every organisation's pages.
      onRequest: instanceRead(fastify, "links.list", "GET /admin/links/not-found"),
      schema: {
        tags: ["admin-links"],
        summary: "Collected broken URLs, busiest first",
        operationId: "listNotFoundUrls",
        description:
          "Aggregated per normalised path — one row with a count, never one row per request. " +
          "No address and no user agent is collected.",
        security: [{ cookieAuth: [] }],
        querystring: notFoundListQuerySchema,
        response: { 200: notFoundListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getNotFoundPaths,
  );

  fastify.post<{ Params: { id: string } }>(
    "/not-found/:id/dismiss",
    {
      onRequest: site_edit,
      schema: {
        tags: ["admin-links"],
        summary: "Take a collected URL out of the queue",
        operationId: "dismissNotFoundUrl",
        description:
          "Dismissal is sticky: the path keeps counting but stays out of the queue. The " +
          "`not_found_resurface_after_hits` setting is the way back for an instance that wants one.",
        security: [{ cookieAuth: [] }],
        params: notFoundIdParamsSchema,
        response: { 200: notFoundPathResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    postNotFoundDismiss,
  );

  fastify.post<{ Params: { id: string } }>(
    "/not-found/:id/restore",
    {
      onRequest: site_edit,
      schema: {
        tags: ["admin-links"],
        summary: "Put a dismissed URL back in the queue",
        operationId: "restoreNotFoundUrl",
        security: [{ cookieAuth: [] }],
        params: notFoundIdParamsSchema,
        response: { 200: notFoundPathResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    postNotFoundRestore,
  );
  // --- redirects (T47.1b) --------------------------------------------------
  //
  // 🔒 Every write here goes through `validateRedirectTarget` inside the
  // service, never in this file: the automatic paths in T47.1c do not pass
  // through a route, and a validation that lived at the edge would not cover
  // them. The schema's `enum` on `statusCode` is a nicety for the operator;
  // the constraint is in the service and in the database.

  fastify.get<{ Querystring: RedirectListQuery }>(
    "/redirects",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-links"],
        summary: "List redirects",
        operationId: "listRedirects",
        security: [{ cookieAuth: [] }],
        querystring: redirectListQuerySchema,
        response: { 200: redirectListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getRedirects,
  );

  fastify.get<{ Params: { id: string } }>(
    "/redirects/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-links"],
        summary: "Read one redirect",
        operationId: "getRedirect",
        security: [{ cookieAuth: [] }],
        params: redirectIdParamsSchema,
        response: { 200: redirectResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getRedirectById,
  );

  fastify.post<{ Body: RedirectInput }>(
    "/redirects",
    {
      onRequest: site_create,
      schema: {
        tags: ["admin-links"],
        summary: "Create a redirect",
        operationId: "createRedirect",
        description:
          "The destination must be a path on this site or a host on the allow-list. An external " +
          "host that is not allow-listed is refused: an unconstrained redirect manager is an " +
          "open redirector. The allow-list itself is a setting, not part of this permission.",
        security: [{ cookieAuth: [] }],
        body: createRedirectBodySchema,
        response: {
          201: redirectResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postRedirect,
  );

  fastify.patch<{ Params: { id: string }; Body: Partial<RedirectInput> }>(
    "/redirects/:id",
    {
      onRequest: site_edit,
      schema: {
        tags: ["admin-links"],
        summary: "Change a redirect",
        operationId: "updateRedirect",
        description:
          "An automatic redirect created by a slug change is editable here like any other — a " +
          "generated redirect is not a privileged kind.",
        security: [{ cookieAuth: [] }],
        params: redirectIdParamsSchema,
        body: updateRedirectBodySchema,
        response: {
          200: redirectResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    patchRedirect,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/redirects/:id",
    {
      onRequest: site_destroy,
      schema: {
        tags: ["admin-links"],
        summary: "Delete a redirect",
        operationId: "deleteRedirect",
        security: [{ cookieAuth: [] }],
        params: redirectIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteRedirectById,
  );

  fastify.post<{ Params: { id: string }; Body: Omit<RedirectInput, "sourcePath"> }>(
    "/not-found/:id/redirect",
    {
      onRequest: site_create,
      schema: {
        tags: ["admin-links"],
        summary: "Turn a collected broken URL into a redirect, in one action",
        operationId: "redirectNotFoundUrl",
        description:
          "The source comes from the collected row, so the redirect matches the traffic that " +
          "was actually arriving. The collected path is dismissed in the same action — an " +
          "operator who had to remember to do that separately eventually would not, and the " +
          "queue would fill with entries that are already fixed.",
        security: [{ cookieAuth: [] }],
        params: redirectIdParamsSchema,
        body: redirectFromNotFoundBodySchema,
        response: {
          201: redirectResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postRedirectFromNotFound,
  );
  // --- short links (T47.2a, T47.2b) ----------------------------------------
  //
  // 🔒 A short link is a redirect with another name and exactly the same abuse
  // profile, so its URL target goes through the SAME validator and the same
  // allow-list. Its key length follows the target's visibility, which is the
  // one thing short links get wrong in the wild.

  fastify.get<{ Querystring: ShortLinkListQuery }>(
    "/short-links",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-links"],
        summary: "List short links",
        operationId: "listShortLinks",
        security: [{ cookieAuth: [] }],
        querystring: shortLinkListQuerySchema,
        response: { 200: shortLinkListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getShortLinks,
  );

  fastify.get<{ Params: { id: string } }>(
    "/short-links/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-links"],
        summary: "Read one short link",
        operationId: "getShortLink",
        security: [{ cookieAuth: [] }],
        params: shortLinkIdParamsSchema,
        response: { 200: shortLinkResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getShortLinkById,
  );

  fastify.post<{ Body: ShortLinkInput }>(
    "/short-links",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-links"],
        summary: "Create a short link",
        operationId: "createShortLink",
        description:
          "Omit the key to have one generated at the right length for the target: short for a " +
          "published page, long and unguessable for anything else. A key can only be CHOSEN by " +
          "hand for a target that is already public.",
        security: [{ cookieAuth: [] }],
        body: createShortLinkBodySchema,
        response: {
          201: shortLinkResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postShortLink,
  );

  fastify.patch<{ Params: { id: string }; Body: Partial<ShortLinkInput> }>(
    "/short-links/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-links"],
        summary: "Change a short link",
        operationId: "updateShortLink",
        security: [{ cookieAuth: [] }],
        params: shortLinkIdParamsSchema,
        body: updateShortLinkBodySchema,
        response: {
          200: shortLinkResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchShortLink,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/short-links/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-links"],
        summary: "Delete a short link",
        operationId: "deleteShortLink",
        security: [{ cookieAuth: [] }],
        params: shortLinkIdParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteShortLinkById,
  );

  fastify.get<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>(
    "/short-links/:id/clicks",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-links"],
        summary: "How often a short link was followed, per day",
        operationId: "listShortLinkClicks",
        description:
          "Counts and days. Nothing per visitor is recorded — no address, no user agent, no " +
          "browser, no operating system — so there is nothing per visitor for this to return.",
        security: [{ cookieAuth: [] }],
        params: shortLinkIdParamsSchema,
        querystring: {
          type: "object",
          properties: {
            from: {
              type: "string",
              format: "date",
              description: "Only days at or after this one. Inclusive.",
            },
            to: {
              type: "string",
              format: "date",
              // 🔴 The description this parameter never had (#1011). It used to
              // be inclusive with nothing saying so, while every other range on
              // this resource was half-open and said so in as many words — so
              // two adjacent windows both contained the boundary day and a
              // panel stitching them counted it twice.
              description:
                "Only days strictly before this one. **Exclusive**, so `to=2026-09-07` ends at " +
                "the close of 6 September. Half-open ranges tile: two adjacent windows cover " +
                "everything once and nothing twice.",
            },
          },
          additionalProperties: false,
        },
        response: {
          200: shortLinkClicksResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getShortLinkClicks,
  );

  fastify.get<{
    Params: { id: string };
    Querystring: {
      size?: number;
      margin?: number;
      ecc?: "L" | "M" | "Q" | "H";
      includeInactive?: boolean;
    };
  }>(
    "/short-links/:id/qr",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-links"],
        summary: "A QR code for a short link, as an SVG for print",
        operationId: "getShortLinkQrCode",
        description:
          "Vector rather than raster, because a code that goes on a box is scaled by whoever " +
          "lays out the box and a resampled raster stops scanning at the size somebody " +
          "actually needed. Generated in this process \u2014 a third-party image service " +
          "would be told every short link, including the unguessable ones whose targets are " +
          "not public.\n\n" +
          "A disabled or expired link is REFUSED unless `includeInactive` says otherwise. " +
          "Printed material outlives the link, so generating a code for a dead one is a " +
          "decision an operator takes rather than an accident they discover on ten thousand " +
          "boxes.\n\n" +
          "The URL encoded is built from the instance's configured storefront address, never " +
          "from the request's host: a code generated from a staging hostname is a code that " +
          "points at staging, printed.",
        security: [{ cookieAuth: [] }],
        params: shortLinkIdParamsSchema,
        querystring: shortLinkQrQuerySchema,
        response: {
          200: { type: "string", description: "An SVG document." },
          304: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    getShortLinkQr,
  );

  // --- M65 T65.5 (#503): the outbound link check ----------------------------

  fastify.post(
    "/checks",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-links"],
        summary: "Check the outbound links in entry bodies",
        operationId: "startLinkCheck",
        description:
          "Runs once, on the queue, and reports. Requests are sequential with a fixed delay. " +
          "Every URL is fetched through the outbound boundary, so a link pointing at a private, " +
          "loopback or cloud-metadata address is reported as REFUSED BY POLICY rather than as " +
          "broken \u2014 they are different facts. Entry bodies only; the response says so.",
        security: [{ cookieAuth: [] }],
        response: { 202: linkCheckRunResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    postLinkCheck,
  );

  fastify.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/checks",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-links"],
        summary: "Past link checks, newest first",
        operationId: "listLinkChecks",
        security: [{ cookieAuth: [] }],
        querystring: linkCheckRunListQuerySchema,
        response: {
          200: linkCheckRunListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getLinkChecks,
  );

  fastify.get<{ Params: { id: string } }>(
    "/checks/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-links"],
        summary: "One link check and what it found",
        operationId: "getLinkCheck",
        description:
          "Carries a `coverage` sentence naming what was looked at, because a report that omits " +
          "a surface silently reads as a surface with no broken links.",
        security: [{ cookieAuth: [] }],
        params: linkCheckRunIdParamsSchema,
        response: {
          200: linkCheckRunDetailResponseSchema,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getLinkCheckById,
  );

  fastify.get<{
    Params: { id: string };
    Querystring: { page?: number; pageSize?: number; outcome?: LinkCheckOutcome };
  }>(
    "/checks/:id/results",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-links"],
        summary: "What one link check found",
        operationId: "listLinkCheckResults",
        description:
          "Narrowable by `outcome`. `REFUSED` is its own value and not a kind of `BROKEN`: this " +
          "server declining to connect to a private or metadata address is a different fact " +
          "from an editor's link being dead, and a page here pointing at the internal network " +
          "is the more interesting of the two.",
        security: [{ cookieAuth: [] }],
        params: linkCheckRunIdParamsSchema,
        querystring: linkCheckResultListQuerySchema,
        response: {
          200: linkCheckResultListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getLinkCheckResults,
  );
}
