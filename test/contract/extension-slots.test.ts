import { deliver } from "../../src/services/events/dispatch.js";
import { emit } from "../../src/services/events/emit.js";
import { realtimeApi } from "../../src/services/realtime/api.js";
import { declaredIdentityProvider } from "../../src/services/identity/registry.js";
import { declaredPrincipalType } from "../../src/services/realtime/principals.js";
import { summariesForPerson } from "../../src/services/user/person-summary.js";
import { isPersonOf } from "../../src/services/user/person-reach.js";
import { knownMergeSteps } from "../../src/services/account/merge/registry.js";
import { declaredClientScope } from "../../src/services/clients/registry.js";
import { declaredBroadcastAudience } from "../../src/services/notifications/broadcasts/registry.js";
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "bullmq";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { syncReferenceData } from "../../src/data/reference/sync.js";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { bustLocaleConfigCache } from "../../src/lib/cache/locale-cache.js";
import {
  notificationDeliveryQueue,
  notificationReminderQueue,
} from "../../src/lib/queue/queues.js";
import { processNotificationDelivery } from "../../src/lib/queue/workers/notification-delivery.worker.js";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits, slotCatalogue } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { selectModules, type ModuleChoice } from "../../src/modules/selection.js";
import { applyRecipe } from "../../src/recipes/engine.js";
import { buildRecipeRegistry } from "../../src/recipes/registry.js";
import type { Recipe } from "../../src/recipes/types.js";
import { validateRecipe } from "../../src/recipes/validate.js";
import { resolveProviderFor } from "../../src/services/automation/provider-config.service.js";
import type { ProviderPurpose } from "../../src/services/automation/usage.service.js";
import {
  notify,
  type NotificationDeliveryJobData,
} from "../../src/services/notifications/notify.js";
import { scanDueReminders } from "../../src/services/notifications/reminders/scheduler.js";
import { transitionOrder } from "../../src/services/order/workflow/transition.service.js";
import { bustWorkflowCache } from "../../src/services/order/workflow/workflow.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { deleteOrganization } from "../../src/services/organization/organization-admin.service.js";
import { dischargeDueErasures } from "../../src/services/privacy/deferred-erasure.service.js";
import { buildExportBundle } from "../../src/services/privacy/export-bundle.js";
import { softDeleteUserIfAllowed } from "../../src/repositories/user/user.repository.js";
import { invalidateReportDataset } from "../../src/services/reports/report-cache.js";
import { assembleSitemapUrls } from "../../src/services/seo/sitemap/assemble.js";
import { defineValueFilter } from "../../src/services/value-filters/define.js";
import { recordAudit } from "../../src/services/audit/audit.service.js";
import { defineDashboardWidget } from "../../src/services/dashboard/widgets/define.js";
import { assetIntent } from "../../src/services/media/asset-intent.js";
import { defineReport } from "../../src/services/reports/define.js";
import type { ReportDefinition } from "../../src/services/reports/types.js";
import { defineStrategy } from "../../src/services/strategies/define.js";
import { strategyFor } from "../../src/services/strategies/registry.js";
import { defineDecorator } from "../../src/services/decoration/define.js";
import { decorated } from "../../src/services/decoration/registry.js";
import { applyValueFilters } from "../../src/services/value-filters/registry.js";
import { SAMPLE_MODELS } from "../fixtures/modules/sample/models.js";
import {
  SAMPLE_BADGE_COUNT,
  SAMPLE_CAPABILITY,
  SAMPLE_CONTRIBUTIONS,
  SAMPLE_DELETED_ORGANIZATIONS,
  SAMPLE_DISCHARGED_DOCUMENTS,
  SAMPLE_ERASED_ACCOUNTS,
  SAMPLE_CURRENCY,
  SAMPLE_EVENT_EFFECTS,
  sampleProbeHandler,
  sampleProbeRecorded,
  sampleProbeStream,
  sampleIdentityProvider,
  samplePrincipal,
  sampleMergeStep,
  samplePersonSummary,
  sampleChannelProvider,
  sampleAssetIntent,
  sampleAuditAction,
  sampleClientScope,
  sampleBroadcastAudience,
  sampleReportCategory,
  sampleReportDataset,
  sampleUploadPolicy,
  sampleWidgetCategory,
  SAMPLE_GREETERS,
  SAMPLE_LABEL,
  SAMPLE_EVENT,
  SAMPLE_PROBE_ROW,
  SAMPLE_HIT,
  SAMPLE_RECIPE_USER,
  SAMPLE_REMINDER_TRIGGER,
  SAMPLE_SCORE,
  SAMPLE_SETTING,
  SAMPLE_SITEMAP_PATH,
  sampleAssist,
  sampleBulkAction,
  sampleExporter,
  sampleImporter,
  sampleNav,
  sampleNavItem,
  samplePanel,
  samplePreference,
  sampleReport,
  sampleSearch,
  sampleTouched,
  sampleWidget,
} from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { asAdmin, asDeveloper, asUser } from "../helpers/actors.js";
import { setFeature } from "../helpers/features.js";
import { makePendingErasure } from "../helpers/fiscal.js";
import {
  prisma,
  resetDatabase,
  seedClaimWorkflowForTest,
  seedOrderWorkflowForTest,
} from "../helpers/db.js";

