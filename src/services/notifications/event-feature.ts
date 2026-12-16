import { isFeatureEnabled } from "../features/feature-state.js";
import type { NotificationEventDefinition } from "./events/define.js";

/**
 * The feature an event belongs to, when that feature is off, or `null` (M72
 * T72.9).
 *
 * `notify()` drops the event on it, and an operator's test send of the event
 * is refused on it, from this one reading: a test that reported a send
 * `notify()` would have dropped is believed, which is worse than no test
 * (#931). An event without a feature, or whose feature is a function of a
 * context that does not decide one, belongs to none.
 */
export async function eventFeatureOff(
  definition: Pick<NotificationEventDefinition, "feature">,
  context: Readonly<Record<string, unknown>>,
): Promise<string | null> {
  const feature =
    typeof definition.feature === "function" ? definition.feature(context) : definition.feature;
  return feature && !(await isFeatureEnabled(feature)) ? feature : null;
}
