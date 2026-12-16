import { contentFeatures } from "../../services/features/content.features.js";
import { layoutPresets } from "../../services/content/layout/reference-data.js";
import { tourFields, tourType } from "../../services/content/onboarding/reference-data.js";
import { contentSettings } from "../../services/settings/reference-data.js";
import corporateSite from "./recipes/corporate-site.recipe.json" with { type: "json" };
import showcase from "./recipes/showcase.recipe.json" with { type: "json" };
import { CONTENT_BACK_OFFICE } from "./back-office.js";
import { CONTENT_DOMAIN } from "./domain.js";
import { CONTENT_CATALOGUES } from "./messages/index.js";
import { CONTENT_MODELS } from "./models.js";
import { CONTENT_SLOTS } from "./slots.js";
import { CONTENT_SHARED_SCHEMAS } from "../../models/content/shared.schemas.js";
import type { UnitInput } from "../types.js";

/**
 * The `content` module's light half (M76 T76.2, D76.4): who it is and what it
 * contributes, with none of its routes or jobs. `module.ts` spreads it.
 */
export const CONTENT_UNIT = {
  id: "content",
  label: "Content",
  description:
    "The content engine: entries, layouts, relations, taxonomy, menus, search, specs, albums, SEO, content automation and engagement signals.",
  dependsOn: [],
  features: contentFeatures,
  // T71.9: the showcase also needs engagement, and plans blocked without it.
  contributes: {
    // M76 T76.2: the layout presets, which were the kernel's until the model was content's.
    // M76 T76.2: the first-run tour's type, with `/me/onboarding`, which reads it.
    referenceData: [contentSettings, layoutPresets, tourFields, tourType],
    recipes: [corporateSite, showcase],
    // M72 T72.2: the content screens, searches, reports, files and the assistant.
    ...CONTENT_BACK_OFFICE,
    // M72 T72.3: what it notifies about, and the other registries its data names by key.
    ...CONTENT_DOMAIN,
    // M72 T72.6: its words, in every language it ships.
    messages: CONTENT_CATALOGUES,
    // M72 T72.7: its tables, each classified in every registry that governs data.
    models: CONTENT_MODELS,
    // M76 D76.8: the extension points of its own domain.
    slots: CONTENT_SLOTS,
    // M76 T76.2: the shapes its routes name by `$ref`, listed as components.
    sharedSchemas: CONTENT_SHARED_SCHEMAS,
  },
} satisfies UnitInput;
