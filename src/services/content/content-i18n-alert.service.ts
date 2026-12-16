import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { findSisterInLocale } from "../../repositories/content/entry.repository.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { isMissingDefaultLocaleAlertEnabled } from "../settings/notification-settings.js";
import { notify } from "../notifications/notify.js";
import { logger } from "../../lib/logger.js";

/**
 * SEO/UX guard (M28 T28.11): when a routable entry is published in a NON-default
 * language while its default-locale (canonical) sister is missing or
 * unpublished, alert the ops inbox — the primary language a search engine and a
 * default-locale reader expect is absent. Strictly opt-in (a setting, default
 * off) and deduped per translation group so a bulk publish never spams.
 *
 * Best-effort: a failure here (or a missing ops inbox) never breaks the publish.
 * Manual and scheduled publishes both call this; every other M28 state change
 * (translation create/update, sister link/unlink) is audit-log only by
 * decision — no notification.
 */
export interface PublishedEntryLike {
  title: string;
  locale: string;
  contentTypeId: string;
  translationGroupId: string;
}

export async function alertIfMissingDefaultLocale(entry: PublishedEntryLike): Promise<void> {
  try {
    if (!(await isMissingDefaultLocaleAlertEnabled())) return;

    const defaultLocale = await getDefaultLocale();
    if (entry.locale === defaultLocale) return; // publishing the canonical itself

    const type = await findContentTypeById(entry.contentTypeId);
    if (!type?.isRoutable) return; // non-routable entries have no canonical URL

    const canonical = await findSisterInLocale(entry.translationGroupId, defaultLocale, {
      publishedOnly: true,
    });
    if (canonical) return; // the default-locale version is present

    await notify(
      "content.published.missing_default_locale",
      {
        entryTitle: entry.title,
        entryType: type.key,
        locale: entry.locale,
        defaultLocale,
      },
      // One alert per group (a re-publish or a sibling publish won't re-fire).
      { dedupeKey: `missing-default-locale:${entry.translationGroupId}` },
    );
  } catch (err) {
    logger.error({ err }, "missing-default-locale alert failed");
  }
}
