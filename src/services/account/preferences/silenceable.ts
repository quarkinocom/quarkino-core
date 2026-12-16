import { getEventDefinition } from "../../notifications/events/registry.js";
import type { NotificationEventDefinition } from "../../notifications/events/define.js";
import { NOTIFICATION_GROUPS } from "../../notifications/events/groups.js";

/**
 * Which notifications a person may never switch off (M34 T34.6a, M51 T51.1c).
 *
 * The risk is written in M34's breakdown in one line: "an opt-out must never
 * suppress a transactional or legal notification". A comment saying so protects
 * nothing, so it is a function, checked when a preference is composed with the
 * events it silences (M76 D76.4) — a preference that names a protected event is
 * refused at boot and the process does not start.
 *
 * ## What changed in M51, and why this file no longer holds a list
 *
 * It used to carry `NEVER_SILENCED`, a prefix map of eleven entries. M51 gives
 * every event a GROUP, and a group declares whether its members are mandatory
 * (#344 AC4) — so the same question now has two possible answers in two files,
 * which is exactly the shape `preferences/registry.ts` refuses one level down
 * when it rejects two preferences silencing one event: two switches for one
 * notification disagree the first time either is used.
 *
 * So the list is gone and this is a PROJECTION. `groups.ts` is the single
 * declaration; the reason quoted by a refusal is the group's own
 * `mandatoryReason`.
 *
 * ## What that changed for a recipient, deliberately (D51.5)
 *
 * The old prefix map was much wider than the owner's mandate, which is security,
 * money, and a message that IS the thing the person is owed. Under the owner's
 * ruling these become suppressible: the rest of `case.`, the rest of
 * `organization.`, `form.submission_ack`, the newsletter's own sends, and the
 * order lifecycle — the last of these considered explicitly and confirmed, on
 * the grounds that a customer who does not want shipping mail should be able to
 * stop it.
 *
 * A prefix could express none of the splits this needed. `organization.invitation_sent`
 * stays mandatory while the rest of `organization.` does not; `claim.finalised`
 * is money while the rest of `claim.` is progress. That inexpressiveness is part
 * of why the map had to go rather than be trimmed.
 *
 * Two rules remain, and the first still needs no list at all.
 */

/**
 * Rule one: an ADMIN-audience event is never a personal preference.
 *
 * Kept from M34 unchanged, and it is NOT about the content being mandatory —
 * which is why it survives D51.5 while the prefix map did not. Since #153 the
 * ops audience resolves through an ORGANISATION's settings overlay: a recipient
 * list somebody was put on, deliberately, by the company they work for. A
 * personal opt-out that removed them from it would let one person quietly stop
 * an ops notice reaching the inbox it was addressed to. They are two different
 * layers and neither answers for the other.
 *
 * This is why the operator groups in `groups.ts` are `mandatory: false` and
 * still unsilenceable. The two flags say different things and both are correct.
 */
const ADMIN_AUDIENCE_REASON =
  "an admin-audience event goes to an inbox an organisation names (#153), not to a person who " +
  "may leave it. The recipient list is the place to change it.";

/**
 * Rule two: the event's group says its members must always be sent.
 *
 * The declaration and its justification both live in `groups.ts`. Nothing is
 * restated here, so there is nowhere for a second answer to grow.
 */
function mandatoryReasonOf(definition: Pick<NotificationEventDefinition, "group">): string | null {
  const group = NOTIFICATION_GROUPS[definition.group];
  return group.mandatory ? group.mandatoryReason : null;
}

/** Why this event may never be silenced, or null when it may be. */
export function protectionOf(
  definition: Pick<NotificationEventDefinition, "audience" | "group">,
): string | null {
  if (definition.audience.admin) return ADMIN_AUDIENCE_REASON;
  return mandatoryReasonOf(definition);
}

/**
 * The same, for the event this key names where this runs.
 *
 * An UNKNOWN event key is not protected here — the composition refuses a
 * preference silencing it outright, which is the stronger answer: a preference
 * that names an event nothing sends is a switch wired to nothing.
 */
export function protectionFor(eventKey: string): string | null {
  const definition = getEventDefinition(eventKey);
  return definition ? protectionOf(definition) : null;
}
