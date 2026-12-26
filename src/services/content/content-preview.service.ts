import { SYSTEM_VIEWER } from "../authz/visibility.js";
import {
  bumpPreviewTokenVersion,
  findEntryById,
  findEntryInOrganization,
} from "../../repositories/content/entry.repository.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { getEntryForPreview, PREVIEW_GATE } from "./content-read.service.js";
import { getBreadcrumb } from "./content-breadcrumb.service.js";
import { getAllReverseRelations } from "./content-reverse.service.js";
import { getSpecSheetForEntry } from "../spec/spec-read.service.js";
import type { ContentPage } from "./content-page.service.js";
import { getPreviewSecret } from "../settings/workflow-settings.js";
import { signPreviewToken, verifyPreviewToken } from "../../lib/preview/preview-token.js";
import { assembleLayout, layoutEnabledFor } from "./layout/layout-view.js";
import { BadRequestError, NotFoundError, UnauthorizedError } from "../../utils/app-error.js";

/**
 * Secure preview / draft-mode (M16 T16.4). An admin mints a short-lived HMAC
 * token bound to an entry+slug; the frontend's draft mode fetches the composed
 * page of that (possibly draft) entry with the token — never cached, no cookie,
 * no draft ever leaking to a tokenless caller.
 */

const PREVIEW_TTL_MS = 15 * 60 * 1000;

export interface MintedPreview {
  token: string;
  expiresInSeconds: number;
}

/**
 * Mint a preview token for an entry (admin only). 400 if preview isn't configured.
 *
 * AUDITED (M46 T46.3c AC5). A mint hands whoever holds the resulting URL the
 * ability to read unpublished content, and the URL then travels by itself — into
 * a chat window, a ticket, an email thread. That makes minting a delegation of
 * access rather than a read, and delegations of access are recorded here the
 * same way a role grant is. Without it, "who shared this draft" has no answer.
 *
 * The token carries the entry's current preview generation, so a later
 * revocation invalidates it.
 */
export async function mintPreviewToken(
  entryId: string,
  access: AdminAccess,
  actorId: string | null = null,
): Promise<MintedPreview> {
  const secret = await getPreviewSecret();
  if (!secret) {
    throw new BadRequestError({ messageKey: "content.preview_not_configured" });
  }
  const entry = await findEntryInOrganization(entryId, { ...access, includeDeleted: true });
  if (!entry) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  const token = signPreviewToken(
    {
      entryId: entry.id,
      slug: entry.slug,
      ttlMs: PREVIEW_TTL_MS,
      version: entry.previewTokenVersion,
    },
    secret,
  );
  await recordAudit({
    actorId,
    action: AuditAction.PreviewTokenMinted,
    targetType: AuditTargetType.Entry,
    targetId: entry.id,
    // The token itself is NEVER recorded. An audit row that carried it would be
    // a second place the credential lives, readable by everyone who may read
    // the audit log — which is a wider circle than the people who may mint one.
    metadata: {
      status: entry.status,
      expiresInSeconds: PREVIEW_TTL_MS / 1000,
      generation: entry.previewTokenVersion,
    },
  });
  return { token, expiresInSeconds: PREVIEW_TTL_MS / 1000 };
}

/**
 * Revoke every outstanding preview link for one entry (M46 T46.3c AC5).
 *
 * Bumps the entry's generation, which the read compares against the number
 * inside each token. Every link minted before this call stops working on the
 * next request; links for other entries are untouched. Rotating the shared
 * preview secret would have been the alternative and would have revoked every
 * link in the instance to take back one.
 *
 * Gated on the SAME permission as minting, deliberately: whoever may hand out a
 * preview link must be able to take it back. Any narrower rule produces the
 * state where a link has leaked and the person who leaked it cannot stop it.
 */
export async function revokePreviewTokens(
  entryId: string,
  access: AdminAccess,
  actorId: string | null = null,
): Promise<{ generation: number }> {
  const entry = await findEntryInOrganization(entryId, { ...access, includeDeleted: true });
  if (!entry) {
    throw new NotFoundError({ messageKey: "entry.not_found" });
  }
  const updated = await bumpPreviewTokenVersion(entryId);
  await recordAudit({
    actorId,
    action: AuditAction.PreviewTokensRevoked,
    targetType: AuditTargetType.Entry,
    targetId: entryId,
    metadata: { generation: updated.previewTokenVersion },
  });
  return { generation: updated.previewTokenVersion };
}

/**
 * The composed page for a draft entry, gated by a valid preview token bound to
 * this entry+slug. A missing/expired/tampered token or a slug/entry mismatch →
 * 401; a soft-deleted entry → 404.
 */
export async function getPreviewPage(
  typeKey: string,
  slug: string,
  token: string | undefined,
  opts: { locale?: string; at?: Date } = {},
  baseUrl = "",
  webUrl = "",
): Promise<ContentPage> {
  const secret = await getPreviewSecret();
  if (!secret) throw new UnauthorizedError({ messageKey: "content.preview_unavailable" });

  const claims = token ? verifyPreviewToken(token, secret) : null;
  if (!claims || claims.slug !== slug) {
    throw new UnauthorizedError({ messageKey: "content.preview_token_invalid" });
  }

  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });

  // Throws 404 for a missing/soft-deleted entry (any status otherwise).
  const entry = await getEntryForPreview(
    typeKey,
    slug,
    opts.locale,
    baseUrl,
    webUrl,
    null,
    null,
    opts.at,
  );
  if (entry.id !== claims.entryId) {
    throw new UnauthorizedError({ messageKey: "content.preview_token_mismatch" });
  }

  // The generation check (T46.3c AC5). A revoked link is refused on the NEXT
  // request rather than when it expires, which is the difference between
  // revocation and waiting.
  const row = await findEntryById(entry.id, { viewer: SYSTEM_VIEWER, includeDeleted: true });
  if (!row || claims.version !== row.previewTokenVersion) {
    throw new UnauthorizedError({ messageKey: "content.preview_token_revoked" });
  }

  const reverse = await getAllReverseRelations(type, entry.id, PREVIEW_GATE);
  const specs = await getSpecSheetForEntry(entry.id, type.id, opts.locale);
  // A draft has no published breadcrumb ancestry; best-effort, never fatal.
  let breadcrumbs: ContentPage["breadcrumbs"];
  try {
    breadcrumbs = (await getBreadcrumb(typeKey, slug, { locale: opts.locale })).trail;
  } catch {
    breadcrumbs = [];
  }

  const page: ContentPage = { entry, breadcrumbs, reverse };
  // The whole composition, including blocks of a draft entry (T46.3c AC1). A
  // preview that showed the entry but not its rows would be a preview of
  // something nobody is about to publish.
  if (layoutEnabledFor(type.config)) page.layout = await assembleLayout(entry.id, entry.blocks);
  if (specs.formKey) page.specs = specs;
  return page;
}
