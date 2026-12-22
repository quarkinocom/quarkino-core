import { randomBytes } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import { NotFoundError } from "../../utils/app-error.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { whereForOrg } from "../authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "./constants.js";
import { listDateContext } from "../settings/report-settings.js";
import type { OrganizationContext } from "../settings/setting-resolution.js";
import { storefrontKeyListContract } from "../../models/admin/organization.schemas.js";
import {
  bustCachedStorefront,
  getCachedStorefront,
  setCachedStorefront,
  type CachedStorefront,
} from "../../lib/cache/storefront-cache.js";

/**
 * Storefront keys: how a public request says which organisation it is for
 * (#1106).
 *
 * ## Why a declared key, and not the `Host` header
 *
 * The issue proposed mapping the request's `Host` to an organisation. The
 * `Host` of an API request is the API's host, though. It is the storefront's
 * only when every storefront proxies the API through its own domain, and a
 * server-rendered storefront's calls carry no browser `Origin` either. Medusa
 * scopes every store request with a publishable key (`x-publishable-api-key`)
 * and infers the sales channel from it; Saleor makes the channel an explicit
 * argument. Both resolve the storefront from something the storefront DECLARES
 * and the server VALIDATES, which is what this is.
 *
 * ## 🔒 Public, and grants nothing
 *
 * The key is shipped in a storefront's JavaScript, so it is not a secret and is
 * not treated as one: it is stored in the clear and shown on every read. What
 * it decides is which organisation's catalogue a public read returns and whose
 * cart a basket is. Nothing it decides is something the caller could not
 * already see by sending a different key, so it needs no protection beyond
 * being unguessable enough not to collide.
 *
 * ## Refused, never defaulted
 *
 * No key means today's behaviour. A key that is unknown, revoked, or whose
 * organisation is not active is refused with one answer, `400
 * storefront.unknown_key`. It never falls back to root, and never to "the first
 * organisation", because a storefront configured with a wrong key would then
 * quietly show another shop's catalogue and take another shop's orders.
 */

/** The request header a storefront sends. */
export const STOREFRONT_KEY_HEADER = "x-storefront-key";

/** The organisation a public request resolved to, or null when it sent no key. */
export type ResolvedStorefront = CachedStorefront;

/**
 * A well-formed key: the prefix and 24 URL-safe characters (18 random bytes).
 * Checked before any lookup, so a malformed header costs no query.
 */
const KEY_SHAPE = /^sf_[A-Za-z0-9_-]{24}$/;

export function generateStorefrontKey(): string {
  return `sf_${randomBytes(18).toString("base64url")}`;
}

const SELECT = {
  id: true,
  key: true,
  label: true,
  createdAt: true,
  revokedAt: true,
} as const;

export interface StorefrontKeyView {
  id: string;
  key: string;
  label: string;
  status: "ACTIVE" | "REVOKED";
  createdAt: string;
  revokedAt: string | null;
}

function toView(row: {
  id: string;
  key: string;
  label: string;
  createdAt: Date;
  revokedAt: Date | null;
}): StorefrontKeyView {
  return {
    id: row.id,
    key: row.key,
    label: row.label,
    status: row.revokedAt ? "REVOKED" : "ACTIVE",
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

export async function createStorefrontKey(
  organizationId: string,
  label: string,
): Promise<{ storefrontKey: StorefrontKeyView }> {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { id: true },
  });
  if (!organization) throw new NotFoundError({ messageKey: "organization.not_found" });
  // The key is the server's to mint and never a caller's to supply, so a
  // collision on it is not a refusal to report: another key is drawn. At 144
  // random bits the retry is for the index's sake, not the odds'.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const row = await prisma.storefrontKey.create({
        data: { organizationId, key: generateStorefrontKey(), label: label.trim() },
        select: SELECT,
      });
      return { storefrontKey: toView(row) };
    } catch (error) {
      if (attempt >= MINT_ATTEMPTS || !isUniqueViolationOn(error, "storefront_keys_key_key"))
        throw error;
    }
  }
}

/** How many keys to draw before a collision is treated as a fault, not chance. */
const MINT_ATTEMPTS = 3;

/** Paginated like every admin list (#531); revoked keys stay, as history. */
export async function listStorefrontKeys(organizationId: string, query: ListQueryInput) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: bounds, orderBy, page } = storefrontKeyListContract.resolve(query, dateContext);
  const where = { ...bounds, ...whereForOrg("own_org", organizationId) };
  const [rows, total] = await Promise.all([
    prisma.storefrontKey.findMany({
      where,
      select: SELECT,
      orderBy,
      skip: page.skip,
      take: page.take,
    }),
    prisma.storefrontKey.count({ where }),
  ]);
  return { storefrontKeys: rows.map(toView), ...pageMeta(total, page) };
}

