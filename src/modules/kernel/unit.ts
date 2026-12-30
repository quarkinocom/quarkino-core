import { coreFeatures } from "../../services/features/core.features.js";
import { platformFeatures } from "../../services/features/platform.features.js";
import { systemRoles } from "../../services/authz/reference-data.js";
import { MEDIA_REFERENCE_DATA } from "../../services/media/reference-data.js";
import { NOTIFICATION_REFERENCE_DATA } from "../../services/notifications/reference-data.js";
import { continentNames, countries, divisions } from "../../services/reference/reference-data.js";
import { baseCurrency } from "../../services/currency/reference-data.js";
import { KERNEL_CURRENCY_USES } from "../../services/currency/uses/kernel.js";
import { securitySettings } from "../../services/security/reference-data.js";
import { kernelSettings } from "../../services/settings/reference-data.js";
import demoUsers from "../../recipes/demo-users.recipe.json" with { type: "json" };
import divisionsIr from "../../recipes/divisions-ir.recipe.json" with { type: "json" };
import divisionsIrTehran from "../../recipes/divisions-ir-tehran-neighbourhoods.recipe.json" with { type: "json" };
import { KERNEL_BACK_OFFICE } from "./back-office.js";
import { KERNEL_DOMAIN } from "./domain.js";
import { KERNEL_PROVIDERS } from "./providers.js";
import { KERNEL_LOCALES } from "../../i18n/locales.js";
import { KERNEL_CATALOGUES } from "../../i18n/messages/index.js";
import { KERNEL_SHARED_SCHEMAS } from "../../models/shared.schemas.js";
import type { KernelUnitInput } from "../types.js";

/**
 * The kernel's light half (M76 T76.2, D76.4): what it contributes, with none of
 * its routes, workers or schedules. `module.ts` spreads it.
 */
export const KERNEL_UNIT = {
  label: "The kernel",
  description:
    "Identity, access, settings, languages, media, notifications, audit, fields, privacy, reference data, reports, import and export, and the back office itself. Always present.",
  features: [...coreFeatures, ...platformFeatures],
  // M71 T71.3: what every instance needs on every install and upgrade, owned
  // by the kernel (D-003). Commerce, content and engagement contribute theirs.
  contributes: {
    referenceData: [
      systemRoles,
      kernelSettings,
      securitySettings,
      ...NOTIFICATION_REFERENCE_DATA,
      countries,
      divisions,
      continentNames,
      ...MEDIA_REFERENCE_DATA,
      // M76 T76.2: the base currency, the kernel's as the currencies are (IDEA-76.4).
      baseCurrency,
    ],
    // T71.9: accounts, which are the kernel's, so they apply with every module disabled.
    // And the division packs, which are the kernel's places (the division packs proposal, §5.4).
    recipes: [demoUsers, divisionsIr, divisionsIrTehran],
    // M72 T72.2: the back office's own screens, present with every module disabled.
    ...KERNEL_BACK_OFFICE,
    // M72 T72.3: what it notifies about, and the other registries its data names by key.
    ...KERNEL_DOMAIN,
    // M72 T72.4: the automation vendors, listed rather than registered by import.
    ...KERNEL_PROVIDERS,
    // M72 T72.6: the baseline language and Persian, and the kernel's own words.
    locales: KERNEL_LOCALES,
    messages: KERNEL_CATALOGUES,
    // M76 T76.2: the shapes its routes name by `$ref`, listed as components.
    sharedSchemas: KERNEL_SHARED_SCHEMAS,
    // #1331: its own tables that hold amounts in a currency's minor units.
    currencyUses: KERNEL_CURRENCY_USES,
  },
} satisfies KernelUnitInput;
