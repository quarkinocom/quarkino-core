import { bustFeatureStatesCache } from "../../src/lib/cache/feature-flags-cache.js";
import { prisma } from "./db.js";

/**
 * Switch a feature on or off for a test, as the panel does: the stored row,
 * and the cached map every gate reads dropped with it.
 *
 * `resetDatabase` empties the rows and the cache, so a feature a test switched
 * is back at its default in the next test. Several are off by default (SMS,
 * web push, wallet, scheduled exports), and a test of their surface switches
 * them on first, as an operator would.
 */
export async function setFeature(key: string, enabled: boolean): Promise<void> {
  await prisma.featureFlag.upsert({
    where: { key },
    update: { enabled },
    create: { key, enabled },
  });
  await bustFeatureStatesCache();
}
