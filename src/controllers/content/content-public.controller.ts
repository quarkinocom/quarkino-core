import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  assertReadableEntry,
  getPublishedEntry,
  getPublishedEntryByUrl,
  getPublishedSingleton,
  listPublishedEntries,
} from "../../services/content/content-read.service.js";
import { getReverseRelation } from "../../services/content/content-reverse.service.js";
import { getBreadcrumb } from "../../services/content/content-breadcrumb.service.js";
import { getContentPage } from "../../services/content/content-page.service.js";
import { getEntrySpecSheet } from "../../services/spec/spec-read.service.js";
import { getCaseFormView } from "../../services/case/case-config.service.js";
import { getUgcFormView, type UgcViewer } from "../../services/ugc/ugc-config.service.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import { compareEntrySpecs } from "../../services/spec/spec-compare.service.js";
import { getPreviewPage } from "../../services/content/content-preview.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { enqueueVisit } from "../../services/content/visit.service.js";
import { reactToEntry } from "../../services/content/entry-reaction.service.js";
import { describeFilters, resolveSurface } from "../../services/content/filters/discovery.js";
import { recordAbuseFailure } from "../../services/security/ip-block.service.js";
import { recordDepth } from "../../services/content/visit.service.js";
import {
  relatedEntriesFor,
  RELATED_SUPPORT_FLOOR,
} from "../../services/content/related-entries.service.js";
import { logger } from "../../lib/logger.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import {
  storefrontReadScope,
  storefrontSettingsContext,
} from "../../services/organization/storefront-key.service.js";

function etagOf(payload: string): string {
  return `"${createHash("sha256").update(payload).digest("hex").slice(0, 32)}"`;
}

/**
 * Hand this read to the engagement queue (M44 T44.1a).
 *
 * Deliberately NOT awaited into the response path — `enqueueVisit` swallows its
 * own failures and the reply has already been composed by the time this runs.
 * A read must cost the same whether or not anybody is counting it, which is the
 * whole difference between this and the precedent's read-then-write inside its
 * controller.
 */
function countRead(request: FastifyRequest, entry: { id: string; locale: string }): void {
  void enqueueVisit({
    entryId: entry.id,
    locale: entry.locale,
    userId: request.authUserId ?? null,
    address: request.ip || null,
    // Read here and CLASSIFIED in the worker (M55 T55.2a AC6). The read path
    // still does one thing; the string reaches the queue and no further.
    userAgent: request.headers["user-agent"] ?? null,
  });
}

export async function getSingleton(
  request: FastifyRequest<{ Params: { key: string }; Querystring: { locale?: string } }>,
  reply: FastifyReply,
) {
  const { PUBLIC_APP_URL } = request.server.config;
  const PUBLIC_WEB_URL = await getStorefrontUrl(storefrontSettingsContext(request));
  return reply
    .code(200)
    .send(
      await getPublishedSingleton(
        request.params.key,
        PUBLIC_APP_URL,
        PUBLIC_WEB_URL,
        null,
        request.authUserId ?? null,
        storefrontReadScope(request),
        await resolveRequestLocale(request),
      ),
    );
}

export async function getEntry(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug } = request.params;
  const { PUBLIC_APP_URL } = request.server.config;
  const PUBLIC_WEB_URL = await getStorefrontUrl(storefrontSettingsContext(request));
  const locale = await resolveRequestLocale(request);
  const entry = await getPublishedEntry(
    typeKey,
    slug,
    locale,
    PUBLIC_APP_URL,
    PUBLIC_WEB_URL,
    null,
    request.authUserId ?? null,
    storefrontReadScope(request),
  );
  countRead(request, entry);
  return reply.code(200).send(entry);
}

/** Fetch an entry by its public url-key within the negotiated locale (M28 D5). */
export async function getEntryByUrl(
  request: FastifyRequest<{ Params: { typeKey: string; urlEncode: string } }>,
  reply: FastifyReply,
) {
  const { typeKey, urlEncode } = request.params;
  const { PUBLIC_APP_URL } = request.server.config;
  const PUBLIC_WEB_URL = await getStorefrontUrl(storefrontSettingsContext(request));
  const locale = await resolveRequestLocale(request);
  const entry = await getPublishedEntryByUrl(
    typeKey,
    urlEncode,
    locale,
    PUBLIC_APP_URL,
    PUBLIC_WEB_URL,
    null,
    request.authUserId ?? null,
    storefrontReadScope(request),
  );
  countRead(request, entry);
  return reply.code(200).send(entry);
}

