import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import { Prisma } from "../../generated/prisma/client.js";
import { scopedQuery } from "../../services/authz/scope.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";
import { adminAccess, publishAccess } from "../../services/authz/admin-access.js";
import {
  createEntryForAdmin,
  deleteEntryForAdmin,
  getEntryEffectiveForAdmin,
  getEntryForAdmin,
  listEntriesForAdmin,
  publishEntryForAdmin,
  rollbackEntryForAdmin,
  setEntryScheduleForAdmin,
  unpublishEntryForAdmin,
  updateEntryForAdmin,
  type ScheduleInput,
} from "../../services/content/entry-admin.service.js";
import { pinEntry, unpinEntry, type PinResult } from "../../services/content/entry-pin.service.js";
import { restoreEntryForAdmin } from "../../services/content/entry-restore.service.js";
import { permissionGranted } from "../../services/authz/catalog.js";
import { ForbiddenError } from "../../utils/app-error.js";
import { setEntryParent } from "../../services/content/entry-move.service.js";
import { describeFilters, resolveSurface } from "../../services/content/filters/discovery.js";
import {
  getEntryVersionForAdmin,
  listEntryVersionsForAdmin,
} from "../../services/content/entry-version.service.js";
import {
  createTranslation,
  getTranslationGroup,
  linkAsSisters,
  unlinkTranslation,
} from "../../services/content/entry-translation.service.js";
import {
  mintPreviewToken,
  revokePreviewTokens,
} from "../../services/content/content-preview.service.js";
import {
  duplicateEntry,
  type DuplicateEntryInput,
} from "../../services/content/entry-duplicate.service.js";
import { getEntryCoverage } from "../../services/content/entry-coverage.service.js";
import {
  readTranslationJob,
  requestTranslation,
} from "../../services/content/translate-job.service.js";
import {
  entryTermsForAdmin,
  setEntryTermsDirect,
} from "../../services/taxonomy/entry-term.service.js";
import {
  getEntrySpecForAdmin,
  putEntrySpecForAdmin,
  type PutEntrySpecBody,
} from "../../services/spec/entry-spec.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import type {
  CreateEntryBody,
  ListEntriesQuery,
  UpdateEntryBody,
} from "../../models/content/content-entry.types.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import { organizationById } from "../../services/settings/setting-resolution.js";

export async function getEntries(
  request: FastifyRequest<{ Querystring: ListEntriesQuery }>,
  reply: FastifyReply,
) {
  // A `content.*.list:own` holder sees only what they wrote — enforced in the
  // QUERY, so the pagination total counts the same set (M33 T33.3a).
  //
  // BOTH narrowings, and the organisation one was missing (#679). Omitting the
  // sixth argument is not a default: `scopedQuery` reads an absent
  // `organizationId` as a declaration that the caller reads EVERY organisation,
  // so this list served — and counted — other tenants' entries. It is the same
  // argument `postEntryDuplicate` passes below, for the same reason.
  //
  // A cross-organisation grant still reaches everything: `orgScopeFor` answers
  // `all_orgs` for a holder of the `:all_orgs` form, and `whereForOrg`
  // contributes nothing then — so a root administrator does not lose sight of
  // the instance. Both directions are pinned in `ownership-filter.test.ts`.
  const admin = request.adminUser!;
  const grants = admin.grants;
  // The trash is a second capability on top of the list (#1103, #858 AC5):
  // whoever may put an entry back is whoever may take one away, and a deleted
  // entry is not something a list-only reader was ever shown.
  if (request.query.deleted && !permissionGranted(grants, "content.*.destroy")) {
    throw new ForbiddenError({ messageKey: "entry.deleted_filter_forbidden" });
  }
  const scope = scopedQuery(
    grants,
    "content.*.list",
    "authorId",
    Prisma.raw(`"author_id"`),
    admin.id,
    admin.organization.id,
  );
  return reply
    .code(200)
    .send(
      await listEntriesForAdmin(
        await withLabelFilter(request.query, "entries"),
        scope,
        viewerForAdmin(admin),
      ),
    );
}

export async function postEntry(
  request: FastifyRequest<{ Body: CreateEntryBody }>,
  reply: FastifyReply,
) {
  // Author and organisation both come from the verified admin, never the
  // request body — the acting organisation is resolved per request (T33.4b).
  const admin = request.adminUser!;
  return reply.code(201).send({
    entry: await createEntryForAdmin(
      request.body,
      admin.id,
      adminAccess(admin, "content.*.create"),
    ),
  });
}

export async function getEntryById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const entry = await getEntryForAdmin(
    request.params.id,
    adminAccess(request.adminUser!, "content.*.view"),
  );
  const labels = await labelsVisibleOn(request.adminUser!.id, "entries", request.params.id);
  return reply.code(200).send({ entry, labels });
}

