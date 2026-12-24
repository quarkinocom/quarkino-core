import { describe, expect, it } from "vitest";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { selectModules } from "../../src/modules/selection.js";
import { API_CONTRACT_VERSION } from "../../src/plugins/swagger.plugin.js";
import { declaredEvents } from "../../src/services/events/registry.js";
import { webhookEventEntries } from "../../src/services/webhooks/catalogue.js";

/**
 * #244: what a receiver is told about when an event first arrives. The
 * catalogue (`GET /admin/webhooks/events`, and the API document's `webhooks`)
 * promises each payload from `since`. A `since` above the contract's own
 * version promises it from a release that does not exist yet, as the test
 * event and three events once did with `2.0.0` while the line starts at 1.0.0.
 */

const parts = (version: string): number[] => version.split(".").map(Number);

/** Whether `a` is a later release than `b`, both `<major>.<minor>.<patch>`. */
function later(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) {
    if (x[i]! !== y[i]!) return x[i]! > y[i]!;
  }
  return false;
}

describe("the webhook catalogue's `since`", () => {
  const every = composeUnits(selectModules("all").units);
  const entries = runInComposition(every, () => webhookEventEntries(declaredEvents()));

  it("lists every event of every module, so no event escapes the check", () => {
    expect(entries.length).toBeGreaterThan(1);
    expect(entries.at(-1)!.key).toBe("webhook.test");
  });

  it("names no release above the API contract's own version, for any event or the test event", () => {
    const ahead = entries
      .filter((entry) => later(entry.since, API_CONTRACT_VERSION))
      .map((entry) => `${entry.key} says since ${entry.since}`);
    expect(ahead, `the contract is ${API_CONTRACT_VERSION}`).toEqual([]);
  });
});
