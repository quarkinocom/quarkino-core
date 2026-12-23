import type { OwnedModel } from "../../src/data/models/define.js";
import { CHAT_BOTS_MODELS } from "../../src/modules/chat_bots/models.js";
import { COMMERCE_MODELS } from "../../src/modules/commerce/models.js";
import { CONTENT_MODELS } from "../../src/modules/content/models.js";
import { ENGAGEMENT_MODELS } from "../../src/modules/engagement/models.js";
import { HELPDESK_MODELS } from "../../src/modules/helpdesk/models.js";
import { PAYMENTS_MODELS } from "../../src/modules/payments/models.js";
import { WALLET_MODELS } from "../../src/modules/wallet/models.js";

/**
 * Every first-party module's model declarations, with the module that owns
 * each (M72 T72.7), in dependency order: what a test compares a registry, or
 * a fixture's models, with.
 *
 * The code keeps no such list (M76 D76.4). The registries read the models of
 * every unit the composition knows (`knownModels()`), so a module that is off
 * is still governed wherever the core runs, and a module from outside the
 * core is governed as the one that declares it. `model-slots.test.ts` holds
 * this list to what the first-party units contribute.
 */
export const FIRST_PARTY_MODELS: readonly OwnedModel[] = Object.freeze(
  (
    [
      ["content", CONTENT_MODELS],
      ["wallet", WALLET_MODELS],
      ["payments", PAYMENTS_MODELS],
      ["commerce", COMMERCE_MODELS],
      ["engagement", ENGAGEMENT_MODELS],
      ["chat_bots", CHAT_BOTS_MODELS],
      ["helpdesk", HELPDESK_MODELS],
    ] as const
  ).flatMap(([owner, declarations]) =>
    declarations.map((declaration) => Object.freeze({ owner, declaration })),
  ),
);
