/** English catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const enContentEventLabels: Readonly<Record<string, string>> = {
  "content_event.content.gated_download.label": "Gated download link",
  "content_event.content.gated_download.description":
    "When a visitor fills in the form of a protected download. Sent to that visitor, with a link that works once.",
  "content_event.content.gated_download_ops.label": "Gated download lead",
  "content_event.content.gated_download_ops.description":
    "When a visitor asks for a protected download and leaves their details. Sent to the operations addresses.",
  "content_event.content.published.missing_default_locale.label":
    "Published without default-locale version",
  "content_event.content.published.missing_default_locale.description":
    "When a page is published in another language and its version in the default language is missing or not published. Sent to the operations addresses.",
  "content_event.content.schedule_failed.label": "Scheduled publish failed",
  "content_event.content.schedule_failed.description":
    "When a scheduled publication is skipped because the entry can no longer be published. Sent to the operations addresses.",
};
