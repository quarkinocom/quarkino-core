import {
  definePreference,
  type PreferenceDefinition,
} from "../services/account/preferences/define.js";
import { protectionOf } from "../services/account/preferences/silenceable.js";
import { defineBulkAction } from "../services/admin-bulk/define.js";
import type { BulkActionDefinition } from "../services/admin-bulk/types.js";
import {
  assertUniqueNavKeys,
  defineNavItem,
  assertNavCapabilities,
  placeNavItems,
  defineNavGroup,
} from "../services/admin-nav/define.js";
import type { NavGroupDefinition, NavItemPlacement } from "../services/admin-nav/types.js";
import { defineAdminSearchProvider } from "../services/admin-search/define.js";
import type { AdminSearchProviderDefinition } from "../services/admin-search/types.js";
import { defineDashboardWidget } from "../services/dashboard/widgets/define.js";
import type { DashboardWidgetDefinition } from "../services/dashboard/widgets/types.js";
import {
  assertExporterGoverned,
  defineExporter,
  type ExporterGovernance,
} from "../services/export/define.js";
import { assertImporterGoverned } from "../services/import/define.js";
import type { ExporterDefinition } from "../services/export/types.js";
import { defineImporter, type ResolvedImporter } from "../services/import/define.js";
import {
  defineNotificationEvent,
  type NotificationEventDefinition,
} from "../services/notifications/events/define.js";
import { assertReportGoverned, defineReport } from "../services/reports/define.js";
import { defineFieldType } from "../services/fields/define.js";
import {
  assertFieldOptionSource,
  optionSourceUnit,
  type FieldOptionSource,
} from "../services/fields/option-sources.js";
import type { FieldTypeDefinition } from "../services/fields/types.js";
import {
  assertReminderScanner,
  type ReminderScanner,
} from "../services/notifications/reminders/define.js";
import type { ReportDefinition } from "../services/reports/types.js";
import {
  defineCapability,
  type CapabilityDeclaration,
} from "../services/authz/capability-registry.js";
import {
  defineGenerationProvider,
  defineTranslationProvider,
  defineVisionProvider,
} from "../services/automation/providers/define.js";
import type {
  GenerationProvider,
  TranslationProvider,
  VisionProvider,
} from "../services/automation/providers/types.js";
import { buildCatalogueTable, defineCatalogue, type MessageCatalogue } from "../i18n/catalogue.js";
import { defineLocale, FALLBACK_LOCALE, type LocaleMeta } from "../i18n/locales.js";
import { defineModel, type ModelDeclaration } from "../data/models/define.js";
import {
  assertStrategy,
  assertStrategySlot,
  slotUnit,
  strategyKey,
  type Strategy,
  type StrategySlot,
} from "../services/strategies/define.js";
import {
  assertDecoratable,
  assertDecorator,
  targetUnit,
  type AnyCall,
  type Decoratable,
  type Decorator,
} from "../services/decoration/define.js";
import {
  assertFilterPoint,
  assertValueFilter,
  pointUnit,
  type FilterPoint,
  type ValueFilter,
} from "../services/value-filters/define.js";
import { modelsDeclaredBy } from "../data/models/known.js";
import { Prisma } from "../generated/prisma/browser.js";
import { buildTableScope } from "../services/authz/scoped-tables.js";
import { buildTrackedModels } from "../services/history/registry.js";
import { buildSectionOf } from "../services/privacy/export-sections.js";
import { buildPersonalData } from "../services/privacy/personal-data.js";
import { buildRetentionPolicy } from "../services/retention/policy.js";
import { buildPurgeJobs } from "../services/retention/registry.js";
import { composeRegistry, type ComposedLookup, type SlotSpec } from "./compose-registry.js";
import type { ComposedSlot, Composition } from "./composed.js";
import {
  SLOT_CATALOGUE,
  type KernelSlotName,
  type SlotInfo,
  type SlotName,
} from "./contributions.js";
import { declareSlot, type DeclaredSlot } from "./declared-slots.js";
import {
  assertRecipeRecords,
  assertRecipeSchemaDefs,
  assertRecipeStepKinds,
} from "../recipes/compose.js";
import { assertShippedRecipes } from "../recipes/registry.js";
import {
  assertDomainEvent,
  assertEventHandler,
  eventUnit,
  type DomainEvent,
  type EventHandler,
} from "../services/events/define.js";
import {
  assertStreamKind,
  streamKindUnit,
  type AnyStreamKind,
} from "../services/realtime/define.js";
import {
  assertPrincipalType,
  principalTypeUnit,
  type RealtimePrincipalType,
} from "../services/realtime/principals.js";
import {
  assertClientScope,
  clientScopeUnit,
  type ClientScope,
} from "../services/clients/define.js";
import {
  assertBroadcastAudience,
  broadcastAudienceUnit,
  type DeclaredBroadcastAudience,
} from "../services/notifications/broadcasts/define.js";
import { assertEventHandlers } from "../services/events/rules.js";
import { assertIdentityProvider, type IdentityProvider } from "../services/identity/define.js";
import {
  assertAccountMergeStep,
  mergeStepUnit,
  type AccountMergeStep,
} from "../services/account/merge/define.js";
import { assertPersonRelation, type PersonRelation } from "../services/user/person-reach.js";
import { assertPersonSummary, type PersonSummary } from "../services/user/person-summary.js";
import { buildMergePlan } from "../services/account/merge/plan.js";
import { assertChannelProvider } from "../services/notifications/providers/define.js";
import type { NotificationChannelProvider } from "../services/notifications/providers/types.js";
import {
  assertAuditAction,
  auditActionUnit,
  isModuleAuditActionKey,
  type AuditActionDefinition,
} from "../services/audit/define.js";
import { isKernelAuditAction } from "../services/audit/audit.service.js";
import {
  assertReportCategory,
  assertReportDataset,
  reportKeyUnit,
  type ReportCategoryDefinition,
  type ReportDatasetDefinition,
} from "../services/reports/vocabulary.js";
import {
  assertWidgetCategory,
  widgetCategoryUnit,
  type WidgetCategoryDefinition,
} from "../services/dashboard/widgets/categories.js";
import {
  assertUploadPolicy,
  KERNEL_UPLOAD_POLICIES,
  type UploadPolicyDefinition,
} from "../services/media/define.js";
import {
  assertAssetIntent,
  KERNEL_ASSET_INTENTS,
  type AssetIntentDefinition,
} from "../services/media/asset-intent.js";
import {
  defineRecipeSchemaDef,
  defineRecordSpec,
  defineStepKind,
  type RecipeSchemaDef,
  type RecordSpec,
  type StepKind,
} from "../recipes/define.js";
import {
  assertLifecycle,
  assertReplacements,
  stabilityOf,
  type PointLifecycle,
} from "./extension-point.js";
import type { CompositionUnit } from "./types.js";
import {
  defineOrganizationDeleteStep,
  type OrganizationDeleteStep,
} from "../services/organization/delete-steps.js";
import {
  defineErasureDischargeStep,
  type ErasureDischargeStep,
} from "../services/privacy/discharge-steps.js";
import {
  defineAccountErasureStep,
  type AccountErasureStep,
} from "../services/privacy/erasure-steps.js";
import {
  defineExportSectionBuilder,
  type ExportSectionBuilder,
} from "../services/privacy/export-section-builders.js";
import { defineSharedSchema, type SharedSchema } from "../models/shared.schemas.js";
import {
  defineTranslatable,
  type TranslatableDefinition,
} from "../services/i18n/translatable-define.js";
import { assertCurrencyUse, useUnit, type CurrencyUse } from "../services/currency/uses/define.js";