export async function getEntryEffective(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await getEntryEffectiveForAdmin(
        request.params.id,
        adminAccess(request.adminUser!, "content.*.view"),
      ),
    );
}

export async function patchEntry(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateEntryBody }>,
  reply: FastifyReply,
) {
  const actorId = request.adminUser?.id ?? null;
  return reply.code(200).send({
    entry: await updateEntryForAdmin(
      request.params.id,
      request.body,
      actorId,
      adminAccess(request.adminUser!, "content.*.edit"),
      {
        // A person in the admin typed this — the one path that says so, which is
        // what lets their corrections of machine fields enter the translation
        // memory (M61 T61.1). The job and the assist write with a named actor
        // too, so the flag has to come from the surface, not the identity.
        humanEdit: true,
      },
    ),
  });
}

export async function deleteEntryById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const { reparented } = await deleteEntryForAdmin(
    request.params.id,
    adminAccess(request.adminUser!, "content.*.destroy"),
  );
  // 200 with a body when the delete RESTRUCTURED the tree, 204 when it did not
  // (M44 T44.5c AC8). An operator who deleted a hub and silently moved eleven
  // pages should learn it from the response, not from the site — and a leaf
  // delete keeps the empty answer it has always given.
  if (reparented === 0) return reply.code(204).send();
  return reply.code(200).send({ reparented });
}

export async function postPublishEntry(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const actorId = request.adminUser?.id ?? null;
  return reply.code(200).send({
    entry: await publishEntryForAdmin(
      request.params.id,
      adminAccess(request.adminUser!, "content.*.publish"),
      actorId,
    ),
  });
}

export async function postUnpublishEntry(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const actorId = request.adminUser?.id ?? null;
  return reply.code(200).send({
    entry: await unpublishEntryForAdmin(
      request.params.id,
      adminAccess(request.adminUser!, "content.*.publish"),
      actorId,
    ),
  });
}

export async function patchEntrySchedule(
  request: FastifyRequest<{ Params: { id: string }; Body: ScheduleInput }>,
  reply: FastifyReply,
) {
  const entry = await setEntryScheduleForAdmin(
    request.params.id,
    request.body,
    request.user.userId,
    adminAccess(request.adminUser!, "content.*.publish"),
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.EntrySchedule,
      targetType: AuditTargetType.Entry,
      targetId: request.params.id,
    },
    request.log,
  );
  return reply.code(200).send({ entry });
}

export async function postPreviewToken(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  // A preview token is a BEARER CREDENTIAL for unpublished content, so the
  // organisation narrowing matters more here than on a read: a leaked read
  // ends with the session, a leaked link is live for fifteen minutes in
  // anybody's hands (#983).
  const access = adminAccess(request.adminUser!, "content.*.create");
  const minted = await mintPreviewToken(request.params.id, access, request.adminUser?.id ?? null);
  const webUrl = await getStorefrontUrl(organizationById(request.adminUser?.organization.id));
  // The frontend enters draft mode at its own route with the token.
  const url = webUrl ? `${webUrl}/api/preview?token=${encodeURIComponent(minted.token)}` : null;
  return reply.code(201).send({ ...minted, url });
}

/**
 * Revoke every outstanding preview link for this entry (M46 T46.3c).
 *
 * The response carries the new generation rather than a bare 204, because the
 * useful confirmation is that the number MOVED — an operator who revokes twice
 * should be able to see that both took effect.
 */
export async function postPreviewTokenRevoke(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  // Revocation is the same reach in the other direction: without this an
  // operator could bump another tenant's generation and break every preview
  // link their reviewers are holding.
  const access = adminAccess(request.adminUser!, "content.*.create");
  const revoked = await revokePreviewTokens(
    request.params.id,
    access,
    request.adminUser?.id ?? null,
  );
  return reply.code(200).send(revoked);
}

// --- versions + rollback (M16) ---------------------------------------------

export async function getEntryVersions(
  request: FastifyRequest<{
    Params: { id: string };
    Querystring: { page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listEntryVersionsForAdmin(
        request.params.id,
        adminAccess(request.adminUser!, "content.*.view"),
        request.query,
      ),
    );
}

export async function getEntryVersion(
  request: FastifyRequest<{ Params: { id: string; versionId: string } }>,
  reply: FastifyReply,
) {
  const version = await getEntryVersionForAdmin(
    request.params.id,
    request.params.versionId,
    adminAccess(request.adminUser!, "content.*.view"),
  );
  return reply.code(200).send({ version });
}

/**
 * `POST /admin/entries/{id}/restore` — bring a soft-deleted entry back as a
 * draft (#1103). The answer carries every name and place it could not take
 * back as it was; the audit row carries the same, because an entry that came
 * back as `about-us-2` is a change somebody will later need to explain.
 */
export async function postRestoreEntry(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const actorId = request.adminUser?.id ?? null;
  const result = await restoreEntryForAdmin(
    request.params.id,
    adminAccess(request.adminUser!, "content.*.destroy"),
    actorId,
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.EntryRestore,
      targetType: AuditTargetType.Entry,
      targetId: request.params.id,
      metadata: {
        renamed: result.renamed,
        reparented: result.reparented,
        translationDetached: result.translationDetached,
      },
    },
    request.log,
  );
  return reply.code(200).send(result);
}

