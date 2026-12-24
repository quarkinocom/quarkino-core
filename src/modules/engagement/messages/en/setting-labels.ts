/** English catalogue: the settings' labels, option labels and group headings (#20 D14). */
export const enEngagementSettingLabels: Readonly<Record<string, string>> = {
  "engagement_setting.case_tracking_prefix.label":
    "Case tracking-code prefix (2–12 uppercase alphanumerics)",
  "engagement_setting.engagement_reactions_per_minute.label":
    "Reactions one reader may leave per minute (1 to 10000)",
  "engagement_setting.group.cases": "Cases",
  "engagement_setting.group.ugc": "Community content",
  "engagement_setting.lead_notification_emails.label":
    "Lead notification recipients (comma-separated; global fallback)",
  "engagement_setting.reviews_rating_only.label":
    "Accept a review that is only a rating, from a signed-in customer (a review with text is still moderated)",
  "engagement_setting.reviews_verified_purchase.label":
    'Mark a review "bought this item" when its author has a paid order holding the product',
  "engagement_setting.ugc_banned_words.label":
    "Banned words in UGC (comma/newline-separated) — a hit is marked spam",
  "engagement_setting.ugc_max_links.label":
    "Max links allowed in a UGC body before it's marked spam",
  "engagement_setting.ugc_pow_bits.label": "Proof-of-work difficulty on posting (0 = off)",
  "engagement_setting.ugc_report_threshold.label": "Community reports before a post is auto-held",
};