/**
 * Every open slot, and how its entries are keyed and checked (M72 T72.1).
 *
 * Typed as a record over `SlotName`, so a slot `Contributions` gains and
 * nothing here composes is a compile error. Composed in this order: a slot
 * whose entries need another's (the importers their exporters) comes after it.
 */
export const SLOT_SPECS: { readonly [S in KernelSlotName]: SlotSpec<unknown> } = {
  // The languages, then the messages in them (T72.6): a catalogue is in a
  // locale some unit composed here brings.
  locales: spec<LocaleMeta>({
    slot: "locales",
    keyOf: (entry) => entry.code,
    validate: (entry) => defineLocale(entry),
    check: (entries) => {
      if (!entries.some((entry) => entry.code === FALLBACK_LOCALE)) {
        throw new Error(
          `"${FALLBACK_LOCALE}", the baseline every catalogue is complete in, is not among them.`,
        );
      }
    },
  }),
  messages: spec<MessageCatalogue>({
    slot: "messages",
    keyOf: (entry) => `${entry.unit}/${entry.locale}`,
    validate: (entry, composed) => {
      const catalogue = defineCatalogue(entry);
      if (!composed("locales", catalogue.locale)) {
        throw new Error(
          `it is in "${catalogue.locale}", which no unit composed here brings. Contribute the ` +
            "locale with it; in a locales directory, that is the locale's `locale.json`.",
        );
      }
      return catalogue;
    },
    // Each catalogue is a composed unit's messages, no key is declared twice in
    // one locale, and a namespace has one owner.
    check: (entries, units) => {
      const ids = new Set(units.map((unit) => unit.id));
      for (const entry of entries) {
        if (!ids.has(entry.unit)) {
          throw new Error(
            `the ${entry.locale} catalogue of "${entry.unit}" translates a unit that is not ` +
              "composed here.",
          );
        }
      }
      void buildCatalogueTable(entries);
    },
  }),
  // The tables each unit owns (T72.7). The data registries (who owns a row,
  // what is a person's data, its retention, its history, its export section,
  // the purges) govern the models of every unit the process knows, whether or
  // not it runs (M76 D76.4). Each is built here from the models these units
  // declare, with the kernel's, so a model classified twice, a tracked type
  // outside the history vocabulary or a purge job that must not exist stops
  // the boot rather than the first read.
  models: spec<ModelDeclaration>({
    slot: "models",
    keyOf: (entry) => entry.model,
    validate: (entry) => {
      defineModel(entry);
      // A declaration governs a table: one the schema does not have would
      // classify rows that cannot exist, and hide its missing migration behind
      // a boot that passes.
      if (!Object.hasOwn(Prisma.ModelName, entry.model)) {
        throw new Error(
          `it declares the model "${entry.model}", which the schema does not have. ` +
            "Its migration comes first.",
        );
      }
    },
    check: (_entries, units, known) => {
      const owned = modelsDeclaredBy(units);
      buildTableScope(owned);
      buildSectionOf(owned);
      buildPersonalData(owned);
      buildRetentionPolicy(owned);
      buildTrackedModels(owned);
      buildPurgeJobs(owned);
      // M81 T81.12: and what a merge of two accounts does to each model that
      // points at a user, for every unit the process knows: a module that is
      // off still has a person's rows. One that does not say stops the boot
      // here, named.
      buildMergePlan(modelsDeclaredBy(known));
    },
  }),
  // First of the rest, so a slot whose entries are gated on a capability can
  // look it up.
  capabilities: spec<CapabilityDeclaration>({
    slot: "capabilities",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineCapability(entry),
  }),
  notificationEvents: spec<NotificationEventDefinition>({
    slot: "notificationEvents",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineNotificationEvent(entry),
  }),
  fieldTypes: spec<FieldTypeDefinition>({
    slot: "fieldTypes",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineFieldType(entry),
  }),
  fieldOptionSources: spec<FieldOptionSource>({
    slot: "fieldOptionSources",
    keyOf: (entry) => entry.id,
    validate: (entry) => assertFieldOptionSource(entry),
    check: (_entries, units) => {
      for (const unit of units) {
        for (const source of unit.contributes.fieldOptionSources ?? []) {
          if (optionSourceUnit(source.id) !== unit.id) {
            throw new Error(
              `"${unit.id}" contributes the field option source "${source.id}", whose id names ` +
                `"${optionSourceUnit(source.id)}". A list is offered by the unit that owns it.`,
            );
          }
        }
      }
    },
  }),
  reminderScanners: spec<ReminderScanner>({
    slot: "reminderScanners",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertReminderScanner(entry),
  }),
  // The providers (T72.4): each held to its port, so a capability a provider
  // declares is one it implements, found at boot rather than in production.
  // The AI vendors are the kernel's; the gateways and carriers are commerce's
  // (its `slots.ts`, M76 D76.8).
  translationProviders: spec<TranslationProvider>({
    slot: "translationProviders",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineTranslationProvider(entry),
  }),
  generationProviders: spec<GenerationProvider>({
    slot: "generationProviders",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineGenerationProvider(entry),
  }),
  visionProviders: spec<VisionProvider>({
    slot: "visionProviders",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineVisionProvider(entry),
  }),
  preferences: spec<PreferenceDefinition>({
    slot: "preferences",
    keyOf: (entry) => entry.key,
    validate: (entry, composed) => {
      // A switch wired to an event this instance does not send is a switch
      // wired to nothing: the preference ships with its events, or relies on
      // the unit that sends them. And one that would silence an event a
      // person must always be sent is refused with the reason (M34 T34.6a):
      // checked here, against the event composed with it, and not by the
      // registry, which holds no list of the events (M76 D76.4).
      for (const eventKey of entry.silences ?? []) {
        const event = composed("notificationEvents", eventKey) as
          NotificationEventDefinition | undefined;
        if (!event) {
          throw new Error(
            `it silences "${eventKey}", which no unit composed here sends. Contribute the ` +
              "event with it, or depend on the module that does.",
          );
        }
        const protection = protectionOf(event);
        if (protection) throw new Error(`it may not silence "${eventKey}": ${protection}`);
      }
      return definePreference(entry);
    },
  }),
  navGroups: spec<NavGroupDefinition>({
    slot: "navGroups",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineNavGroup(entry),
    check: (entries) => assertUniqueNavKeys(entries),
  }),
  // After the sections: an item is placed in one that is composed, or its
  // fallback, and its key is one no item of the whole sidebar has (#1287).
  navItems: spec<NavItemPlacement>({
    slot: "navItems",
    keyOf: (entry) => entry.item.key,
    validate: (entry) => defineNavItem(entry),
    check: (entries, units) => {
      const sidebar = placeNavItems(
        units.flatMap((unit) => unit.contributes.navGroups ?? []),
        entries,
      );
      assertUniqueNavKeys(sidebar);
      // And every item, a section's own or one placed in it, is guarded by a
      // capability this composition has (M80 T80.14).
      assertNavCapabilities(
        sidebar,
        new Set(units.flatMap((unit) => unit.contributes.capabilities ?? []).map((c) => c.key)),
      );
    },
  }),
  adminSearch: spec<AdminSearchProviderDefinition>({
    slot: "adminSearch",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineAdminSearchProvider(entry),
  }),
  bulkActions: spec<BulkActionDefinition>({
    slot: "bulkActions",
    keyOf: (entry) => `${entry.resource}:${entry.action}`,
    validate: (entry) => defineBulkAction(entry),
  }),
  // The picker's headings, then the tiles that stand under them (M81 T81.19).
  // The kernel's are bare words and a module's is keyed for it, so two units
  // cannot mean two things by one heading.
  widgetCategories: spec<WidgetCategoryDefinition>({
    slot: "widgetCategories",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertWidgetCategory(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "widget category",
        (contributes) => contributes.widgetCategories,
        (unit, key) => widgetCategoryUnit(key) === unit,
      ),
  }),
  dashboardWidgets: spec<DashboardWidgetDefinition>({
    slot: "dashboardWidgets",
    keyOf: (entry) => entry.key,
    validate: (entry, composed) => {
      defineDashboardWidget(entry);
      if (!composed("widgetCategories", entry.category)) {
        throw new Error(
          `it stands under the category "${entry.category}", which no unit composed here ` +
            "declares. Contribute the category with it (`widgetCategories`), or depend on " +
            "the module that does.",
        );
      }
    },
  }),
  // What a report is retired by and where it stands, then the reports (M81
  // T81.19): a report names a dataset and a category composed with it.
  reportDatasets: spec<ReportDatasetDefinition>({
    slot: "reportDatasets",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertReportDataset(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "report dataset",
        (contributes) => contributes.reportDatasets,
        (unit, key) => reportKeyUnit(key) === unit,
      ),
  }),
  reportCategories: spec<ReportCategoryDefinition>({
    slot: "reportCategories",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertReportCategory(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "report category",
        (contributes) => contributes.reportCategories,
        (unit, key) => reportKeyUnit(key) === unit,
      ),
  }),
  reports: spec<ReportDefinition>({
    slot: "reports",
    keyOf: (entry) => entry.key,
    validate: (entry, composed) => {
      defineReport(entry);
      if (!composed("reportCategories", entry.category)) {
        throw new Error(
          `it stands under the category "${entry.category}", which no unit composed here ` +
            "declares. Contribute the category with it (`reportCategories`), or depend on " +
            "the module that does.",
        );
      }
      // A dataset nobody declared is a cache nothing retires: the report would
      // serve a closed period's first answer for as long as the entry lived.
      if (!composed("reportDatasets", entry.cachePolicy.dataset)) {
        throw new Error(
          `its answers are cached by the dataset "${entry.cachePolicy.dataset}", which no unit ` +
            "composed here declares. Contribute the dataset with it (`reportDatasets`), or " +
            "depend on the module that does.",
        );
      }
    },
    check: (_entries, units, known) =>
      eachContributed(
        units,
        "reports",
        (contributes) => contributes.reports,
        (report) => assertReportGoverned(report, governanceOf(known).classify),
      ),
  }),
  exporters: spec<ExporterDefinition>({
    slot: "exporters",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineExporter(entry),
    check: (_entries, units, known) =>
      eachContributed(
        units,
        "exporters",
        (contributes) => contributes.exporters,
        (exporter) => assertExporterGoverned(exporter, governanceOf(known)),
      ),
  }),
  importers: spec<ResolvedImporter>({
    slot: "importers",
    keyOf: (entry) => entry.key,
    validate: (entry, composed) => {
      // The pair is enabled together, or not at all: an importer whose exporter
      // this instance does not run would answer its first upload with a 500.
      const exporter = composed("exporters", entry.exporterKey) as ExporterDefinition | undefined;
      if (!exporter) {
        throw new Error(
          `it pairs with the exporter "${entry.exporterKey}", which no unit composed here ` +
            "contributes. Contribute the exporter with it, or depend on the module that does.",
        );
      }
      return defineImporter(entry, exporter);
    },
    check: (_entries, units, known) =>
      eachContributed(
        units,
        "importers",
        (contributes) => contributes.importers,
        (importer) => assertImporterGoverned(importer, governanceOf(known).tracked),
      ),
  }),
  // The points, then the handlers that name them (M76 T76.4). A point is the
  // declaring unit's, and a handler's point is composed with it.
  filterPoints: spec<FilterPoint<unknown, unknown>>({
    slot: "filterPoints",
    keyOf: (entry) => entry.id,
    validate: (entry) => assertFilterPoint(entry),
    check: (entries, units) => {
      assertReplacements("filter point", entries, (point) => point.id);
      for (const unit of units) {
        for (const point of unit.contributes.filterPoints ?? []) {
          if (pointUnit(point.id) !== unit.id) {
            throw new Error(
              `"${unit.id}" declares the filter point "${point.id}", whose id names ` +
                `"${pointUnit(point.id)}". A point is declared by the unit that decides its value.`,
            );
          }
        }
      }
    },
  }),
  valueFilters: spec<ValueFilter>({
    slot: "valueFilters",
    keyOf: (entry) => entry.key,
    validate: (entry, composed) => {
      assertValueFilter(entry);
      if (!composed("filterPoints", entry.point)) {
        throw new Error(
          `it adjusts "${entry.point}", which no unit composed here declares. Declare the ` +
            "point, or depend on the module that does.",
        );
      }
    },
    route: (entry, composed) =>
      routed(entry, "point", composed("filterPoints", entry.point) as PointLifecycle),
    // Order is declared, never inherited from the order modules are listed in:
    // two handlers at one position would run in whichever order they composed.
    check: (entries) => {
      const at = new Map<string, string>();
      for (const entry of entries) {
        const position = `${entry.point}@${entry.order}`;
        const first = at.get(position);
        if (first !== undefined) {
          throw new Error(
            `"${first}" and "${entry.key}" both run at order ${entry.order} on ${entry.point}. ` +
              "Give each its own order.",
          );
        }
        at.set(position, entry.key);
      }
    },
  }),
  // The ports, then their implementations (M76 T76.6). A port is its owning
  // unit's, which ships the implementation it names as the default.
  strategySlots: spec<StrategySlot<unknown>>({
    slot: "strategySlots",
    keyOf: (entry) => entry.id,
    validate: (entry) => assertStrategySlot(entry),
    check: (entries, units) => {
      assertReplacements("strategy slot", entries, (slot) => slot.id);
      for (const unit of units) {
        for (const slot of unit.contributes.strategySlots ?? []) {
          if (slotUnit(slot.id) !== unit.id) {
            throw new Error(
              `"${unit.id}" declares the strategy slot "${slot.id}", whose id names ` +
                `"${slotUnit(slot.id)}". A port is declared by the unit that owns it.`,
            );
          }
          const shipped = (unit.contributes.strategies ?? []).some(
            (strategy) => strategy.slot === slot.id && strategy.key === slot.defaultKey,
          );
          if (!shipped) {
            throw new Error(
              `"${unit.id}" declares ${slot.id} with the default "${slot.defaultKey}", which ` +
                "it does not contribute. The owner ships the implementation it falls back to.",
            );
          }
        }
      }
    },
  }),
  strategies: spec<Strategy>({
    slot: "strategies",
    keyOf: (entry) => strategyKey(entry),
    validate: (entry, composed) => {
      assertStrategy(entry);
      const slot = composed("strategySlots", entry.slot) as StrategySlot<unknown> | undefined;
      if (!slot) {
        throw new Error(
          `it implements "${entry.slot}", which no unit composed here declares. Declare the ` +
            "slot, or depend on the module that does.",
        );
      }
      if (!slot.implements(entry.implementation)) {
        throw new Error(`it does not implement ${entry.slot}.`);
      }
    },
    route: (entry, composed) => {
      const moved = routed(entry, "slot", composed("strategySlots", entry.slot) as PointLifecycle);
      if (moved === entry) return entry;
      // The owner's word is that an implementation of the old port is one of
      // the new; the new port's own check still has the last one.
      const replacement = composed("strategySlots", moved.slot) as StrategySlot<unknown>;
      if (!replacement.implements(moved.implementation)) {
        throw new Error(
          `${entry.slot} is deprecated for ${moved.slot}, which this does not implement.`,
        );
      }
      return moved;
    },
  }),
  // The calls, then their decorators (M76 T76.6).
  decoratables: spec<Decoratable<AnyCall>>({
    slot: "decoratables",
    keyOf: (entry) => entry.id,
    validate: (entry) => assertDecoratable(entry),
    check: (entries, units) => {
      assertReplacements("decoratable", entries, (target) => target.id);
      for (const unit of units) {
        for (const target of unit.contributes.decoratables ?? []) {
          if (targetUnit(target.id) !== unit.id) {
            throw new Error(
              `"${unit.id}" declares the decoratable "${target.id}", whose id names ` +
                `"${targetUnit(target.id)}". A call is declared by the unit that owns it.`,
            );
          }
        }
      }
    },
  }),
  decorators: spec<Decorator>({
    slot: "decorators",
    keyOf: (entry) => entry.key,
    validate: (entry, composed) => {
      assertDecorator(entry);
      if (!composed("decoratables", entry.target)) {
        throw new Error(
          `it wraps "${entry.target}", which no unit composed here declares. Declare the ` +
            "call, or depend on the module that does.",
        );
      }
    },
    route: (entry, composed) =>
      routed(entry, "target", composed("decoratables", entry.target) as PointLifecycle),
    // Order is declared: two wrappers at one position would nest in whichever
    // order they composed.
    check: (entries) => {
      const at = new Map<string, string>();
      for (const entry of entries) {
        const position = `${entry.target}@${entry.order}`;
        const first = at.get(position);
        if (first !== undefined) {
          throw new Error(
            `"${first}" and "${entry.key}" both wrap ${entry.target} at order ${entry.order}. ` +
              "Give each its own order.",
          );
        }
        at.set(position, entry.key);
      }
    },
  }),
  // The slots the units declare for their own domains (M76 D76.8): catalogued
  // here, and composed after every kernel slot by `composeSlots`.
  slots: spec<DeclaredSlot>({
    slot: "slots",
    keyOf: (entry) => entry.slot,
    validate: (entry) => {
      declareSlot(entry);
      const name: string = entry.slot;
      if (name === "referenceData" || name in SLOT_SPECS) {
        throw new Error(`it declares "${name}", which is the kernel's.`);
      }
    },
  }),
  // What a unit keeps when an organisation is deleted (M76 T76.2), run in
  // composition order inside the delete's transaction. Read from the known
  // units, not only the composed ones (`organizationDeleteSteps`).
  organizationDeleteSteps: spec<OrganizationDeleteStep>({
    slot: "organizationDeleteSteps",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineOrganizationDeleteStep(entry),
  }),
  // The schemas routes name by `$ref` (M76 T76.2), keyed by the `$id` a route
  // names, so two units naming one component are refused where they compose
  // rather than by `addSchema` at boot. Read from the known units by
  // `buildApp` (`sharedSchemasOf`).
  sharedSchemas: spec<SharedSchema>({
    slot: "sharedSchemas",
    keyOf: (entry) => entry.$id,
    validate: (entry) => defineSharedSchema(entry),
  }),
  // The types each unit's tables hold copy for (M76 T76.2, #1318), after the
  // capabilities: a type the unified surface opens is gated on one a unit
  // composed here declares, or nobody could ever be let in.
  translatables: spec<TranslatableDefinition>({
    slot: "translatables",
    keyOf: (entry) => entry.type,
    validate: (entry, composed) => {
      defineTranslatable(entry);
      const capability = entry.surface?.capability;
      if (capability !== undefined && !composed("capabilities", capability)) {
        throw new Error(
          `its surface is gated on "${capability}", which no unit composed here declares. ` +
            "Declare the capability with it, or depend on the module that does.",
        );
      }
    },
  }),
  // What stored data depends on a currency (M76 T76.2): the kernel asks every
  // known unit's checks before a currency is deactivated or rescaled. A check
  // is its contributing unit's, so a refusal names whose data holds the money.
  currencyUses: spec<CurrencyUse>({
    slot: "currencyUses",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertCurrencyUse(entry),
    check: (_entries, units) => {
      for (const unit of units) {
        for (const use of unit.contributes.currencyUses ?? []) {
          if (useUnit(use.key) !== unit.id) {
            throw new Error(
              `"${unit.id}" contributes the currency use "${use.key}", whose key names ` +
                `"${useUnit(use.key)}". A check is keyed by the unit whose data it reads.`,
            );
          }
        }
      }
    },
  }),
  // The facts a unit states, and the reactions to them (M76 T76.3). An event
  // is keyed for the unit that owns the fact; a handler is keyed for the unit
  // that contributes it, and reacts to an event its unit may reach.
  domainEvents: spec<DomainEvent>({
    slot: "domainEvents",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertDomainEvent(entry),
    check: (entries, units) => {
      assertReplacements("domain event", entries, (event) => event.key);
      for (const unit of units) {
        for (const event of unit.contributes.domainEvents ?? []) {
          if (eventUnit(event.key) !== unit.id) {
            throw new Error(
              `"${unit.id}" defines the event "${event.key}", whose key names ` +
                `"${eventUnit(event.key)}". An event is keyed for the unit that owns the fact.`,
            );
          }
        }
      }
    },
  }),
  // The kinds of stream a unit publishes on (M81 T81.2), each keyed for the
  // unit that owns it: two units declaring one key do not compose.
  streamKinds: spec<AnyStreamKind>({
    slot: "streamKinds",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertStreamKind(entry),
    check: (_entries, units) => {
      for (const unit of units) {
        for (const kind of unit.contributes.streamKinds ?? []) {
          if (streamKindUnit(kind.key) !== unit.id) {
            throw new Error(
              `"${unit.id}" declares the stream kind "${kind.key}", whose key names ` +
                `"${streamKindUnit(kind.key)}". A kind is keyed for the unit that publishes on it.`,
            );
          }
        }
      }
    },
  }),
  // Who connects and is not a user (D-011 K3), keyed for the unit that mints
  // their tickets: two units declaring one type do not compose.
  realtimePrincipals: spec<RealtimePrincipalType>({
    slot: "realtimePrincipals",
    keyOf: (entry) => entry.type,
    validate: (entry) => assertPrincipalType(entry),
    check: (_entries, units) => {
      for (const unit of units) {
        for (const entry of unit.contributes.realtimePrincipals ?? []) {
          if (principalTypeUnit(entry.type) !== unit.id) {
            throw new Error(
              `"${unit.id}" declares the principal type "${entry.type}", whose key names ` +
                `"${principalTypeUnit(entry.type)}". A type is keyed for the unit that mints its tickets.`,
            );
          }
        }
      }
    },
  }),
  // The systems a unit knows people through (M81 T81.11). One namespace for
  // the whole instance: an identity is `(provider, subject)`, so two units
  // declaring one key would be two systems' people under one name.
  identityProviders: spec<IdentityProvider>({
    slot: "identityProviders",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertIdentityProvider(entry),
  }),
  // The ways of reaching a person (M81 T81.15). A channel row names its
  // provider by type, so the type is one namespace for the whole instance:
  // two units declaring one would make which sends depend on their order.
  notificationChannelProviders: spec<NotificationChannelProvider>({
    slot: "notificationChannelProviders",
    keyOf: (entry) => entry.type,
    validate: (entry) => assertChannelProvider(entry),
  }),
  // What is worth recording (M81 T81.19). The kernel's are its registry's
  // values, under the names they were first written with; a module's is keyed
  // `<unit>.<subject>.<verb>` for the unit that declares it. One namespace: an
  // audit row is filtered by its action, and two units under one name would be
  // two acts nobody could tell apart.
  auditActions: spec<AuditActionDefinition>({
    slot: "auditActions",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertAuditAction(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "audit action",
        (contributes) => contributes.auditActions,
        (unit, key) =>
          unit === "kernel"
            ? isKernelAuditAction(key)
            : isModuleAuditActionKey(key) && auditActionUnit(key) === unit,
        "The kernel's are the values of `AuditAction`; a module's is `<unit>.<subject>.<verb>`.",
      ),
  }),
  // What a service client can be given leave to do (M81 T81.13), each keyed
  // `<unit>:<verb>` for the unit that declares it. One namespace: a client's
  // row holds the key, and two units under one would be one grant for two
  // different leaves.
  clientScopes: spec<ClientScope>({
    slot: "clientScopes",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertClientScope(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "client scope",
        (contributes) => contributes.clientScopes,
        (unit, key) => clientScopeUnit(key) === unit,
        "A scope is `<unit>:<verb>`, and the unit is the one that declares it.",
      ),
  }),
  // Who a broadcast can be sent to (M81 T81.17). The kernel's are bare words;
  // a module's is `<unit>.<name>` for the unit that declares it. One
  // namespace: a broadcast's row holds the key, and two units under one would
  // be one name for two different sets of people.
  broadcastAudiences: spec<DeclaredBroadcastAudience>({
    slot: "broadcastAudiences",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertBroadcastAudience(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "broadcast audience",
        (contributes) => contributes.broadcastAudiences,
        (unit, key) => broadcastAudienceUnit(key) === (unit === "kernel" ? null : unit),
      ),
  }),
  // The rules a file is accepted under, and what an upload may be for (M81
  // T81.19). A policy is a row keyed by its key and an intent is the first
  // part of a stored string, so each is one namespace for the instance; a
  // module's begins with its unit's id.
  uploadPolicies: spec<UploadPolicyDefinition>({
    slot: "uploadPolicies",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertUploadPolicy(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "upload policy",
        (contributes) => contributes.uploadPolicies,
        (unit, key) =>
          unit === "kernel"
            ? KERNEL_UPLOAD_POLICIES.some((policy) => policy.key === key)
            : key.startsWith(`${unit}_`) && key.length > unit.length + 1,
        "A module's is `<unit>_<name>`.",
      ),
  }),
  assetIntents: spec<AssetIntentDefinition>({
    slot: "assetIntents",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertAssetIntent(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "asset intent",
        (contributes) => contributes.assetIntents,
        (unit, key) =>
          unit === "kernel"
            ? KERNEL_ASSET_INTENTS.some((intent) => intent.key === key)
            : key.startsWith(`${unit}_`) && key.length > unit.length + 1,
        "A module's is `<unit>_<record>`.",
      ),
  }),
  // A unit's part of a merge of two accounts (M81 T81.12). A step is keyed
  // for the unit that contributes it, and a model's `merge: { step }` names a
  // step some unit here contributes: a decision that names nobody's step would
  // leave its rows with an account that no longer exists, in silence.
  accountMergeSteps: spec<AccountMergeStep>({
    slot: "accountMergeSteps",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertAccountMergeStep(entry),
    check: (_entries, units, known) => {
      assertKeyedForItsUnit(
        units,
        "account merge step",
        (contributes) => contributes.accountMergeSteps,
        (unit, key) => mergeStepUnit(key) === unit,
        "A step is `<unit>.<name>`, for the unit that contributes it.",
      );
      // Over the units the process knows, as the plan is: a merge runs the
      // steps of a module that is off (`knownMergeSteps`).
      const contributed = new Set(
        known.flatMap((unit) => unit.contributes.accountMergeSteps ?? []).map((step) => step.key),
      );
      const unknown = [...buildMergePlan(modelsDeclaredBy(known)).stepKeys]
        .filter(([key]) => !contributed.has(key))
        .map(([key, models]) => `"${key}" (named by ${models.join(", ")})`)
        .sort();
      if (unknown.length > 0) {
        throw new Error(
          `No unit contributes the account merge step(s) ${unknown.join(", ")}. A model that ` +
            "hands its rows to a step names one that runs.",
        );
      }
    },
  }),
  // What a unit says about a person beside their account (#222), answered under
  // its key, which is the unit's own.
  personSummaries: spec<PersonSummary>({
    slot: "personSummaries",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertPersonSummary(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "person summary",
        (contributes) => contributes.personSummaries,
        (unit, key) => key.startsWith(`${unit}.`),
        "A summary is `<unit>.<name>`, for the unit that contributes it.",
      ),
  }),
  // What ties a person to an organisation in a unit's records: who an operator
  // acting in one sees.
  personRelations: spec<PersonRelation>({
    slot: "personRelations",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertPersonRelation(entry),
    check: (_entries, units) =>
      assertKeyedForItsUnit(
        units,
        "person relation",
        (contributes) => contributes.personRelations,
        (unit, key) => key.startsWith(`${unit}.`),
        "A relation is `<unit>.<name>`, for the unit that contributes it.",
      ),
  }),
  // What a unit takes away before a document goes when a postponed erasure is
  // carried out (B8). Read from the known units, not only the composed ones
  // (`erasureDischargeSteps`).
  erasureDischargeSteps: spec<ErasureDischargeStep>({
    slot: "erasureDischargeSteps",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineErasureDischargeStep(entry),
  }),
  // What a unit does when a person is erased, beyond the map (#182 C12). Read
  // from the known units, not only the composed ones (`accountErasureSteps`).
  accountErasureSteps: spec<AccountErasureStep>({
    slot: "accountErasureSteps",
    keyOf: (entry) => entry.key,
    validate: (entry) => defineAccountErasureStep(entry),
  }),
  // The sections of a person's copy a unit renders from its own tables (#182).
  // Read from the known units, not only the composed ones
  // (`exportSectionBuilders`); one builder per section, by its key.
  exportSectionBuilders: spec<ExportSectionBuilder>({
    slot: "exportSectionBuilders",
    keyOf: (entry) => entry.section,
    validate: (entry) => defineExportSectionBuilder(entry),
  }),
  eventHandlers: spec<EventHandler>({
    slot: "eventHandlers",
    keyOf: (entry) => entry.key,
    validate: (entry) => assertEventHandler(entry),
    // An event of a module that is off is not composed here, and its handler
    // is held as it was written: it runs for nothing either way.
    route: (entry, composed) =>
      routed(entry, "event", composed("domainEvents", entry.event) as PointLifecycle | undefined),
    check: (_entries, units, known) => assertEventHandlers(units, known),
  }),
  // A recipe's vocabulary (M76 D76.9): the definitions its kinds share, how a
  // row a recipe wrote is read back and taken back, then the kinds, checked
  // against both. Each rule reads every unit the process knows, as a recipe is
  // validated against every one, enabled or not.
  recipeSchemaDefs: spec<RecipeSchemaDef>({
    slot: "recipeSchemaDefs",
    keyOf: (entry) => entry.name,
    validate: (entry) => defineRecipeSchemaDef(entry),
    check: (_entries, units, known) => assertRecipeSchemaDefs(units, known),
  }),
  recipeRecords: spec<RecordSpec>({
    slot: "recipeRecords",
    keyOf: (entry) => entry.model,
    validate: (entry) => defineRecordSpec(entry),
    check: (_entries, units, known) => assertRecipeRecords(units, known),
  }),
  recipeStepKinds: spec<StepKind>({
    slot: "recipeStepKinds",
    keyOf: (entry) => entry.kind,
    validate: (entry) => defineStepKind(entry),
    check: (_entries, units, known) => assertRecipeStepKinds(units, known),
  }),
  // The recipes the units ship (M71 T71.9), after the vocabulary they are
  // written in: each is validated where the units are composed (S1, M76
  // D76.9), and an id shipped twice is refused naming both units.
  recipes: spec<object>({
    slot: "recipes",
    keyOf: (entry) => String((entry as { id?: unknown }).id),
    validate: (entry) => {
      if (typeof (entry as { id?: unknown }).id !== "string") {
        throw new Error("it has no id: a recipe is named by its `id`.");
      }
    },
    check: (_entries, units, known) => assertShippedRecipes(units, known),
  }),
};

