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
    description: "Dynamic forms, submissions inbox and admin reply threads.",
    group: "engagement",
    defaultEnabled: true,
    capability: "forms:manage",
    public: true,
  }),
  defineFeature({
    key: "newsletter",
    label: "Newsletter",
    description: "Double opt-in subscribe, unsubscribe and the subscriber list.",
    group: "engagement",
    defaultEnabled: true,
    capability: "newsletter:manage",
    public: true,
  }),
  defineFeature({
    key: "cases",
    label: "Case engine (پرونده)",
    description: "Per-user records on case-enabled content types, documents and the officer CRM.",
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
    description: "Star ratings + reviews on content entries, moderated, with an aggregate.",
    group: "engagement",
    defaultEnabled: true,
    capability: "ugc:manage",
    public: true,
  }),
  defineFeature({
    key: "comments",
    label: "Comments",
    description: "Threaded, moderated comments on content entries.",
    group: "engagement",
    defaultEnabled: true,
    capability: "ugc:manage",
    public: true,
  }),
  defineFeature({
    key: "public_profiles",
    label: "Public profiles",
    description: "Opt-in, moderated public identity pages for a user's approved UGC.",
    group: "engagement",
    defaultEnabled: true,
    public: true,
  }),
];
