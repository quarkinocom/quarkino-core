import { speaksForTheInstance, type OrgReach } from "../authz/org-reach.js";
import type { Prisma, UploadPolicy } from "../../generated/prisma/client.js";
import {
  countAssetsByPolicy,
  countAssetsForPolicy,
  createUploadPolicy,
  deleteUploadPolicy,
  findUploadPolicyById,
  listUploadPoliciesPage,
  updateUploadPolicy,
} from "../../repositories/media/upload-policy.repository.js";
import { assertPolicyUnreferenced } from "./policy-resolution.js";
import { simulateUpload, type UploadSimulationInput } from "./policy-enforcement.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { normalizeUploadPolicy, resolvePolicy } from "./upload-policy.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveField } from "../../i18n/translatable.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { defaultAscendingListContract, type ListQueryInput } from "../../utils/list-query.js";
import type {
  CreateUploadPolicyBody,
  UpdateUploadPolicyBody,
  UploadPolicyDTO,
} from "../../models/media/upload-policy.types.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Admin CRUD for upload policies (M36 T36.1d).
 *
 * Gated on `media.config` rather than a resource of its own: a policy IS media
 * configuration, and the catalogue already carries the verb. Every write is
 * audited with the before/after limits, because loosening a policy is a
 * security-relevant act and "somebody edited the policy" does not say which way
 * it moved.
 */

const ENTITY = "uploadPolicy";

/** The limits an audit entry records, so a loosened bound is traceable. */
function limitsOf(row: UploadPolicy) {
  return {
    minFiles: row.minFiles,
    maxFiles: row.maxFiles,
    minBytes: row.minBytes,
    maxBytes: row.maxBytes,
    kindMaxBytes: row.kindMaxBytes,
    allowedMimeTypes: row.allowedMimeTypes,
    allowedExtensions: row.allowedExtensions,
    allowedKinds: row.allowedKinds,
    isPrivate: row.isPrivate,
    // Where the objects go is as security-relevant as how big they may be, and
    // it is the field an audit most needs to answer "which way did it move" for
    // — a policy repointed at another bucket is a change nothing else records.
    storageTarget: row.storageTarget,
  };
}

function toDTO(
  row: UploadPolicy,
  copy: {
    locale: string;
    defaultLocale: string;
    translations: Record<string, Record<string, string>>;
  },
  assetCount?: number,
): UploadPolicyDTO {
  const resolved = resolvePolicy(row);
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    // The operator's own language, from the shared store (M28 T28.2).
    displayTitle: resolveField(
      row.name,
      copy.translations,
      "name",
      copy.locale,
      copy.defaultLocale,
    ),
    description: resolveField(
      row.description ?? "",
      copy.translations,
      "description",
      copy.locale,
      copy.defaultLocale,
    ),
    minFiles: row.minFiles,
    maxFiles: row.maxFiles,
    minBytes: row.minBytes,
    maxBytes: row.maxBytes,
    kindMaxBytes: resolved.kindMaxBytes,
    allowedMimeTypes: row.allowedMimeTypes,
    allowedExtensions: row.allowedExtensions,
    allowedKinds: row.allowedKinds,
    isPrivate: row.isPrivate,
    storageTarget: row.storageTarget,
    isSystem: row.isSystem,
    renditionSet: resolved.renditionSet,
    ...(assetCount === undefined ? {} : { assetCount }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The write shape, with the declared JSON columns cast at the Prisma boundary. */
function toWrite(normalized: ReturnType<typeof normalizeUploadPolicy>) {
  const { kindMaxBytes, renditionSet, ...rest } = normalized;
  return {
    ...rest,
    ...(kindMaxBytes === undefined ? {} : { kindMaxBytes: kindMaxBytes as Prisma.InputJsonValue }),
    ...(renditionSet === undefined
      ? {}
      : { renditionSet: renditionSet as unknown as Prisma.InputJsonValue }),
  };
}

export async function listUploadPolicyDefs(locale: string, query: ListQueryInput, reach: OrgReach) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultAscendingListContract.resolve(query, dateContext);
  const { rows, total } = await listUploadPoliciesPage({
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  const ids = rows.map((r) => r.id);
  const [bundle, defaultLocale, assetCounts] = await Promise.all([
    loadEntityTranslations(ENTITY, ids),
    getDefaultLocale(),
    // Counted over every library, so only for who speaks for the instance (#222).
    speaksForTheInstance(reach) ? countAssetsByPolicy(ids) : undefined,
  ]);
  return {
    policies: rows.map((row) =>
      toDTO(
        row,
        { locale, defaultLocale, translations: bundle.get(row.id) ?? {} },
        assetCounts && (assetCounts.get(row.id) ?? 0),
      ),
    ),
    ...pageMeta(total, page),
  };
}

async function copyFor(id: string, locale: string) {
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(ENTITY, [id]),
    getDefaultLocale(),
  ]);
  return { locale, defaultLocale, translations: bundle.get(id) ?? {} };
}

export async function getUploadPolicy(
  id: string,
  locale: string,
  reach: OrgReach,
): Promise<UploadPolicyDTO> {
  const row = await findUploadPolicyById(id);
  if (!row) throw new NotFoundError({ messageKey: "upload_policy.not_found" });
  const assetCount = speaksForTheInstance(reach) ? await countAssetsForPolicy(id) : undefined;
  return toDTO(row, await copyFor(id, locale), assetCount);
}

/**
 * Would this file be accepted by this policy, and if not, why not (M56 T56.3, #213)?
 *
 * The I/O half: load the policy, then hand it to the pure simulator. The rules
 * themselves live in `policy-enforcement.ts` and are the SAME functions the
 * real upload composes — see `simulateUpload` for why that is the whole point
 * and for what a description of a file cannot answer.
 *
 * The refusal is resolved into the caller's locale here rather than returned as
 * a bare key, because this endpoint exists to turn a refusal into a sentence an
 * operator can act on, and a key is not one.
 */
export async function simulatePolicyUpload(
  id: string,
  input: UploadSimulationInput,
  locale: string,
): Promise<{
  accepted: boolean;
  refusal: { key: string; message: string } | null;
  checksNotEvaluated: { key: string; message: string }[];
}> {
  const row = await findUploadPolicyById(id);
  // The same 404 a GET of this id gives, so the simulator does not become a
  // probe for which policy ids exist.
  if (!row) throw new NotFoundError({ messageKey: "upload_policy.not_found" });

  const result = simulateUpload(resolvePolicy(row), input);
  return {
    accepted: result.accepted,
    refusal: result.refusal
      ? {
          key: result.refusal.messageKey,
          message: resolveMessage(result.refusal.messageKey, locale, {
            params: result.refusal.params,
          }),
        }
      : null,
    checksNotEvaluated: result.checksNotEvaluated.map((key) => ({
      key,
      message: resolveMessage(key, locale),
    })),
  };
}

export async function createUploadPolicyDef(
  body: CreateUploadPolicyBody,
  actorId: string | null | undefined,
  locale: string,
): Promise<UploadPolicyDTO> {
  const normalized = normalizeUploadPolicy(body);
  let created: UploadPolicy;
  try {
    created = await createUploadPolicy(
      toWrite(normalized) as unknown as Prisma.UploadPolicyCreateInput,
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "upload_policy.key_taken", params: { key: body.key } });
    }
    throw error;
  }

  await recordAudit({
    actorId,
    action: AuditAction.UploadPolicyCreate,
    targetType: AuditTargetType.UploadPolicy,
    targetId: created.id,
    metadata: { key: created.key, after: limitsOf(created) },
  });
  return toDTO(created, await copyFor(created.id, locale));
}