/**
 * What an exporter, an importer or a report is checked against: the models of
 * every unit the process knows, running or not (M76 D76.4). A module's table
 * outlives its switch, and commerce's customer export reads engagement's
 * newsletter rows whether engagement runs or not. Built once per set of known
 * units.
 */
export interface DataGovernance extends ExporterGovernance {
  /** Does the model carry a change history? */
  readonly tracked: (model: string) => boolean;
}

const governanceByKnown = new WeakMap<readonly object[], DataGovernance>();

export function governanceOf(
  known: readonly Pick<CompositionUnit, "id" | "contributes">[],
): DataGovernance {
  let governance = governanceByKnown.get(known);
  if (!governance) {
    const owned = modelsDeclaredBy(known);
    const scope = buildTableScope(owned);
    const personal = buildPersonalData(owned);
    const tracked = new Set(Object.values(buildTrackedModels(owned)).map((entry) => entry.model));
    governance = Object.freeze({
      scoped: (model: string) => Object.hasOwn(scope, model),
      classify: (model: string) => (Object.hasOwn(personal, model) ? personal[model] : undefined),
      tracked: (model: string) => tracked.has(model),
    });
    governanceByKnown.set(known, governance);
  }
  return governance;
}

/**
 * Every entry a unit contributes to an opened list is keyed for that unit (M81
 * T81.19): the kernel's keep the names they had before the list was opened,
 * and a module's carries its unit's id, so a module cannot declare a key that
 * reads as the kernel's or as another module's.
 */
