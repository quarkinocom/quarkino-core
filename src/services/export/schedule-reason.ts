import { resolveMessage } from "../../i18n/message-catalog.js";

/**
 * Why a schedule was switched off, or a run of it did not deliver (#349).
 *
 * The rows hold one English sentence, written by the worker, which knows no
 * reader. What an operator is answered is a key with its params, and the text
 * of that key in their own language. The sentence IS the stored form of the
 * two: each one has a fixed shape below, filled in to be written and matched to
 * be read. So a row from before this reads as well as a new one, and no column
 * was added.
 *
 * 🔴 A shape here is what rows already hold: to say it better, change the
 * message in the catalogue. To change a shape, add the new one before the old.
 */
const SHAPES = [
  ["transfer.schedule.reason.switched_off", "switched off by an operator"],
  [
    "transfer.schedule.reason.creator_lost_personal_right",
    "its creator no longer holds the personal-column capability",
  ],
  ["transfer.schedule.reason.creator_lost_right", "its creator no longer holds {permission}"],
  [
    "transfer.schedule.reason.deleted",
    "the schedule was deleted between the claim and the delivery",
  ],
  ["transfer.schedule.reason.deleted", "the schedule was deleted between the claim and the send"],
  ["transfer.schedule.reason.was_off", "the schedule was switched off"],
  ["transfer.schedule.reason.feature_off", "the scheduled_exports feature is off"],
  [
    "transfer.schedule.reason.exporter_missing",
    'the exporter "{exporter}" is not installed on this instance: its module is not enabled, or the exporter was removed',
  ],
  ["transfer.schedule.reason.report_missing", 'the report "{report}" is no longer registered'],
] as const;

export type ScheduleReasonKey = (typeof SHAPES)[number][0];

/** Everything else: a gateway's or a driver's own words, kept as they came. */
export const OTHER_SCHEDULE_REASON = "transfer.schedule.reason.other";

/** The keys an answer can carry, for the guard that each has its message. */
export const SCHEDULE_REASON_KEYS: readonly string[] = [
  ...new Set<string>(SHAPES.map(([key]) => key)),
  OTHER_SCHEDULE_REASON,
];

/** The sentence a row keeps for this reason. */
export function scheduleReason(
  key: ScheduleReasonKey,
  params: Readonly<Record<string, string>> = {},
): string {
  const shape = SHAPES.find(([each]) => each === key)![1];
  return shape.replace(/\{(\w+)\}/g, (_whole, name: string) => params[name] ?? "");
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each shape as what it matches: a whole sentence, a param being one word of it. */
const READERS = SHAPES.map(([key, shape]) => {
  const pattern = shape
    .split(/(\{\w+\})/)
    .map((part) => (/^\{\w+\}$/.test(part) ? `(?<${part.slice(1, -1)}>[^\\s"]+)` : escaped(part)))
    .join("");
  return { key, matches: new RegExp(`^${pattern}$`) };
});

export interface PresentedReason {
  /** In the reader's language. */
  text: string | null;
  key: string | null;
  params: Record<string, string> | null;
}

/** A stored reason, as this reader is told it. */
export function presentReason(stored: string | null, locale: string): PresentedReason {
  if (stored === null || stored === "") return { text: null, key: null, params: null };
  for (const { key, matches } of READERS) {
    const match = matches.exec(stored);
    if (!match) continue;
    const params = { ...match.groups };
    return { text: resolveMessage(key, locale, { params }), key, params };
  }
  const params = { detail: stored };
  return {
    text: resolveMessage(OTHER_SCHEDULE_REASON, locale, { params }),
    key: OTHER_SCHEDULE_REASON,
    params,
  };
}

/** The same, as the three fields every answer that carries one names it by. */
export const reasonFields = (stored: string | null, locale: string) => {
  const { text, key, params } = presentReason(stored, locale);
  return { reason: text, reasonKey: key, reasonParams: params };
};

export const disabledReasonFields = (stored: string | null, locale: string) => {
  const { text, key, params } = presentReason(stored, locale);
  return { disabledReason: text, disabledReasonKey: key, disabledReasonParams: params };
};
