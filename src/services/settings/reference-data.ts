import { Prisma } from "../../generated/prisma/client.js";
import {
  defineReferenceData,
  type ReferenceContext,
  type ReferenceDataDefinition,
  type ReferenceFields,
} from "../../data/reference/define.js";
import { tableStore } from "../../data/reference/stores.js";
import { captureChange } from "../history/capture.js";
import { settingSpecs, type SettingSpec } from "./setting-specs.js";

/**
 * Settings as reference data (M71 T71.3, D-003).
 *
 * Every setting row is reference data, owned by the unit whose code reads the
 * key, so an instance without commerce has no commerce settings. The row's
 * shape converges (group, type, label, options, whether the storefront sees
 * it, its place in the panel): code reads it, and a type the code no longer
 * expects is an outage. The value is a default: the operator's once written.
 *
 * A value the sync moves to a newer default is recorded in the settings
 * history like any other change, because a setting changed quietly is the
 * classic cause of an outage nobody can explain (M37 T37.1b).
 */

const SETTING_FIELDS = ["group", "type", "label", "config", "isPublic", "sortOrder", "value"];

/** Which unit's code reads a setting (D-003, "The settings split"). */
export function settingOwner(spec: Pick<SettingSpec, "key" | "group">): string {
  // Filed under commerce, read by the kernel's reports and calendar.
  if (spec.key === "reports_timezone" || spec.key === "instance_calendar") return "kernel";
  // Filed under commerce, read by the kernel's exchange-rate refresh (M76 T76.2,
  // IDEA-76.4). The key and the group are the ones instances store.
  if (spec.key === "exchange_rate_provider" || spec.key === "exchange_rate_max_age_days") {
    return "kernel";
  }
  // Filed under notifications, read by forms.
  if (spec.key === "lead_notification_emails") return "engagement";
  switch (spec.group) {
    case "wallet":
      return "wallet";
    case "payments":
      return "payments";
    case "commerce":
    case "commerce_warranty":
      return "commerce";
    case "cases":
    case "ugc":
      return "engagement";
    case "helpdesk":
      return "helpdesk";
    case "seo":
    case "visits":
    case "automation":
    case "frontend":
    case "search":
      return "content";
    default:
      return "kernel";
  }
}

const jsonOrNull = (value: unknown) =>
  value === null || value === undefined ? Prisma.DbNull : value;

const settingsStore = tableStore({
  table: (tx) => tx.setting,
  keyColumn: "key",
  fields: SETTING_FIELDS,
  toData: (fields) => ({
    ...fields,
    ...("value" in fields ? { value: jsonOrNull(fields.value) } : {}),
    ...("config" in fields ? { config: jsonOrNull(fields.config) } : {}),
  }),
  afterUpdate: (tx, before, after) =>
    captureChange(tx, "setting", { before: before ?? null, after }),
});

/** Whether a definition writes settings rows: how a check finds every setting any unit ships. */
export function isSettingsDefinition(definition: ReferenceDataDefinition): boolean {
  return definition.store === settingsStore;
}

/** A spec as a row, with the value the context gives it. */
function settingRow(spec: SettingSpec, value: unknown): { key: string; fields: ReferenceFields } {
  return {
    key: spec.key,
    fields: {
      group: spec.group,
      type: spec.type,
      label: spec.label,
      config: spec.config ?? null,
      isPublic: spec.isPublic ?? false,
      sortOrder: spec.sortOrder,
      value: value ?? null,
    },
  };
}

/** A definition over settings rows; `rows` gives each spec and the value it starts with. */
export function defineSettings(input: {
  key: string;
  owner: string;
  description: string;
  since: string;
  dependsOn?: readonly string[];
  rows: (context: ReferenceContext) => Array<{ spec: SettingSpec; value: unknown }>;
}): ReferenceDataDefinition {
  return defineReferenceData({
    key: input.key,
    owner: input.owner,
    description: input.description,
    since: input.since,
    ...(input.dependsOn ? { dependsOn: input.dependsOn } : {}),
    converge: ["group", "type", "label", "config", "isPublic", "sortOrder"],
    default: ["value"],
    rows: (context) => input.rows(context).map(({ spec, value }) => settingRow(spec, value)),
    store: settingsStore,
  });
}