export async function patchUploadPolicyDef(
  id: string,
  body: UpdateUploadPolicyBody,
  actorId: string | null | undefined,
  locale: string,
): Promise<UploadPolicyDTO> {
  const existing = await findUploadPolicyById(id);
  if (!existing) throw new NotFoundError({ messageKey: "upload_policy.not_found" });

  // Bounds are validated against what is STORED, not only against what the
  // request carries: raising `minBytes` past a `maxBytes` nobody mentioned is
  // still an inverted range.
  const normalized = normalizeUploadPolicy(body, resolvePolicy(existing));
  const updated = await updateUploadPolicy(id, toWrite(normalized));

  await recordAudit({
    actorId,
    action: AuditAction.UploadPolicyUpdate,
    targetType: AuditTargetType.UploadPolicy,
    targetId: id,
    // Before AND after. A policy is a security boundary, so the audit has to
    // answer "which way did it move", not merely "it was edited".
    metadata: { key: existing.key, before: limitsOf(existing), after: limitsOf(updated) },
  });
  return toDTO(updated, await copyFor(id, locale));
}

/**
 * Delete a policy — refused for a system one, and for one anything still names.
 *
 * The two refusals are different failures. A system policy is what an upload
 * path falls back to, so removing it leaves a database where an upload cannot
 * be accepted at all. A referenced policy is worse than that: the field would
 * quietly fall back to the default, which is looser than any policy anybody
 * bothered to create.
 */
export async function deleteUploadPolicyDef(
  id: string,
  actorId: string | null | undefined,
): Promise<void> {
  const existing = await findUploadPolicyById(id);
  if (!existing) throw new NotFoundError({ messageKey: "upload_policy.not_found" });
  if (existing.isSystem) {
    throw new ConflictError({
      messageKey: "upload_policy.system_policy_undeletable",
      params: { key: existing.key },
    });
  }
  await assertPolicyUnreferenced(existing.key);

  await deleteUploadPolicy(id);
  await recordAudit({
    actorId,
    action: AuditAction.UploadPolicyDelete,
    targetType: AuditTargetType.UploadPolicy,
    targetId: id,
    metadata: { key: existing.key, before: limitsOf(existing) },
  });
}
