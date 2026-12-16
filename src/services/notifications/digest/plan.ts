import type { NotificationPreference } from "../../../generated/prisma/client.js";
import { getEventDefinition } from "../events/registry.js";
import { NOTIFICATION_GROUPS } from "../events/groups.js";

/**
 * Does this message wait for a window, and for how long? (M51 T51.5a, #346)
 *
 * ## Why a number and not a cadence name
 *
 * The person's answer and the instance's answer are different shapes. A group
 * declares a window in MINUTES — `order_lifecycle` batches over an hour,
 * `stock_and_holds` over four — because the right batching depends on the
 * content. A person answers in NAMES: realtime, hourly, daily. Resolving both
 * to minutes here means the send path asks one question and gets one answer,
 * and neither shape has to be translated at a second call site.
 *
 * `null` means "send it now", and it is the answer for every message that is
 * not digestible for any of four separate reasons — which is why the reasons
 * live in one function rather than as four checks the send path performs.
 */

/** What each named cadence means in minutes. `realtime` is the absence of one. */
const CADENCE_MINUTES: Record<string, number | null> = {
  realtime: null,
  hourly: 60,
  daily: 24 * 60,
};

/**
 * 🔒 A mandatory group is never digested (#346 AC3).
 *
 * And it reads D51.1's list — `NOTIFICATION_GROUPS[key].mandatory`, the same
 * declaration #341 refuses to let anybody switch off — rather than keeping a
 * second list of "things that must not wait". Two lists answering one question
 * disagree the first time either is edited, and the disagreement here would be
 * a password-change alert arriving an hour after the password changed.
 */
export function digestWindowMinutesFor(
  eventKey: string,
  channelKind: string,
  rows: readonly NotificationPreference[],
): number | null {
  const definition = getEventDefinition(eventKey);
  if (!definition) return null;

  const groupKey = definition.group;
  const group = NOTIFICATION_GROUPS[groupKey];
  if (group.mandatory) return null;
  if (group.digestible === false) return null;

  const row = rows.find(
    (candidate) => candidate.groupKey === groupKey && candidate.channelKind === channelKind,
  );
  // 🔴 No stored answer means REALTIME — digesting is opt-in (D51.10).
  //
  // The other reading was implemented first and reverted: a group declaring a
  // window would have batched by default, which reads well until you notice it
  // delays every order confirmation on the instance by up to an hour, for every
  // recipient who has never opened the settings page. That is a product
  // decision the owner did not take, and the kind that changes behaviour for
  // everybody with no diff to point at. Making digesting opt-in is the
  // reversible error; making it opt-out is not.
  if (!row) return null;

  const named = CADENCE_MINUTES[row.cadence];
  if (named === null || named === undefined) return null;

  // The person names the cadence, the GROUP names the floor (#346 AC5). A group
  // declaring four hours is saying that its content needs that long to settle —
  // `stock_and_holds` batching hourly would send four thin messages where one
  // useful one was intended — so a person asking for something shorter gets the
  // group's window, and a person asking for something longer gets what they
  // asked for. Both numbers are used, and neither silently overrides the other.
  return Math.max(named, group.digestible.windowMinutes);
}

/** The group a digested event accumulates under. Null when it is not digested. */
export function digestGroupFor(eventKey: string): string | null {
  const definition = getEventDefinition(eventKey);
  return definition ? definition.group : null;
}
