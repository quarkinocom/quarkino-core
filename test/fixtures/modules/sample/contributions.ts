import { Prisma } from "../../../../src/generated/prisma/client.js";
import {
  defineReferenceData,
  type ReferenceFields,
} from "../../../../src/data/reference/define.js";
import { defineCatalogue } from "../../../../src/i18n/catalogue.js";
import { defineLocale } from "../../../../src/i18n/locales.js";
import type { Contributions } from "../../../../src/modules/contributions.js";
import { declareSlot } from "../../../../src/modules/declared-slots.js";
import { definePreference } from "../../../../src/services/account/preferences/define.js";
import { defineBulkAction } from "../../../../src/services/admin-bulk/define.js";
import {
  defineNavBadge,
  defineNavGroup,
  defineNavItem,
} from "../../../../src/services/admin-nav/define.js";
import { defineAdminSearchProvider } from "../../../../src/services/admin-search/define.js";
import { defineIdentityProvider } from "../../../../src/services/identity/define.js";
import { definePersonSummary } from "../../../../src/services/user/person-summary.js";
import { definePersonRelation } from "../../../../src/services/user/person-reach.js";
import { defineAccountMergeStep } from "../../../../src/services/account/merge/define.js";
import { defineAssistAction } from "../../../../src/services/assist/define.js";
import {
  defineGenerationProvider,
  defineTranslationProvider,
  defineVisionProvider,
} from "../../../../src/services/automation/providers/define.js";
import { defineCapability } from "../../../../src/services/authz/capability-registry.js";
import { defineSalePanel } from "../../../../src/services/commerce/sale-rules/define.js";
import { defineFilter } from "../../../../src/services/content/filters/define.js";
import { defineCouponRule } from "../../../../src/services/coupon/rules/define.js";
import { defineDashboardWidget } from "../../../../src/services/dashboard/widgets/define.js";
import { defineExporter } from "../../../../src/services/export/define.js";
import { defineFieldType } from "../../../../src/services/fields/define.js";
import { getFieldType } from "../../../../src/services/fields/registry.js";
import { defineImporter } from "../../../../src/services/import/define.js";
import { defineNotificationEvent } from "../../../../src/services/notifications/events/define.js";
import { defineChannelProvider } from "../../../../src/services/notifications/providers/define.js";
import { defineReminderScanner } from "../../../../src/services/notifications/reminders/define.js";
import { defineClaimEffect } from "../../../../src/services/order/claim/claim-effects.js";
import { defineOrderEffect } from "../../../../src/services/order/workflow/effect-registry.js";
import { definePaymentProvider } from "../../../../src/services/payments/providers/define.js";
import { defineReport } from "../../../../src/services/reports/define.js";
import {
  defineReportCategory,
  defineReportDataset,
} from "../../../../src/services/reports/vocabulary.js";
import { defineWidgetCategory } from "../../../../src/services/dashboard/widgets/categories.js";
import { defineAuditAction } from "../../../../src/services/audit/define.js";
import { defineClientScope } from "../../../../src/services/clients/define.js";
import { defineBroadcastAudience } from "../../../../src/services/notifications/broadcasts/define.js";
import { defineAssetIntent, defineUploadPolicy } from "../../../../src/services/media/define.js";
import { defineSitemapContributor } from "../../../../src/services/seo/sitemap/define.js";
import { defineShippingProvider } from "../../../../src/services/shipping/carriers/define.js";
import { defineShippingRule } from "../../../../src/services/shipping/rules/define.js";
import {
  defineFilterPoint,
  defineValueFilter,
} from "../../../../src/services/value-filters/define.js";
import { defineStrategy, defineStrategySlot } from "../../../../src/services/strategies/define.js";
import { defineDecoratable, defineDecorator } from "../../../../src/services/decoration/define.js";
import { defineOrganizationDeleteStep } from "../../../../src/services/organization/delete-steps.js";
import { defineErasureDischargeStep } from "../../../../src/services/privacy/discharge-steps.js";
import { defineExportSectionBuilder } from "../../../../src/services/privacy/export-section-builders.js";
import { defineAccountErasureStep } from "../../../../src/services/privacy/erasure-steps.js";
import { defineSharedSchema } from "../../../../src/models/shared.schemas.js";
import { defineTranslatable } from "../../../../src/services/i18n/translatable-define.js";
import { defineCurrencyUse } from "../../../../src/services/currency/uses/define.js";
import { defineDomainEvent, defineEventHandler } from "../../../../src/services/events/define.js";
import { prisma } from "../../../../src/database/prisma.js";
import { defineRecipeSchemaDef, defineStepKind, fieldsOf } from "../../../../src/recipes/define.js";
import { EVERY_CAPABILITY } from "../../../../src/recipes/records.js";
import { RecipeStepError } from "../../../../src/recipes/refs.js";
import { updateSettingForAdmin } from "../../../../src/services/settings/settings.service.js";
import { defineFieldOptionSource } from "../../../../src/services/fields/option-sources.js";
import { defineStreamKind } from "../../../../src/services/realtime/define.js";
import { definePrincipalType } from "../../../../src/services/realtime/principals.js";

