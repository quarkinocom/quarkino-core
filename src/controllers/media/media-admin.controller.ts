import type { FastifyReply, FastifyRequest } from "fastify";
import { isScanningEnabled } from "../../services/media/scan/scan.service.js";
import { labelsVisibleOn, withLabelFilter } from "../../services/labels/label.service.js";
import { toAssetDto } from "../../models/media/media-view.js";
import {
  deleteMedia,
  getMediaInOrganization,
  getMediaUsages,
  listMedia,
  listMediaFolders,
  setFocalPoint,
  setPoster,
  rescanMedia,
  updateMediaMetadata,
  uploadMedia,
  type AssetMetadataPatch,
  type ListMediaParams,
} from "../../services/media/media.service.js";
import { withPoster, withPosters } from "../../services/media/posters.js";
import { streamCeilingFor } from "../../services/media/policy-enforcement.js";
import { loadPolicyByKey } from "../../services/media/policy-resolution.js";
import { POLICY_KEY } from "../../services/media/policy-defaults.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import { orphanAssetReport } from "../../services/media/orphans.js";
import { mintPrivateLink } from "../../services/media/private-link.service.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { BadRequestError, MediaTooLargeError } from "../../utils/app-error.js";
import { UPLOAD_TOO_LARGE, byteLimitRefusal } from "../../utils/byte-size.js";

/** The admin API answers the folder too: it is how the library is organised. */
const ADMIN = { admin: true } as const;

function baseUrl(request: FastifyRequest): string {
  return request.server.config.PUBLIC_APP_URL;
}

/**
 * Read the single multipart file and persist it as an asset.
 *
 * The policy is resolved BEFORE the body is read (M36 T36.1c AC2). The stream
 * then aborts at that policy's own ceiling rather than at the global video cap,
 * so a documents-only policy stops reading at its own limit instead of
 * buffering two hundred megabytes and rejecting them afterwards — which is a
 * memory-exhaustion vector, not a validation.
 */
async function uploadFromRequest(request: FastifyRequest) {
  const policy = await loadPolicyByKey(POLICY_KEY.Default);
  // Recorded before the read, because the refusal has to name THIS number: the
  // parser aborts with nothing but a code, and a message naming the plugin's
  // 200 MB on a policy capped at 8 would be worse than no number at all (#924).
  request.uploadCeilingBytes = streamCeilingFor(policy);
  const data = await request.file({ limits: { fileSize: request.uploadCeilingBytes } });
  if (!data) {
    throw new BadRequestError({ messageKey: "media.expected_multipart" });
  }

  const body = await data.toBuffer();
  // `toBuffer()` respects the fileSize limit above; a truncated read means the
  // upload blew past the policy's ceiling and was never fully held in memory.
  if (data.file.truncated) {
    throw new MediaTooLargeError(byteLimitRefusal(UPLOAD_TOO_LARGE, streamCeilingFor(policy)));
  }

  return uploadMedia({
    // The media library is the acting organisation's, and `listMedia` below has
    // narrowed by it since M33 T33.5b — the write now agrees (#755).
    organizationId: request.adminUser!.organization.id,
    body,
    contentType: data.mimetype,
    originalName: data.filename,
    createdById: request.user.userId,
  });
}

export async function postMedia(request: FastifyRequest, reply: FastifyReply) {
  // `withPoster`, because identical bytes return the EXISTING asset, and that
  // one may be a video with a poster (#1129).
  const asset = await withPoster(await uploadFromRequest(request));
  return reply.code(201).send({ asset: toAssetDto(asset, baseUrl(request), ADMIN) });
}

/**
 * Rich-text editor upload. Same pipeline/storage as the media library, but
 * returns just what the editor needs to embed the media: its id, kind, and the
 * proxied URL (WebP for images) — so editors never paste external links.
 */
export async function postEditorMedia(request: FastifyRequest, reply: FastifyReply) {
  const asset = await withPoster(await uploadFromRequest(request));
  const dto = toAssetDto(asset, baseUrl(request), ADMIN);
  return reply
    .code(200)
    .send({ assetId: dto.id, kind: dto.kind, isPrivate: dto.isPrivate, url: dto.url });
}

export async function getMediaList(
  request: FastifyRequest<{ Querystring: ListMediaParams }>,
  reply: FastifyReply,
) {
  // The whole query, not a hand-picked few fields. Destructuring `{ kind, page,
  // pageSize }` here is what made the declared `sort` and date bounds vanish
  // between the schema and the service — the schema advertised a filter the
  // runtime ignored, which is the shape #544 exists to remove and the one a
  // schema-level rule cannot see.
  const query = await withLabelFilter(request.query, "media");
  const result = await listMedia({
    ...query,
    organizationId: request.adminUser!.organization.id,
  });
  return reply.code(200).send({
    assets: (await withPosters(result.assets)).map((asset) =>
      toAssetDto(asset, baseUrl(request), ADMIN),
    ),
    total: result.total,
    page: result.page,
    pageSize: result.pageSize,
    ...(result.totalBytes === undefined ? {} : { totalBytes: result.totalBytes }),
    scanningEnabled: await isScanningEnabled(),
  });
}

/**
 * Assets nothing references (M56 T56.4, #212).
 *
 * `own_org`, like the media list beside it: an operator sees the assets of the
 * organisation they are acting in, and an orphan report that reached across
 * organisations would be a list of another company's filenames.
 *
 * The `definition` sentence is resolved here because it is the answer to "which
 * orphan is this", and the answer is the same for every caller.
 */
