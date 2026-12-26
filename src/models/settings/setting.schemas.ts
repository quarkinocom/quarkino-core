/** JSON schemas for the admin settings API + the public settings read. */
import {
  openResponse,
  openValue,
  expectedVersionSchema,
  paginationMetaProperties,
  paginationQueryProperties,
  recordVersionSchema,
} from "../common.schemas.js";
import { defineListContract } from "../../utils/list-query.js";

/** What the settings list can be sorted and bounded by (#544 T544.4). */
export const settingListContract = defineListContract({
  model: "Setting",
  sortable: { group: "group", sortOrder: "sortOrder", key: "key" },
  defaultSort: ["group", "sortOrder"],
  tiebreaker: "key",
  search: ["key", "label"],
});

const SETTING_TYPES = [
  "TEXT",
  "TEXTAREA",
  "NUMBER",
  "BOOLEAN",
  "URL",
  "EMAIL",
  "PHONE",
  "IMAGE",
  "SELECT",
] as const;

/**
 * `SettingValue` is `string | number | boolean | null`, and a schema node that
 * names a type would drop the other three. Untyped passes the value through
 * while its siblings stay filtered.
 */
const settingValueSchema = openValue("a setting's value is a string, number, boolean or null");

/** A setting's options — a SELECT's choices, a NUMBER's bounds (#1096). */
const configSchema = openResponse(
  "a setting's config follows its type (a SELECT's options, a NUMBER's bounds)",
  {
    nullable: true,
  },
);

export const settingSchema = {
  type: "object",
  required: [
    "key",
    "group",
    "label",
    "type",
    "isSecret",
    "isPublic",
    "sortOrder",
    "overridable",
    "publishable",
    "overridden",
    "version",
  ],
  properties: {
    key: { type: "string" },
    group: { type: "string" },
    label: { type: "string" },
    labelKey: {
      type: ["string", "null"],
      description:
        "The message `label` came from; null for an operator's own label or translation (#20 D14). Set on a read.",
    },
    type: { type: "string", enum: SETTING_TYPES },
    /** As the ACTING context sees it: an organisation's override, or the instance's (#153). */
    value: settingValueSchema,
    isSecret: {
      type: "boolean",
      description:
        "The value is a credential: it is written here and never answered. `value` and " +
        "`instanceValue` are absent; `isSet` says whether there is one. Leave `value` out of a " +
        "change to keep it.",
    },
    isSet: { type: "boolean", description: "Of a secret only: whether a value is stored." },
    clearable: {
      type: "boolean",
      description:
        "Of a secret only: whether an empty value may be written. False for one the instance " +
        "made for itself, which is deleted to have a new one made.",
    },
    config: configSchema,
    isPublic: { type: "boolean" },
    sortOrder: { type: "integer" },
    /** Whether an organisation may answer this key differently at all (#153). */
    overridable: { type: "boolean" },
    /**
     * Whether `isPublic` can be switched on at all — on the public allow-list
     * and not a secret (#810, #1107). The panel greys the toggle out on false;
     * the write is refused either way.
     */
    publishable: { type: "boolean" },
    /** The acting organisation has answered it. Always false at the instance. */
    overridden: { type: "boolean" },
    /**
     * What the instance says, beside what the tenant says — so a panel can show
     * both without a second request, and clearing an override is a visible act
     * rather than a guess.
     */
    instanceValue: settingValueSchema,
    /** Of the answer shown: the override's where there is one, else the instance's (#95). */
    version: recordVersionSchema,
  },
} as const;

/** A setting: the `Setting` component (#20). Every admin read and write of one answers with it. */
export const settingComponentSchema = { $id: "Setting", ...settingSchema } as const;

/** A setting, by reference to the `Setting` component. */
const settingRef = { $ref: "Setting#" } as const;

export const settingResponseSchema = {
  type: "object",
  required: ["setting"],
  properties: { setting: settingRef },
} as const;

export const settingListResponseSchema = {
  type: "object",
  required: ["groups", "settings", "total", "page", "pageSize"],
  properties: {
    /** The headings of the groups this admin may open, in the reader's language (#20 D14). */
    groups: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "label", "labelKey"],
        properties: {
          key: { type: "string" },
          label: { type: "string" },
          labelKey: { type: ["string", "null"] },
        },
      },
    },
    settings: { type: "array", items: settingRef },
    ...paginationMetaProperties,
  },
} as const;

// A machine key: lowercase, digits, underscores.
const KEY = "^[a-z][a-z0-9_]*$";

export const createSettingBodySchema = {
  type: "object",
  required: ["key", "group", "label", "type"],
  additionalProperties: false,
  properties: {
    key: { type: "string", pattern: KEY, examples: ["site_title"] },
    group: { type: "string", pattern: KEY, examples: ["general"] },
    label: { type: "string", minLength: 1, maxLength: 120 },
    type: { type: "string", enum: SETTING_TYPES },
    value: settingValueSchema,
    config: configSchema,
    isPublic: { type: "boolean" },
    sortOrder: { type: "integer" },
  },
} as const;

