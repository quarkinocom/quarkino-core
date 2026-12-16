import { describe, expect, it, vi } from "vitest";
import { makeNotifyMock, makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * A module-scoped double does not carry one case's calls into the next (#682).
 *
 * The property is proved by OBSERVING it, not by asserting that
 * `vitest.config.ts` carries `clearMocks`. A configuration check would pass on
 * a config whose option had been renamed, moved under a pool that no longer
 * applies, or made ineffective by a later `setupFiles` entry — every one of
 * which leaves the declaration true and the behaviour gone.
 *
 * So the two cases below are ORDERED and the first one deliberately dirties the
 * double the second one asserts is clean. That is the exact shape M51 found in
 * `admin-notification-templates.test.ts`: every negative queue assertion in
 * that file had been reading the previous case's send, and one line in
 * `beforeEach` fixed it — for that file only.
 *
 * There is deliberately no `beforeEach` in this file. Adding one would make it
 * a test of per-file discipline, which is the thing that failed.
 */
describe("a module-scoped queue double is clean at the start of every case (#682)", () => {
  const queues = makeQueueMocks();
  const { notify } = makeNotifyMock();

  it("enqueues, on purpose, so the next case has something to read", async () => {
    await queues.notificationDeliveryQueue.add("deliver", { id: "m53" });
    notify("order.paid", { orderId: "m53" });

    // The premise, asserted before the property. A first case that quietly
    // enqueued nothing would leave the second one passing vacuously, and a
    // vacuous pass is indistinguishable from a real one from the outside.
    expect(queues.notificationDeliveryQueue.add).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("does not see the previous case's send", () => {
    expect(
      queues.notificationDeliveryQueue.add,
      "the previous case enqueued once. Seeing that call here means every " +
        '"nothing was queued" assertion in the suite is reading its neighbour.',
    ).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});

/**
 * The clear must not take the implementation with it.
 *
 * `mockReset` would, and a file that configures a double once — in a
 * `beforeAll`, or at module scope — would then get `undefined` back from the
 * second case onwards. That failure is quiet: the call still happens, the value
 * is just missing, and it surfaces somewhere downstream.
 */
describe("clearing calls does not clear implementations", () => {
  const resolver = vi.fn().mockResolvedValue("configured once");

  it("uses the implementation in the first case", async () => {
    expect(await resolver()).toBe("configured once");
  });

  it("still has the implementation in the second, with the call log emptied", async () => {
    expect(resolver).not.toHaveBeenCalled();
    expect(await resolver()).toBe("configured once");
  });
});