/**
 * One entry in every slot a module can fill (M72 T72.10), from outside the core.
 *
 * Each is the smallest honest entry of its kind, and each is observed where the
 * core reads it by `test/contract/extension-slots.test.ts`: the sidebar shows
 * the group, the search runs the provider, the webhook finds the gateway. The
 * sample has no table of its own (a module's schema arrives with M73), so an
 * entry that needs rows reads the kernel's or answers constants; none of them
 * pretends to more than that.
 *
 * `models` is the one slot left empty, on purpose: an outside module cannot
 * declare a table until M77 gives it a governed home, and composing one is
 * refused (`test/fixtures/modules/sample/models.ts`, T72.7).
 */

const refuse = (what: string) => () =>
  Promise.reject(new Error(`the sample module does not ${what}`));

// --- the data a module ships -------------------------------------------------

/** A setting the sample owns, synced on install and upgrade while it is enabled. */
export const SAMPLE_SETTING = "sample_greeting";

export const sampleSettings = defineReferenceData({
  key: "sample.settings",
  owner: "sample",
  description: "The sample module's one setting, to prove a module's reference data is synced.",
  since: "0.0.0-test",
  converge: ["group", "type", "label"],
  default: ["value"],
  rows: () =>
    Promise.resolve([
      {
        key: SAMPLE_SETTING,
        fields: { group: "sample", type: "TEXT", label: "Greeting", value: "hello" },
      },
    ]),
  store: {
    async read(tx, keys) {
      const rows = await tx.setting.findMany({ where: { key: { in: [...keys] } } });
      return new Map<string, ReferenceFields>(
        rows.map((row) => [
          row.key,
          { group: row.group, type: row.type, label: row.label, value: row.value },
        ]),
      );
    },
    async create(tx, row) {
      const fields = row.fields as { group: string; type: "TEXT"; label: string; value: string };
      await tx.setting.create({ data: { key: row.key, ...fields } });
    },
    async update(tx, key, fields) {
      await tx.setting.update({ where: { key }, data: fields as never });
    },
  },
});

/** A recipe the sample ships: one demonstration account. */
export const SAMPLE_RECIPE_USER = "sample.demo@example.test";

export const sampleRecipe = {
  schemaVersion: 1,
  id: "sample-demo",
  version: "1.0.0",
  title: "Sample demonstration",
  description: "One account at example.test, to prove a module's recipe is applied.",
  requires: { modules: ["sample"] },
  // It creates an account, which only a demonstration may do.
  demo: true,
  steps: [{ key: "demo-user", kind: "user", data: { email: SAMPLE_RECIPE_USER } }],
};

// --- a recipe's vocabulary (M76 D76.9) ---------------------------------------

/** What a greeting may be: a definition the sample's kinds share, named for its unit. */
export const sampleGreetingValue = defineRecipeSchemaDef({
  name: "sample.greetingValue",
  schema: { description: "A short greeting.", type: "string", minLength: 1, maxLength: 40 },
});

export interface SampleGreetingData {
  value: string;
}

/**
 * A step kind from outside the core: it changes the sample's own setting, a
 * kernel row, so the kernel's record spec puts it back on removal. Dotted, its
 * unit first, as every kind from outside the core is.
 */
export const sampleGreeting = defineStepKind<SampleGreetingData>({
  kind: "sample.greeting",
  schema: {
    description: "Sets the sample's greeting.",
    type: "object",
    required: ["value"],
    additionalProperties: false,
    properties: { value: { $ref: "#/$defs/sample.greetingValue" } },
  },
  fields: fieldsOf<SampleGreetingData>()(["value"]),
  creates: [],
  changes: ["Setting"],
  changesExisting: true,
  async find() {
    const row = await prisma.setting.findUnique({
      where: { key: SAMPLE_SETTING },
      select: { key: true },
    });
    if (!row) throw new RecipeStepError(`no setting "${SAMPLE_SETTING}"`);
    return { model: "Setting", id: SAMPLE_SETTING };
  },
  async apply({ value }, context) {
    const before = await prisma.setting.findUnique({
      where: { key: SAMPLE_SETTING },
      select: { value: true },
    });
    context.changed("Setting", SAMPLE_SETTING, before?.value ?? null);
    await updateSettingForAdmin(SAMPLE_SETTING, { value }, EVERY_CAPABILITY, null);
  },
});

