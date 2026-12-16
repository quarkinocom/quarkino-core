import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { NothingComposedError } from "../../src/modules/composed.js";
import {
  everyNotificationEvent,
  getEventDefinition,
} from "../../src/services/notifications/events/registry.js";
import { getScanner } from "../../src/services/notifications/reminders/registry.js";

/**
 * Where nothing is composed, the registries whose entries are the units' say
 * so by name (M76 D76.4). This file composes nothing, on purpose.
 *
 * Each of them once answered from a kernel list of every entry the core has.
 * The answer here is decided, not left to fall out: a message resolved to its
 * own key, or an event nobody defines, would hide a caller that runs outside
 * its process's composition, as the upgrade's notice to ops did until the
 * measurement found it.
 */

describe("a registry with no list, read where nothing is composed", () => {
  it("refuses a message rather than answering with its key", () => {
    expect(() => resolveMessage("cart.empty", "en")).toThrow(NothingComposedError);
    expect(() => resolveMessage("cart.empty", "en")).toThrow(/"messages" is read where nothing/);
  });

  it("refuses a notification event, and every event", () => {
    expect(() => getEventDefinition("order.shipped")).toThrow(/"notificationEvents" is read/);
    expect(() => everyNotificationEvent()).toThrow(NothingComposedError);
  });

  it("refuses a reminder scanner", () => {
    expect(() => getScanner("order_unpaid")).toThrow(/"reminderScanners" is read/);
  });
});
