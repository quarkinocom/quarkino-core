import type { PointLifecycle } from "./extension-point.js";
import type { ReferenceDataDefinition } from "../data/reference/define.js";
import type { PreferenceDefinition } from "../services/account/preferences/define.js";
import type { BulkActionDefinition } from "../services/admin-bulk/types.js";
import type { NavGroupDefinition, NavItemPlacement } from "../services/admin-nav/types.js";
import type { AdminSearchProviderDefinition } from "../services/admin-search/types.js";
import type { DashboardWidgetDefinition } from "../services/dashboard/widgets/types.js";
import type { ExporterDefinition } from "../services/export/types.js";
import type { ResolvedImporter } from "../services/import/define.js";
import type { NotificationEventDefinition } from "../services/notifications/events/define.js";
import type { ReportDefinition } from "../services/reports/types.js";
import type { FieldTypeDefinition } from "../services/fields/types.js";
import type { FieldOptionSource } from "../services/fields/option-sources.js";
import type { ReminderScanner } from "../services/notifications/reminders/define.js";
import type { CapabilityDeclaration } from "../services/authz/capability-registry.js";
import type { MessageCatalogue } from "../i18n/catalogue.js";
import type { LocaleMeta } from "../i18n/locales.js";
import type { ModelDeclaration } from "../data/models/define.js";
import type { FilterPoint, ValueFilter } from "../services/value-filters/define.js";
import type { Strategy, StrategySlot } from "../services/strategies/define.js";
import type { AnyCall, Decoratable, Decorator } from "../services/decoration/define.js";
import type {
  GenerationProvider,
  TranslationProvider,
  VisionProvider,
} from "../services/automation/providers/types.js";
import type { RecipeSchemaDef, RecordSpec, StepKind } from "../recipes/define.js";
import type { DomainEvent, EventHandler } from "../services/events/define.js";
import type { AnyStreamKind } from "../services/realtime/define.js";
import type { RealtimePrincipalType } from "../services/realtime/principals.js";
import type { ClientScope } from "../services/clients/define.js";
import type { DeclaredBroadcastAudience } from "../services/notifications/broadcasts/define.js";
import type { IdentityProvider } from "../services/identity/define.js";
import type { NotificationChannelProvider } from "../services/notifications/providers/types.js";
import type { AuditActionDefinition } from "../services/audit/define.js";
import type { PersonRelation } from "../services/user/person-reach.js";
import type { PersonSummary } from "../services/user/person-summary.js";
import type { AccountMergeStep } from "../services/account/merge/define.js";
import type {
  ReportCategoryDefinition,
  ReportDatasetDefinition,
} from "../services/reports/vocabulary.js";
import type { WidgetCategoryDefinition } from "../services/dashboard/widgets/categories.js";
import type { UploadPolicyDefinition } from "../services/media/define.js";
import type { AssetIntentDefinition } from "../services/media/asset-intent.js";
import type { DeclaredSlot } from "./declared-slots.js";
import type { OrganizationDeleteStep } from "../services/organization/delete-steps.js";
import type { ErasureDischargeStep } from "../services/privacy/discharge-steps.js";
import type { AccountErasureStep } from "../services/privacy/erasure-steps.js";
import type { ExportSectionBuilder } from "../services/privacy/export-section-builders.js";
import type { SharedSchema } from "../models/shared.schemas.js";
import type { TranslatableDefinition } from "../services/i18n/translatable-define.js";
import type { CurrencyUse } from "../services/currency/uses/define.js";

/**
 * The kernel's extension points (M72 T72.1): one optional list per slot.
 *
 * The kernel and every module fill them through their manifest's
 * `contributes`, and `composeRegistry` turns each slot into one frozen
 * registry at boot. `docs/extension-points.md` is generated from
 * `SLOT_CATALOGUE` below, the slots the modules declare, and the manifests,
 * and names every slot, its entries and their owners. A slot the catalogue
 * lists as `planned` is not in this interface yet.
 */