// --- the person's side -------------------------------------------------------

export const SAMPLE_EVENT = "sample.pinged";

export const sampleEvent = defineNotificationEvent({
  key: SAMPLE_EVENT,
  label: "Sample pinged",
  description: "A module outside the core telling a person something.",
  audience: { user: true },
  group: "community",
  transactional: true,
  channels: ["INBOX"],
  variables: ["what"],
  defaults: { subject: "Pinged about {{what}}", body: "<p>Pinged about {{what}}.</p>" },
});

export const samplePreference = definePreference({
  key: "notifications.sample_pings",
  type: "boolean",
  default: true,
  labelKey: "sample.pings",
  silences: [SAMPLE_EVENT],
});

export const sampleRating = defineFieldType({
  ...getFieldType("number")!,
  key: "sample_rating",
  label: "Sample rating",
  surfaces: ["profile"],
});

// --- the back office ---------------------------------------------------------

/** What the sample's badge counts, in any organisation. */
export const SAMPLE_BADGE_COUNT = 72;

/** A count no list in the core names (M76 T76.2): the item's unit brings it. */
export const sampleBadge = defineNavBadge({
  key: "sample.probes",
  count: () => Promise.resolve(SAMPLE_BADGE_COUNT),
});

export const sampleNav = defineNavGroup({
  key: "sample",
  label: "Sample",
  icon: "flask",
  order: 95,
  items: [
    {
      key: "sample.probes",
      label: "Probes",
      icon: "flask",
      path: "/sample/probes",
      capability: null,
      badge: sampleBadge,
    },
  ],
});

/** A screen the sample places in the kernel's People section rather than its own. */
export const sampleNavItem = defineNavItem({
  group: "people",
  item: {
    key: "sample.keepers",
    label: "Keepers",
    icon: "flask",
    path: "/people/keepers",
    capability: null,
  },
});

/** What the sample's search provider answers to. */
export const SAMPLE_HIT = "sample-hit-72-10";

export const sampleSearch = defineAdminSearchProvider({
  key: "sample_probes",
  label: "Sample probes",
  type: "sample_probe",
  order: 110,
  capability: "settings:manage",
  run: (query) =>
    Promise.resolve(
      query.includes(SAMPLE_HIT)
        ? [
            {
              id: "probe-1",
              title: SAMPLE_HIT,
              type: "sample_probe",
              adminPath: "/sample/probes/1",
            },
          ]
        : [],
    ),
});

/** The ids the sample's bulk action was run on, for a test to read. */
export const sampleTouched: string[] = [];

export const sampleBulkAction = defineBulkAction({
  resource: "users",
  action: "sample_touch",
  label: "Touch (sample)",
  capability: "users:manage",
  check: () => Promise.resolve(),
  run: (id) => {
    sampleTouched.push(id);
    return Promise.resolve();
  },
});

export const sampleWidget = defineDashboardWidget({
  key: "sample.probes",
  title: "Sample probes",
  icon: "flask",
  category: "system",
  capability: null,
  kind: "stat",
  sizes: ["S"],
  configurable: false,
  resolve: () => Promise.resolve({ kind: "stat", value: 42 }),
});

export const sampleReport = defineReport({
  key: "sample.probes",
  label: "Sample probes",
  category: "operations",
  permission: "audit.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "notifications", openPeriodTtlSeconds: 60 },
  scope: { kind: "unscoped", reason: "a constant, the same for every organisation" },
  columns: [{ key: "probes", label: "Probes", type: "integer" }],
  run: () => Promise.resolve({ rows: [{ probes: 7 }] }),
});

/**
 * The five lists M81 T81.19 opened, one entry of the sample's in each: a
 * heading for a tile, a heading and a dataset for a report, an action worth
 * recording, the rules a probe's file is accepted under and what such an
 * upload is for.
 */
