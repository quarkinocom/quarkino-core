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
    description: "Sign-in, sessions, profile and address book. The account spine.",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: null,
    public: true,
  }),
  defineFeature({
    key: "content",
    label: "Content engine",
    description: "Content types, entries, blocks, taxonomy and public content reads.",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "content:manage",
    public: true,
  }),
  defineFeature({
    key: "media",
    label: "Media library",
    description: "Asset uploads, image pipeline and the media proxy.",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "media:manage",
    public: true,
  }),
  defineFeature({
    key: "users",
    label: "User management",
    description: "The admin user directory, roles and GDPR tooling.",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "users:manage",
  }),
  defineFeature({
    key: "settings",
    label: "Settings & branding",
    description: "Instance settings, branding and the public config bootstrap.",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "settings:manage",
    public: true,
  }),
  defineFeature({
    key: "notifications",
    label: "Notifications",
    description: "The event/template/channel engine that delivers email and in-app messages.",
    group: "core",
    core: true,
    defaultEnabled: true,
    capability: "notifications:manage",
  }),
];