export interface KernelContributions {
  /** What a person may switch off for themselves (`definePreference`, M34 T34.6a). */
  readonly preferences?: readonly PreferenceDefinition[];
  /** Sidebar sections of the back office, each with its items (`defineNavGroup`). */
  readonly navGroups?: readonly NavGroupDefinition[];
  /**
   * Items placed in a section another unit contributes (`defineNavItem`):
   * each names its section, and a fallback where that section may not be here.
   */
  readonly navItems?: readonly NavItemPlacement[];
  /** What the back office's one search box searches (`defineAdminSearchProvider`). */
  readonly adminSearch?: readonly AdminSearchProviderDefinition[];
  /** What an operator may do to a selection of rows at once (`defineBulkAction`). */
  readonly bulkActions?: readonly BulkActionDefinition[];
  /**
   * Headings of the "add widget" picker (`defineWidgetCategory`, M81 T81.19).
   * A module's is keyed `<unit>.<name>`; a widget stands under one composed
   * with it.
   */
  readonly widgetCategories?: readonly WidgetCategoryDefinition[];
  /** Dashboard tiles (`defineDashboardWidget`). */
  readonly dashboardWidgets?: readonly DashboardWidgetDefinition[];
  /**
   * What a report's cached answers are retired by (`defineReportDataset`, M81
   * T81.19): a key, `<unit>.<name>` for a module's, and how a closed period of
   * it is invalidated, `append_only` with the reason or `epoch` with the
   * writing paths that call `reportsChanged`.
   */
  readonly reportDatasets?: readonly ReportDatasetDefinition[];
  /**
   * Headings of the report picker (`defineReportCategory`, M81 T81.19). A
   * module's is keyed `<unit>.<name>`.
   */
  readonly reportCategories?: readonly ReportCategoryDefinition[];
  /**
   * Reports the engine runs, caches and schedules (`defineReport`). Each names
   * a category and a dataset composed with it.
   */
  readonly reports?: readonly ReportDefinition[];
  /** What may be exported as a file (`defineExporter`). */
  readonly exporters?: readonly ExporterDefinition[];
  /**
   * What may be imported from one (`defineImporter`). Each pairs with an
   * exporter, which must be composed too: a unit ships the pair, or relies on a
   * unit that does.
   */
  readonly importers?: readonly ResolvedImporter[];
  /**
   * What this unit notifies about (`defineNotificationEvent`). A preference
   * silencing an event needs the event composed with it.
   */
  readonly notificationEvents?: readonly NotificationEventDefinition[];
  /**
   * Field types beside the kernel's (`defineFieldType`). One may be offered on a
   * surface that stores its field's type as text; the others store an enum.
   */
  readonly fieldTypes?: readonly FieldTypeDefinition[];
  /**
   * Lists a choice field may take its options from instead of storing them
   * (`defineFieldOptionSource`): a field names one in `config.optionsFrom`.
   */
  readonly fieldOptionSources?: readonly FieldOptionSource[];
  /** What finds the reminders that are due (`defineReminderScanner`). */
  readonly reminderScanners?: readonly ReminderScanner[];
  /** Machine translation vendors (`defineTranslationProvider`). */
  readonly translationProviders?: readonly TranslationProvider[];
  /** Text generation vendors, for the assistant (`defineGenerationProvider`). */
  readonly generationProviders?: readonly GenerationProvider[];
  /** Image description vendors (`defineVisionProvider`). */
  readonly visionProviders?: readonly VisionProvider[];
  /**
   * Where this unit lets a module adjust a value it decides (`defineFilterPoint`,
   * M76 T76.4). Each point's id begins with this unit's id.
   */
  readonly filterPoints?: readonly FilterPoint<unknown, unknown>[];
  /**
   * Handlers for points this unit or another declares (`defineValueFilter`),
   * each with its `order`. A handler's point must be composed with it.
   */
  readonly valueFilters?: readonly ValueFilter[];
  /**
   * Ports this unit lets a module implement instead of it (`defineStrategySlot`,
   * M76 T76.6), each naming the implementation this unit ships.
   */
  readonly strategySlots?: readonly StrategySlot<unknown>[];
  /** Implementations of a port (`defineStrategy`), held to it at boot. */
  readonly strategies?: readonly Strategy[];
  /** Calls this unit lets a module wrap (`defineDecoratable`, M76 T76.6). */
  readonly decoratables?: readonly Decoratable<AnyCall>[];
  /** Wrappers of a declared call (`defineDecorator`), each with its `order`. */
  readonly decorators?: readonly Decorator[];
  /**
   * The capabilities this unit's guards check, and the system roles that hold
   * each by default (`defineCapability`). The roles receive them on the next
   * sync; a custom role only from an operator.
   */
  readonly capabilities?: readonly CapabilityDeclaration[];
  /**
   * Languages this unit brings (`defineLocale`): a code, its names and its
   * direction. The kernel brings `en`, the baseline, and `fa`.
   */
  readonly locales?: readonly LocaleMeta[];
  /**
   * This unit's messages, one catalogue per locale (`defineCatalogue`), in its
   * own tree. Loaded only where the unit is enabled. A namespace (the part of
   * a key before its first dot) has one owner across every unit.
   */
  readonly messages?: readonly MessageCatalogue[];
  /**
   * The tables this unit owns, each classified in every registry that governs
   * data (`defineModel`): scope, personal data, retention, and where those
   * decide so its export section, purge job and history. The registries read
   * the models of every unit the composition knows, composed or not
   * (`knownModels()`, M76 D76.4), and a unit whose models they refuse (one
   * classified twice, a purge job that must not exist) stops the boot. The
   * kernel's stay in the registries' files.
   */
  readonly models?: readonly ModelDeclaration[];
  /**
   * The extension points of this unit's own domain (`declareSlot`, M76 D76.8),
   * each composed after the kernel's where this unit is composed. The entry
   * types join `Contributions` by module augmentation where they are declared.
   */
  readonly slots?: readonly DeclaredSlot[];
  /**
   * What this unit keeps when an organisation is deleted, run inside the
   * transaction that deletes it, before its rows cascade away
   * (`defineOrganizationDeleteStep`, M76 T76.2). Every known unit's steps run,
   * enabled or not: a module that is off still has its tables.
   */
  readonly organizationDeleteSteps?: readonly OrganizationDeleteStep[];
  /**
   * The JSON schemas this unit's routes name by `$ref`, each listed as a
   * component of the published spec (`defineSharedSchema`, M76 T76.2). Every
   * known unit's are registered, enabled or not: the spec has always listed
   * every module's.
   */
  readonly sharedSchemas?: readonly SharedSchema[];
  /**
   * The types whose copy this unit's tables hold, translatable in the mapping
   * store (`defineTranslatable`, M76 T76.2): their fields, and how the unified
   * admin surface reads their rows. A type whose unit is off is not offered.
   */
  readonly translatables?: readonly TranslatableDefinition[];
  /**
   * What of this unit's stored data depends on a currency (`defineCurrencyUse`,
   * M76 T76.2): read-only checks the kernel asks before it deactivates a
   * currency or changes its minor unit, of every unit it knows, enabled or not.
   */
  readonly currencyUses?: readonly CurrencyUse[];
  /**
   * Vocabulary this unit's recipe step kinds share (`defineRecipeSchemaDef`,
   * M76 D76.9), each named `<unit>.<name>`: a kind of this unit, or of one
   * that depends on it, refers to it as `#/$defs/<unit>.<name>`.
   */
  readonly recipeSchemaDefs?: readonly RecipeSchemaDef[];
  /**
   * How a recipe's row of each model this unit declares is read back, checked
   * and taken back (`defineRecordSpec`, M76 D76.9); the kernel's, of its own.
   * Read from every unit the process knows, so a removal outlives the switch.
   */
  readonly recipeRecords?: readonly RecordSpec[];
  /**
   * The recipe step kinds this unit contributes (`defineStepKind`, M76 D76.9):
   * each its data's schema, the models it creates and changes, `find` and
   * `apply`. A recipe is validated against the kinds of every unit the process
   * knows, enabled or not, and a step of a disabled unit's kind plans blocked.
   */
  readonly recipeStepKinds?: readonly StepKind[];
  /**
   * The facts this unit states (`defineDomainEvent`, M76 T76.3), each keyed
   * `<unit>.<subject>.<fact>` with its payload's schema. An emitter writes one
   * into the outbox in the transaction that makes it true (`emit`); an event
   * of a unit that is off is not emitted.
   */
  readonly domainEvents?: readonly DomainEvent[];
  /**
   * The kinds of stream this unit publishes on (`defineStreamKind`, M81 T81.2),
   * each keyed `<unit>.<subject>`: who may subscribe, the events and their
   * schemas, how much is kept, what a slow reader gets. Nothing is published
   * on a topic whose kind no composed unit declares.
   */
  readonly streamKinds?: readonly AnyStreamKind[];
  /**
   * The kinds of somebody who connects and is not a user (`definePrincipalType`,
   * D-011 K3), each keyed `<unit>.<subject>`: whether one still stands, and how
   * many connections one holds. The unit mints their tickets from its own route
   * (`issuePrincipalTicket`); the layer never reads its tables.
   */
  readonly realtimePrincipals?: readonly RealtimePrincipalType[];
  /**
   * The systems outside this one that this unit knows people through
   * (`defineIdentityProvider`, M81 T81.11): a messenger, a partner's sign-on.
   * An outside identity names a provider composed here; a key two units
   * declare does not compose.
   */
  readonly identityProviders?: readonly IdentityProvider[];
  /**
   * The ways of reaching a person this unit brings (`defineChannelProvider`,
   * M81 T81.15): a gateway, a messenger's bot. A channel an operator
   * configures names one by its `type`; a type two units declare does not
   * compose. A provider is of a kind the kernel lists, and adds none.
   */
  readonly notificationChannelProviders?: readonly NotificationChannelProvider[];
  /**
   * What this unit does that is worth recording (`defineAuditAction`, M81
   * T81.19), each keyed `<unit>.<subject>.<verb>` with its label. `recordAudit`
   * writes an action composed where it runs, and refuses any other.
   */
  readonly auditActions?: readonly AuditActionDefinition[];
  /**
   * What a service client can be given leave to do here (`defineClientScope`,
   * M81 T81.13), each keyed `<unit>:<verb>`. A `service` route requires one
   * (`fastify.requireScope`), and an operator gives a client scopes from the
   * composed list only.
   */
  readonly clientScopes?: readonly ClientScope[];
  /**
   * The audiences a broadcast can be sent to (`defineBroadcastAudience`, M81
   * T81.17): each answers account ids by cursor, and how many it holds. The
   * kernel's are bare words (`all_users`); a module's is `<unit>.<name>`. A
   * draft names one composed here, and no other can be saved.
   */
  readonly broadcastAudiences?: readonly DeclaredBroadcastAudience[];
  /**
   * The rules this unit accepts a file under (`defineUploadPolicy`, M81
   * T81.19), each keyed `<unit>_<name>`: types, sizes, private or public, how
   * many. The reference sync writes each as a system policy an operator may
   * tighten, and `acceptUpload` judges by the row.
   */
  readonly uploadPolicies?: readonly UploadPolicyDefinition[];
  /**
   * What an upload may be for (`defineAssetIntent`, M81 T81.19), each keyed
   * `<unit>_<record>`: `assetIntent` binds an upload to one record, and
   * `assetReferenceRefusal` refuses it anywhere else.
   */
  readonly assetIntents?: readonly AssetIntentDefinition[];
  /**
   * This unit's part of a merge of two accounts (`defineAccountMergeStep`,
   * M81 T81.12), each keyed `<unit>.<name>`: what becomes of its rows that a
   * single statement cannot simply re-point. A model's declaration names the
   * step that handles it (`merge: { step }`); a step runs inside the merge's
   * transaction, and what it throws undoes the merge.
   */
  readonly accountMergeSteps?: readonly AccountMergeStep[];
  /**
   * What this unit says about a person beside their account
   * (`definePersonSummary`, #222), each keyed `<unit>.<name>`: counts and
   * money on the users list and on a user's page, for whoever holds the
   * permission it names.
   */
  readonly personSummaries?: readonly PersonSummary[];
  /**
   * What ties a person to an organisation in this unit's records
   * (`definePersonRelation`), each keyed `<unit>.<name>`. An operator acting in
   * one organisation sees the accounts one of these answers, and no other. Only
   * what the person did themselves is one.
   */
  readonly personRelations?: readonly PersonRelation[];
  /**
   * What this unit takes away before a fiscal document goes, when a postponed
   * erasure of it is carried out (`defineErasureDischargeStep`, B8). Every
   * known unit's steps run, enabled or not, before the transaction that deletes
   * the document; each is safe to repeat.
   */
  readonly erasureDischargeSteps?: readonly ErasureDischargeStep[];
  /**
   * What this unit does when a person is erased, beyond what the personal-data
   * map says of its columns (`defineAccountErasureStep`, #182 C12): inside the
   * erasure's transaction and before the map, with what cannot be rolled back
   * left for after the commit. Every known unit's steps run, enabled or not.
   */
  readonly accountErasureSteps?: readonly AccountErasureStep[];
  /**
   * The sections of a person's copy of their data this unit renders from its
   * own tables (`defineExportSectionBuilder`, #182). Every known unit's run,
   * enabled or not; the kernel never reads the unit's tables itself.
   */
  readonly exportSectionBuilders?: readonly ExportSectionBuilder[];
  /**
   * This unit's reactions to events, its own or of a unit it depends on
   * (`defineEventHandler`, M76 T76.3). Run after the emitter's commit, at
   * least once, with a delivery id to be idempotent by. A handler cannot
   * change the fact it reacts to.
   */
  readonly eventHandlers?: readonly EventHandler[];
  /**
   * Recipes this unit ships (D-003 decision 2), as the JSON documents they are
   * on disk. Nothing applies one unless an operator asks; the set is validated
   * where the units are composed, against the kinds they contribute (M76
   * D76.9), after the vocabulary's three slots. It was M71's own composition.
   */
  readonly recipes?: readonly object[];
}

