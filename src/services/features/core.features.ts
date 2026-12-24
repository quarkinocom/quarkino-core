import { defineFeature } from "./define.js";
import type { FeatureDefinition } from "./types.js";

/**
 * Core, structural features — always on, not disable-able (D5). They back the
 * spine every instance needs: authentication, the content engine (incl.
 * taxonomy), media, the user directory, settings, and notifications. Marking
 * them `core` makes the toggle service refuse to turn them off.
 */
export const coreFeatures: FeatureDefinition[] = [
  defineFeature({
    key: "auth",
    label: "Authentication & accounts",
    labelKey: "kernel_feature.auth.label",
    description: "Sign-in, sessions, profile and address book. The account spine.",
    descriptionKey: "kernel_feature.auth.description",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: null,
    public: true,
  }),
  defineFeature({
    key: "content",
    label: "Content engine",
    labelKey: "kernel_feature.content.label",
    description: "Content types, entries, blocks, taxonomy and public content reads.",
    descriptionKey: "kernel_feature.content.description",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "content:manage",
    public: true,
  }),
  defineFeature({
    key: "media",
    label: "Media library",
    labelKey: "kernel_feature.media.label",
    description: "Asset uploads, image pipeline and the media proxy.",
    descriptionKey: "kernel_feature.media.description",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "media:manage",
    public: true,
  }),
  defineFeature({
    key: "users",
    label: "User management",
    labelKey: "kernel_feature.users.label",
    description: "The admin user directory, roles and GDPR tooling.",
    descriptionKey: "kernel_feature.users.description",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "users:manage",
  }),
  defineFeature({
    key: "settings",
    label: "Settings & branding",
    labelKey: "kernel_feature.settings.label",
    description: "Instance settings, branding and the public config bootstrap.",
    descriptionKey: "kernel_feature.settings.description",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "settings:manage",
    public: true,
  }),
  defineFeature({
    key: "notifications",
    label: "Notifications",
    labelKey: "kernel_feature.notifications.label",
    description: "The event/template/channel engine that delivers email and in-app messages.",
    descriptionKey: "kernel_feature.notifications.description",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "notifications:manage",
  }),
];
