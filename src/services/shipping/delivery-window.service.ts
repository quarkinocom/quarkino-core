import type { ShippingMethod } from "../../generated/prisma/client.js";
import {
  countBookedForSlots,
  findWindowConfigForMethod,
  findSlotById,
  listSlotsForMethod,
} from "../../repositories/shipping/slot.repository.js";
import { findStoredInstanceForm } from "../organization/instance-references.js";
import { toPublicFormDTO } from "../form/mappers.js";
import { validateSubmission, type CleanedValue } from "../form/validation.js";
import { resolveBookableDates, type DeliveryWindowConfig } from "./windows.js";
import { slotRunsOn } from "../../utils/weekday.js";
import { BadRequestError, ValidationError } from "../../utils/app-error.js";

/** A slot as surfaced to the storefront (no internal capacity leaked per booking). */
export interface DeliverySlotOffer {
  id: string;
  label: string | null;
  startTime: string;
  endTime: string;
  /** ISO weekdays (1 = Monday ... 7 = Sunday) this slot is offered on; empty means every day. */
  weekdays: number[];
}

/** The calendar an offer carries when its method books deliveries (T29.22). */
export interface DeliveryWindowOffer {
  timezone: string;
  /** Bookable dates, ISO `yyyy-mm-dd`, ascending. */
  dates: string[];
  slots: DeliverySlotOffer[];
  /** Remaining seats per `date` → per `slotId`. A 0 means full and unbookable. A
   * slot absent from a date's map is not offered that day (its `weekdays`, #145). */
  remaining: Record<string, Record<string, number>>;
}

/** What checkout must apply once the order exists: the seat to book + the answers. */
export interface DeliverySelection {
  booking: { slotId: string; slotDate: string } | null;
  formAnswers: CleanedValue[] | null;
}

/**
 * The bookable calendar for a method (M29 T29.22), or null when the method has
 * no window config — then it behaves exactly as before, no dates, no slots
 * (AC6). Remaining capacity counts live bookings, never a cached counter.
 */
export async function resolveMethodWindow(
  method: Pick<ShippingMethod, "id" | "requiresSlot">,
  now: Date = new Date(),
): Promise<DeliveryWindowOffer | null> {
  const config = await findWindowConfigForMethod(method.id);
  if (!config) return null;

  const dates = resolveBookableDates(toWindowConfig(config), now);
  const slots = await listSlotsForMethod(method.id, { enabledOnly: true });

  const counts = await countBookedForSlots(
    slots.map((s) => s.id),
    dates,
  );
  const remaining: Record<string, Record<string, number>> = {};
  for (const date of dates) {
    remaining[date] = {};
    for (const slot of slots) {
      if (!slotRunsOn(slot, date)) continue;
      const used = counts.get(`${slot.id}|${date}`) ?? 0;
      remaining[date][slot.id] = Math.max(0, slot.capacity - used);
    }
  }

  return {
    timezone: config.timezone,
    dates,
    slots: slots.map((s) => ({
      id: s.id,
      label: s.label,
      startTime: s.startTime,
      endTime: s.endTime,
      weekdays: s.weekdays,
    })),
    remaining,
  };
}

/**
 * Validates a checkout's delivery choice against the chosen method (T29.22): the
 * requested slot must belong to the method and its date must be bookable (AC2,
 * AC6), and the method's per-method form answers must pass the M9 engine, with a
 * 422 naming any missing/invalid field (AC7). The actual seat is booked
 * atomically later, inside the order transaction — this only plans it.
 *
 * `requiresSlot` with no bookable date is a 400: the customer cannot be sent to
 * pay for a delivery that has no free day.
 */