export const sampleWidgetCategory = defineWidgetCategory({ key: "sample.probes", label: "Probes" });
export const sampleReportCategory = defineReportCategory({ key: "sample.probes", label: "Probes" });
export const sampleReportDataset = defineReportDataset({
  key: "sample.probes",
  description: "The sample's probes.",
  invalidation: { kind: "append_only", reason: "A probe is a constant of the fixture." },
});
/** A scope an outside service can be given (M81 T81.13). No route of the sample requires it. */
export const sampleClientScope = defineClientScope({
  key: "sample:probe",
  label: "Probe the sample",
  description: "Read the sample's probes.",
});
/** An audience a broadcast can be sent to (M81 T81.17). It holds nobody. */
export const sampleBroadcastAudience = defineBroadcastAudience({
  key: "sample.nobody",
  label: "Nobody",
  description: "The sample's audience: no account is in it.",
  count: () => Promise.resolve(0),
  page: () => Promise.resolve({ userIds: [], cursor: null }),
});
export const sampleAuditAction = defineAuditAction({
  key: "sample.probe.poked",
  label: "Sample probe poked",
});
export const sampleUploadPolicy = defineUploadPolicy({
  key: "sample_probe_file",
  name: "Sample probe file",
  description: "A text file attached to one of the sample's probes.",
  maxFiles: 1,
  minBytes: 1,
  maxBytes: 64 * 1024,
  allowedMimeTypes: ["text/plain"],
  allowedExtensions: ["txt"],
  allowedKinds: ["RAW"],
  isPrivate: true,
});
export const sampleAssetIntent = defineAssetIntent({
  key: "sample_probe",
  description: "A file for one of the sample's probes: the probe's id.",
});

const SAMPLE_EXPORT = "sample.content_types";

export const sampleExporter = defineExporter({
  key: SAMPLE_EXPORT,
  label: "Content types (sample)",
  permission: "content_types.export",
  fileStem: "sample-content-types",
  scope: {
    model: "ContentType",
    listPermission: "content_types.list",
    ownerNote: "A content type has no operator-owner column.",
  },
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  columns: [
    { key: "key", label: "Key", type: "text", source: { model: "ContentType", column: "key" } },
    { key: "name", label: "Name", type: "text", source: { model: "ContentType", column: "name" } },
  ],
  cursorField: "id",
  page: () => Promise.resolve({ rows: [], nextCursor: null }),
  count: () => Promise.resolve(0),
});

export const sampleImporter = defineImporter(
  {
    key: SAMPLE_EXPORT,
    label: "Content types (sample)",
    exporterKey: SAMPLE_EXPORT,
    permission: "content_types.edit",
    readOnly: ["key"],
    match: {
      columns: ["key"],
      find: () => Promise.resolve({ kind: "none" as const }),
    },
    apply: refuse("write content types"),
    model: "ContentType",
  },
  sampleExporter,
);

export const sampleAssist = defineAssistAction({
  key: "sample_tagline",
  label: "Suggest a tagline (sample)",
  description: "A module outside the core offering the writing assistant one more action.",
  capability: "content:manage",
  outputField: "excerpt",
  inputFields: ["title"],
  context: ["locale"],
  costClass: "small",
  maxSuggestions: 1,
  maxInputChars: 500,
  instructions: "Write one short tagline for the title given, in the target locale.",
});

// --- the domain ----------------------------------------------------------------

export const sampleFilter = defineFilter({
  key: "sample_everything",
  label: "Everything (sample)",
  surfaces: ["content_list"],
  contentTypes: "*",
  public: true,
  index: {
    kind: "unindexed",
    reason: "it matches every row, so there is nothing to index",
    maxRows: 10_000,
  },
  schema: { type: "boolean" },
  parse: (raw) => ({ on: raw === true || raw === "true" }),
  toSql: () => Prisma.sql`TRUE`,
});

export const samplePanel = defineSalePanel({
  key: "sample_panel",
  titleKey: "sample.panel_title",
  group: "sample",
  sortOrder: 99,
  featureKey: "sample_ping",
  fields: [
    {
      key: "sample_limit",
      type: "number",
      labelKey: "sample.panel_limit",
      min: 0,
      integer: true,
    },
  ],
  defaults: { sample_limit: 1 },
});

/** The trigger a reminder row names to be found by the sample's scanner. */
export const SAMPLE_REMINDER_TRIGGER = "sample.probe_due";

/** A list a choice field may take its options from: the grades a probe may be given. */
export const sampleGrades = defineFieldOptionSource({
  id: "sample.probe.grade",
  since: "1.0.0",
  description: "The grades a probe may be given.",
  options: () => [
    { value: "gold", label: "Gold" },
    { value: "silver", label: "Silver" },
  ],
});

/** A kind of stream: what a probe reads as it is taken, piece by piece, and that it ended. */
export const sampleProbeStream = defineStreamKind({
  key: "sample.probe",
  since: "2.0.0",
  description: "A probe's reading as it is taken.",
  audience: { type: "public" },
  events: {
    reading: {
      type: "object",
      required: ["value"],
      additionalProperties: false,
      properties: { value: { type: "integer", minimum: 0, maximum: 1000 } },
    },
    done: { type: "object", additionalProperties: false, properties: {} },
  },
  terminal: ["done"],
  retention: { maxEvents: 100, ttlSeconds: 60 },
  slowConsumer: "disconnect",
});

