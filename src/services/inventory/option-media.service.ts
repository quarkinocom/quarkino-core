import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { toAssetDto, type AssetDto } from "../../models/media/media-view.js";
import { findAssetsByIds } from "../../repositories/media/asset.repository.js";
import { listAttachmentsForOwners } from "../../repositories/media/attachment.repository.js";
import { ValidationError } from "../../utils/app-error.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { OPTION_MEDIA_IMAGE_GROUP, OPTION_MEDIA_OWNER_TYPE } from "../media/attachments/groups.js";
import { sync } from "../media/attachments/attachment.service.js";
import { withPosters } from "../media/posters.js";
import { validateOptionValues } from "./options.js";
import { axesOfType, productInOrganization } from "./variant-admin.service.js";

/**
 * The images one value of a product's option carries (#1347, IDEA-79.2).
 *
 * "colour = red" of a shirt has photographs, and every red variant of the shirt
 * shows them, whatever its size. The owner approved them on the option VALUE
 * rather than on each variant: a colour sold in five sizes is photographed once,
 * not five times in copies that drift apart. A per-variant override is not here
 * until somebody asks for one.
 *
 * ## Where they are kept
 *
 * One `ProductOptionMedia` row per value given any, keyed like a unit by the
 * product's organisation and translation group, and the images as attachments
 * of it. The attachment index is the media module's register of where an asset
 * is used: an image a storefront shows is one the library refuses to delete
 * (D36.2), its usages name this row, and a forced deletion takes the attachment
 * with it, so no read is ever left holding an id that points at nothing.
 *
 * ## What an operator may name
 *
 * An option of the product's type (a `select` field with `variantOption`), and
 * one value of its list, checked by the same `validateFieldValue` a variant's
 * values are; a value no variant has yet is allowed, so the photographs can be
 * ready before the variant is. The images are the product's organisation's
 * own, public, images.
 */

export interface OptionMediaBody {
  option: string;
  value: string;
  assetIds: string[];
}

export interface OptionMediaView {
  option: string;
  value: string;
  images: AssetDto[];
}

interface ProductRef {
  organizationId: string;
  translationGroupId: string;
}

/**
 * Every value of a product that has images, by option then value, each with
 * its images in their own order: four queries whatever the product holds (the
 * rows, their attachments, the assets, the posters of any video). An image that
 * is no longer a public image of the library is left out rather than served.
 */
export async function loadOptionMedia(
  product: ProductRef,
  baseUrl: string,
): Promise<OptionMediaView[]> {
  const rows = await prisma.productOptionMedia.findMany({
    where: {
      ...whereForOrg("own_org", product.organizationId),
      translationGroupId: product.translationGroupId,
    },
    orderBy: [{ optionKey: "asc" }, { value: "asc" }],
    select: { id: true, optionKey: true, value: true },
  });
  if (rows.length === 0) return [];
  const attachments = await listAttachmentsForOwners(
    OPTION_MEDIA_OWNER_TYPE,
    rows.map((row) => row.id),
    OPTION_MEDIA_IMAGE_GROUP,
  );
  const assets = new Map(
    (await withPosters(await findAssetsByIds([...new Set(attachments.map((a) => a.assetId))])))
      .filter((asset) => asset.kind === "IMAGE" && !asset.isPrivate)
      .map((asset) => [asset.id, toAssetDto(asset, baseUrl)]),
  );
  return rows
    .map((row) => ({
      option: row.optionKey,
      value: row.value,
      images: attachments
        .filter((attachment) => attachment.ownerId === row.id)
        .map((attachment) => assets.get(attachment.assetId))
        .filter((asset): asset is AssetDto => asset !== undefined),
    }))
    .filter((view) => view.images.length > 0);
}

/** A product's option images, for the operator's product screen. */
export async function listOptionMediaForAdmin(
  entryId: string,
  access: AdminAccess,
  baseUrl: string,
): Promise<{ optionImages: OptionMediaView[] }> {
  const entry = await productInOrganization(entryId, access);
  return { optionImages: await loadOptionMedia(entry, baseUrl) };
}