/**
 * Every extension slot, filled from outside the core and read where the core
 * reads it (M72 T72.10).
 *
 * `test/fixtures/modules/sample/` is a module that is not in `src/`, and it
 * contributes one entry to every slot a module can fill. Each is observed at
 * its point of use through the running app, or through the service that
 * reads it where no route does: the sidebar shows the sample's group, the
 * search runs its provider, a report runs, a notification reaches an inbox, a
 * guard refuses a transition, the webhook finds its gateway, its capability
 * guards its route, and its messages answer in English and Persian. The same
 * observation made against the same modules without the sample finds nothing:
 * each case below runs on both sides.
 *
 * This is the test M77 runs against a real project: what a module outside the
 * core can reach, stated as what the core does with it.
 */

const THIS_FILE = "test/contract/extension-slots.test.ts";
const FIRST_PARTY = ["content", "commerce", "engagement"] as const;

interface Side {
  readonly name: "with the sample" | "without it";
  readonly modules: ModuleChoice;
  readonly composition: Composition;
  app: FastifyInstance;
}

const WITH: Side = {
  name: "with the sample",
  modules: [...FIRST_PARTY, sampleModule],
  composition: composeUnits(selectModules([...FIRST_PARTY, sampleModule]).units),
  app: undefined as never,
};
const WITHOUT: Side = {
  name: "without it",
  modules: [...FIRST_PARTY],
  composition: composeUnits(selectModules([...FIRST_PARTY]).units),
  app: undefined as never,
};

const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET;

beforeAll(async () => {
  // Armed, so a webhook's answer tells a gateway it found (401, the signature
  // refused) from one it did not (404).
  process.env.PAYMENT_WEBHOOK_SECRET = "whsec_extension_slots";
  WITH.app = await buildApp({ modules: WITH.modules });
  WITHOUT.app = await buildApp({ modules: WITHOUT.modules });
  await Promise.all([WITH.app.ready(), WITHOUT.app.ready()]);
});
afterAll(async () => {
  await WITH.app?.close();
  await WITHOUT.app?.close();
  await Promise.all([
    notificationDeliveryQueue.obliterate({ force: true }),
    notificationReminderQueue.obliterate({ force: true }),
  ]);
  await resetDatabase();
  if (WEBHOOK_SECRET === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;
  else process.env.PAYMENT_WEBHOOK_SECRET = WEBHOOK_SECRET;
});
beforeEach(async () => {
  await resetDatabase();
  await Promise.all([
    notificationDeliveryQueue.obliterate({ force: true }),
    notificationReminderQueue.obliterate({ force: true }),
    invalidateReportDataset(ROOT_ORGANIZATION_ID, "notifications"),
  ]);
  sampleTouched.length = 0;
});

// --- how each side is asked ------------------------------------------------------

const inSide = <T>(side: Side, fn: () => T): T => runInComposition(side.composition, fn);

async function request(
  side: Side,
  method: "GET" | "POST" | "PATCH",
  url: string,
  options: { cookie?: string; payload?: object; headers?: Record<string, string> } = {},
) {
  return side.app.inject({
    method,
    url,
    headers: { ...(options.cookie ? { cookie: options.cookie } : {}), ...options.headers },
    ...(options.payload ? { payload: options.payload } : {}),
  });
}

/** GET as an operator holding every core capability, and the JSON when it answered 200. */
async function operatorGet<T>(side: Side, url: string): Promise<T | undefined> {
  const res = await request(side, "GET", url, { cookie: (await asDeveloper(side.app)).cookie });
  return res.statusCode === 200 ? (res.json() as T) : undefined;
}

const keysOf = (list: readonly { key: string }[] | undefined) => (list ?? []).map((e) => e.key);

async function drainDeliveries(side: Side): Promise<void> {
  const jobs = await notificationDeliveryQueue.getJobs(["waiting", "delayed", "prioritized"]);
  for (const job of jobs) {
    await inSide(side, () => processNotificationDelivery(job as Job<NotificationDeliveryJobData>));
  }
}

async function paidOrder() {
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const piece = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Piece",
      slug: "sample-piece",
      status: "PUBLISHED",
      data: { price_cents: 1000, availability: "in_stock" },
    },
  });
  return prisma.order.create({
    data: {
      orderNumber: "SAMPLE-1",
      email: "buyer@example.test",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 820,
      vatCents: 180,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      stateKey: "paid",
      paymentStatus: "PAID",
      lines: { create: [{ productEntryId: piece.id, title: "Piece", unitPriceCents: 1000 }] },
    },
  });
}

const providerRow = (purpose: ProviderPurpose, providerKey: string) =>
  prisma.automationProvider.create({
    data: {
      key: `sample-${purpose}`,
      name: `Sample ${purpose}`,
      providerKey,
      purpose,
      enabled: true,
      settings: {},
    },
  });

/**
 * Whether a module contributing `contributes` composes with this side's modules:
 * how a declared extension point is observed, since what uses it is a
 * contribution that names it (M76). Only "no unit declares it" is a `false`.
 */
function composesWith(side: Side, contributes: Contributions): boolean {
  const naming = defineModule({
    id: "probe_scorer",
    label: "Naming",
    description: "Contributes entries that name the sample's extension points.",
    contributes,
  });
  try {
    composeUnits(selectModules([...side.modules, naming]).units);
    return true;
  } catch (error) {
    if (/which no unit composed here declares/.test(String(error))) return false;
    throw error;
  }
}