/** Somebody who connects and is not a user (#181 B3): a probe's own console. */
export const samplePrincipal = definePrincipalType({
  type: "sample.console",
  description: "A probe's console, connected to read its readings.",
  stillStands: () => Promise.resolve(true),
});

/** A system that knows people by an id of its own (M81 T81.11). */
export const sampleIdentityProvider = defineIdentityProvider({
  key: "sample_probe",
  label: "Sample probe",
  labelKey: "sample.identity.probe",
  createsAccounts: false,
});

/**
 * The sample's part of a merge of two accounts (M81 T81.12). It has no table
 * that names a person, so it does nothing; what it proves is that a unit's
 * step is among those a merge runs.
 */
export const samplePersonSummary = definePersonSummary({
  key: "sample.probes",
  permission: "users.view",
  forList: (ids) => Promise.resolve(new Map(ids.map((id) => [id, { count: 7 }]))),
  forPerson: () => Promise.resolve({ count: 7 }),
});

/** Everybody, now: the sample keeps no record of a person. */
export const samplePersonRelation = definePersonRelation({
  key: "sample.probes",
  because: "recorded a probe while signed in",
  records: () => Prisma.sql`
    SELECT id AS user_id, created_at AS first_at, created_at AS last_at, true AS ties,
      NULL::text AS email, NULL::text AS phone FROM users`,
});

export const sampleMergeStep = defineAccountMergeStep({
  key: "sample.probes",
  order: 950,
  run: () => Promise.resolve(),
});

/**
 * A way of reaching a person the kernel does not ship (M81 T81.15): a gateway
 * of the `sms` kind that keeps what it is asked to send.
 */
export const SAMPLE_GATEWAY_SENT: string[] = [];
export const sampleChannelProvider = defineChannelProvider({
  type: "SAMPLE_GATEWAY",
  kind: "sms",
  renderContract: "text",
  configFields: [
    { name: "sender", labelKey: "sample.channel.sender", type: "string", required: true },
  ],
  limits: { maxAttempts: 1, ratePerWindow: 100, windowSeconds: 60 },
  receipts: "none",
  send: (_config, message) => {
    SAMPLE_GATEWAY_SENT.push(message.to);
    return Promise.resolve();
  },
  verify: () => Promise.resolve(),
});

export const sampleScanner = defineReminderScanner({
  key: SAMPLE_REMINDER_TRIGGER,
  subjectType: "sample_probe",
  scan: ({ now }) =>
    Promise.resolve([
      {
        subjectType: "sample_probe",
        subjectId: "probe-1",
        anchorAt: new Date(now.getTime() - 60 * 60 * 1000),
      },
    ]),
  // A probe has no address: an occurrence of it is skipped with that reason.
  recipient: () => Promise.resolve(null),
  stillDue: () => Promise.resolve({ due: true }),
  message: () => Promise.resolve({ skip: "a probe has nobody to tell" }),
});

export const SAMPLE_SITEMAP_PATH = "/sample/about";

export const sampleSitemap = defineSitemapContributor({
  key: "sample.pages",
  label: "Sample pages",
  group: "sample",
  urls: () =>
    Promise.resolve([
      { path: SAMPLE_SITEMAP_PATH, lastModified: null, changeFrequency: "monthly", priority: 0.3 },
    ]),
});

/** A guard that holds every order it is named on, with the sample's own reason. */
export const sampleOrderGuard = defineOrderEffect({
  key: "guard.sample_hold",
  kind: "guard",
  description: "Holds the order, to prove a module's guard runs on a transition.",
  run: () => Promise.resolve({ ok: false, reasonKey: "sample.hold" }),
});

export const sampleClaimGuard = defineClaimEffect({
  key: "guard.sample_check",
  kind: "guard",
  description: "Holds the claim, to prove a module's guard runs on a claim's transition.",
  run: () => Promise.resolve({ ok: false, reasonKey: "sample.hold" }),
});

// --- the providers -------------------------------------------------------------

export const samplePayments = definePaymentProvider({
  key: "sample_pay",
  label: "Sample Pay",
  startPayment: () =>
    Promise.resolve({ kind: "redirect" as const, providerRef: "sample-1", status: "pending" }),
  refund: () => Promise.resolve({ kind: "gateway" as const, ref: "sample-refund" }),
});

export const sampleCarrier = defineShippingProvider({
  key: "sample_carrier",
  quote: () => Promise.resolve([]),
  createShipment: refuse("ship"),
  track: () => Promise.resolve([]),
  cancel: () => Promise.resolve(),
});

export const sampleShippingRule = defineShippingRule({
  type: "sample_gate",
  kind: "gate",
  evaluate: () => ({ ok: true }),
});

export const sampleCouponRule = defineCouponRule({
  type: "SAMPLE_GATE",
  kind: "gate",
  config: {},
  evaluate: () => ({ ok: true }),
});