function assertKeyedForItsUnit<T extends { readonly key: string }>(
  units: readonly Pick<CompositionUnit, "id" | "contributes">[],
  what: string,
  entriesOf: (contributes: CompositionUnit["contributes"]) => readonly T[] | undefined,
  keyedFor: (unit: string, key: string) => boolean,
  shape = "The kernel's are bare words; a module's is `<unit>.<name>`.",
): void {
  for (const unit of units) {
    for (const entry of entriesOf(unit.contributes) ?? []) {
      if (!keyedFor(unit.id, entry.key)) {
        throw new Error(
          `"${unit.id}" declares the ${what} "${entry.key}", which is not keyed for it. ${shape}`,
        );
      }
    }
  }
}

/** Run `rule` over each entry a unit contributes to `slot`, naming the unit when it refuses. */
function eachContributed<T extends { readonly key: string }>(
  units: readonly Pick<CompositionUnit, "id" | "contributes">[],
  slot: SlotName,
  entriesOf: (contributes: CompositionUnit["contributes"]) => readonly T[] | undefined,
  rule: (entry: T) => void,
): void {
  for (const unit of units) {
    for (const entry of entriesOf(unit.contributes) ?? []) {
      try {
        rule(entry);
      } catch (error) {
        throw new Error(
          `"${unit.id}" contributes "${entry.key}" to ${slot}, which its registry refuses: ` +
            (error as Error).message,
          { cause: error },
        );
      }
    }
  }
}

