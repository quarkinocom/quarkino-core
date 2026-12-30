import { namedSchema } from "../named-schema.js";

/**
 * A team's live-chat settings (#183 D5, `livechat-technical.md` §4.2, §4.4):
 * the fields `PUT /admin/helpdesk/departments/{id}/settings` takes beside the
 * routing strategy, and answers.
 *
 * `officeHours` is a business calendar in the shape `sla/calendar.ts` reads.
 * The schema checks its shape; the service checks what a schema cannot (a
 * known time zone, intervals that end after they start and do not overlap,
 * real dates), with 422 `helpdesk.office_hours_invalid`.
 */

const MINUTE = { type: "integer", minimum: 0, maximum: 1440 } as const;

const INTERVAL = {
  type: "array",
  minItems: 2,
  maxItems: 2,
  items: MINUTE,
  description: "`[start, end)` in minutes from local midnight; `end` after `start`, at most 1440.",
} as const;

const INTERVALS = { type: "array", maxItems: 12, items: INTERVAL } as const;

const WEEKLY = namedSchema("HelpdeskWeeklyHours", {
  type: "object",
  additionalProperties: false,
  description: "Each open weekday's intervals; a weekday not named is closed.",
  properties: {
    sun: INTERVALS,
    mon: INTERVALS,
    tue: INTERVALS,
    wed: INTERVALS,
    thu: INTERVALS,
    fri: INTERVALS,
    sat: INTERVALS,
  },
} as const);

const HOLIDAY = {
  type: "object",
  additionalProperties: false,
  properties: {
    date: {
      type: "string",
      maxLength: 10,
      pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "A local date.",
    },
    intervals: {
      ...INTERVALS,
      description:
        "That day's OPENING hours (a special day). Absent: closed all day. Empty: closed.",
    },
  },
  required: ["date"],
} as const;

const OFFICE_HOURS_TEXT =
  "When the team takes live chats: weekly hours in an IANA time zone, and dates that differ. Outside them a new chat is an offline message (a ticket, or a chat queued for later, as the widget says). A chat already waiting when they close is still served by whoever is there.";

export const officeHoursSchema = namedSchema("HelpdeskOfficeHours", {
  type: "object",
  additionalProperties: false,
  properties: {
    timeZone: { type: "string", minLength: 1, maxLength: 64, description: "e.g. `Asia/Tehran`." },
    weekly: WEEKLY,
    holidays: { type: "array", maxItems: 366, items: HOLIDAY },
  },
  required: ["timeZone", "weekly"],
} as const);

/** The three fields, as the body takes them: absent keeps what is stored, null clears it. */
export const chatSettingsBodyProperties = {
  officeHours: {
    anyOf: [officeHoursSchema, { type: "null" }],
    description: `${OFFICE_HOURS_TEXT} Null: always open. Absent: unchanged.`,
  },
  maxQueueLength: {
    type: ["integer", "null"],
    minimum: 0,
    maximum: 10000,
    description:
      "The most chats that may wait in the team's queue while everybody is at their limit; one more is an offline message. 0: none waits. Null: no limit. Absent: unchanged.",
  },
  maxConcurrentChats: {
    type: ["integer", "null"],
    minimum: 1,
    maximum: 100,
    description:
      "How many chats one operator serves at once on this team, unless their own profile says otherwise. Null: 3. Absent: unchanged.",
  },
} as const;

/** The three fields, as the response answers them: always present. */
export const chatSettingsResponseProperties = {
  officeHours: {
    anyOf: [officeHoursSchema, { type: "null" }],
    description: `${OFFICE_HOURS_TEXT} Null: always open.`,
  },
  maxQueueLength: { type: ["integer", "null"], description: "Null: no limit." },
  maxConcurrentChats: { type: ["integer", "null"], description: "Null: 3 per operator." },
} as const;