export const sampleTranslation = defineTranslationProvider({
  key: "sample_mt",
  label: "Sample MT",
  credentialFields: [],
  translate: refuse("translate"),
});

export const sampleGeneration = defineGenerationProvider({
  key: "sample_gen",
  label: "Sample generation",
  credentialFields: [],
  generate: refuse("generate"),
});

export const sampleVision = defineVisionProvider({
  key: "sample_eye",
  label: "Sample vision",
  credentialFields: [],
  describeImage: refuse("describe images"),
});

// --- access and language -------------------------------------------------------

export const SAMPLE_CAPABILITY = defineCapability({
  key: "sample:manage",
  grantedTo: ["developer", "super_admin"],
});

/** A language the sample brings, beside the kernel's two. */
export const sampleLocale = defineLocale({
  code: "eo",
  name: "Esperanto",
  nativeName: "Esperanto",
  direction: "ltr",
});

const SAMPLE_MESSAGES = {
  en: {
    "sample.pings": "Sample pings",
    "sample.probe_not_found": "That probe does not exist.",
    "sample.hold": "The sample module holds this.",
    "sample.panel_title": "Sample rules",
    "sample.panel_limit": "Limit",
  },
  fa: {
    "sample.pings": "اعلان‌های نمونه",
    "sample.probe_not_found": "چنین کاوشگری وجود ندارد.",
    "sample.hold": "ماژول نمونه این را نگه داشته است.",
    "sample.panel_title": "قواعد نمونه",
    "sample.panel_limit": "سقف",
  },
  eo: {
    "sample.pings": "Specimenaj sciigoj",
    "sample.probe_not_found": "Tiu sondilo ne ekzistas.",
    "sample.hold": "La specimena modulo tenas ĉi tion.",
    "sample.panel_title": "Specimenaj reguloj",
    "sample.panel_limit": "Limo",
  },
} as const;

export const sampleMessages = Object.entries(SAMPLE_MESSAGES).map(([locale, messages]) =>
  defineCatalogue({ unit: "sample", locale, messages }),
);

// --- value filters (M76 T76.4) ---------------------------------------------------

/**
 * The sample's own point: a probe's score, which its handler below doubles. Its
 * own, not a handler on commerce's: the sample composes with the kernel alone
 * (`modules.test.ts`), and a handler on a point composes only with the point's
 * module. The core's points are held from outside by `value-filter-slots.test.ts`.
 */
export const SAMPLE_SCORE = defineFilterPoint<number, { probe: string }>({
  id: "sample.probe.score",
  since: "0.0.0",
  description: "A probe's score, as the sample decides it.",
  accepts: (value) => typeof value === "number" && Number.isFinite(value),
});

export const sampleScoreDoubled = defineValueFilter(SAMPLE_SCORE, {
  key: "sample.score-doubled",
  order: 10,
  apply: (score) => score * 2,
});

// --- strategies and decoration (M76 T76.6) -----------------------------------------

/** How the sample greets: its own port, its own default, and a second implementation. */
export interface SampleGreeter {
  greet(name: string): string;
}

export const SAMPLE_GREETERS = defineStrategySlot<SampleGreeter>({
  id: "sample.probe.greeter",
  since: "0.0.0",
  description: "How the sample greets a probe.",
  defaultKey: "plain",
  implements: (candidate) => typeof (candidate as SampleGreeter | null)?.greet === "function",
});

export const samplePlainGreeter = defineStrategy(SAMPLE_GREETERS, {
  key: "plain",
  label: "Plain",
  implementation: { greet: (name) => `hello ${name}` },
});

export const sampleLoudGreeter = defineStrategy(SAMPLE_GREETERS, {
  key: "loud",
  label: "Loud",
  implementation: { greet: (name) => `HELLO ${name.toUpperCase()}!` },
});

/** A call of the sample's that a module may wrap, and the sample's own wrapper of it. */
export const SAMPLE_LABEL = defineDecoratable<(probe: string) => Promise<string>>({
  id: "sample.probe.label",
  since: "0.0.0",
  description: "A probe's label, as the sample writes it.",
});

export const sampleLabelBracketed = defineDecorator(SAMPLE_LABEL, {
  key: "sample.label-bracketed",
  order: 10,
  decorate: (inner) => async (probe) => `[${await inner(probe)}]`,
});

/**
 * A kind of probe: what the sample's own extension point holds (M76 D76.8). A
 * module declares the slots of its own domain; the sample declares this one
 * from outside the core, and adds its entry type below, as a first-party
 * module does, so the core names nothing of it.
 */
export interface SampleProbeKind {
  readonly key: string;
  readonly label: string;
}