/** A typed spec, stored as the record's `SlotSpec<unknown>`. */
/**
 * `entry`, naming the replacement of the deprecated point it names where that
 * point names one (M76 T76.7): the old point's contributions are the new
 * one's, and the entry as it was written is left alone.
 */
function routed<T extends object>(entry: T, field: keyof T, point: PointLifecycle | undefined): T {
  if (!point || stabilityOf(point) !== "deprecated" || point.replacement === undefined) {
    return entry;
  }
  return Object.freeze({ ...entry, [field]: point.replacement });
}

function spec<T>(typed: SlotSpec<T>): SlotSpec<unknown> {
  return typed;
}

const bySelection = new WeakMap<readonly CompositionUnit[], Composition>();
const byKnown = new WeakMap<
  readonly CompositionUnit[],
  WeakMap<readonly CompositionUnit[], Composition>
>();

/** The same units, in the same order. */
function sameUnits(a: readonly CompositionUnit[], b: readonly CompositionUnit[]): boolean {
  return a.length === b.length && a.every((unit, index) => unit === b[index]);
}

/**
 * Compose every open slot for these units: the kernel, then the enabled
 * modules in dependency order. Once per selection: `buildApp` and
 * `startWorker` each compose theirs at boot, so a refused entry stops the
 * process before it serves anything.
 *
 * `known` is every unit the process knows, enabled or not, in the same
 * dependency order (M76 D76.4): composed in turn, and carried as the
 * composition's `known`, so a registry with no list of its own can answer
 * "every entry the core defines" without a module running. Where it holds
 * no unit the enabled ones do not, the composition is its own.
 */