export const updateSettingBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    group: { type: "string", pattern: KEY },
    label: { type: "string", minLength: 1, maxLength: 120 },
    type: { type: "string", enum: SETTING_TYPES },
    value: settingValueSchema,
    config: configSchema,
    isPublic: { type: "boolean" },
    sortOrder: { type: "integer" },
    version: expectedVersionSchema,
  },
} as const;

/** 422 body carrying the per-field error map (Fastify would otherwise strip `fields`). */
export const keyParamsSchema = {
  type: "object",
  required: ["key"],
  properties: { key: { type: "string" } },
  additionalProperties: false,
} as const;

export const listSettingsQuerySchema = {
  type: "object",
  properties: {
    ...settingListContract.queryProperties,
    group: { type: "string" },
    ...paginationQueryProperties,
  },
  additionalProperties: false,
} as const;

// --- the public bootstrap (M23 T23.5, closed for #922) ----------------------

/**
 * group → key → value, for a public read (#1096). A white-label instance
 * defines its own groups and keys, so the KEYS are free; each value is a
 * setting value, and says so.
 */
export const publicSettingsMapSchema = {
  type: "object",
  additionalProperties: { type: "object", additionalProperties: settingValueSchema },
} as const;

/**
 * `GET /config` — the storefront's boot call.
 *
 * 🔴 Two things were true here at once and neither was visible: the root was
 * `additionalProperties: true`, and the handler sent a PRE-SERIALISED string,
 * which makes Fastify skip the serialiser altogether. So the declared schema
 * was not filtering this response and could not have been — an open root that
 * would have made no difference had it been closed. The handler now sends the
 * object; the ETag is still a hash of `JSON.stringify(config)`, which remains a
 * deterministic function of the config and therefore a valid validator.
 *
 * `settings` stays open two levels down, and legitimately: a white-label
 * instance defines its own setting groups and keys, so there is no key set to
 * pin. Everything ABOVE it is fixed by `PublicConfig` and is pinned here.
 */
export const publicConfigResponseSchema = {
  type: "object",
  required: ["features", "branding", "commerce", "push", "settings", "client", "maintenance"],
  properties: {
    features: { type: "array", items: { type: "string" } },
    client: {
      type: ["object", "null"],
      required: ["id", "minimumVersion", "recommendedVersion", "storeUrl"],
      additionalProperties: false,
      description:
        "What the instance says about the client named in `X-Client-Id`: below `minimumVersion` " +
        "every other route answers 426 `client.upgrade_required`; below `recommendedVersion` the " +
        "client may suggest an update. `null` when the request named no client or one the " +
        "instance has no line for.",
      properties: {
        id: { type: "string" },
        minimumVersion: { type: ["string", "null"] },
        recommendedVersion: { type: ["string", "null"] },
        storeUrl: { type: ["string", "null"] },
      },
    },
    maintenance: {
      type: ["object", "null"],
      required: ["message"],
      additionalProperties: false,
      description: "A notice the operator set for every client, when there is one.",
      properties: { message: { type: "string" } },
    },
    branding: {
      type: "object",
      required: [
        "siteTitle",
        "logo",
        "favicon",
        "primaryColor",
        "secondaryColor",
        "fontFamily",
        "defaultLocale",
        "textDirection",
      ],
      properties: {
        siteTitle: settingValueSchema,
        logo: settingValueSchema,
        favicon: settingValueSchema,
        primaryColor: settingValueSchema,
        secondaryColor: settingValueSchema,
        fontFamily: settingValueSchema,
        defaultLocale: settingValueSchema,
        textDirection: settingValueSchema,
      },
    },
    commerce: {
      type: "object",
      required: ["defaultCurrency", "currencies"],
      properties: {
        defaultCurrency: { type: ["string", "null"] },
        currencies: {
          type: "array",
          items: {
            type: "object",
            required: ["code", "name", "symbol", "minorUnit", "symbolPosition"],
            properties: {
              code: { type: "string" },
              name: { type: "string" },
              symbol: { type: "string" },
              minorUnit: { type: "integer" },
              symbolPosition: { type: "string", enum: ["BEFORE", "AFTER"] },
            },
          },
        },
      },
    },
    push: {
      type: "object",
      required: ["vapidPublicKey"],
      additionalProperties: false,
      description:
        "What a browser needs to subscribe to web push: the VAPID public key of the active push " +
        "channel, `null` while there is none or the feature is off. Never the private key.",
      properties: { vapidPublicKey: { type: ["string", "null"] } },
    },
    settings: publicSettingsMapSchema,
  },
} as const;