export async function getOrphanAssets(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const report = await orphanAssetReport({
    ...request.query,
    organizationId: request.adminUser!.organization.id,
    orgScope: "own_org",
  });
  const { rows, ...rest } = report;
  return reply
    .code(200)
    .header("content-language", locale)
    .send({
      ...rest,
      definition: resolveMessage("media.orphans.definition", locale),
      assets: rows,
    });
}

/** The organisation the operator is acting in — the media library's scope (#1111). */
const actingIn = (request: FastifyRequest): string => request.adminUser!.organization.id;

/**
 * A signed, short-lived link to one private file (#158 E). The service decides
 * whether this operator may open the file at all; this records that they did.
 */
export async function postMediaPrivateLink(
  request: FastifyRequest<{ Params: { id: string }; Body: { variant?: string } }>,
  reply: FastifyReply,
) {
  const link = await mintPrivateLink(
    request.adminUser!,
    request.params.id,
    request.body?.variant ?? "original",
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.MediaPrivateLinkMinted,
      targetType: AuditTargetType.Asset,
      targetId: request.params.id,
      metadata: { variant: link.variant, expiresAt: link.expiresAt },
    },
    request.log,
  );
  return reply.code(201).header("cache-control", "no-store").send(link);
}

export async function getMediaById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const asset = await withPoster(
    await getMediaInOrganization(request.params.id, actingIn(request)),
  );
  const labels = await labelsVisibleOn(request.adminUser!.id, "media", request.params.id);
  return reply.code(200).send({ asset: toAssetDto(asset, baseUrl(request), ADMIN), labels });
}

/**
 * Where an asset is used (M36 T36.2c AC2).
 *
 * The endpoint that makes "refuse" a workable answer rather than an obstacle:
 * an operator told they cannot delete something needs to know where it is,
 * and hunting for it by hand through six domains is how people learn to pass
 * `force` reflexively.
 */
export async function getMediaUsagesById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await getMediaInOrganization(request.params.id, actingIn(request));
  const usages = await getMediaUsages(request.params.id);
  return reply.code(200).send({ usages, total: usages.length });
}

export async function deleteMediaById(
  request: FastifyRequest<{ Params: { id: string }; Querystring: { force?: boolean } }>,
  reply: FastifyReply,
) {
  // Resolved in the acting organisation BEFORE the delete: `deleteMedia` reads
  // by id, and B's asset was reachable through this route (#1111).
  await getMediaInOrganization(request.params.id, actingIn(request));
  await deleteMedia(request.params.id, undefined, {
    force: request.query.force === true,
    actorId: request.user?.userId,
    cause: "operator",
  });
  return reply.code(204).send();
}

/**
 * Set or clear an image's focal point (M60 T60.8).
 *
 * The 0..1 range is enforced by the request schema, which answers with the
 * axis's name in `details.fields` — the AC asks for the axis, and AJV's own
 * field path is the axis. A domain check here would be a second, weaker copy
 * of a rule the schema already states, and the two would drift.
 */
export async function putMediaFocalPoint(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { focalPoint: { x: number; y: number } | null };
  }>,
  reply: FastifyReply,
) {
  await getMediaInOrganization(request.params.id, actingIn(request));
  const asset = await withPoster(
    await setFocalPoint(request.params.id, request.body.focalPoint, undefined, {
      actorId: request.user?.userId,
    }),
  );
  return reply.code(200).send({ asset: toAssetDto(asset, baseUrl(request), ADMIN) });
}

/**
 * Set or clear a video's poster (#1129).
 *
 * Both ids are resolved in the acting organisation by the service, so a video
 * or a poster of another organisation is the 404 an unknown id gets.
 */
export async function putMediaPoster(
  request: FastifyRequest<{ Params: { id: string }; Body: { posterAssetId: string | null } }>,
  reply: FastifyReply,
) {
  const asset = await withPoster(
    await setPoster(request.params.id, request.body.posterAssetId, actingIn(request), {
      actorId: request.user?.userId,
    }),
  );
  return reply.code(200).send({ asset: toAssetDto(asset, baseUrl(request), ADMIN) });
}

/**
 * The folders in use, each with its asset count. A folder is a label on assets,
 * so the list is read off them and is as long as the library has distinct ones.
 */
export async function getMediaFolders(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  const all = await listMediaFolders(actingIn(request));
  const page = resolvePage(request.query);
  return reply.code(200).send({
    folders: all.slice(page.skip, page.skip + page.take),
    ...pageMeta(all.length, page),
  });
}

/**
 * Write an asset's alt text, title, caption and folder. The audit row names the
 * FIELDS that changed and not the texts: a caption can be as long as a page.
 * Nor the file's name, which would outlive the file's erasure (#331).
 */
/** POST /admin/media/{id}/rescan — ask for the malware check again. */
export async function postMediaRescan(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const { asset, from } = await rescanMedia(request.params.id, actingIn(request));
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.MediaRescan,
      targetType: AuditTargetType.Asset,
      targetId: asset.id,
      metadata: { from },
    },
    request.log,
  );
  return reply
    .code(202)
    .send({ asset: toAssetDto(await withPoster(asset), baseUrl(request), ADMIN) });
}

export async function patchMediaMetadata(
  request: FastifyRequest<{ Params: { id: string }; Body: AssetMetadataPatch }>,
  reply: FastifyReply,
) {
  const { after, changed } = await updateMediaMetadata(
    request.params.id,
    actingIn(request),
    request.body,
  );
  if (changed.length > 0) {
    await recordAudit(
      {
        actorId: request.user.userId,
        action: AuditAction.MediaMetadataUpdate,
        targetType: AuditTargetType.Asset,
        targetId: after.id,
        metadata: { fields: changed },
      },
      request.log,
    );
  }
  return reply
    .code(200)
    .send({ asset: toAssetDto(await withPoster(after), baseUrl(request), ADMIN) });
}