export function composeUnits(
  units: readonly CompositionUnit[],
  known?: readonly CompositionUnit[],
): Composition {
  if (!known || known === units || sameUnits(known, units)) return composeSlots(units);
  const outside = units.filter((unit) => !known.includes(unit)).map((unit) => unit.id);
  if (outside.length > 0) {
    throw new Error(`The enabled units ${outside.join(", ")} are not among the known units.`);
  }
  let forUnits = byKnown.get(units);
  if (!forUnits) {
    forUnits = new WeakMap();
    byKnown.set(units, forUnits);
  }
  const cached = forUnits.get(known);
  if (cached) return cached;
  const enabled = composeSlots(units, known);
  const composition: Composition = Object.freeze({
    slot: <T>(name: SlotName) => enabled.slot<T>(name),
    features: enabled.features,
    known: composeSlots(known),
  });
  forUnits.set(known, composition);
  return composition;
}

/** Every open slot for these units, composed once per array of them. */
function composeSlots(
  units: readonly CompositionUnit[],
  known: readonly CompositionUnit[] = units,
): Composition {
  // Enabled units composed beside known ones are cached with them, by
  // `composeUnits`: a slot's check may read the known units.
  const cached = known === units ? bySelection.get(units) : undefined;
  if (cached) return cached;
  const slots = new Map<SlotName, ComposedSlot<unknown>>();
  const byKey = new Map<SlotName, ReadonlyMap<string, unknown>>();
  const composed: ComposedLookup = (slot, key) => {
    const keyed = byKey.get(slot);
    if (!keyed) throw new Error(`"${slot}" is read before it is composed; declare it earlier.`);
    return keyed.get(key);
  };
  const feeding = slotRoutes(units, known);
  for (const [slot, slotSpec] of Object.entries(SLOT_SPECS) as [SlotName, SlotSpec<unknown>][]) {
    const owned = composeRegistry(slotSpec, feeding(slot), composed, known);
    slots.set(slot, Object.freeze({ owned, entries: Object.freeze(owned.map((o) => o.entry)) }));
    byKey.set(slot, new Map(owned.map((o) => [slotSpec.keyOf(o.entry), o.entry])));
  }
  // The slots the known units declare for their own domains (M76 D76.8), in
  // the order they declare them. One whose unit is known here and not
  // composed holds nothing: a contribution to it is left out, as a disabled
  // module's entries are.
  const composedIds = new Set(units.map((unit) => unit.id));
  const declaredBy = new Map<string, string>();
  for (const unit of known) {
    for (const declared of unit.contributes.slots ?? []) {
      const first = declaredBy.get(declared.slot);
      if (first !== undefined || slots.has(declared.slot)) {
        throw new Error(
          `The slot "${declared.slot}" is declared by "${unit.id}" and ` +
            `${first !== undefined ? `by "${first}"` : "by the kernel"}. A slot has one owner.`,
        );
      }
      declaredBy.set(declared.slot, unit.id);
      const owned = composedIds.has(unit.id)
        ? composeRegistry(declared, feeding(declared.slot), composed, known)
        : Object.freeze([]);
      slots.set(
        declared.slot,
        Object.freeze({ owned, entries: Object.freeze(owned.map((o) => o.entry)) }),
      );
      byKey.set(declared.slot, new Map(owned.map((o) => [declared.keyOf(o.entry), o.entry])));
    }
  }
  // Every contribution names a slot declared here. A typo, a slot still
  // planned, or a slot of a unit this process does not know is refused
  // rather than contributing nothing and saying nothing.
  for (const unit of units) {
    for (const key of Object.keys(unit.contributes)) {
      if (key === "referenceData" || slots.has(key as SlotName)) continue;
      throw new Error(
        `"${unit.id}" contributes to "${key}", which no unit known here declares. The open ` +
          "slots are the kernel's and those its modules declare (docs/extension-points.md); a " +
          "module that fills another module's slot depends on it.",
      );
    }
  }
  const composition: Composition = Object.freeze({
    slot<T>(name: SlotName): ComposedSlot<T> {
      const composed = slots.get(name);
      if (!composed) throw new Error(`"${name}" is not an open extension point.`);
      return composed as ComposedSlot<T>;
    },
    features: Object.freeze(units.flatMap((unit) => unit.features)),
  });
  if (known === units) bySelection.set(units, composition);
  return composition;
}

