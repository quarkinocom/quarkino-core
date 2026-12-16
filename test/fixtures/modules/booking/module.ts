import { defineModule } from "../../../../src/modules/define.js";
import { defineLineKind } from "../../../../src/modules/commerce/public/line-kinds.js";

/**
 * A new kind of thing to sell, added from outside the core (M76 T76.5 ST4): a
 * booking. Nothing to ship and nothing to hold; taxed by the rule a service is;
 * delivered by recording the slot it bought. It imports commerce's public entry
 * and nothing else of commerce's, and no file under `src/services/` changed to
 * admit it (AC2).
 *
 * A real booking module would keep its slots in a table of its own; the
 * fixture keeps them in memory, which is enough to show what it was handed.
 */

export interface BookedSlot {
  orderId: string;
  lineId: string;
  productEntryId: string | null;
  quantity: number;
}

/** The slots booked, by order line. A test reads and clears it. */
export const bookedSlots = new Map<string, BookedSlot>();

export const BOOKING_KIND = defineLineKind({
  key: "booking",
  label: "Booking",
  // An appointment is kept in person: taxed where the supplier is established,
  // not where the customer lives (#1322).
  supply: "SERVICE_IN_PERSON",
  requiresShipping: false,
  holdsStock: false,
  needsAccount: false,
  deliversDownloads: false,
  // Idempotent by line: a retried payment books nothing twice.
  fulfil: (lines, order) => {
    for (const line of lines) {
      bookedSlots.set(line.id, {
        orderId: order.id,
        lineId: line.id,
        productEntryId: line.productEntryId,
        quantity: line.quantity,
      });
    }
    return Promise.resolve();
  },
  revoke: (lines) => {
    for (const line of lines) bookedSlots.delete(line.id);
    return Promise.resolve();
  },
});

export const bookingModule = defineModule({
  id: "booking",
  label: "Bookings",
  description: "Sells a slot: nothing to ship, nothing to hold, booked once paid.",
  dependsOn: ["commerce"],
  contributes: { strategies: [BOOKING_KIND] },
});