/**
 * What a unit adds (M72 T72.1): the kernel's slots, M71's reference data, and the slots
 * the modules declare for their own domains (M76 D76.8). A module adds its
 * slots' entry types here by module augmentation, beside the declarations, as
 * a Fastify plugin adds its decorators' types
 * ([Fastify TypeScript](https://fastify.dev/docs/latest/Reference/TypeScript/)):
 *
 *     declare module "../contributions.js" {
 *       interface Contributions {
 *         readonly couponRules?: readonly CouponRuleHandler[];
 *       }
 *     }
 *
 * so the kernel names no module's entry type.
 */
export interface Contributions extends KernelContributions {
  /**
   * Rows this unit owns, synced on every install and every upgrade while it is
   * enabled (D-003 decision 1). Each definition's `owner` is this unit's id.
   * M71's slot, which keeps the composition it was built with.
   */
  readonly referenceData?: readonly ReferenceDataDefinition[];
}

/** The kernel's own slots, each with its spec in `SLOT_SPECS`. */
export type KernelSlotName = keyof KernelContributions;

/** The slots `composeRegistry` composes. Reference data keeps its own composition. */
export type SlotName = Exclude<keyof Contributions, "referenceData">;

export interface SlotInfo extends Omit<PointLifecycle, "contractTest"> {
  /** The key in `contributes`, or where it will be once its task opens it. */
  readonly slot: string;
  /** The version it was opened in; the first release, where it is not said. */
  readonly since?: string;
  /** The file whose `define*` (or `register*`) validates an entry. */
  readonly definedIn: string;
  /** The type of one entry. */
  readonly entry: string;
  /** Open, or still filled by imports inside the core. */
  readonly status: "open" | "planned";
  /** The task that opened it, or will. */
  readonly task: string;
  /** The test that holds the slot to its contract, once it is open. */
  readonly contractTest?: string;
  /**
   * The test that fills the slot from a module outside `src/` and watches the
   * core use the entry where it reads it, with the module and without it.
   */
  readonly fromOutside?: string;
}