export async function getPage(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug } = request.params;
  const { PUBLIC_APP_URL } = request.server.config;
  const PUBLIC_WEB_URL = await getStorefrontUrl(storefrontSettingsContext(request));
  const page = await getContentPage(
    typeKey,
    slug,
    request.query,
    PUBLIC_APP_URL,
    PUBLIC_WEB_URL,
    // M48 T48.2b/T48.2c: decides both what the page contains and which cache
    // entry it comes from.
    request.authUserId ?? null,
    storefrontReadScope(request),
  );
  // The composed page is a read like the entry's own: it counts, so a storefront built on it
  // has views and a trending list (F-393).
  if (page.entry) countRead(request, page.entry);

  const etag = etagOf(JSON.stringify(page));
  reply.header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(page);
}

export async function getSpecs(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug } = request.params;
  const sheet = await getEntrySpecSheet(typeKey, slug, {
    ...request.query,
    reader: { userId: request.authUserId ?? null, storefront: storefrontReadScope(request) },
  });

  const etag = etagOf(JSON.stringify(sheet));
  reply.header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(sheet);
}

export async function getCaseForm(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug } = request.params;
  const view = await getCaseFormView(typeKey, slug, {
    ...request.query,
    reader: { userId: request.authUserId ?? null, storefront: storefrontReadScope(request) },
  });

  const etag = etagOf(JSON.stringify(view));
  reply.header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(view);
}

export async function getUgcForm(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug } = request.params;

  // Optional auth: a logged-in viewer's identity pre-fills the matrix (so the
  // UI hides those fields), a guest gets the blank form the config allows.
  let viewer: UgcViewer = {};
  if (request.authUserId) {
    const user = await findUserById(request.authUserId);
    if (user) {
      viewer = {
        userId: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        isAdmin: user.role === "ADMIN",
      };
    }
  }

  const view = await getUgcFormView(typeKey, slug, viewer, {
    ...request.query,
    storefront: storefrontReadScope(request),
  });

  const etag = etagOf(JSON.stringify(view));
  reply.header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(view);
}

export async function getSpecsCompare(
  request: FastifyRequest<{
    Params: { typeKey: string };
    Querystring: { slugs?: string; diff?: boolean; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey } = request.params;
  const comparison = await compareEntrySpecs(typeKey, request.query.slugs, {
    diff: request.query.diff,
    locale: request.query.locale,
    reader: { userId: request.authUserId ?? null, storefront: storefrontReadScope(request) },
  });

  const etag = etagOf(JSON.stringify(comparison));
  reply.header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(comparison);
}

export async function getPreview(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { token?: string; locale?: string; at?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug } = request.params;
  const { PUBLIC_APP_URL } = request.server.config;
  const PUBLIC_WEB_URL = await getStorefrontUrl(storefrontSettingsContext(request));
  const page = await getPreviewPage(
    typeKey,
    slug,
    request.query.token,
    {
      locale: request.query.locale,
      ...(request.query.at ? { at: new Date(request.query.at) } : {}),
    },
    PUBLIC_APP_URL,
    PUBLIC_WEB_URL,
  );
  // Two headers, and they stop two different things (M46 T46.3c AC3).
  //
  // `no-store` keeps the draft out of every cache between here and the reader —
  // ours, the CDN's, the browser's. `X-Robots-Tag: noindex, nofollow` keeps it
  // out of a search index, which no cache header addresses: a preview URL that
  // reaches a crawler — pasted into a public ticket, followed from a referrer —
  // gets a draft indexed under a URL nobody meant to publish, and removing it
  // afterwards is somebody else's console and a week of waiting.
  reply.header("cache-control", "private, no-store");
  reply.header("x-robots-tag", "noindex, nofollow");
  return reply.code(200).send(page);
}

export async function getBreadcrumbTrail(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { via?: string; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug } = request.params;
  return reply.code(200).send(
    await getBreadcrumb(typeKey, slug, {
      ...request.query,
      reader: { userId: request.authUserId ?? null, storefront: storefrontReadScope(request) },
    }),
  );
}

export async function getReverse(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string; relationKey: string };
    Querystring: { page?: number; pageSize?: number; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug, relationKey } = request.params;
  return reply
    .code(200)
    .send(
      await getReverseRelation(
        typeKey,
        slug,
        relationKey,
        request.query,
        storefrontReadScope(request),
        request.authUserId ?? null,
      ),
    );
}

export async function listEntries(
  request: FastifyRequest<{
    Params: { typeKey: string };
    Querystring: {
      page?: number;
      pageSize?: number;
      filter?: string;
      terms?: string;
      termMode?: "and" | "or";
      includeSubtree?: boolean;
      sort?: string;
      ids?: string;
      notIds?: string;
      q?: string;
      locale?: string;
    };
  }>,
  reply: FastifyReply,
) {
  const { PUBLIC_APP_URL } = request.server.config;
  const PUBLIC_WEB_URL = await getStorefrontUrl(storefrontSettingsContext(request));
  return reply
    .code(200)
    .send(
      await listPublishedEntries(
        request.params.typeKey,
        { ...request.query, viewerId: request.authUserId ?? null },
        PUBLIC_APP_URL,
        PUBLIC_WEB_URL,
        request.authUserId ?? null,
        storefrontReadScope(request),
      ),
    );
}

