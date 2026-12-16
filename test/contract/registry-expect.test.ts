import { describe, expect, it } from "vitest";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { FIRST_PARTY_MODULES } from "../../src/modules/index.js";
import { KERNEL } from "../../src/modules/kernel/module.js";
import { selectModules } from "../../src/modules/selection.js";
import { allFieldTypes } from "../../src/services/fields/registry.js";
import {
  allNotificationEvents,
  everyNotificationEvent,
} from "../../src/services/notifications/events/registry.js";
import { SAMPLE_EVENT } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { expectRegistry, registryProblems } from "../helpers/registry-expect.js";
import { composeFirstParty } from "../helpers/composition.js";

// The notification events are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A registry's members, not its size (M72 T72.8).
 *
 * `expectRegistry` states what a registry holds as the kernel's keys, exactly,
 * and every module's, from its manifest. These cases are its contract: a
 * module that contributes one more entry breaks nothing (AC1), and a kernel
 * entry swapped for another at the same count is named with the entry that
 * replaced it (AC2).
 */

const KERNEL_EVENTS = (KERNEL.contributes.notificationEvents ?? []).map((event) => event.key);

describe("a module that contributes one more entry breaks no registry assertion (AC1)", () => {
  const withSample = composeUnits([...selectModules("all").units, sampleModule]);

  it("holds the composed events with the sample among them", () => {
    // The first-party events, as this file composes them.
    const firstParty = everyNotificationEvent().length;
    runInComposition(withSample, () => {
      const events = allNotificationEvents();
      expect(events.map((event) => event.key)).toContain(SAMPLE_EVENT);
      // The count the old pin held is no longer true, and nothing here minds.
      expect(events.length).not.toBe(firstParty);
      expectRegistry(events, {
        slot: "notificationEvents",
        kernel: KERNEL_EVENTS,
        modules: [...FIRST_PARTY_MODULES, sampleModule],
      });
    });
  });

  it("leaves the first-party assertions as they were", () => {
    // The core's own union is the same with the sample beside it.
    expectRegistry(everyNotificationEvent(), { slot: "notificationEvents", kernel: KERNEL_EVENTS });
    runInComposition(withSample, () => {
      // A composed registry is explained by the composition it is read in, so
      // the same assertion, naming no module, holds with the sample's entries.
      expectRegistry(allNotificationEvents(), {
        slot: "notificationEvents",
        kernel: KERNEL_EVENTS,
      });
      expectRegistry(allFieldTypes(), {
        slot: "fieldTypes",
        kernel: (KERNEL.contributes.fieldTypes ?? []).map((type) => type.key),
      });
    });
  });
});

describe("a kernel entry swapped for another is named, with its replacement (AC2)", () => {
  it("names both keys, although the count is unchanged", () => {
    const events = everyNotificationEvent();
    const swapped = events.map((event) =>
      event.key === "account.welcome" ? { ...event, key: "account.welcomed" } : event,
    );
    expect(swapped).toHaveLength(events.length);
    expect(
      registryProblems(swapped, { slot: "notificationEvents", kernel: KERNEL_EVENTS }),
    ).toEqual([
      '"account.welcomed" is in the registry, and neither the kernel\'s list nor a module contributes it.',
      'The kernel\'s "account.welcome" is not in the registry.',
    ]);
  });

  it("names a module's entry that is missing, with its owner", () => {
    const withoutOne = everyNotificationEvent().filter(
      (event) => event.key !== "order.confirmation",
    );
    expect(
      registryProblems(withoutOne, { slot: "notificationEvents", kernel: KERNEL_EVENTS }),
    ).toEqual(['"order.confirmation", contributed by "commerce", is not in the registry.']);
  });

  it("names a duplicate, and a kernel list that claims a module's key", () => {
    const events = everyNotificationEvent();
    expect(
      registryProblems([...events, events[0]], {
        slot: "notificationEvents",
        kernel: [...KERNEL_EVENTS, "order.confirmation"],
      }),
    ).toEqual([
      `"${events[0]!.key}" is in the registry twice.`,
      'The kernel\'s list names "order.confirmation", which "commerce" contributes.',
    ]);
  });

  it("reads a registry that lists its keys as those keys", () => {
    const keys = everyNotificationEvent().map((event) => event.key);
    expect(registryProblems(keys, { slot: "notificationEvents", kernel: KERNEL_EVENTS })).toEqual(
      [],
    );
  });
});