export async function resolveDeliverySelection(
  method: ShippingMethod,
  input: {
    deliverySlotId?: string | null;
    deliveryDate?: string | null;
    deliveryFormAnswers?: Record<string, unknown> | null;
  },
  now: Date = new Date(),
): Promise<DeliverySelection> {
  const selection: DeliverySelection = { booking: null, formAnswers: null };

  // --- delivery slot ---------------------------------------------------------
  if (method.requiresSlot) {
    const config = await findWindowConfigForMethod(method.id);
    if (!config) {
      // A method that demands a slot but has no calendar is misconfigured; fail
      // loudly rather than silently letting the order through with no delivery.
      throw new BadRequestError({ messageKey: "checkout.delivery_window_missing" });
    }
    if (!input.deliverySlotId || !input.deliveryDate) {
      throw new ValidationError(
        {
          ...(input.deliverySlotId ? {} : { deliverySlotId: "validation.required" }),
          ...(input.deliveryDate ? {} : { deliveryDate: "validation.required" }),
        },
        { messageKey: "checkout.delivery_slot_required" },
      );
    }
    const slot = await findSlotById(input.deliverySlotId);
    if (!slot || slot.methodId !== method.id || !slot.enabled) {
      throw new BadRequestError({ messageKey: "checkout.delivery_slot_invalid" });
    }
    const bookable = resolveBookableDates(toWindowConfig(config), now);
    if (!bookable.includes(input.deliveryDate)) {
      throw new BadRequestError({ messageKey: "checkout.delivery_date_unavailable" });
    }
    // The band is not offered on that day of the week (#145).
    if (!slotRunsOn(slot, input.deliveryDate)) {
      throw new BadRequestError({ messageKey: "checkout.delivery_slot_not_that_day" });
    }
    selection.booking = { slotId: slot.id, slotDate: input.deliveryDate };
  }

  // --- per-method form (M9) --------------------------------------------------
  if (method.formId) {
    // Narrowed to the instance's own forms (#1093). A method may only name one
    // the instance owns, so a row pointing at a company's form — a legacy one,
    // or one written straight into the column — reaches the refusal below
    // instead of serving another tenant's questions to this checkout. With no
    // module keeping forms it cannot be read at all: a 503 (M76 T76.2).
    const form = await findStoredInstanceForm(method.formId);
    if (!form) {
      /*
       * 🔴 A dangling form reference used to be treated as "no questions"
       * (#911). The order was accepted and looked complete, and nothing in the
       * response, the order record or the admin DTO said a required question
       * had been skipped — a door code, an access instruction, a customs
       * declaration.
       *
       * The comment that stood here called it "a config error, not a customer
       * error", and the branch four blocks above had already decided the
       * opposite for the identical class of mistake: a method that
       * `requiresSlot` with no window config is a loud refusal, because "fail
       * loudly rather than silently letting the order through". Two operator
       * misconfigurations, opposite answers, in one function — and a customs
       * declaration is not less load-bearing than a delivery slot.
       *
       * §6.9 takes the sibling's answer, and pairs it with a flag on the admin
       * read (`formResolved`) so the operator finds out before a customer does.
       * Blocking the form DELETE was rejected: `formId` carries no relation, and
       * adding one is a migration this wave does not otherwise need.
       */
      throw new BadRequestError({ messageKey: "checkout.delivery_form_missing" });
    }
    const { fields } = toPublicFormDTO(form);
    const { cleaned, errors } = validateSubmission(fields, input.deliveryFormAnswers ?? {});
    if (Object.keys(errors).length > 0) {
      throw new ValidationError(errors, { messageKey: "checkout.delivery_fields_invalid" });
    }
    selection.formAnswers = cleaned;
  }

  return selection;
}

function toWindowConfig(config: {
  leadDays: number;
  maxAdvanceDays: number;
  closedWeekdays: number[];
  holidays: string[];
  cutoffTime: string | null;
  timezone: string;
}): DeliveryWindowConfig {
  return {
    leadDays: config.leadDays,
    maxAdvanceDays: config.maxAdvanceDays,
    closedWeekdays: config.closedWeekdays,
    holidays: config.holidays,
    cutoffTime: config.cutoffTime,
    timezone: config.timezone,
  };
}