/**
 * Revoke a key. From the next request on, a storefront sending it is refused.
 *
 * Idempotent: revoking a revoked key returns it as it stands. The write is
 * claimed on `revokedAt IS NULL`, so two revokes at once record one moment.
 */
export async function revokeStorefrontKey(
  organizationId: string,
  keyId: string,
): Promise<{ storefrontKey: StorefrontKeyView; revoked: boolean }> {
  const row = await prisma.storefrontKey.findFirst({
    where: { id: keyId, ...whereForOrg("own_org", organizationId) },
    select: SELECT,
  });
  // Another organisation's key is a 404, a question about the address.
  if (!row) throw new NotFoundError({ messageKey: "organization.storefront_key_not_found" });
  const claimed = await prisma.storefrontKey.updateMany({
    where: { id: row.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await bustCachedStorefront(row.key);
  const current = await prisma.storefrontKey.findUniqueOrThrow({
    where: { id: row.id },
    select: SELECT,
  });
  // Whether THIS call closed it, so the caller records one act and not two (F-310).
  return { storefrontKey: toView(current), revoked: claimed.count === 1 };
}

/**
 * Forget every cached resolution for one organisation's keys.
 *
 * For a change to the ORGANISATION rather than to a key: suspended, archived
 * or deleted, its storefronts must stop resolving on the next request, not
 * after the cache's TTL.
 */
export async function bustStorefrontKeysOf(organizationId: string): Promise<void> {
  const keys = await prisma.storefrontKey.findMany({
    where: whereForOrg("own_org", organizationId),
    select: { key: true },
  });
  for (const { key } of keys) await bustCachedStorefront(key);
}

/**
 * The organisation a sent key names, or null when it names none that may be
 * served: unknown, malformed, revoked, or belonging to an organisation that is
 * not active. The caller refuses null; it never substitutes root.
 *
 * Looked up by the key itself and by nothing else, because the key is what
 * chooses the organisation. There is no organisation to narrow by yet.
 */
export async function resolveStorefrontKey(raw: string): Promise<ResolvedStorefront | null> {
  if (!KEY_SHAPE.test(raw)) return null;
  const cached = await getCachedStorefront(raw);
  if (cached) return cached;

  const row = await prisma.storefrontKey.findUnique({
    where: { key: raw },
    select: {
      id: true,
      revokedAt: true,
      organization: { select: { id: true, key: true, isRoot: true, status: true } },
    },
  });
  if (!row || row.revokedAt || row.organization.status !== "ACTIVE") return null;

  const resolved: ResolvedStorefront = {
    keyId: row.id,
    organizationId: row.organization.id,
    organizationKey: row.organization.key,
    isRoot: row.organization.isRoot,
  };
  await setCachedStorefront(raw, resolved);
  return resolved;
}

/**
 * The organisation a public route that is always ONE organisation's answers
 * for (#1106): the storefront's, or root when the request named none — the
 * organisation every such route answered for before storefronts.
 *
 * A write (a basket, a warranty registration) and a read addressed by a key
 * that is unique only inside an organisation (a serial, a plan shelf) need one
 * organisation; a listing does not, and takes {@link storefrontReadScope}.
 */
export function storefrontOrganization(request: { storefront: ResolvedStorefront | null }): string {
  return request.storefront?.organizationId ?? ROOT_ORGANIZATION_ID;
}

/**
 * The organisation a public READ narrows to (#1106): the storefront's, or null
 * when the request sent no key, which reads the whole instance as every public
 * read did before storefronts.
 *
 * Only a public controller calls this, and it passes the answer on as the
 * read's `storefront` argument. `test/endpoint/_meta/storefront-reads.test.ts`
 * is what holds every public route that reaches an organisation's rows to it.
 */
export function storefrontReadScope(request: {
  storefront: ResolvedStorefront | null;
}): string | null {
  return request.storefront?.organizationId ?? null;
}

/**
 * The organisation a public request's SETTINGS resolve for (#1106 AC9): the
 * storefront's, or null for the instance's own values. For the URLs a public
 * read builds — `getStorefrontUrl(storefrontSettingsContext(request))` is a
 * shop's own address when it has set one, and the instance's when it has not.
 */
export function storefrontSettingsContext(request: {
  storefront: ResolvedStorefront | null;
}): OrganizationContext | null {
  const storefront = request.storefront;
  return storefront ? { id: storefront.organizationId, isRoot: storefront.isRoot } : null;
}
