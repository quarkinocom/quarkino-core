import type { Job } from "bullmq";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deliveries = vi.hoisted(() => ({
  sendWebhookDelivery: vi.fn(),
  sweepOverdueWebhookDeliveries: vi.fn(),
}));
vi.mock("../../src/services/webhooks/deliveries.js", async (original) => ({
  ...(await original<typeof import("../../src/services/webhooks/deliveries.js")>()),
  ...deliveries,
}));

const { processWebhookJob, SWEEP_JOB } =
  await import("../../src/lib/queue/workers/webhook.worker.js");
const { SEND_JOB, webhookBackoff, WebhookRetryLater, WEBHOOK_RETRY_DELAYS_MS } =
  await import("../../src/services/webhooks/deliveries.js");

/**
 * The outbound webhook worker (#1246 T4): an attempt to be tried again goes
 * back to the queue with the wait the row records; anything else completes.
 */

const job = (name: string, data: object = {}) => ({ name, data }) as unknown as Job;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the webhook worker", () => {
  it("throws a retry back to the queue with the attempt's own wait, which the backoff takes", async () => {
    deliveries.sendWebhookDelivery.mockResolvedValue({
      outcome: "retry",
      statusCode: 500,
      error: "answered 500",
      delayMs: 300_000,
    });
    const thrown = await processWebhookJob(job(SEND_JOB, { deliveryId: "d1" })).catch(
      (error: unknown) => error,
    );
    expect(deliveries.sendWebhookDelivery).toHaveBeenCalledWith("d1");
    expect(thrown).toBeInstanceOf(WebhookRetryLater);
    expect(webhookBackoff(1, "webhook", thrown as Error)).toBe(300_000);
    // Any other error waits the schedule's first step.
    expect(webhookBackoff(1, "webhook", new Error("boom"))).toBe(WEBHOOK_RETRY_DELAYS_MS[0]);
  });

  it("completes a delivered, a failed and a skipped attempt: none of them is tried again", async () => {
    for (const result of [
      { outcome: "delivered", statusCode: 200 },
      { outcome: "failed", statusCode: 410, error: "answered 410", retryable: false },
      { outcome: "skipped", reason: "it is DELIVERED" },
    ]) {
      deliveries.sendWebhookDelivery.mockResolvedValueOnce(result);
      await expect(processWebhookJob(job(SEND_JOB, { deliveryId: "d1" }))).resolves.toBeUndefined();
    }
  });

  it("runs the sweep on its own job, and ignores a job of another name", async () => {
    deliveries.sweepOverdueWebhookDeliveries.mockResolvedValue(3);
    await processWebhookJob(job(SWEEP_JOB));
    expect(deliveries.sweepOverdueWebhookDeliveries).toHaveBeenCalledTimes(1);
    await processWebhookJob(job("something-else"));
    expect(deliveries.sendWebhookDelivery).not.toHaveBeenCalled();
  });
});