/**
 * The option and value an operator named, as stored: an option of the type
 * that a variant may vary by, and a value of its list. The value is normalised
 * the way a variant's is, so the images find the variants that carry it.
 */
async function optionValueOf(
  contentTypeId: string,
  body: OptionMediaBody,
): Promise<{ option: string; value: string }> {
  const axes = await axesOfType(contentTypeId);
  const axis = axes.find((candidate) => candidate.key === body.option);
  if (!axis) {
    throw new ValidationError(
      { option: "inventory.option_not_declared" },
      { messageKey: "inventory.option_not_declared", params: { field: body.option } },
    );
  }
  const stored = validateOptionValues({ [axis.key]: body.value }, [axis])[axis.key];
  return { option: axis.key, value: String(stored) };
}

/**
 * Refuse any id that is not a public image of the product's own organisation:
 * the rule the product's own gallery field holds its assets to, and public
 * because a storefront serves it. Read by id and compared after, so the
 * organisation is the PRODUCT's, whatever the operator's reach.
 */
async function assertImages(assetIds: readonly string[], organizationId: string): Promise<void> {
  if (assetIds.length === 0) return;
  const usable = new Set(
    (await findAssetsByIds([...assetIds]))
      .filter(
        (asset) =>
          asset.organizationId === organizationId && asset.kind === "IMAGE" && !asset.isPrivate,
      )
      .map((asset) => asset.id),
  );
  const refused = assetIds.find((id) => !usable.has(id));
  if (refused !== undefined) imageRefused(refused);
}

function imageRefused(assetId: string): never {
  throw new ValidationError(
    { assetIds: "inventory.option_image_invalid" },
    { messageKey: "inventory.option_image_invalid", params: { assetId } },
  );
}

/**
 * Replaces one value's images with exactly these, in this order; an empty list
 * removes them all. Answers every value's images, as the list does. Audited
 * with both lists.
 */
export async function setOptionMedia(
  entryId: string,
  body: OptionMediaBody,
  access: AdminAccess,
  actorId: string,
  baseUrl: string,
): Promise<{ optionImages: OptionMediaView[] }> {
  const entry = await productInOrganization(entryId, access);
  const { option, value } = await optionValueOf(entry.contentTypeId, body);
  await assertImages(body.assetIds, entry.organizationId);

  // The row is kept once made, even emptied: deleting it would race a write
  // filling it again, and leave that write's attachments owned by nobody.
  const row = await prisma.productOptionMedia.upsert({
    where: {
      organizationId_translationGroupId_optionKey_value: {
        organizationId: entry.organizationId,
        translationGroupId: entry.translationGroupId,
        optionKey: option,
        value,
      },
    },
    create: {
      organizationId: entry.organizationId,
      translationGroupId: entry.translationGroupId,
      optionKey: option,
      value,
    },
    update: {},
    select: { id: true },
  });
  const owner = { ownerType: OPTION_MEDIA_OWNER_TYPE, ownerId: row.id };
  const before = (
    await listAttachmentsForOwners(OPTION_MEDIA_OWNER_TYPE, [row.id], OPTION_MEDIA_IMAGE_GROUP)
  ).map((attachment) => attachment.assetId);
  try {
    await sync(
      owner,
      OPTION_MEDIA_IMAGE_GROUP,
      body.assetIds.map((assetId) => ({ assetId })),
    );
  } catch (error) {
    // An image deleted between the check above and this write: the key that
    // refused it is the asset's, and the operator's answer is the same 422.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      await assertImages(body.assetIds, entry.organizationId);
    }
    throw error;
  }

  await recordAudit({
    actorId,
    action: AuditAction.ProductOptionMediaWrite,
    targetType: AuditTargetType.ProductOptionMedia,
    targetId: row.id,
    organizationId: entry.organizationId,
    metadata: { entryId: entry.id, option, value, before, after: body.assetIds },
  });
  return { optionImages: await loadOptionMedia(entry, baseUrl) };
}