/** The value a kernel setting starts with: the spec's, or what the install was told. */
function kernelValue(spec: SettingSpec, context: ReferenceContext): unknown {
  switch (spec.key) {
    case "site_title":
    case "instance_display_name":
      return context.siteName;
    case "default_locale":
    case "i18n_default_locale":
      return context.defaultLocale;
    case "i18n_active_locales": {
      const active = JSON.parse(String(spec.value)) as string[];
      return JSON.stringify(
        active.includes(context.defaultLocale) ? active : [context.defaultLocale, ...active],
      );
    }
    default:
      return spec.value;
  }
}

/** The value a content setting starts with: the spec's, or what the install was told. */
function contentValue(spec: SettingSpec, context: ReferenceContext): unknown {
  switch (spec.key) {
    case "seo_default_title":
      return context.siteName;
    case "seo_title_template":
      return `%s · ${context.siteName}`;
    default:
      return spec.value;
  }
}

/** A module's settings: the specs `settingOwner` gives it, at their neutral values. */
function moduleSettings(
  owner: string,
  description: string,
  value: (spec: SettingSpec, context: ReferenceContext) => unknown = (spec) => spec.value,
): ReferenceDataDefinition {
  return defineSettings({
    key: `${owner}.settings`,
    owner,
    description,
    since: "1.0.0",
    rows: (context) =>
      settingSpecs()
        .filter((spec) => settingOwner(spec) === owner)
        .map((spec) => ({ spec, value: value(spec, context) })),
  });
}

/**
 * The helpdesk's (#182): how long a closed conversation is kept, who sees an
 * unrouted one, and which forms open a ticket.
 */
export const helpdeskSettings = moduleSettings(
  "helpdesk",
  "The helpdesk's settings: how long a closed conversation is kept, who sees a conversation routed to no department, which forms' submissions open a ticket, whether and for how long a guest's link opens their ticket, how long an agent's answer waits before the requester is emailed, and whether a chat visitor who signs in is linked to their account.",
);

/** Commerce's: checkout, holds, warranty. */
export const commerceSettings = moduleSettings(
  "commerce",
  "Commerce's settings: checkout, holds and the warranty.",
);

/** The wallet's: whether a new account is given one, and in which currencies. */
export const walletSettings = moduleSettings(
  "wallet",
  "The wallet's settings: whether a new account is given a wallet, and in which currencies.",
);

/** Payments': which provider takes money where none is named. */
export const paymentsSettings = moduleSettings(
  "payments",
  "The payments module's setting: the provider that takes a payment where none is named.",
);

/** Content's: SEO, the storefront's address, translation review, revalidation. */
export const contentSettings = moduleSettings(
  "content",
  "Content's settings: SEO, the storefront's address, translation review and revalidation. The SEO title is the site's name.",
  contentValue,
);

/** Engagement's: cases, moderation, and where lead notifications go. */
export const engagementSettings = moduleSettings(
  "engagement",
  "Engagement's settings: case references, moderation thresholds, and where form leads are sent.",
);

/** The settings the kernel's code reads. */
export const kernelSettings = defineSettings({
  key: "settings.defaults",
  owner: "kernel",
  description:
    "The kernel's settings: the site, branding, contact, legal identity, media, locales and the instance. Brand values start empty; the corporate-site recipe sets them.",
  since: "1.0.0",
  rows: (context) =>
    settingSpecs()
      .filter((spec) => settingOwner(spec) === "kernel")
      .map((spec) => ({ spec, value: kernelValue(spec, context) })),
});