declare module "../../../../src/modules/contributions.js" {
  interface Contributions {
    /** Kinds of probe, the sample's own extension point (M76 D76.8). */
    readonly sampleProbeKinds?: readonly SampleProbeKind[];
  }
}

const sampleProbeKinds = declareSlot<SampleProbeKind>({
  slot: "sampleProbeKinds",
  keyOf: (entry) => entry.key,
  validate: (entry) => {
    if (!entry.label.trim()) throw new Error(`The probe kind "${entry.key}" needs a label.`);
  },
  info: {
    definedIn: "test/fixtures/modules/sample/contributions.ts",
    entry: "SampleProbeKind",
    task: "M76 T76.2",
    contractTest: "test/contract/declared-slots.test.ts",
    fromOutside: "test/contract/extension-slots.test.ts",
  },
});

/** The organisations whose delete the sample's step ran in, while their row still stood. */
export const SAMPLE_DELETED_ORGANIZATIONS: string[] = [];

/** A step in an organisation's delete (M76 T76.2): it sees the row before it goes. */
export const sampleOrganizationStep = defineOrganizationDeleteStep({
  key: "sample.deleted_organizations",
  description: "Remembers each organisation deleted, read inside the delete's transaction.",
  async run(tx, organizationId) {
    const standing = await tx.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (standing) SAMPLE_DELETED_ORGANIZATIONS.push(organizationId);
  },
});

/** The documents the sample's step was asked about while they still stood. */
export const SAMPLE_DISCHARGED_DOCUMENTS: string[] = [];

/** A step in carrying out a postponed erasure (B8): it sees the document before it goes. */
export const sampleDischargeStep = defineErasureDischargeStep({
  key: "sample.discharged_documents",
  description: "Remembers each document discharged, read before it is deleted.",
  async run(legalDocumentId) {
    const standing = await prisma.legalDocument.findUnique({
      where: { id: legalDocumentId },
      select: { id: true },
    });
    if (standing) SAMPLE_DISCHARGED_DOCUMENTS.push(legalDocumentId);
  },
});

/** The accounts the sample's erasure step saw, and the ones it settled after the commit (#182 C12). */
export const SAMPLE_ERASED_ACCOUNTS: { seen: string[]; settled: string[] } = {
  seen: [],
  settled: [],
};

/** A step of a person's erasure: it sees the account before the map scrubs it, and settles after. */
export const sampleErasureStep = defineAccountErasureStep({
  key: "sample.erased_accounts",
  description:
    "Remembers each account erased, read before the map scrubs it, and once more after the commit.",
  async run(tx, subject) {
    const standing = await tx.user.findFirst({
      where: { id: subject.id, email: subject.email },
      select: { id: true },
    });
    if (standing) SAMPLE_ERASED_ACCOUNTS.seen.push(subject.id);
    return async () => {
      SAMPLE_ERASED_ACCOUNTS.settled.push(subject.id);
    };
  },
});

/** A section of a person's copy the sample renders from its own records (#182). */
export const sampleExportSection = defineExportSectionBuilder({
  section: "sampleProbes",
  description: "The probes the sample keeps about the person: always none.",
  async build(subject) {
    return { subjectId: subject.id, probes: [] };
  },
});

/**
 * A shape the sample's routes would name by `$ref` (M76 T76.2): listed as a
 * component of the spec, and resolved by the validator, where the sample is.
 */
export const SAMPLE_PROBE_SCHEMA = defineSharedSchema({
  $id: "SampleProbe",
  type: "object",
  required: ["key"],
  properties: { key: { type: "string", minLength: 1 } },
  additionalProperties: false,
} as const);

/**
 * A probe's label, translatable through the kernel's unified surface (M76
 * T76.2): a type of the sample's own, whose one row is a constant, since the
 * sample has no table. Gated on a core capability, as its search provider is.
 */
export const SAMPLE_PROBE_ROW = { id: "p-1", label: "Probe" } as const;

export const sampleTranslatable = defineTranslatable({
  type: "sampleProbe",
  fields: [{ field: "label", maxLength: 100 }],
  surface: {
    kind: "fields",
    capability: "settings:manage",
    loadOne: async (id) => (id === SAMPLE_PROBE_ROW.id ? { ...SAMPLE_PROBE_ROW } : null),
    loadAll: async () => [{ ...SAMPLE_PROBE_ROW }],
    idOf: (row) => String(row.id),
  },
});

// --- what holds a currency (M76 T76.2) ----------------------------------------------

/** The currency the sample's probes are priced in: ISO 4217's code for testing. */
export const SAMPLE_CURRENCY = "XTS";

/**
 * The sample's data that holds a currency. It has no table, so it answers a
 * constant: its probes are priced in `XTS`, and switching `XTS` off would
 * strand them.
 */
