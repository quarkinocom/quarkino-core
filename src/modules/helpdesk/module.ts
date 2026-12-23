import { defineModule } from "../define.js";
import { HELPDESK_UNIT } from "./unit.js";

/**
 * The `helpdesk` module (D-011, #182). C1 composes its tables, capabilities
 * and setting; its features, routes, queue and worker arrive with the steps
 * that use them (C2 onwards).
 *
 * Opt-in (`unit.ts`): an instance that does not name it has none of them.
 */
export const helpdeskModule = defineModule({
  ...HELPDESK_UNIT,
  routes: [],
  workers: [],
  schedules: [],
});
