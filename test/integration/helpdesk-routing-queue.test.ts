import { afterAll, describe, expect, it } from "vitest";
import {
  HELPDESK_ROUTE_INTERVAL_MS,
  HELPDESK_UNASSIGN_DEPARTED_INTERVAL_MS,
} from "../../src/config/constants.js";
import {
  helpdeskQueue,
  scheduleHelpdeskDepartedSweep,
  scheduleHelpdeskRouteSweep,
} from "../../src/lib/queue/queues.js";
import {
  HELPDESK_ROUTE_JOB,
  HELPDESK_ROUTE_SCHEDULE,
  HELPDESK_UNASSIGN_DEPARTED_JOB,
  HELPDESK_UNASSIGN_DEPARTED_SCHEDULE,
  enqueueDepartedSweep,
  requestRouting,
} from "../../src/services/helpdesk/routing/triggers.js";

/**
 * The routing jobs against the REAL queue (#182 C8; the F-196 lesson: a job
 * BullMQ refuses fails at the enqueue, which a mocked queue never sees).
 * Each can be enqueued, a second request for one target while it waits is the
 * same job, and a finished job leaves nothing behind that would swallow the
 * next request.
 */

const id = () => `c8q${Math.random().toString(36).slice(2, 10)}`;

afterAll(async () => {
  await helpdeskQueue.removeJobScheduler(HELPDESK_ROUTE_SCHEDULE);
  await helpdeskQueue.removeJobScheduler(HELPDESK_UNASSIGN_DEPARTED_SCHEDULE);
});

describe("helpdesk.route and helpdesk.unassign-departed on the real queue", () => {
  it("a conversation's request is one job by its id, removed when done, so the next request is a new job", async () => {
    const conversationId = id();
    await requestRouting({ conversationId });
    await requestRouting({ conversationId, notTo: "someone" });
    const job = await helpdeskQueue.getJob(`route-${conversationId}`);
    expect(job).toBeDefined();
    expect(job!.name).toBe(HELPDESK_ROUTE_JOB);
    // The first request's data: the second was the same waiting job.
    expect(job!.data).toEqual({ conversationId });
    expect(job!.opts).toMatchObject({ removeOnComplete: true, removeOnFail: true, attempts: 1 });
    await job!.remove();
    await requestRouting({ conversationId, notTo: "someone" });
    const again = await helpdeskQueue.getJob(`route-${conversationId}`);
    expect(again!.data).toEqual({ conversationId, notTo: "someone" });
    await again!.remove();
  });

  it("a department's request and a departed-member request enqueue under their own ids", async () => {
    const departmentId = id();
    await requestRouting({ organizationId: "o", departmentId });
    const dept = await helpdeskQueue.getJob(`route-dept-${departmentId}`);
    expect(dept?.data).toEqual({ organizationId: "o", departmentId });
    await dept!.remove();

    const userId = id();
    await enqueueDepartedSweep({ organizationId: "o", userId });
    const departed = await helpdeskQueue.getJob(`departed-o-${userId}`);
    expect(departed?.name).toBe(HELPDESK_UNASSIGN_DEPARTED_JOB);
    expect(departed?.data).toEqual({ organizationId: "o", userId });
    await departed!.remove();
  });

  it("the two schedules install, with their keys and job names", async () => {
    await scheduleHelpdeskRouteSweep(HELPDESK_ROUTE_INTERVAL_MS);
    await scheduleHelpdeskDepartedSweep(HELPDESK_UNASSIGN_DEPARTED_INTERVAL_MS);
    const route = await helpdeskQueue.getJobScheduler(HELPDESK_ROUTE_SCHEDULE);
    const departed = await helpdeskQueue.getJobScheduler(HELPDESK_UNASSIGN_DEPARTED_SCHEDULE);
    expect(route).toMatchObject({ name: HELPDESK_ROUTE_JOB, every: 30_000 });
    expect(departed).toMatchObject({
      name: HELPDESK_UNASSIGN_DEPARTED_JOB,
      every: 24 * 60 * 60 * 1000,
    });
  });
});
