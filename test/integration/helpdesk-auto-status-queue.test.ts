import { afterAll, describe, expect, it } from "vitest";
import {
  HELPDESK_AUTO_CLOSE_INTERVAL_MS,
  HELPDESK_PENDING_AUTO_SOLVE_INTERVAL_MS,
} from "../../src/config/constants.js";
import {
  HELPDESK_AUTO_CLOSE_JOB,
  HELPDESK_PENDING_AUTO_SOLVE_JOB,
  helpdeskQueue,
  scheduleHelpdeskAutoClose,
  scheduleHelpdeskPendingAutoSolve,
} from "../../src/lib/queue/queues.js";

/**
 * The two status sweeps' schedules on the REAL queue (#182 C11; the F-196
 * lesson: what BullMQ refuses is refused at the enqueue, which a mocked queue
 * never sees). Installing twice is one scheduler each, hourly, by name.
 */

afterAll(async () => {
  await helpdeskQueue.removeJobScheduler("helpdesk-auto-close");
  await helpdeskQueue.removeJobScheduler("helpdesk-pending-auto-solve");
});

describe("helpdesk.auto-close and helpdesk.pending-auto-solve on the real queue", () => {
  it("each schedule installs once, hourly, under its key and job name", async () => {
    for (let i = 0; i < 2; i += 1) {
      await scheduleHelpdeskAutoClose(HELPDESK_AUTO_CLOSE_INTERVAL_MS);
      await scheduleHelpdeskPendingAutoSolve(HELPDESK_PENDING_AUTO_SOLVE_INTERVAL_MS);
    }
    expect(await helpdeskQueue.getJobScheduler("helpdesk-auto-close")).toMatchObject({
      name: HELPDESK_AUTO_CLOSE_JOB,
      every: 60 * 60 * 1000,
    });
    expect(await helpdeskQueue.getJobScheduler("helpdesk-pending-auto-solve")).toMatchObject({
      name: HELPDESK_PENDING_AUTO_SOLVE_JOB,
      every: 60 * 60 * 1000,
    });
    const schedulers = (await helpdeskQueue.getJobSchedulers()).filter((s) =>
      ["helpdesk-auto-close", "helpdesk-pending-auto-solve"].includes(s.key),
    );
    expect(schedulers).toHaveLength(2);
  });
});
