import { readContentTypeConfig } from "../../modules/content/public/content-type-config.js";
import { findContentTypeByKey } from "../../modules/content/public/content-types.js";
import { refreshProductRankings } from "../../repositories/catalog/product-ranking.repository.js";
import { isFeatureEnabled } from "../features/feature-flags.service.js";
import { resolveSettingValues } from "../settings/setting-resolution.js";
import { PRODUCT_TYPE_KEY } from "./product-type-key.js";

export const BEST_SELLING_WINDOW_DAYS_KEY = "best_selling_window_days";
export const DEFAULT_BEST_SELLING_WINDOW_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days of paid orders `best_selling` counts: 1 to 365, else the default. */
async function bestSellingWindowDays(): Promise<number> {
  const values = await resolveSettingValues([BEST_SELLING_WINDOW_DAYS_KEY]);
  const days = Number(values.get(BEST_SELLING_WINDOW_DAYS_KEY) ?? DEFAULT_BEST_SELLING_WINDOW_DAYS);
  return Number.isInteger(days) && days >= 1 && days <= 365
    ? days
    : DEFAULT_BEST_SELLING_WINDOW_DAYS;
}

/**
 * The `product-rankings` run (#65): the figures behind the catalogue's
 * `best_selling` and `popular` sorts, worked out here so that a page of the
 * shop reads an index and never an order.
 *
 * Every product, every run, because the window slides on its own: a product
 * nobody bought today may have lost a sale from ninety days ago.
 */
export async function runProductRankings(now: Date = new Date()): Promise<number> {
  const [days, reviewsOn, type] = await Promise.all([
    bestSellingWindowDays(),
    isFeatureEnabled("reviews"),
    findContentTypeByKey(PRODUCT_TYPE_KEY),
  ]);
  const reviews = readContentTypeConfig(type?.config ?? null).ugc;
  return refreshProductRankings(
    new Date(now.getTime() - days * DAY_MS),
    reviewsOn && reviews?.enabled === true && reviews.displayActive && reviews.rating.enabled,
  );
}