export async function postRollbackEntry(
  request: FastifyRequest<{ Params: { id: string; versionId: string } }>,
  reply: FastifyReply,
) {
  const actorId = request.adminUser?.id ?? null;
  const entry = await rollbackEntryForAdmin(
    request.params.id,
    request.params.versionId,
    adminAccess(request.adminUser!, "content.*.edit"),
    actorId,
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.EntryRollback,
      targetType: AuditTargetType.Entry,
      targetId: request.params.id,
      metadata: { fromVersionId: request.params.versionId },
    },
    request.log,
  );
  return reply.code(200).send({ entry });
}

/** The editor's spec fill view: resolved form + current values + disable lists. */
export async function getEntrySpecs(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await getEntrySpecForAdmin(
        request.params.id,
        adminAccess(request.adminUser!, "content.*.view"),
      ),
    );
}

/** Fill an entry's spec values + per-entry group/key disable lists. */
export async function putEntrySpecs(
  request: FastifyRequest<{ Params: { id: string }; Body: PutEntrySpecBody }>,
  reply: FastifyReply,
) {
  const view = await putEntrySpecForAdmin(
    request.params.id,
    request.body,
    adminAccess(request.adminUser!, "content.*.edit"),
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.EntrySpecUpdate,
      targetType: AuditTargetType.EntrySpec,
      targetId: request.params.id,
    },
    request.log,
  );
  return reply.code(200).send(view);
}

/** Directly set an entry's taxonomy term assignments (for types without a TAXONOMY field). */
export async function getEntryTerms(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const terms = await entryTermsForAdmin(
    request.params.id,
    // Whoever may read the entry, as `getEntryById` asks.
    adminAccess(request.adminUser!, "content.*.view"),
    await resolveRequestLocale(request),
  );
  return reply.code(200).send(terms);
}

export async function putEntryTerms(
  request: FastifyRequest<{ Params: { id: string }; Body: { termIds: string[] } }>,
  reply: FastifyReply,
) {
  const termIds = await setEntryTermsDirect(
    request.params.id,
    request.body.termIds,
    adminAccess(request.adminUser!, "content.*.edit"),
  );
  return reply.code(200).send({ termIds });
}

// --- duplication (M45 T45.1) ------------------------------------------------

/** Duplicate an entry, carrying the concerns the copy scope names. */
export async function postEntryDuplicate(
  request: FastifyRequest<{ Params: { id: string }; Body: DuplicateEntryInput }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  // Which organisations this operator's `create` grant reaches (M33 T33.5b).
  // A source outside them is a 404 — the caller must not learn it exists.
  const { orgScope } = scopedQuery(
    admin.grants,
    "content.*.create",
    "authorId",
    Prisma.raw(`"author_id"`),
    admin.id,
    admin.organization.id,
  );
  return reply.code(201).send(
    await duplicateEntry(request.params.id, request.body ?? {}, admin.id, {
      organizationId: admin.organization.id,
      orgScope,
      // Per-record visibility too (T33.3b): an operator who may not READ the
      // source must not be able to make an unrestricted copy of it, which would
      // be a way around the restriction rather than a copy of it.
      viewer: viewerForAdmin(admin),
    }),
  );
}

/**
 * Ask for the entry to be machine-translated into its missing locales.
 *
 * 202, not 201: the work happens on a worker and the answer arrives on the job
 * row. Returning 201 would imply the sisters exist, and they do not yet.
 */
export async function postEntryTranslateRequest(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { targetLocales?: string[]; force?: boolean; only?: string[]; staleOnly?: boolean };
  }>,
  reply: FastifyReply,
) {
  const access = adminAccess(request.adminUser!, "content.*.create");
  const job = await requestTranslation(
    request.params.id,
    request.body ?? {},
    request.adminUser!.id,
    access,
    publishAccess(request.adminUser!),
  );
  return reply
    .code(202)
    .send({ job: await readTranslationJob(job.id, { entryId: request.params.id, access }) });
}

