import { CHAT_BOTS_UNIT } from "./chat_bots/unit.js";
import { COMMERCE_UNIT } from "./commerce/unit.js";
import type { Composition } from "./composed.js";
import { composeUnits } from "./composition.js";
import { CONTENT_UNIT } from "./content/unit.js";
import { defineKernel, defineModule } from "./define.js";
import { ENGAGEMENT_UNIT } from "./engagement/unit.js";
import { HELPDESK_UNIT } from "./helpdesk/unit.js";
import { KERNEL_UNIT } from "./kernel/unit.js";
import { PAYMENTS_UNIT } from "./payments/unit.js";
import { PROJECT_MODULES } from "../projects/index.js";
import type { CompositionUnit } from "./types.js";
import { WALLET_UNIT } from "./wallet/unit.js";

/**
 * The first-party composition without the app (M76 T76.2, D76.4): the kernel
 * and the first-party modules from their light halves, which import no
 * route, worker or schedule, in the order `index.ts` composes the manifests.
 *
 * What an entry point that builds no app installs — the test setup, a script —
 * so that no registry keeps a list of every first-party entry of its own. A
 * registry that imported one would be the kernel knowing every module, which
 * is what `deps:check` counts.
 *
 * The second composition root, beside `index.ts`: its imports of the modules
 * are the design, not an edge, and only an entry point imports it.
 */
export const FIRST_PARTY_UNITS: readonly CompositionUnit[] = Object.freeze([
  defineKernel(KERNEL_UNIT),
  defineModule(CONTENT_UNIT),
  defineModule(WALLET_UNIT),
  defineModule(PAYMENTS_UNIT),
  defineModule(COMMERCE_UNIT),
  defineModule(ENGAGEMENT_UNIT),
  defineModule(CHAT_BOTS_UNIT),
  defineModule(HELPDESK_UNIT),
]);

/** Every registry composed from the first-party units: every entry the core has. */
export function firstPartyComposition(): Composition {
  return composeUnits(FIRST_PARTY_UNITS);
}

/**
 * Every unit this build knows, without the app where that is possible (#1380):
 * the first-party light halves, then the modules of the project built on this
 * core (`src/projects/index.ts`), which have no light half and come whole.
 *
 * What a script or a test installs when its question is about the tree and not
 * about the core: whose table a migration creates, whether every model in the
 * schema is declared. In the core itself the project's list is empty and this
 * is the first-party composition.
 */
export const REGISTERED_UNITS: readonly CompositionUnit[] = Object.freeze([
  ...FIRST_PARTY_UNITS,
  ...PROJECT_MODULES,
]);

export function registeredComposition(): Composition {
  return PROJECT_MODULES.length === 0 ? firstPartyComposition() : composeUnits(REGISTERED_UNITS);
}