/** The lifecycle of every slot the known units have, the kernel's and the ones they declare. */
function slotLifecycles(
  known: readonly Pick<CompositionUnit, "id" | "contributes">[],
): ReadonlyMap<string, PointLifecycle> {
  return new Map<string, PointLifecycle>([
    ...SLOT_CATALOGUE.filter((row) => row.status === "open").map((row) => [row.slot, row] as const),
    ...known.flatMap((unit) =>
      (unit.contributes.slots ?? []).map((declared) => [declared.slot, declared.info] as const),
    ),
  ]);
}

/**
 * The units each slot is composed from (M76 T76.7). Where no slot is deprecated
 * to another, the units as they are. Otherwise a slot that replaces a
 * deprecated one is fed that slot's entries after its own, unit by unit, and
 * the deprecated slot is left holding none: what was contributed to the old
 * name is in the new registry, held to the new registry's rules.
 */
function slotRoutes(
  units: readonly CompositionUnit[],
  known: readonly CompositionUnit[],
): (slot: string) => readonly CompositionUnit[] {
  const lifecycles = slotLifecycles(known);
  const into = new Map<string, string[]>();
  for (const [slot, lifecycle] of lifecycles) {
    assertLifecycle(`The slot "${slot}"`, lifecycle);
    if (lifecycle.replacement === undefined) continue;
    const target = lifecycles.get(lifecycle.replacement);
    if (lifecycle.replacement === slot || !target || stabilityOf(target) === "deprecated") {
      throw new Error(
        `The slot "${slot}" names the replacement "${lifecycle.replacement}", which is not ` +
          "another open slot that stays.",
      );
    }
    into.set(lifecycle.replacement, [...(into.get(lifecycle.replacement) ?? []), slot]);
  }
  if (into.size === 0) return () => units;
  const drained = new Set([...into.values()].flat());
  type Lists = Readonly<Record<string, readonly unknown[] | undefined>>;
  return (slot) => {
    const from = into.get(slot);
    if (!from && !drained.has(slot)) return units;
    return units.map((unit) => {
      const lists = unit.contributes as Lists;
      const entries = from
        ? [...(lists[slot] ?? []), ...from.flatMap((old) => lists[old] ?? [])]
        : [];
      return { ...unit, contributes: { ...unit.contributes, [slot]: entries } };
    });
  };
}