// --- each slot, observed where the core reads it ---------------------------------

/** A recipe with one optional step of the sample's kind. */
const greeting = (value: string): Recipe => ({
  schemaVersion: 1,
  id: "sample-greeting",
  version: "1.0.0",
  title: "The sample's greeting",
  steps: [{ key: "greet", kind: "sample.greeting", optional: true, data: { value } }],
});

/** A report of the probe module's, naming the sample's dataset or category (M81 T81.19). */
const probeReport = (changes: Partial<ReportDefinition>): ReportDefinition =>
  defineReport({
    key: "probe_scorer.report",
    label: "Probe report",
    category: "operations",
    permission: "audit.report",
    filterSchema: { type: "object", properties: {}, additionalProperties: false },
    defaultRangeDays: 30,
    granularities: ["month"],
    cachePolicy: { dataset: "notifications", openPeriodTtlSeconds: 60 },
    scope: { kind: "unscoped", reason: "a constant, the same for every organisation" },
    columns: [{ key: "probes", label: "Probes", type: "integer" }],
    run: () => Promise.resolve({ rows: [{ probes: 1 }] }),
    ...changes,
  });

type Observation = (side: Side) => Promise<boolean>;

/**
 * One per slot a module can fill: whether the sample's entry is there, at the
 * point of use. `true` on the sample's side, `false` on the other.
 */