/**
 * `POST /content/:typeKey/:slug/react` — set or clear my reaction (M44 T44.2b).
 *
 * Signed-in only (D44.4), rate-limited per ACTOR, and a refusal is reported to
 * the abuse counter M47 already runs rather than to a second mechanism of this
 * milestone's own. What that buys is memory: the rate limiter bounds a burst
 * and forgets, and a client that stays under every window while being refused
 * fifty times an hour accumulates a consequence there and nowhere else.
 */
export async function postEntryReaction(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Body: { value: 1 | -1 | 0 };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug } = request.params;
  const locale = await resolveRequestLocale(request);
  try {
    const result = await reactToEntry({
      userId: request.authUserId!,
      typeKey,
      slug,
      locale,
      value: request.body.value,
      storefront: storefrontReadScope(request),
    });
    return reply.code(200).send(result);
  } catch (error) {
    // Best-effort and never awaited into the failure: a counter that cannot be
    // written must not turn a 404 into a 500.
    void recordAbuseFailure({ address: request.ip, action: "engagement.reaction" }).catch(
      () => undefined,
    );
    throw error;
  }
}

/**
 * `GET /content/:typeKey/filters` — what this list supports (M44 T44.6d).
 *
 * Public, so it answers with public filters only. An admin-only filter is not
 * merely absent from the list — using it is refused by the compiler — but the
 * absence matters too: a discovery document naming a filter a caller cannot use
 * would be an inventory of the panel's query surface.
 */
export async function getContentFilters(
  request: FastifyRequest<{ Params: { typeKey: string }; Querystring: { surface?: string } }>,
  reply: FastifyReply,
) {
  const surface = resolveSurface(request.query.surface, { admin: false });
  return reply
    .code(200)
    .send(describeFilters({ surface, contentTypeKey: request.params.typeKey, admin: false }));
}

/**
 * Record how far this read got (M66 T66.1, #427).
 *
 * 🔒 **The read gate applies to the measurement.** The entry is resolved with
 * the same published/visible check the read itself uses, so a beacon for
 * something the caller may not see is a 404 — the same answer they would get
 * asking for it. Measuring what somebody may not read would be a way to learn
 * that it exists.
 *
 * 204 whether or not a row was updated. The distinction — was there a visit to
 * attach this to — is real and is deliberately not exposed: answering it would
 * tell a caller whether their earlier read was counted, which is a probe into
 * the deduplication window and the salt behind it.
 */
export async function postEntryDepth(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
    Body: { dwellSeconds?: number; scrollDepth?: number };
  }>,
  reply: FastifyReply,
) {
  const entry = await assertReadableEntry(
    request.params.typeKey,
    request.params.slug,
    await resolveRequestLocale(request),
    request.authUserId ?? null,
    storefrontReadScope(request),
  );

  // A failure here must not reach the reader (AC 11): the beacon is fired as
  // the page unloads and there is nothing anybody can do with an error.
  try {
    await recordDepth(
      {
        entryId: entry.id,
        locale: entry.locale,
        userId: request.authUserId ?? null,
        address: request.ip || null,
        userAgent: request.headers["user-agent"] ?? null,
      },
      request.body,
    );
  } catch (error) {
    logger.warn({ err: error, entryId: entry.id }, "could not record reading depth");
  }
  return reply.code(204).send();
}

/**
 * What else the people who saved this also saved (M66 T66.3, #430).
 *
 * 🔒 Precomputed from everybody's behaviour, filtered by THIS reader's
 * visibility, so an entry that has since been unpublished or is gated behind an
 * entitlement they lack never appears because somebody once favourited it.
 *
 * An empty list is the honest answer for an entry with no qualifying pairs —
 * which on a young instance is every entry. Deliberately not a fallback to
 * "popular": a silent substitution would make the feature's own coverage
 * unmeasurable, and an editor checking whether recommendations work would be
 * shown something that looks like they do.
 */
export async function getRelatedEntries(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { locale?: string };
  }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const entry = await assertReadableEntry(
    request.params.typeKey,
    request.params.slug,
    locale,
    request.authUserId ?? null,
    storefrontReadScope(request),
  );
  const related = await relatedEntriesFor(
    entry.id,
    request.authUserId ?? null,
    undefined,
    storefrontReadScope(request),
    locale,
  );
  return reply.code(200).send({ related, supportFloor: RELATED_SUPPORT_FLOOR });
}
