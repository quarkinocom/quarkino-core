import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createShortLink,
  deleteShortLink,
  getShortLinkWithActor,
  listShortLinks,
  shortLinkClickSeries,
  shortLinkQrCode,
  updateShortLink,
  type ShortLinkInput,
  type ShortLinkListQuery,
} from "../../services/seo/short-link.service.js";
import { flushShortLinkClicks } from "../../services/seo/short-link-resolver.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import { organizationById } from "../../services/settings/setting-resolution.js";

/**
 * Short-link administration (M47 T47.2a).
 *
 * The reach is the grant for the verb being performed, read by `adminAccess`
 * like every other scoped resource (#1006). It used to be `content.view`'s for
 * every verb, because the only organisation a link had was its target entry's;
 * the link carries its own now, so `links.destroy:all_orgs` is what lets a
 * supervisor delete another tenant's link, and nothing else does.
 */
function actor(request: FastifyRequest, permission: string) {
  const admin = request.adminUser!;
  const { organizationId, orgScope } = adminAccess(admin, permission);
  return { id: admin.id, capabilities: admin.capabilities, organizationId, orgScope };
}

/**
 * The storefront address, as the acting organisation sees it (#712).
 *
 * Async now, because it is a resolved setting rather than a process
 * environment variable — and still a single funnel, for the reason the comment
 * above gives: a service that reached for the value itself would be one no test
 * could point at a different origin.
 */
function webUrl(request: FastifyRequest): Promise<string> {
  return getStorefrontUrl(organizationById(request.adminUser?.organization.id));
}

export async function getShortLinks(
  request: FastifyRequest<{ Querystring: ShortLinkListQuery }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listShortLinks(request.query, actor(request, "links.list")));
}

export async function getShortLinkById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await getShortLinkWithActor(request.params.id, actor(request, "links.view")));
}

export async function postShortLink(
  request: FastifyRequest<{ Body: ShortLinkInput }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(
      await createShortLink(
        actor(request, "links.create"),
        request.body,
        await webUrl(request),
        request.server.routeSegments,
      ),
    );
}

export async function patchShortLink(
  request: FastifyRequest<{ Params: { id: string }; Body: Partial<ShortLinkInput> }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await updateShortLink(
        actor(request, "links.edit"),
        request.params.id,
        request.body,
        await webUrl(request),
      ),
    );
}

export async function deleteShortLinkById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteShortLink(actor(request, "links.destroy"), request.params.id);
  return reply.code(204).send();
}

/**
 * The per-day click series.
 *
 * Flushes the buffer first, so an operator who opens the page immediately after
 * a campaign sees the clicks that have already happened rather than a number
 * that is up to half a minute stale for no reason they could guess.
 */
export async function getShortLinkClicks(
  request: FastifyRequest<{ Params: { id: string }; Querystring: { from?: string; to?: string } }>,
  reply: FastifyReply,
) {
  await flushShortLinkClicks();
  const { from, to } = request.query;
  return reply
    .code(200)
    .send(
      await shortLinkClickSeries(
        request.params.id,
        actor(request, "links.view"),
        from ? new Date(from) : undefined,
        to ? new Date(to) : undefined,
      ),
    );
}

/**
 * The QR code for a short link, as an SVG (M65 T65.4, #498).
 *
 * ## It answers `image/svg+xml`, not the response envelope
 *
 * Every other admin endpoint returns the JSON envelope, and this one
 * deliberately does not: the caller is a print workflow or a download button,
 * and an operator saving the response should get a file a layout program opens.
 * A base64 payload inside JSON would make every consumer unwrap it first, which
 * is a step each of them would implement slightly differently.
 *
 * The refusals still use the envelope — a 404 and a 409 are answers to a
 * program, not files to save.
 *
 * ## AC 6 — cacheable, because the same link is the same code
 *
 * A QR code is a pure function of the URL and the three options. Nothing about
 * it changes when the link is followed, so it carries a long `max-age` and an
 * `ETag` built from what actually decides the picture. **`private`**, though,
 * not `public`: the URL it encodes may be an unguessable key for an unpublished
 * target, and a shared cache in front of an admin surface is a way for one
 * operator's request to be served to another.
 */
export async function getShortLinkQr(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: {
      size?: number;
      margin?: number;
      ecc?: "L" | "M" | "Q" | "H";
      includeInactive?: boolean;
    };
  }>,
  reply: FastifyReply,
) {
  const { size, margin, ecc, includeInactive } = request.query;
  const code = await shortLinkQrCode(
    request.params.id,
    // The LINK's shop, not the operator's (#1106 AC9): an operator who reaches
    // two organisations prints each one's code with that shop's address.
    (organizationId) => getStorefrontUrl(organizationById(organizationId)),
    actor(request, "links.view"),
    {
      moduleSize: size,
      margin,
      errorCorrection: ecc,
      includeInactive,
    },
  );

  // Everything that decides the picture, and nothing that does not. The link's
  // click count changes constantly and must not bust this. The ADDRESS the code
  // encodes is part of it (F-426): after the storefront moves, the same link is
  // a different picture, and a cached one would be printed.
  const etag = `"${code.key}-${code.errorCorrection}-${code.moduleSize}-${code.margin}-${code.moduleCount}-${createHash("sha256").update(code.url).digest("hex").slice(0, 16)}"`;
  const live = String(code.live);
  if (request.headers["if-none-match"]?.split(",").some((tag) => tag.trim() === etag)) {
    return reply
      .header("etag", etag)
      .header("cache-control", "private, max-age=86400")
      .header("x-short-link-live", live)
      .code(304)
      .send();
  }

  return (
    reply
      .header("content-type", "image/svg+xml; charset=utf-8")
      .header("content-disposition", `inline; filename="short-link-${code.key}.svg"`)
      .header("cache-control", "private, max-age=86400")
      .header("etag", etag)
      // The link's state travels in a header rather than in the file: an operator
      // who asked for a dead link's code on purpose still gets a clean SVG, and a
      // download button can still warn them.
      .header("x-short-link-live", live)
      .code(200)
      .send(code.svg)
  );
}