export const sampleCurrencyUse = defineCurrencyUse({
  key: "sample.probe-prices",
  guards: ["deactivate"],
  find: async ({ code }) => (code === SAMPLE_CURRENCY ? ["sampleProbes:1"] : []),
});

// --- a fact, and a reaction to it (M76 T76.3) ---------------------------------------

/** The sample's fact: a probe was recorded. Its payload names the probe, by id. */
export const sampleProbeRecorded = defineDomainEvent<{ probeId: string }>({
  key: "sample.probe.recorded",
  since: "1.0.0",
  description: "A probe was recorded.",
  schema: {
    type: "object",
    required: ["probeId"],
    additionalProperties: false,
    properties: { probeId: { type: "string", minLength: 1, maxLength: 64 } },
  },
});

/** What the sample's handler did, by delivery id: a second delivery leaves one effect. */
export const SAMPLE_EVENT_EFFECTS = new Map<string, string>();

/** How many times the handler ran, whatever it left. */
export const SAMPLE_EVENT_RUNS: string[] = [];

export const sampleProbeHandler = defineEventHandler(sampleProbeRecorded, {
  key: "sample.rememberProbe",
  description: "Remembers the probe, once per delivery.",
  handle: (payload, delivery) => {
    SAMPLE_EVENT_RUNS.push(delivery.id);
    SAMPLE_EVENT_EFFECTS.set(delivery.id, payload.probeId);
    return Promise.resolve();
  },
});

/**
 * Everything the sample adds, one entry per slot but `models` and
 * `recipeRecords`: a record spec is for a model its unit declares.
 */
export const SAMPLE_CONTRIBUTIONS: Contributions = {
  referenceData: [sampleSettings],
  recipes: [sampleRecipe],
  preferences: [samplePreference],
  navGroups: [sampleNav],
  navItems: [sampleNavItem],
  adminSearch: [sampleSearch],
  bulkActions: [sampleBulkAction],
  widgetCategories: [sampleWidgetCategory],
  dashboardWidgets: [sampleWidget],
  reportDatasets: [sampleReportDataset],
  reportCategories: [sampleReportCategory],
  reports: [sampleReport],
  exporters: [sampleExporter],
  importers: [sampleImporter],
  assistActions: [sampleAssist],
  notificationEvents: [sampleEvent],
  fieldTypes: [sampleRating],
  fieldOptionSources: [sampleGrades],
  contentFilters: [sampleFilter],
  salePanels: [samplePanel],
  reminderScanners: [sampleScanner],
  sitemap: [sampleSitemap],
  orderEffects: [sampleOrderGuard],
  claimEffects: [sampleClaimGuard],
  paymentProviders: [samplePayments],
  shippingProviders: [sampleCarrier],
  shippingRules: [sampleShippingRule],
  couponRules: [sampleCouponRule],
  translationProviders: [sampleTranslation],
  generationProviders: [sampleGeneration],
  visionProviders: [sampleVision],
  filterPoints: [SAMPLE_SCORE],
  valueFilters: [sampleScoreDoubled],
  strategySlots: [SAMPLE_GREETERS],
  strategies: [samplePlainGreeter, sampleLoudGreeter],
  decoratables: [SAMPLE_LABEL],
  decorators: [sampleLabelBracketed],
  capabilities: [SAMPLE_CAPABILITY],
  locales: [sampleLocale],
  messages: sampleMessages,
  slots: [sampleProbeKinds],
  organizationDeleteSteps: [sampleOrganizationStep],
  erasureDischargeSteps: [sampleDischargeStep],
  accountErasureSteps: [sampleErasureStep],
  exportSectionBuilders: [sampleExportSection],
  sharedSchemas: [SAMPLE_PROBE_SCHEMA],
  translatables: [sampleTranslatable],
  streamKinds: [sampleProbeStream],
  realtimePrincipals: [samplePrincipal],
  identityProviders: [sampleIdentityProvider],
  accountMergeSteps: [sampleMergeStep],
  personSummaries: [samplePersonSummary],
  personRelations: [samplePersonRelation],
  notificationChannelProviders: [sampleChannelProvider],
  auditActions: [sampleAuditAction],
  clientScopes: [sampleClientScope],
  broadcastAudiences: [sampleBroadcastAudience],
  uploadPolicies: [sampleUploadPolicy],
  assetIntents: [sampleAssetIntent],
  currencyUses: [sampleCurrencyUse],
  domainEvents: [sampleProbeRecorded],
  eventHandlers: [sampleProbeHandler],
  recipeSchemaDefs: [sampleGreetingValue],
  recipeStepKinds: [sampleGreeting],
};
