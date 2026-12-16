import { describe, expect, it } from "vitest";

/**
 * The worker process's table of units' jobs on other units' queues (M76
 * T76.2): what an enabled unit handles, what a disabled one only names, and
 * the refusal where nothing was installed. Its own file: the table is the
 * process's, and each vitest file is a process of its own.
 */

const { installJobHandlers, isKnownJob, jobHandlerFor } =
  await import("../../src/lib/queue/job-handlers.js");

const run = async () => {};
const job = (name: string) => ({ queue: "notification-reminder", name, run });

describe("the job handler table", () => {
  it("refuses a lookup before anything is installed, naming who installs it", () => {
    expect(() => jobHandlerFor("notification-reminder", "price-sample")).toThrow(
      /No job handlers are installed: startWorker installs/,
    );
    expect(() => isKnownJob("notification-reminder", "price-sample")).toThrow(
      /No job handlers are installed/,
    );
  });

  it("answers an enabled unit's handler, and only knows a disabled unit's name", () => {
    const sample = job("price-sample");
    installJobHandlers([{ jobs: [sample] }], [{ jobs: [job("claim-sla")] }]);

    expect(jobHandlerFor("notification-reminder", "price-sample")).toBe(sample);
    expect(isKnownJob("notification-reminder", "price-sample")).toBe(true);

    expect(jobHandlerFor("notification-reminder", "claim-sla")).toBeUndefined();
    expect(isKnownJob("notification-reminder", "claim-sla")).toBe(true);

    expect(jobHandlerFor("notification-reminder", "nobody")).toBeUndefined();
    expect(isKnownJob("notification-reminder", "nobody")).toBe(false);
    // Keyed by queue and name: the same name on another queue is another job.
    expect(jobHandlerFor("exchange-rate", "price-sample")).toBeUndefined();
  });

  it("replaces the table on a second install", () => {
    installJobHandlers([{ jobs: [job("price-sample")] }]);
    installJobHandlers([]);
    expect(jobHandlerFor("notification-reminder", "price-sample")).toBeUndefined();
    expect(isKnownJob("notification-reminder", "price-sample")).toBe(false);
  });
});
