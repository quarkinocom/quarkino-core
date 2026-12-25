import { ValidationError } from "../../../../utils/app-error.js";
import { validateCalendar, type BusinessCalendar } from "../../sla/calendar.js";

/**
 * A team's live-chat settings as `PUT /admin/helpdesk/departments/{id}/settings`
 * takes them (#183 D5): office hours, the queue's limit, the chats one
 * operator serves at once. Absent keeps what is stored; null clears it.
 */

export interface ChatSettingsInput {
  officeHours?: unknown;
  maxQueueLength?: number | null;
  maxConcurrentChats?: number | null;
}

export interface ChatSettingsPatch {
  officeHours?: BusinessCalendar | null;
  maxQueueLength?: number | null;
  maxConcurrentChats?: number | null;
}

/**
 * What of the body to write. Office hours the calendar cannot read (an unknown
 * zone, an interval ending before it starts, two that overlap, a date that
 * does not exist) are 422 `helpdesk.office_hours_invalid` on `officeHours`,
 * with the first problem's code and place as its parameters.
 */
export function chatSettingsPatch(input: ChatSettingsInput): ChatSettingsPatch {
  const patch: ChatSettingsPatch = {};
  if (input.officeHours !== undefined) {
    if (input.officeHours === null) {
      patch.officeHours = null;
    } else {
      const checked = validateCalendar(input.officeHours);
      if (!checked.ok) {
        const first = checked.issues[0]!;
        throw new ValidationError(
          { officeHours: "helpdesk.office_hours_invalid" },
          {
            messageKey: "helpdesk.office_hours_invalid",
            fieldParams: { officeHours: { issue: first.code, at: first.path.join(".") } },
          },
        );
      }
      patch.officeHours = checked.calendar;
    }
  }
  if (input.maxQueueLength !== undefined) patch.maxQueueLength = input.maxQueueLength;
  if (input.maxConcurrentChats !== undefined) patch.maxConcurrentChats = input.maxConcurrentChats;
  return patch;
}
