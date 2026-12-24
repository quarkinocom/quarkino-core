import { chatBotsModule } from "./chat_bots/module.js";
import { commerceModule } from "./commerce/module.js";
import { contentModule } from "./content/module.js";
import { engagementModule } from "./engagement/module.js";
import { helpdeskModule } from "./helpdesk/module.js";
import { KERNEL } from "./kernel/module.js";
import { paymentsModule } from "./payments/module.js";
import { PROJECT_MODULES } from "../projects/index.js";
import { buildModuleRegistry } from "./registry.js";
import { walletModule } from "./wallet/module.js";

/**
 * The composition of this core (M70 T70.2): the kernel and the
 * first-party modules, validated as one set and frozen at load. Which modules
 * an instance runs is chosen at install time (T70.3).
 */
export { KERNEL };

/** Every first-party module, in the order they are declared. */
export const FIRST_PARTY_MODULES = Object.freeze([
  contentModule,
  walletModule,
  paymentsModule,
  commerceModule,
  engagementModule,
  // Opt-in (M81 T81.16): known here, composed only where an instance names it.
  chatBotsModule,
  // Opt-in (D-011, #182).
  helpdeskModule,
]);

/**
 * Every module this build knows: the core's, then the project's
 * (`src/projects/index.ts`, empty in the core itself). A project's module is
 * composed, selected and synced by the same code as a first-party one.
 */
export const MODULES = buildModuleRegistry(KERNEL, [...FIRST_PARTY_MODULES, ...PROJECT_MODULES]);
