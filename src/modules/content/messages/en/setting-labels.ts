/** English catalogue: the settings' labels, option labels and group headings (#20 D14). */
export const enContentSettingLabels: Readonly<Record<string, string>> = {
  "content_setting.automation_actor_calls_per_hour.label":
    "Assist calls one operator may make per action per hour",
  "content_setting.automation_breaker_cooldown_seconds.label":
    "Seconds before an open breaker is probed again (1 or more)",
  "content_setting.automation_breaker_threshold.label":
    "Consecutive provider outages that open its breaker (1 or more)",
  "content_setting.automation_instance_calls_per_hour.label":
    "Assist calls the whole instance may make per hour",
  "content_setting.automation_rate_alert_calls.label":
    "Alert ops when assist calls within the window pass this (1 or more)",
  "content_setting.automation_rate_alert_window_minutes.label":
    "The window of that alert (minutes, 1 or more)",
  "content_setting.automation_spend_alert_minor.label":
    "Alert ops when a month's assist spend passes this (minor units of the usage currency; 0 is never)",
  "content_setting.automation_usage_currency.label":
    "Currency the assist spend is reported in (three letters)",
  "content_setting.automation_voice.label":
    "The voice assist writes in, for every language (up to 1000 characters; empty is the neutral voice)",
  "content_setting.bulk_translate_max_entries.label":
    "Most entries one bulk translation may select (1 or more)",
  "content_setting.content_version_keep.label": "Entry versions to keep per entry",
  "content_setting.group.automation": "Automation",
  "content_setting.group.frontend": "Storefront",
  "content_setting.group.search": "Search",
  "content_setting.group.seo": "SEO",
  "content_setting.group.visits": "Visits",
  "content_setting.not_found_max_paths.label":
    "Distinct broken addresses collected before the sweep runs (10 or more)",
  "content_setting.not_found_resurface_after_hits.label":
    "Hits that bring a dismissed broken address back to the queue (0 is never)",
  "content_setting.redirect_allowed_hosts.label":
    "External hosts a redirect may point at (one per line or comma-separated)",
  "content_setting.revalidate_allow_private_network.label":
    "Storefront is on a private network (allows the revalidation webhook to reach it)",
  "content_setting.revalidate_webhook_url.label": "Frontend revalidation webhook URL",
  "content_setting.robots_allow.label": "Robots allow paths (one per line)",
  "content_setting.robots_disallow.label": "Robots disallow paths (one per line)",
  "content_setting.search_provider.label":
    "Search engine (a search provider's key; postgres is built in)",
  "content_setting.seo_default_description.label": "Default meta description",
  "content_setting.seo_default_og_image.label": "Default Open Graph image",
  "content_setting.seo_default_title.label": "Default page title",
  "content_setting.seo_title_template.label": "Title template (%s = page title)",
  "content_setting.seo_twitter_handle.label": "Twitter/X handle (e.g. @brand)",
  "content_setting.slug_transliteration.label": "Slug transliteration for non-Latin titles",
  "content_setting.slug_transliteration.option.keep":
    "Keep the script — any script (URL-encoded at the wire)",
  "content_setting.slug_transliteration.option.latin":
    "Romanise to Latin (CJK → pinyin, Arabic script → consonants)",
  "content_setting.slug_transliteration.option.strip": "Strip (non-Latin characters are dropped)",
  "content_setting.payment_link_path.label":
    "Page of the shop's site that takes a payment link (e.g. /pay/{token})",
  "content_setting.storefront_url.label": "Public storefront address (e.g. https://example.com)",
  "content_setting.storefront_return_origins.label":
    "Other addresses a payer may return to after paying (one origin per line)",
  "content_setting.term_path_pattern.label":
    "Public path of a term page ({key} and {slug}, e.g. /{key}/{slug}); changing it leaves one redirect rule for each vocabulary, so old term addresses keep working",
  "content_setting.translation_review_required.label":
    "Require human review of machine translations",
  "content_setting.visit_aggregation_batch_days.label":
    "Days one aggregation run may fold (1 to 90)",
  "content_setting.visit_dedupe_window_minutes.label":
    "Minutes one reader counts once for a piece (1 or more, and not beyond the salt rotation)",
  "content_setting.visit_retention_days.label": "Days a raw visit row is kept (1 or more)",
  "content_setting.visit_salt_rotation_days.label":
    "Days an anonymous visitor's hash stays reproducible (1 to 365)",
  "content_setting.visit_trending_window_days.label":
    'Days "trending" looks back over (1 to 90, and not beyond the retention)',
  // The settings declared beside the main list: the security engine's, the ops
  // notifications' and the secrets the instance mints (#221).
  "content_setting.content_preview_secret.label": "Content preview secret (auto-generated)",
  "content_setting.revalidate_webhook_secret.label": "Revalidation webhook secret (auto-generated)",
  "content_setting.storefront_url.search_words": "domain, site address",
  "content_setting.seo_default_title.search_words": "google, meta title",
  "content_setting.seo_default_description.search_words": "google, meta description",
  "content_setting.robots_disallow.search_words": "google, search engines, index",
};