/** One job's record, including the per-field reasons a failure left behind. */
export async function getEntryTranslationJob(
  request: FastifyRequest<{ Params: { id: string; jobId: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    job: await readTranslationJob(request.params.jobId, {
      entryId: request.params.id,
      access: adminAccess(request.adminUser!, "content.*.view"),
    }),
  });
}

/** Coverage for this entry's sisterhood, in three states rather than two. */
export async function getEntryCoverageReport(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await getEntryCoverage(request.params.id, adminAccess(request.adminUser!, "content.*.view")),
    );
}

// --- translations / sisterhood (M28 T28.4) ----------------------------------

/** Create a translation of an entry (joins its sisterhood group as a DRAFT). */
export async function postEntryTranslation(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { locale: string; slug?: string; mode?: "clone" | "blank" };
  }>,
  reply: FastifyReply,
) {
  const actorId = request.adminUser!.id;
  const entry = await createTranslation(
    request.params.id,
    request.body,
    actorId,
    adminAccess(request.adminUser!, "content.*.create"),
  );
  return reply.code(201).send({ entry });
}

/** The entry's translation group: sisters + missing locales (availability). */
export async function getEntryTranslations(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await getTranslationGroup(
        request.params.id,
        adminAccess(request.adminUser!, "content.*.view"),
      ),
    );
}

/** Link this entry to another as sisters (merge their groups). */
export async function postEntryTranslationLink(
  request: FastifyRequest<{ Params: { id: string }; Body: { targetEntryId: string } }>,
  reply: FastifyReply,
) {
  const actorId = request.adminUser!.id;
  const group = await linkAsSisters(
    request.params.id,
    request.body.targetEntryId,
    actorId,
    adminAccess(request.adminUser!, "content.*.edit"),
  );
  return reply.code(200).send(group);
}

/** Detach this entry from its group into a fresh singleton group. */
export async function deleteEntryTranslationLink(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const actorId = request.adminUser!.id;
  const entry = await unlinkTranslation(
    request.params.id,
    actorId,
    adminAccess(request.adminUser!, "content.*.edit"),
  );
  return reply.code(200).send({ entry });
}

/** `POST /admin/entries/:id/pin` — pin a piece, every locale of it (M44 T44.4a). */
export async function postPinEntry(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { order?: number; until?: string | null };
  }>,
  reply: FastifyReply,
) {
  const body = request.body ?? {};
  const result = await pinEntry(
    request.params.id,
    request.user.userId,
    adminAccess(request.adminUser!, "content.*.publish"),
    {
      ...(body.order !== undefined ? { order: body.order } : {}),
      until: body.until ? new Date(body.until) : null,
    },
  );
  return reply.code(200).send(toPinDto(result));
}

/** `DELETE /admin/entries/:id/pin` — remove the pin, every locale of it. */
export async function deletePinEntry(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const result = await unpinEntry(
    request.params.id,
    request.user.userId,
    adminAccess(request.adminUser!, "content.*.publish"),
  );
  return reply.code(200).send(toPinDto(result));
}

function toPinDto(result: PinResult) {
  return {
    affected: result.affected,
    pinnedAt: result.pinnedAt ? result.pinnedAt.toISOString() : null,
    pinnedOrder: result.pinnedOrder,
    pinnedUntil: result.pinnedUntil ? result.pinnedUntil.toISOString() : null,
  };
}

/**
 * `PUT /admin/entries/:id/parent` — place an entry in its type's tree
 * (M44 T44.5a).
 *
 * `parentId: null` lifts it to a root. The response says how many rows moved,
 * because moving a hub moves its whole subtree and an operator should see the
 * size of what they just did.
 */
export async function putEntryParent(
  request: FastifyRequest<{ Params: { id: string }; Body: { parentId: string | null } }>,
  reply: FastifyReply,
) {
  const result = await setEntryParent(
    request.params.id,
    request.body.parentId ?? null,
    adminAccess(request.adminUser!, "content.*.edit"),
  );
  return reply.code(200).send(result);
}

/**
 * `GET /admin/entries/filters` — what the panel's entry list supports
 * (M44 T44.6d).
 *
 * Returns BOTH public and admin-only filters, each marked, so the panel can
 * render the distinction rather than infer it. Gated on `content.*.list`,
 * because knowing what a list can be filtered by is knowing something about
 * the list.
 */
export async function getAdminEntryFilters(
  request: FastifyRequest<{ Querystring: { surface?: string; type?: string } }>,
  reply: FastifyReply,
) {
  const surface = resolveSurface(request.query.surface ?? "admin_entries", { admin: true });
  return reply.code(200).send(
    describeFilters({
      surface,
      ...(request.query.type ? { contentTypeKey: request.query.type } : {}),
      admin: true,
    }),
  );
}
