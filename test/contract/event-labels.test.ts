import { describe, expect, it } from "vitest";
import { defineCatalogue } from "../../src/i18n/catalogue.js";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineModule } from "../../src/modules/define.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { selectModules } from "../../src/modules/selection.js";
import { eventLabel } from "../../src/services/notifications/event-labels.js";
import { defineNotificationEvent } from "../../src/services/notifications/events/define.js";
import { allNotificationEvents } from "../../src/services/notifications/events/registry.js";

/**
 * Every notification event the core declares has a name in English and in
 * Persian (#20 D14, D-012 G), and a module's own event is named from its own
 * catalogue.
 */

const PERSIAN = /[\u0600-\u06FF]/;

describe("the notification events, each by name", () => {
  it("every composed event has its English name as the code writes it, and a Persian one", () => {
    runInComposition(firstPartyComposition(), () => {
      const events = allNotificationEvents();
      expect(events.length, "no events composed").toBeGreaterThan(100);
      const wrong = events
        .filter((def) => {
          const named = eventLabel(def.key, def.label, "en");
          return (
            named.labelKey === null ||
            named.label !== def.label ||
            !PERSIAN.test(resolveMessage(named.labelKey, "fa", { fallback: "" }))
          );
        })
        .map((def) => def.key);
      expect(wrong).toEqual([]);
    });
  });

  it("a module's own event is named from the module's own catalogue", () => {
    const PING = defineNotificationEvent({
      key: "probe_ping.sent",
      label: "Ping sent",
      description: "A module from outside the core tells somebody a ping was sent.",
      audience: { user: true },
      group: "community",
      transactional: true,
      channels: ["email"],
      variables: [],
      defaults: { subject: "Ping", body: "A ping was sent." },
    });
    const probe = defineModule({
      id: "probe_ping",
      label: "Probe ping",
      description: "Declares one notification event, named in its own catalogue.",
      dependsOn: [],
      contributes: {
        notificationEvents: [PING],
        messages: [
          defineCatalogue({
            unit: "probe_ping",
            locale: "en",
            messages: { "probe_ping_event.probe_ping.sent.label": "Ping sent" },
          }),
          defineCatalogue({
            unit: "probe_ping",
            locale: "fa",
            messages: { "probe_ping_event.probe_ping.sent.label": "پینگ فرستاده شد" },
          }),
        ],
      },
    });
    runInComposition(composeUnits(selectModules(["content", probe]).units), () => {
      expect(eventLabel("probe_ping.sent", "Ping sent", "fa")).toEqual({
        label: "پینگ فرستاده شد",
        labelKey: "probe_ping_event.probe_ping.sent.label",
      });
    });
  });
});
