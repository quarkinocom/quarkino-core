import { describe, expect, it } from "vitest";
import { faTemplates } from "./reference-data.js";
import { orderEvents } from "./events/order.events.js";
import { commerceEvents } from "./events/commerce.events.js";
import { inventoryEvents } from "./events/inventory.events.js";
import { claimEvents } from "./events/claim.events.js";
import { timelineEvents } from "./events/timeline.events.js";
import { accountEvents } from "./events/account.events.js";
import { authEvents } from "./events/auth.events.js";

/**
 * The Persian copy of the order and stock notices' text and inbox row.
 *
 * Every notice that may go as a text has its Persian text and inbox copy, and
 * each says exactly what its English copy says: the same placeholders, no
 * fewer (a fact left out) and no more (a placeholder the event never fills).
 */
const placeholders = (text: string) =>
  [...text.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].map((m) => m[1]).sort();

const notices = [
  ...orderEvents,
  ...commerceEvents,
  ...inventoryEvents,
  ...claimEvents,
  ...timelineEvents,
  // An account's own: the two an account with no email is sent (#356). The rest are the code
  // itself and support's notices about a phone, which are checked where they are written.
  ...[...accountEvents, ...authEvents].filter((event) =>
    ["account.welcome", "auth.new_device"].includes(event.key),
  ),
].filter((event) => event.channels.includes("sms"));
const fa = faTemplates("Site");

describe("the Persian notices that go as a text", () => {
  it("covers the notices that go as a text", () => {
    expect(notices.map((event) => event.key).sort()).toEqual(
      [
        "account.welcome",
        "auth.new_device",
        "invoice.overdue",
        "claim.finalised",
        "claim.raised",
        "claim.received",
        "claim.rejected",
        "inventory.back_in_stock",
        "order.cancelled",
        "order.confirmation",
        "order.delivered",
        "order.edited",
        "order.handed_to_courier",
        "order.out_for_delivery",
        "order.placed",
        "order.refunded",
        "order.shipped",
        "order.state_changed",
        "order.withdrawal",
        "reservation.expiring",
        "timeline.node_confirmed",
      ].sort(),
    );
  });

  const cases = notices.flatMap((event) =>
    (["sms", "inbox"] as const)
      .filter((kind) => event.channels.includes(kind))
      .map((kind) => [event, kind] as const),
  );
  it.each(cases)("%# has a Persian copy with the English one's placeholders", (event, kind) => {
    const english = event.defaultsByKind?.[kind];
    const persian = fa.find(
      (template) => template.eventKey === event.key && template.channelKind === kind,
    );
    expect(english, `${event.key} ${kind}`).toBeDefined();
    expect(persian, `${event.key} ${kind} has no Persian copy`).toBeDefined();
    expect(placeholders(persian!.subject), `${event.key} ${kind} subject`).toEqual(
      placeholders(english!.subject),
    );
    expect(placeholders(persian!.body), `${event.key} ${kind} body`).toEqual(
      placeholders(english!.body),
    );
    // Written in Persian, not the English copied across.
    expect(`${persian!.subject} ${persian!.body}`).toMatch(/[\u0600-\u06FF]/);
  });
});
