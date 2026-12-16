import { defineCatalogue } from "../../../../src/i18n/catalogue.js";
import { defineModule } from "../../../../src/modules/define.js";
import { defineFeature } from "../../../../src/services/features/define.js";
import { LOOKUPS_PURGED } from "./audit.js";
import { LOOKUPS_CAPABILITY, lookupsNavItem } from "./back-office.js";
import { ERROR_KEYS } from "./error-keys.generated.js";
import { LOOKUP_COMPLETED } from "./events.js";
import { LOOKUP_QUEUE, PURGE_JOB, installLookupPurge, startLookupWorker } from "./jobs.js";
import { LOOKUP_FEE_KIND } from "./kinds.js";
import { en } from "./messages/en.js";
import { fa } from "./messages/fa.js";
import {
  LOOKUP_PROVIDERS,
  echoProvider,
  piecesProvider,
  unreachableProvider,
} from "./providers.js";
import { LOOKUP_ANSWER, lookupHoldExpired } from "./stream.js";
import { LOOKUPS_DATASET, LOOKUPS_REPORT_CATEGORY, lookupsByStatus } from "./reports.js";
import lookupPricingRecipe from "./recipes/lookup-pricing.recipe.json" with { type: "json" };
import { lookupAdminRoutes, lookupMeRoutes, lookupPublicRoutes } from "./routes.js";
import { lookupSettings } from "./settings.js";

/**
 * The reference module: a lookup a person pays for from their wallet.
 *
 * It is what `docs/building-a-project.md` is written against, one file per
 * step, and it is composed and tested by the gate so the guide cannot describe
 * something that stopped working. It lives outside `src/`, imports the kernel
 * and the wallet's public folder and nothing else of a module's, and no file
 * of the core names it: `buildApp({ modules: ["wallet", meteredLookupModule] })`
 * is all it takes.
 *
 * Everything the module adds to the instance is listed HERE. Nothing registers
 * itself by being imported.
 */

/** The switch an operator turns the whole module off with. */
export const LOOKUP_FEATURE = defineFeature({
  key: "metered_lookup",
  label: "Metered lookups",
  description: "Lookups a person pays for from their wallet, and the panel's list of them.",
  group: "platform",
  defaultEnabled: true,
});

export const meteredLookupModule = defineModule({
  // One snake_case word: what an operator writes in QUARKINO_MODULES.
  id: "metered_lookup",
  label: "Metered lookup",
  description: "A lookup answered by a provider and paid for from the caller's wallet.",
  // Every module it needs, and never "kernel". It charges a wallet; it sells
  // nothing through a basket, so the shop is not here.
  dependsOn: ["wallet"],
  features: [LOOKUP_FEATURE],
  // The keys its own refusals carry, as `npm run gen:error-keys` wrote them
  // beside this file. The instance publishes them with the core's.
  errorKeys: ERROR_KEYS,
  routes: [
    // `feature` makes every route of a group answer 404 while it is off.
    {
      scope: "public",
      prefix: "/lookups",
      feature: LOOKUP_FEATURE.key,
      plugin: lookupPublicRoutes,
    },
    { scope: "me", prefix: "/me/lookups", feature: LOOKUP_FEATURE.key, plugin: lookupMeRoutes },
    // Inside `/admin`: this is `/admin/lookups`.
    { scope: "admin", prefix: "/lookups", feature: LOOKUP_FEATURE.key, plugin: lookupAdminRoutes },
  ],
  workers: [{ queue: LOOKUP_QUEUE, start: startLookupWorker }],
  schedules: [
    {
      key: PURGE_JOB,
      queue: LOOKUP_QUEUE,
      install: installLookupPurge,
      feature: LOOKUP_FEATURE.key,
    },
  ],
  contributes: {
    referenceData: [lookupSettings],
    recipes: [lookupPricingRecipe],
    capabilities: [LOOKUPS_CAPABILITY],
    navItems: [lookupsNavItem],
    notificationEvents: [LOOKUP_COMPLETED],
    messages: [
      defineCatalogue({ unit: "metered_lookup", locale: "en", messages: en }),
      defineCatalogue({ unit: "metered_lookup", locale: "fa", messages: fa }),
    ],
    // A slot of its own, the providers it ships, and the ledger kind it writes
    // (a strategy in the wallet's slot).
    strategySlots: [LOOKUP_PROVIDERS],
    strategies: [echoProvider, piecesProvider, unreachableProvider, LOOKUP_FEE_KIND],
    // The kind of stream a streamed lookup's answer is published on (step 10b),
    // and what the module does when the wallet gives back a hold nobody resolved.
    streamKinds: [LOOKUP_ANSWER],
    eventHandlers: [lookupHoldExpired],
    // What it records in the audit log, and a report of its own: the dataset
    // the report's cached answers are retired by, and the heading it stands
    // under (steps 5 and 13).
    auditActions: [LOOKUPS_PURGED],
    reportDatasets: [LOOKUPS_DATASET],
    reportCategories: [LOOKUPS_REPORT_CATEGORY],
    reports: [lookupsByStatus],
  },
});