const OBSERVE: Record<string, Observation> = {
  // Synced on install and upgrade while its module is enabled; then an ordinary setting.
  referenceData: async (side) => {
    try {
      await syncReferenceData(prisma, { modules: side.modules, only: ["sample.settings"] });
    } catch (error) {
      if (/No enabled unit contributes reference data/.test(String(error))) return false;
      throw error;
    }
    const setting = await operatorGet<{ setting: { value: unknown } }>(
      side,
      `/admin/settings/${SAMPLE_SETTING}`,
    );
    return setting?.setting.value === "hello";
  },

  // A kind from outside the core (M76 D76.9), applied by the engine where the
  // sample is known; where it is not, no unit contributes it, so the optional
  // step is skipped and its data is never handed to code.
  recipeStepKinds: async (side) => {
    try {
      await syncReferenceData(prisma, { modules: side.modules, only: ["sample.settings"] });
    } catch (error) {
      if (!/No enabled unit contributes reference data/.test(String(error))) throw error;
    }
    await inSide(side, () =>
      applyRecipe(greeting("hello from a recipe"), { modules: side.modules }),
    );
    const row = await prisma.setting.findUnique({ where: { key: SAMPLE_SETTING } });
    return row?.value === "hello from a recipe";
  },

  // A definition from outside the core is what the sample's kind's data is
  // validated against: a greeting longer than it allows is refused there.
  recipeSchemaDefs: (side) =>
    Promise.resolve(
      inSide(side, () => {
        const checked = validateRecipe(greeting("x".repeat(41)));
        return !checked.ok && checked.problems.some((p) => p.path === "/steps/0/data/value");
      }),
    ),

  // Shipped with its module and applied by the engine, with the module enabled.
  recipes: async (side) => {
    const shipped = buildRecipeRegistry(selectModules(side.modules).units).get("sample-demo");
    if (!shipped) return false;
    await applyRecipe(shipped.recipe, { modules: side.modules });
    return (await prisma.user.count({ where: { email: SAMPLE_RECIPE_USER } })) === 1;
  },

  preferences: async (side) => {
    const user = await asUser(side.app);
    const res = await request(side, "GET", "/me/preferences", { cookie: user.cookie });
    return keysOf(res.json().preferences).includes(samplePreference.key);
  },

  // With its badge: a count the core has no list of, shown on the item (M76 T76.2).
  navGroups: async (side) => {
    const nav = await operatorGet<{
      groups: { key: string; items: { key: string; badge?: number }[] }[];
    }>(side, "/admin/navigation");
    const group = nav?.groups.find((candidate) => candidate.key === sampleNav.key);
    const item = group?.items.find((candidate) => candidate.key === "sample.probes");
    return item?.badge === SAMPLE_BADGE_COUNT;
  },

  // Placed in the kernel's People section, which the sample does not own.
  navItems: async (side) => {
    const nav = await operatorGet<{ groups: { key: string; items: { key: string }[] }[] }>(
      side,
      "/admin/navigation",
    );
    const people = nav?.groups.find((candidate) => candidate.key === "people");
    return (people?.items ?? []).some((candidate) => candidate.key === sampleNavItem.item.key);
  },

  adminSearch: async (side) => {
    const found = await operatorGet<{ groups: { provider: string }[] }>(
      side,
      `/admin/search?q=${SAMPLE_HIT}`,
    );
    return (found?.groups ?? []).some((group) => group.provider === sampleSearch.key);
  },

  // Offered on its resource, and run on the rows an operator selects.
  bulkActions: async (side) => {
    const operator = await asDeveloper(side.app);
    const listed = await request(side, "GET", "/admin/bulk/users/actions", {
      cookie: operator.cookie,
    });
    const offered = (listed.json().actions as { action: string }[]).some(
      (action) => action.action === sampleBulkAction.action,
    );
    if (!offered) return false;
    const run = await request(side, "POST", "/admin/bulk/users", {
      cookie: operator.cookie,
      payload: { action: sampleBulkAction.action, ids: [operator.id] },
    });
    return run.statusCode === 200 && sampleTouched.includes(operator.id);
  },

  dashboardWidgets: async (side) => {
    const tile = await operatorGet<{ data: { kind: string; value: number } }>(
      side,
      `/admin/dashboard/widgets/${sampleWidget.key}`,
    );
    return tile?.data.value === 42;
  },

  reports: async (side) => {
    const report = await operatorGet<{ rows: { probes: number }[] }>(
      side,
      `/admin/reports/${sampleReport.key}`,
    );
    return report?.rows[0]?.probes === 7;
  },

  exporters: async (side) => {
    const listed = await operatorGet<{ exporters: { key: string }[] }>(side, "/admin/exports");
    return keysOf(listed?.exporters).includes(sampleExporter.key);
  },

  importers: async (side) => {
    const listed = await operatorGet<{ importers: { key: string }[] }>(side, "/admin/imports");
    return keysOf(listed?.importers).includes(sampleImporter.key);
  },

  assistActions: async (side) => {
    const listed = await operatorGet<{ actions: { key: string }[] }>(side, "/admin/assist/actions");
    return keysOf(listed?.actions).includes(sampleAssist.key);
  },

  // Sent through the one notify() path, with the template the sync seeded, into an inbox.
  notificationEvents: async (side) => {
    await syncReferenceData(prisma, {
      modules: side.modules,
      only: ["notifications.events", "notifications.routes", "notifications.templates"],
    });
    await prisma.notificationChannel.create({
      data: { name: "In-app inbox", type: "INBOX", isDefault: true, isActive: true, config: {} },
    });
    const user = await prisma.user.create({ data: { email: "pinged@example.test", locale: "en" } });
    await inSide(side, () =>
      notify(SAMPLE_EVENT, { what: "the release" }, { user: user.email!, dedupeKey: "sample" }),
    );
    await drainDeliveries(side);
    const [row] = await prisma.userNotification.findMany({ where: { userId: user.id } });
    return row?.kind === SAMPLE_EVENT && row.title === "Pinged about the release";
  },

  // A profile field of the sample's type is an ordinary, writable field.
  fieldTypes: async (side) => {
    await prisma.profileFieldDefinition.create({
      data: { key: "rating", label: "Rating", type: "sample_rating" },
    });
    const user = await asUser(side.app);
    const res = await request(side, "GET", "/me/profile-fields", { cookie: user.cookie });
    const field = (res.json().fields as { key: string; unavailable: boolean }[]).find(
      (f) => f.key === "rating",
    );
    return field?.unavailable === false;
  },

  // A choice field naming the list: what the owner of the field is offered is the list's.
  fieldOptionSources: async (side) => {
    await prisma.profileFieldDefinition.create({
      data: {
        key: "grade",
        label: "Grade",
        type: "select",
        config: { optionsFrom: "sample.probe.grade" },
      },
    });
    const user = await asUser(side.app);
    const res = await request(side, "GET", "/me/profile-fields", { cookie: user.cookie });
    const field = (
      res.json().fields as { key: string; config: { options?: { value: string }[] } }[]
    ).find((f) => f.key === "grade");
    return (field?.config.options ?? []).some((option) => option.value === "gold");
  },

  contentFilters: async (side) => {
    const res = await request(side, "GET", "/content/article/filters?surface=content_list");
    return keysOf(res.json().filters).includes("sample_everything");
  },

  salePanels: async (side) => {
    await prisma.contentType.create({
      data: { key: "product", name: "Products", kind: "COLLECTION" },
    });
    const rules = await operatorGet<{ panels: { key: string; title: string }[] }>(
      side,
      "/admin/content-types/product/sale-rules",
    );
    const panel = rules?.panels.find((p) => p.key === samplePanel.key);
    return panel?.title === "Sample rules";
  },

  // A reminder whose trigger names the scanner: the scheduler asks it, and claims what it finds.
  reminderScanners: async (side) => {
    await prisma.notificationReminder.create({
      data: {
        key: "sample.probes",
        label: "Sample probes",
        trigger: SAMPLE_REMINDER_TRIGGER,
        eventKey: "account.welcome",
        offsetsMinutes: [0],
        isEnabled: true,
      },
    });
    await inSide(side, () => scanDueReminders());
    return (
      (await prisma.notificationReminderOccurrence.count({
        where: { reminderKey: "sample.probes", subjectType: "sample_probe" },
      })) === 1
    );
  },

  sitemap: async (side) => {
    const assembled = await inSide(side, () => assembleSitemapUrls());
    return assembled.urls.some((url) => url.path === SAMPLE_SITEMAP_PATH);
  },

  // Named on a transition, and it runs: the order is refused with the sample's reason.
  orderEffects: async (side) => {
    await seedOrderWorkflowForTest();
    await prisma.orderTransition.update({
      where: { key: "hand_to_courier" },
      data: { guardKeys: ["guard.sample_hold"] },
    });
    bustWorkflowCache();
    const order = await paidOrder();
    try {
      await inSide(side, () =>
        transitionOrder(order.id, "handed_to_courier", { kind: "system", reason: "test" }),
      );
      return false;
    } catch (error) {
      return (error as { messageKey?: string }).messageKey === "sample.hold";
    } finally {
      bustWorkflowCache();
    }
  },

  // Named on a stored claim transition: the boot holds every stored key to the composition.
  claimEffects: async (side) => {
    await seedClaimWorkflowForTest();
    await prisma.claimTransition.update({
      where: { key: "receive_goods" },
      data: { guardKeys: { push: "guard.sample_check" } },
    });
    const app = await buildApp({ modules: side.modules, verifyStoredData: true });
    try {
      await app.ready();
      return true;
    } catch (error) {
      if (/guard\.sample_check/.test(String(error))) return false;
      throw error;
    } finally {
      await app.close();
    }
  },

  // A webhook resolves its gateway from the composition: 401 is found and refused, 404 is not found.
  paymentProviders: async (side) => {
    const res = await request(side, "POST", "/webhooks/payment/sample_pay", {
      headers: { "content-type": "application/json", "x-signature": "not-a-signature" },
      payload: {},
    });
    return res.statusCode === 401;
  },

  shippingProviders: async (side) => {
    const carriers = await operatorGet<{ providers: string[] }>(side, "/admin/shipping/carriers");
    return (carriers?.providers ?? []).includes("sample_carrier");
  },

  // A method whose rules name the sample's type is accepted; an unknown type is refused.
  shippingRules: async (side) => {
    const res = await request(side, "POST", "/admin/shipping/methods", {
      cookie: (await asDeveloper(side.app)).cookie,
      payload: { key: "sample", title: "Sample", rules: [{ type: "sample_gate", config: {} }] },
    });
    return res.statusCode === 201;
  },

  couponRules: async (side) => {
    const res = await request(side, "POST", "/admin/coupons", {
      cookie: (await asDeveloper(side.app)).cookie,
      payload: { code: "SAMPLE", rules: [{ type: "SAMPLE_GATE", config: {} }] },
    });
    return res.statusCode === 201;
  },

  // A configured provider row resolves to its adapter only where the adapter is composed.
  translationProviders: async (side) => {
    await providerRow("translation", "sample_mt");
    return (
      (await inSide(side, () => resolveProviderFor("translation")))?.providerKey === "sample_mt"
    );
  },
  generationProviders: async (side) => {
    await providerRow("assist", "sample_gen");
    return (await inSide(side, () => resolveProviderFor("assist")))?.providerKey === "sample_gen";
  },
  visionProviders: async (side) => {
    await providerRow("vision", "sample_eye");
    return (await inSide(side, () => resolveProviderFor("vision")))?.providerKey === "sample_eye";
  },

  // Granted to the roles it names by the sync, and the guard that checks it lets them through.
  capabilities: async (side) => {
    await syncReferenceData(prisma, { modules: side.modules, only: ["authz.system-roles"] });
    const admin = await asAdmin(side.app);
    const catalogue = await request(side, "GET", "/admin/roles/capabilities", {
      cookie: admin.cookie,
    });
    const declared = (catalogue.json().capabilities as { key: string; owner: string }[]).find(
      (c) => c.key === SAMPLE_CAPABILITY.key,
    );
    if (declared?.owner !== "sample") return false;
    const guarded = await request(side, "GET", "/admin/sample/probes", { cookie: admin.cookie });
    return guarded.statusCode === 200;
  },

  // A language the instance may enable: a request in it is answered in it.
  locales: async (side) => {
    await prisma.setting.create({
      data: {
        key: "i18n_active_locales",
        group: "locales",
        label: "Active locales",
        type: "TEXT",
        value: JSON.stringify(["en", "fa", "eo"]),
      },
    });
    await bustLocaleConfigCache();
    const res = await request(side, "GET", "/health", { headers: { "accept-language": "eo" } });
    await bustLocaleConfigCache();
    return res.headers["content-language"] === "eo";
  },

  // A point is used by the handlers that name it: one composes only where the
  // point is declared (M76 T76.4).
  filterPoints: async (side) =>
    composesWith(side, {
      valueFilters: [
        defineValueFilter(SAMPLE_SCORE, { key: "probe_scorer.same", order: 20, apply: (s) => s }),
      ],
    }),

  // A port is used by the implementations that name it: one composes only where
  // the port is declared (M76 T76.6).
  strategySlots: async (side) =>
    composesWith(side, {
      strategies: [
        defineStrategy(SAMPLE_GREETERS, {
          key: "quiet",
          label: "Quiet",
          implementation: { greet: (name) => name },
        }),
      ],
    }),

  // The owner asks for an implementation by key: the sample's second one answers.
  strategies: async (side) =>
    inSide(side, () => strategyFor(SAMPLE_GREETERS, "loud")?.greet("probe")) === "HELLO PROBE!",

  // A call is used by the decorators that name it.
  decoratables: async (side) =>
    composesWith(side, {
      decorators: [
        defineDecorator(SAMPLE_LABEL, {
          key: "probe_scorer.label-same",
          order: 20,
          decorate: (inner) => inner,
        }),
      ],
    }),

  // The sample's wrapper, where the call's owner makes the call.
  decorators: async (side) =>
    (await inSide(side, () => decorated(SAMPLE_LABEL, async (probe) => probe)("p-1"))) === "[p-1]",

  // The sample's handler, where the point's owner applies it: the score doubles.
  valueFilters: async (side) =>
    inSide(side, () => applyValueFilters(SAMPLE_SCORE, 3, { probe: "p-1" })) === 6,

  // The sample's own extension point (M76 D76.8): catalogued as the sample's,
  // and a module other than the sample fills it. Without the sample nobody
  // declares it, and the same contribution is refused.
  slots: async (side) =>
    slotCatalogue(side.composition).some(
      (row) => row.slot === "sampleProbeKinds" && row.declaredBy === "sample",
    ) && composesWith(side, { sampleProbeKinds: [{ key: "probe_scorer.plain", label: "Plain" }] }),

  messages: async (side) =>
    inSide(
      side,
      () => resolveMessage("sample.probe_not_found", "fa") === "چنین کاوشگری وجود ندارد.",
    ),

  // The sample's step, run inside an organisation's delete while its row stands.
  organizationDeleteSteps: async (side) => {
    const doomed = await prisma.organization.create({
      data: {
        key: `doomed-${Math.random().toString(36).slice(2, 8)}`,
        name: "Doomed",
        status: "SUSPENDED",
      },
    });
    await inSide(side, () => deleteOrganization(doomed.id));
    return SAMPLE_DELETED_ORGANIZATIONS.includes(doomed.id);
  },

  // The sample's step, run while the document of a due erasure still stands.
  erasureDischargeSteps: async (side) => {
    const { documentId } = await makePendingErasure(new Date(Date.UTC(2037, 0, 1)));
    await inSide(side, () => dischargeDueErasures(new Date(Date.UTC(2037, 0, 2))));
    return SAMPLE_DISCHARGED_DOCUMENTS.includes(documentId);
  },

  // The sample's erasure step (#182 C12): it sees the account before the map
  // scrubs it, inside the erasure, and settles once the erasure has committed.
  accountErasureSteps: async (side) => {
    const person = await prisma.user.create({
      data: { email: `erase-${Math.random().toString(36).slice(2, 8)}@example.com` },
    });
    await inSide(side, () => softDeleteUserIfAllowed(person.id));
    return (
      SAMPLE_ERASED_ACCOUNTS.seen.includes(person.id) &&
      SAMPLE_ERASED_ACCOUNTS.settled.includes(person.id)
    );
  },

  // The sample's section, in a person's copy of their data (#182).
  exportSectionBuilders: async (side) => {
    const person = await prisma.user.create({
      data: { email: `copy-${Math.random().toString(36).slice(2, 8)}@example.com` },
    });
    const bundle = await inSide(side, () => buildExportBundle(person.id));
    return (
      (bundle.sections.sampleProbes as { subjectId?: string } | undefined)?.subjectId === person.id
    );
  },

  // The sample's shape, a component of the app's spec and a `$ref` its
  // validator resolves: the two points `buildApp` hands the list to.
  sharedSchemas: async (side) => {
    const spec = side.app.swagger() as { components?: { schemas?: Record<string, unknown> } };
    if (spec.components?.schemas?.SampleProbe === undefined) return false;
    const validate = side.app.validatorCompiler!({
      schema: { $ref: "SampleProbe#" },
      method: "POST",
      url: "/sample/probes",
      httpPart: "body",
    });
    return validate({ key: "p-1" }) === true && validate({ key: "" }) !== true;
  },

  // The unified translation surface opens the sample's type, its row's source
  // beside its translations (M76 T76.2). Without the sample nobody declares the
  // type, and the surface answers it 404.
  translatables: async (side) => {
    const view = await operatorGet<{ fields: { field: string; source: unknown }[] }>(
      side,
      `/admin/i18n/translatable/sampleProbe/${SAMPLE_PROBE_ROW.id}`,
    );
    return view?.fields[0]?.source === SAMPLE_PROBE_ROW.label;
  },

  // The kernel's currency administration asks the sample's check before it
  // switches a currency off: its probes are priced in XTS (M76 T76.2).
  currencyUses: async (side) => {
    await prisma.currency.create({
      data: { code: SAMPLE_CURRENCY, name: "Testing code", symbol: "¤", minorUnit: 2 },
    });
    const res = await request(side, "PATCH", `/admin/currencies/${SAMPLE_CURRENCY}`, {
      cookie: (await asDeveloper(side.app)).cookie,
      payload: { isActive: false },
    });
    // Counted under its own name, which the sentence shows while no catalogue has a word for it.
    const { details, message } = res.json().error ?? {};
    const named = !!details?.uses?.some(
      (held: { use: string; count: number }) => held.use === "sampleProbes" && held.count === 1,
    );
    if (named) expect(message).toMatch(/\bsampleProbes\b/);
    if (named) expect(message).not.toMatch(/currency\.use|\{/);
    return res.statusCode === 409 && named;
  },

  // The sample's fact reaches the outbox in the emitter's transaction (M76
  // T76.3). Without the sample nobody declares the event, and emitting it is
  // refused.
  domainEvents: async (side) => {
    const probeId = `probe-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await inSide(side, () =>
        prisma.$transaction((tx) => emit(tx, sampleProbeRecorded, { probeId })),
      );
    } catch {
      return false;
    }
    const rows = await prisma.domainEventOutbox.findMany({
      where: { eventKey: sampleProbeRecorded.key },
    });
    return rows.some((row) => (row.payload as { probeId?: string }).probeId === probeId);
  },

  // A publish on the sample's kind is held to the kind's schema (M81 T81.2).
  // Without the sample nobody declares the kind, and the refusal is another.
  streamKinds: async (side) => {
    const refusal = await inSide(side, () =>
      realtimeApi
        .publish(realtimeApi.topic(sampleProbeStream, "p-1"), {
          name: "reading",
          data: { value: "high" },
        })
        .then(
          () => "published",
          (error: { messageKey?: string }) => error.messageKey,
        ),
    );
    return refusal === "realtime.invalid_event";
  },

  // The sample's principal type is one a ticket may be issued for (#181 B3).
  // Without the sample no unit declares it, and the layer knows no such type.
  realtimePrincipals: (side) =>
    Promise.resolve(
      inSide(side, () => declaredPrincipalType(samplePrincipal.type)) === samplePrincipal,
    ),

  // The sample's provider is one an identity may name (M81 T81.11). Without
  // the sample no unit declares it, and the registry answers nothing.
  identityProviders: (side) =>
    Promise.resolve(
      inSide(side, () => declaredIdentityProvider(sampleIdentityProvider.key)) ===
        sampleIdentityProvider,
    ),

  // An operator may configure a channel of the sample's type (M81 T81.15).
  // Without the sample no unit declares the type, and the create is refused.
  notificationChannelProviders: async (side) => {
    await setFeature("sms_notifications", true);
    const res = await request(side, "POST", "/admin/notifications/channels", {
      cookie: (await asDeveloper(side.app)).cookie,
      payload: {
        name: "Sample gateway",
        type: sampleChannelProvider.type,
        config: { sender: "sample" },
      },
    });
    const row = await prisma.notificationChannel.findFirst({ where: { name: "Sample gateway" } });
    return res.statusCode === 201 && row?.type === sampleChannelProvider.type;
  },

  // The five lists M81 T81.19 opened. A heading is used by the tile or the
  // report that stands under it, and a dataset by the report it retires: each
  // composes only where the sample declares the key it names.
  widgetCategories: async (side) =>
    composesWith(side, {
      dashboardWidgets: [
        defineDashboardWidget({
          key: "probe_scorer.tile",
          title: "Probe tile",
          icon: "flask",
          category: sampleWidgetCategory.key,
          capability: null,
          kind: "stat",
          sizes: ["S"],
          configurable: false,
          resolve: () => Promise.resolve({ kind: "stat", value: 1 }),
        }),
      ],
    }),
  reportCategories: async (side) =>
    composesWith(side, { reports: [probeReport({ category: sampleReportCategory.key })] }),
  reportDatasets: async (side) =>
    composesWith(side, {
      reports: [
        probeReport({
          cachePolicy: { dataset: sampleReportDataset.key, openPeriodTtlSeconds: 60 },
        }),
      ],
    }),

  // The sample's step is one a merge of two accounts runs (M81 T81.12).
  // Without the sample no unit contributes it.
  accountMergeSteps: (side) =>
    Promise.resolve(inSide(side, () => knownMergeSteps().includes(sampleMergeStep))),

  // The sample's summary is among those a person's page answers (#222).
  personSummaries: async (side) => {
    const summaries = await inSide(side, () =>
      summariesForPerson("nobody", { organizationId: "org_root", grants: ["users.view"] }),
    );
    return samplePersonSummary.key in summaries;
  },

  // The sample's relation is among those an operator of one organisation sees
  // people through (#222).
  personRelations: async (side) => {
    const { id } = await prisma.user.create({ data: { email: `tied-${side}@example.test` } });
    return inSide(side, () => isPersonOf(id, "org_nobody"));
  },

  // The sample's action is written where the sample is composed. Without it
  // nobody declares the action, and the write is refused without a throw.
  auditActions: async (side) => {
    await inSide(side, () =>
      recordAudit({ action: sampleAuditAction.key, targetType: "sample_probe", targetId: "p-1" }),
    );
    return (await prisma.auditLog.count({ where: { action: sampleAuditAction.key } })) === 1;
  },

  // The sample's scope is one a client can be given where the sample is
  // composed (M81 T81.13). Without it nobody declares the scope.
  clientScopes: (side) =>
    Promise.resolve(
      inSide(side, () => declaredClientScope(sampleClientScope.key) === sampleClientScope),
    ),

  // The sample's audience is one a broadcast can name where the sample is
  // composed (M81 T81.17). Without it nobody declares the key.
  broadcastAudiences: (side) =>
    Promise.resolve(
      inSide(
        side,
        () => declaredBroadcastAudience(sampleBroadcastAudience.key) === sampleBroadcastAudience,
      ),
    ),

  // The sync writes the sample's policy as a row an upload is judged by.
  uploadPolicies: async (side) => {
    await syncReferenceData(prisma, { modules: side.modules, only: ["media.upload-policies"] });
    const row = await prisma.uploadPolicy.findUnique({ where: { key: sampleUploadPolicy.key } });
    return row?.isSystem === true && row.isPrivate === sampleUploadPolicy.isPrivate;
  },

  // An upload may be bound to one of the sample's probes. Without the sample
  // nobody declares the intent, and building one is refused.
  assetIntents: (side) =>
    Promise.resolve(
      inSide(side, () => {
        try {
          return assetIntent(sampleAssetIntent.key, "p-1") === "sample_probe:p-1";
        } catch {
          return false;
        }
      }),
    ),

  // A delivery of that fact runs the sample's handler, by its key. Without
  // the sample no unit contributes the handler, and the delivery does nothing.
  eventHandlers: async (side) => {
    const id = `outbox-${Math.random().toString(36).slice(2, 8)}/${sampleProbeHandler.key}`;
    await inSide(side, () =>
      deliver(
        {
          outboxId: id.split("/")[0]!,
          eventKey: sampleProbeRecorded.key,
          handlerKey: sampleProbeHandler.key,
          payload: { probeId: "p-1" },
          occurredAt: new Date().toISOString(),
        },
        1,
      ),
    );
    return SAMPLE_EVENT_EFFECTS.get(id) === "p-1";
  },
};

// --- the cases -------------------------------------------------------------------

/**
 * The first-party catalogue, the page's: the kernel's slots and the ones the
 * first-party modules declare (M76 D76.8). The sample's own slot is not in it;
 * `slots` is how the sample declares one, and is observed above.
 */
const CATALOGUE = slotCatalogue(WITHOUT.composition);

/**
 * The slots whose entries are for a table the unit declares, which only a
 * first-party module can until M77, each with the test that proves it instead.
 */
const TABLE_BOUND: Readonly<Record<string, string>> = {
  models: "test/contract/model-slots.test.ts",
  recipeRecords: "test/contract/recipe-record-slots.test.ts",
};
const OPEN_SLOTS = CATALOGUE.filter((info) => info.status === "open").map((info) => info.slot);

describe("every slot a module can fill is filled, and observed (AC3)", () => {
  it("has an observation for every open slot, and the sample fills each but those a table holds", () => {
    const fillable = OPEN_SLOTS.filter((slot) => !Object.hasOwn(TABLE_BOUND, slot)).sort();
    expect(Object.keys(OBSERVE).sort()).toEqual(fillable);
    expect(Object.keys(SAMPLE_CONTRIBUTIONS).sort()).toEqual(fillable);
    for (const slot of fillable) {
      const entries = SAMPLE_CONTRIBUTIONS[slot as keyof typeof SAMPLE_CONTRIBUTIONS];
      expect(entries, slot).not.toHaveLength(0);
    }
  });

  it("is linked from every slot on docs/extension-points.md, beside its contract test (AC3)", () => {
    const page = readFileSync("docs/extension-points.md", "utf8");
    for (const info of CATALOGUE.filter((entry) => entry.status === "open")) {
      const proof = TABLE_BOUND[info.slot] ?? THIS_FILE;
      expect(info.fromOutside, info.slot).toBe(proof);
      for (const file of [info.contractTest!, info.fromOutside!]) {
        expect(existsSync(file), `${info.slot}: ${file}`).toBe(true);
      }
      const row = page.split("\n").find((line) => line.startsWith(`| \`${info.slot}\` `));
      expect(row, info.slot).toContain(`\`${info.contractTest}\``);
      expect(row, info.slot).toContain(`\`${proof}\``);
    }
  });
});

