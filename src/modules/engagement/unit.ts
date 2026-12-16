import { communityRepliesPreference } from "../../services/account/preferences/notification.preferences.js";
import { engagementFeatures } from "../../services/features/engagement.features.js";
import { engagementSettings } from "../../services/settings/reference-data.js";
import type { UnitInput } from "../types.js";
import { ENGAGEMENT_BACK_OFFICE } from "./back-office.js";
import { ENGAGEMENT_DOMAIN } from "./domain.js";
import { ENGAGEMENT_CATALOGUES } from "./messages/index.js";
import { ENGAGEMENT_MODELS } from "./models.js";

/**
 * The `engagement` module's light half (M76 T76.2, D76.4): who it is and what
 * it contributes, with none of its routes. `module.ts` spreads it.
 */
export const ENGAGEMENT_UNIT = {
  id: "engagement",
  label: "Engagement",
  description: "Forms and submissions, newsletter, cases, reviews, comments and public profiles.",
  dependsOn: ["content"],
  features: engagementFeatures,
  // M72 T72.1: the preference silences replies and moderation outcomes on posts.
  contributes: {
    referenceData: [engagementSettings],
    preferences: [communityRepliesPreference],
    // M72 T72.2: submissions, cases and posts in the back office.
    ...ENGAGEMENT_BACK_OFFICE,
    // M72 T72.3: what it notifies about, and the other registries its data names by key.
    ...ENGAGEMENT_DOMAIN,
    // M72 T72.6: its words, in every language it ships.
    messages: ENGAGEMENT_CATALOGUES,
    // M72 T72.7: its tables, each classified in every registry that governs data.
    models: ENGAGEMENT_MODELS,
  },
} satisfies UnitInput;