/** A row of the catalogue, with the unit that declares the slot. */
export interface CataloguedSlot extends SlotInfo {
  readonly declaredBy: string;
}

/**
 * Every extension point the composition knows (M76 D76.8): the kernel's
 * (`SLOT_CATALOGUE`), then the slots each known unit declares, in the order
 * they are declared. What `docs/extension-points.md` and the instance's
 * `/admin/system/extension-points` list.
 */
export function slotCatalogue(composition: Composition): readonly CataloguedSlot[] {
  const declared = (composition.known ?? composition).slot<DeclaredSlot>("slots").owned;
  return [
    ...SLOT_CATALOGUE.map((row) => ({ ...row, declaredBy: "kernel" })),
    ...declared.map(({ owner, entry }) => ({
      slot: entry.slot,
      status: "open" as const,
      ...entry.info,
      declaredBy: owner,
    })),
  ];
}

/** How a slot's entries are keyed and checked: the kernel's, or a known unit's. */
export function slotSpecOf(composition: Composition, slot: string): SlotSpec<unknown> | undefined {
  if (Object.hasOwn(SLOT_SPECS, slot)) return SLOT_SPECS[slot as KernelSlotName];
  return (composition.known ?? composition)
    .slot<DeclaredSlot>("slots")
    .entries.find((declared) => declared.slot === slot);
}