describe("each entry is at its point of use with the sample, and nowhere without it (AC1, AC2)", () => {
  // Each drives its slot's real path twice; `claimEffects`, an order and a
  // claim moved through their workflows, took 13 s on the runner alone (7787)
  // and timed out at 15 s beside another pipeline (7786).
  it.each(Object.entries(OBSERVE))(
    "%s",
    async (_slot, observe) => {
      expect(await observe(WITH), WITH.name).toBe(true);
      await resetDatabase();
      expect(await observe(WITHOUT), WITHOUT.name).toBe(false);
    },
    60_000,
  );
});

describe("what the sample brings is the core's own vocabulary where it is used", () => {
  it("refuses in the sample's own messages, in each language (AC1)", async () => {
    const answer = async (language: string) =>
      (
        await request(WITH, "GET", "/sample/probes/nope", {
          headers: { "accept-language": language },
        })
      ).json().error.message as string;
    expect(await answer("en")).toBe("That probe does not exist.");
    expect(await answer("fa")).toBe("چنین کاوشگری وجود ندارد.");
    // And the same key, where the sample is not, is only a key.
    expect(inSide(WITHOUT, () => resolveMessage("sample.probe_not_found", "en"))).toBe(
      "sample.probe_not_found",
    );
  });

  it("guards its route on its capability: the holder passes, anyone else is refused", async () => {
    await syncReferenceData(prisma, { modules: WITH.modules, only: ["authz.system-roles"] });
    const editor = await asAdmin(WITH.app, ["content:manage"]);
    const refused = await request(WITH, "GET", "/admin/sample/probes", { cookie: editor.cookie });
    expect(refused.statusCode).toBe(403);
    const holder = await asAdmin(WITH.app);
    const passed = await request(WITH, "GET", "/admin/sample/probes", { cookie: holder.cookie });
    expect(passed.statusCode).toBe(200);
  });
});

describe("a table stays the one thing an outside module cannot bring yet (M77)", () => {
  it("refuses the sample composed with its model, naming it", () => {
    // An outside module's declaration is governed as a first-party one is (M76
    // D76.4), but its table cannot come with it until M77 gives a module its
    // own migrations: the schema has no SampleProbe, so the declaration is
    // refused where it is composed. The rule and the guards that cover a model
    // are `model-slots.test.ts`'s (T72.7 AC2).
    const withModel = defineModule({
      ...sampleModule,
      contributes: { ...sampleModule.contributes, models: SAMPLE_MODELS },
    });
    expect(() => composeUnits(selectModules([...FIRST_PARTY, withModel]).units)).toThrow(
      /"sample" contributes "SampleProbe" to models, which its registry refuses: it declares the model "SampleProbe", which the schema does not have/,
    );
  });
});
