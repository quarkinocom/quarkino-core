import { defineFeature } from "./define.js";
import type { FeatureDefinition } from "./types.js";

/**
 * Engagement features — the ways an instance collects and works leads/records.
 * `cases` reuses the form-builder for its per-type intake form, so it depends on
 * `forms`.
 */
export const engagementFeatures: FeatureDefinition[] = [
  defineFeature({
    key: "forms",
    label: "Form builder",
    labelKey: "engagement_feature.forms.label",
    description: "Dynamic forms, submissions inbox and admin reply threads.",
    descriptionKey: "engagement_feature.forms.description",
    group: "engagement",
    defaultEnabled: true,
    capability: "forms:manage",
    public: true,
  }),
  defineFeature({
    key: "newsletter",
    label: "Newsletter",
    labelKey: "engagement_feature.newsletter.label",
    description: "Double opt-in subscribe, unsubscribe and the subscriber list.",
    descriptionKey: "engagement_feature.newsletter.description",
    group: "engagement",
    defaultEnabled: true,
    capability: "newsletter:manage",
    public: true,
  }),
  defineFeature({
    key: "cases",
    label: "Case engine (پرونده)",
    labelKey: "engagement_feature.cases.label",
    description: "Per-user records on case-enabled content types, documents and the officer CRM.",
    descriptionKey: "engagement_feature.cases.description",
    group: "engagement",
    defaultEnabled: true,
    dependsOn: ["forms"],
    capability: "cases:manage",
    public: true,
  }),
  // Reviews and comments share one content plugin, so each is gated per route
  // (`requireFeature` in `ugc-content.routes.ts`) rather than by a group, and
  // a UGC notification belongs to one or the other by its `kind` (M72 T72.9).
  defineFeature({
    key: "reviews",
    label: "Reviews & ratings",
    labelKey: "engagement_feature.reviews.label",
    description: "Star ratings + reviews on content entries, moderated, with an aggregate.",
    descriptionKey: "engagement_feature.reviews.description",
    group: "engagement",
    defaultEnabled: true,
    capability: "ugc:manage",
    public: true,
  }),
  defineFeature({
    key: "comments",
    label: "Comments",
    labelKey: "engagement_feature.comments.label",
    description: "Threaded, moderated comments on content entries.",
    descriptionKey: "engagement_feature.comments.description",
    group: "engagement",
    defaultEnabled: true,
    capability: "ugc:manage",
    public: true,
  }),
  defineFeature({
    key: "public_profiles",
    label: "Public profiles",
    labelKey: "engagement_feature.public_profiles.label",
    description: "Opt-in, moderated public identity pages for a user's approved UGC.",
    descriptionKey: "engagement_feature.public_profiles.description",
    group: "engagement",
    defaultEnabled: true,
    public: true,
  }),
];