/** The fixture module fills every slot but `models` here (M72 T72.10). */
const FROM_OUTSIDE = "test/contract/extension-slots.test.ts";

/**
 * Every extension point the kernel has or will have, and M71's two, in M72's
 * order. A module's own are the slots it declares (M76 D76.8); the whole
 * catalogue, with who declares each, is `slotCatalogue()`. The generator reads
 * that, and `extension-points.test.ts` holds the open ones to `SLOT_SPECS`.
 */
export const SLOT_CATALOGUE: readonly SlotInfo[] = Object.freeze([
  {
    slot: "referenceData",
    definedIn: "src/data/reference/define.ts",
    entry: "ReferenceDataDefinition",
    status: "open",
    task: "M71 T71.2",
    contractTest: "test/integration/reference-data-sync.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "recipes",
    definedIn: "src/recipes/recipe.schema.json",
    entry: "Recipe",
    status: "open",
    task: "M71 T71.9",
    contractTest: "test/unit/first-party-recipes.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "preferences",
    definedIn: "src/services/account/preferences/define.ts",
    entry: "PreferenceDefinition",
    status: "open",
    task: "M72 T72.1",
    contractTest: "test/contract/extension-points.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  ...(
    [
      ["navGroups", "src/services/admin-nav/define.ts", "NavGroupDefinition"],
      ["navItems", "src/services/admin-nav/define.ts", "NavItemPlacement"],
      ["adminSearch", "src/services/admin-search/define.ts", "AdminSearchProviderDefinition"],
      ["bulkActions", "src/services/admin-bulk/define.ts", "BulkActionDefinition"],
      ["dashboardWidgets", "src/services/dashboard/widgets/define.ts", "DashboardWidgetDefinition"],
      ["reports", "src/services/reports/define.ts", "ReportDefinition"],
      ["exporters", "src/services/export/define.ts", "ExporterDefinition"],
      ["importers", "src/services/import/define.ts", "ResolvedImporter"],
    ] as const
  ).map(([slot, definedIn, entry]) => ({
    slot,
    definedIn,
    entry,
    status: "open" as const,
    task: "M72 T72.2",
    contractTest: "test/contract/back-office-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  ...(
    [
      [
        "notificationEvents",
        "src/services/notifications/events/define.ts",
        "NotificationEventDefinition",
      ],
      ["fieldTypes", "src/services/fields/define.ts", "FieldTypeDefinition"],
      ["reminderScanners", "src/services/notifications/reminders/define.ts", "ReminderScanner"],
    ] as const
  ).map(([slot, definedIn, entry]) => ({
    slot,
    definedIn,
    entry,
    status: "open" as const,
    task: "M72 T72.3",
    contractTest: "test/contract/domain-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  ...(
    [
      [
        "translationProviders",
        "src/services/automation/providers/define.ts",
        "TranslationProvider",
      ],
      ["generationProviders", "src/services/automation/providers/define.ts", "GenerationProvider"],
      ["visionProviders", "src/services/automation/providers/define.ts", "VisionProvider"],
    ] as const
  ).map(([slot, definedIn, entry]) => ({
    slot,
    definedIn,
    entry,
    status: "open" as const,
    task: "M72 T72.4",
    contractTest: "test/contract/provider-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  ...(
    [
      ["filterPoints", "FilterPoint"],
      ["valueFilters", "ValueFilter"],
    ] as const
  ).map(([slot, entry]) => ({
    slot,
    definedIn: "src/services/value-filters/define.ts",
    entry,
    status: "open" as const,
    task: "M76 T76.4",
    contractTest: "test/contract/value-filter-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  ...(
    [
      ["strategySlots", "src/services/strategies/define.ts", "StrategySlot"],
      ["strategies", "src/services/strategies/define.ts", "Strategy"],
      ["decoratables", "src/services/decoration/define.ts", "Decoratable"],
      ["decorators", "src/services/decoration/define.ts", "Decorator"],
    ] as const
  ).map(([slot, definedIn, entry]) => ({
    slot,
    definedIn,
    entry,
    status: "open" as const,
    task: "M76 T76.6",
    contractTest: "test/contract/strategy-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  {
    slot: "fieldOptionSources",
    definedIn: "src/services/fields/option-sources.ts",
    entry: "FieldOptionSource",
    status: "open",
    task: "#1303",
    contractTest: "test/contract/field-option-sources.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "capabilities",
    definedIn: "src/services/authz/capability-registry.ts",
    entry: "CapabilityDeclaration",
    status: "open",
    task: "M72 T72.5",
    contractTest: "test/contract/capability-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  ...(
    [
      ["locales", "src/i18n/locales.ts", "LocaleMeta"],
      ["messages", "src/i18n/catalogue.ts", "MessageCatalogue"],
    ] as const
  ).map(([slot, definedIn, entry]) => ({
    slot,
    definedIn,
    entry,
    status: "open" as const,
    task: "M72 T72.6",
    contractTest: "test/contract/i18n-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  {
    slot: "models",
    definedIn: "src/data/models/define.ts",
    entry: "ModelDeclaration",
    status: "open",
    task: "M72 T72.7",
    contractTest: "test/contract/model-slots.test.ts",
    fromOutside: "test/contract/model-slots.test.ts",
  },
  {
    slot: "slots",
    definedIn: "src/modules/declared-slots.ts",
    entry: "DeclaredSlot",
    status: "open",
    task: "M76 T76.2",
    contractTest: "test/contract/declared-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "organizationDeleteSteps",
    definedIn: "src/services/organization/delete-steps.ts",
    entry: "OrganizationDeleteStep",
    status: "open",
    task: "M76 T76.2",
    contractTest: "test/contract/kernel-points.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "sharedSchemas",
    definedIn: "src/models/shared.schemas.ts",
    entry: "SharedSchema",
    status: "open",
    task: "M76 T76.2",
    contractTest: "test/contract/kernel-points.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "translatables",
    definedIn: "src/services/i18n/translatable-define.ts",
    entry: "TranslatableDefinition",
    status: "open",
    task: "M76 T76.2",
    contractTest: "test/contract/translatable-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "currencyUses",
    definedIn: "src/services/currency/uses/define.ts",
    entry: "CurrencyUse",
    status: "open",
    task: "M76 T76.2",
    contractTest: "test/contract/currency-uses.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  ...(
    [
      ["domainEvents", "DomainEvent"],
      ["eventHandlers", "EventHandler"],
    ] as const
  ).map(([slot, entry]) => ({
    slot,
    definedIn: "src/services/events/define.ts",
    entry,
    status: "open" as const,
    task: "M76 T76.3",
    contractTest: "test/contract/domain-events.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  {
    slot: "streamKinds",
    since: "2.0.0",
    definedIn: "src/services/realtime/define.ts",
    entry: "AnyStreamKind",
    status: "open",
    task: "M81 T81.2",
    contractTest: "test/contract/stream-kinds.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "realtimePrincipals",
    since: "1.0.0",
    definedIn: "src/services/realtime/principals.ts",
    entry: "RealtimePrincipalType",
    status: "open",
    task: "#181 B3",
    contractTest: "test/integration/realtime-principal.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "identityProviders",
    since: "2.0.0",
    definedIn: "src/services/identity/define.ts",
    entry: "IdentityProvider",
    status: "open",
    task: "M81 T81.11",
    contractTest: "test/contract/identity-providers.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "notificationChannelProviders",
    since: "2.0.0",
    definedIn: "src/services/notifications/providers/define.ts",
    entry: "NotificationChannelProvider",
    status: "open",
    task: "M81 T81.15",
    contractTest: "test/contract/channel-provider-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "auditActions",
    since: "2.0.0",
    definedIn: "src/services/audit/define.ts",
    entry: "AuditActionDefinition",
    status: "open",
    task: "M81 T81.19",
    contractTest: "test/contract/audit-action-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "clientScopes",
    since: "2.0.0",
    definedIn: "src/services/clients/define.ts",
    entry: "ClientScope",
    status: "open",
    task: "M81 T81.13",
    contractTest: "test/contract/client-scopes.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "broadcastAudiences",
    since: "2.0.0",
    definedIn: "src/services/notifications/broadcasts/define.ts",
    entry: "DeclaredBroadcastAudience",
    status: "open",
    task: "M81 T81.17",
    contractTest: "test/contract/broadcast-audiences.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  ...(
    [
      ["reportDatasets", "ReportDatasetDefinition"],
      ["reportCategories", "ReportCategoryDefinition"],
    ] as const
  ).map(([slot, entry]) => ({
    slot,
    since: "2.0.0",
    definedIn: "src/services/reports/vocabulary.ts",
    entry,
    status: "open" as const,
    task: "M81 T81.19",
    contractTest: "test/contract/report-vocabulary-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  {
    slot: "widgetCategories",
    since: "2.0.0",
    definedIn: "src/services/dashboard/widgets/categories.ts",
    entry: "WidgetCategoryDefinition",
    status: "open",
    task: "M81 T81.19",
    contractTest: "test/contract/widget-category-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  ...(
    [
      ["uploadPolicies", "src/services/media/define.ts", "UploadPolicyDefinition"],
      ["assetIntents", "src/services/media/asset-intent.ts", "AssetIntentDefinition"],
    ] as const
  ).map(([slot, definedIn, entry]) => ({
    slot,
    since: "2.0.0",
    definedIn,
    entry,
    status: "open" as const,
    task: "M81 T81.19",
    contractTest: "test/contract/upload-slots.test.ts",
    fromOutside: FROM_OUTSIDE,
  })),
  {
    slot: "accountMergeSteps",
    since: "2.0.0",
    definedIn: "src/services/account/merge/define.ts",
    entry: "AccountMergeStep",
    status: "open",
    task: "M81 T81.12",
    contractTest: "test/contract/account-merge-steps.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "personSummaries",
    since: "2.0.0",
    definedIn: "src/services/user/person-summary.ts",
    entry: "PersonSummary",
    status: "open",
    task: "#222",
    contractTest: "test/contract/person-summaries.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "personRelations",
    since: "2.0.0",
    definedIn: "src/services/user/person-reach.ts",
    entry: "PersonRelation",
    status: "open",
    task: "#222",
    contractTest: "test/contract/person-relations.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "erasureDischargeSteps",
    since: "2.0.0",
    definedIn: "src/services/privacy/discharge-steps.ts",
    entry: "ErasureDischargeStep",
    status: "open",
    task: "B8",
    contractTest: "test/contract/kernel-points.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "accountErasureSteps",
    since: "2.0.0",
    definedIn: "src/services/privacy/erasure-steps.ts",
    entry: "AccountErasureStep",
    status: "open",
    task: "#182 C12",
    contractTest: "test/contract/kernel-points.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  {
    slot: "exportSectionBuilders",
    since: "2.0.0",
    definedIn: "src/services/privacy/export-section-builders.ts",
    entry: "ExportSectionBuilder",
    status: "open",
    task: "#182",
    contractTest: "test/contract/kernel-points.test.ts",
    fromOutside: FROM_OUTSIDE,
  },
  // A record spec is for a model its unit declares, which only a first-party
  // module can until M77, so it is proved from outside as `models` is.
  ...(
    [
      ["recipeSchemaDefs", "RecipeSchemaDef", FROM_OUTSIDE],
      ["recipeRecords", "RecordSpec", "test/contract/recipe-record-slots.test.ts"],
      ["recipeStepKinds", "StepKind", FROM_OUTSIDE],
    ] as const
  ).map(([slot, entry, fromOutside]) => ({
    slot,
    definedIn: "src/recipes/define.ts",
    entry,
    status: "open" as const,
    task: "M76 T76.2",
    contractTest: "test/contract/recipe-kind-slots.test.ts",
    fromOutside,
  })),
]);
