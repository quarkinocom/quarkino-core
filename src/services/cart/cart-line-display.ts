import { findPicturesByIds } from "../../repositories/media/asset.repository.js";
import { toPictureDto, type PictureDto } from "../../models/media/media-view.js";
import { findProductsForDisplay } from "../../repositories/catalog/product-display.repository.js";
import { findContentTypeByKey } from "../../modules/content/public/content-types.js";
import { picturedIn, PRODUCT_TYPE_KEY, productImagesOf } from "../catalog/catalog-read.service.js";
import type { ProductImage } from "../catalog/catalog-view.js";
import { optionAxesOf } from "../catalog/variant-read.js";
import { entryPathsOf } from "../../modules/content/public/readers.js";
import type { ResolvedCartLine } from "./cart-lines.js";

/** One option of a line's variant, as the product's page words it. */
export interface CartLineOption {
  key: string;
  label: string;
  value: string;
  valueLabel: string;
}

export interface DisplayedCartLine extends Omit<ResolvedCartLine, "variant"> {
  maxPerOrder: number | null;
  image: ProductImage | null;
  path: string;
  variant?: NonNullable<ResolvedCartLine["variant"]> & { options: CartLineOption[] };
}

/**
 * The lines with what a basket page shows beside the money: the picture the
 * product's card has, the product's address, and the chosen options in the
 * reader's words.
 *
 * Applied to the answer and not in `buildCartView`, which checkout and every
 * coupon check read for the numbers alone. The reads are per answer, never per
 * line: pass the basket's lines and the saved ones together.
 */
export async function displayCartLines(
  lines: readonly ResolvedCartLine[],
  locale: string,
  baseUrl: string,
): Promise<DisplayedCartLine[]> {
  if (lines.length === 0) return [];
  const rows = await findProductsForDisplay(lines.map((line) => line.productId));
  const used = new Set(lines.flatMap((line) => Object.keys(line.variant?.optionValues ?? {})));
  const type = used.size > 0 ? await findContentTypeByKey(PRODUCT_TYPE_KEY) : null;
  const [images, paths, axes] = await Promise.all([
    productImagesOf(rows, baseUrl, picturedIn(rows)),
    entryPathsOf(rows),
    type ? optionAxesOf(type, used, locale) : [],
  ]);

  return lines.map(({ variant, ...line }) => ({
    ...line,
    maxPerOrder: line.maxPerOrder ?? null,
    image: images.get(line.productId) ?? null,
    path: paths.get(line.productId) ?? `/${line.slug}`,
    ...(variant
      ? {
          variant: {
            ...variant,
            options: axes.flatMap(({ key, label, labels }) => {
              const value = variant.optionValues[key];
              // A choice of the field's option list, which holds text.
              if (typeof value !== "string") return [];
              return [{ key, label, value, valueLabel: labels.get(value) ?? value }];
            }),
          },
        }
      : {}),
  }));
}

/** The packaging a basket is offered, each with its picture where it has one. */
export async function displayGiftPackaging<T extends { imageAssetId: string | null }>(
  options: readonly T[],
  baseUrl: string,
): Promise<(Omit<T, "imageAssetId"> & { image: PictureDto | null })[]> {
  const ids = new Set(options.flatMap(({ imageAssetId }) => (imageAssetId ? [imageAssetId] : [])));
  const pictures = new Map(
    (await findPicturesByIds([...ids])).map(
      (asset) => [asset.id, toPictureDto(asset, baseUrl)] as const,
    ),
  );
  return options.map(({ imageAssetId, ...option }) => ({
    ...option,
    image: pictures.get(imageAssetId ?? "") ?? null,
  }));
}
