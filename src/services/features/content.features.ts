import { defineFeature } from "./define.js";
import type { FeatureDefinition } from "./types.js";

/**
 * Optional content-layer features built on the core content engine — each can be
 * switched off for an instance that doesn't need it (all default on, they're
 * broadly useful and non-commerce).
 */
export const contentFeatures: FeatureDefinition[] = [
  defineFeature({
    key: "search",
    label: "Full-text search",
    labelKey: "content_feature.search.label",
    description: "The unified public /search across entries and taxonomy terms.",
    descriptionKey: "content_feature.search.description",
    group: "content",
    defaultEnabled: true,
    capability: null,
    public: true,
  }),
  defineFeature({
    key: "menus",
    label: "Navigation menus",
    labelKey: "content_feature.menus.label",
    description: "Storefront menus (header/footer/mega) and public fetch-by-slug.",
    descriptionKey: "content_feature.menus.description",
    group: "content",
    defaultEnabled: true,
    capability: "menus:manage",
    public: true,
  }),
  defineFeature({
    key: "specs",
    label: "Spec sheets",
    labelKey: "content_feature.specs.label",
    description: "Structured spec forms + per-entry values and comparison.",
    descriptionKey: "content_feature.specs.description",
    group: "content",
    defaultEnabled: true,
    capability: "specs:manage",
    public: true,
  }),
  // The KILL SWITCH (M45 T45.2a / T45.3d, D45.4). Default OFF, and that is the
  // decision: a feature that reaches an external metered vendor must be
  // switched on by somebody who has configured one, never inherited by an
  // instance that never asked. Turning it off stops every translation job and
  // every assist action at once — which is what "immediate and global" means.
  // Enforced in `automation/invoke.ts`, the one door every model invocation
  // passes, rather than on a route group: a job queued before the switch
  // went off is stopped too, which no route gate could do (M72 T72.9).
  defineFeature({
    key: "content_automation",
    label: "Content automation & AI",
    labelKey: "content_feature.content_automation.label",
    description:
      "Machine translation into sister locales and the back-office assist actions. Off stops every model invocation immediately.",
    descriptionKey: "content_feature.content_automation.description",
    group: "content",
    defaultEnabled: false,
    capability: "content:manage",
    public: false,
  }),
  // Its own flag over and above the kill switch (M61 T61.8, AC 6), because it
  // sends something no other action does: the IMAGE ITSELF. Enabling this is
  // an explicit act with the disclosure said in its face, never a side effect
  // of turning automation on. Enforced in `assist.service.ts`, not on a route:
  // it is one action on the shared assist route, and a route gate would take
  // every other action with it (M72 T72.9).
  defineFeature({
    key: "image_description",
    label: "Alt text from the image itself",
    labelKey: "content_feature.image_description.label",
    description:
      "Sends the IMAGE to the configured vision vendor to draft alt text — every image sent is a " +
      "disclosure to that vendor, recorded in the usage ledger. Private assets are never sent. " +
      "Off by default.",
    descriptionKey: "content_feature.image_description.description",
    group: "content",
    defaultEnabled: false,
    dependsOn: ["content_automation"],
    capability: "media:manage",
    public: false,
  }),
  defineFeature({
    key: "albums",
    label: "Media albums & gated downloads",
    labelKey: "content_feature.albums.label",
    description: "Album content fields with public / members / lead-gated downloads.",
    descriptionKey: "content_feature.albums.description",
    group: "content",
    defaultEnabled: true,
    capability: "media:manage",
    public: true,
  }),
];
