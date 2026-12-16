import { Worker, type Job } from "bullmq";
import { createRedisConnection } from "../connection.js";
import { QueueName } from "../queue-names.js";
import { logger } from "../../logger.js";
import { getRevalidationConfig } from "../../../services/settings/workflow-settings.js";
import { signWebhookBody } from "../../webhooks/sign.js";
import { isPolicyRefusal, safeFetch } from "../../http/safe-fetch.js";

/**
 * Sends one signed revalidation webhook to the frontend (M16). A non-2xx or a
 * network error throws, so BullMQ retries and finally dead-letters — a failed
 * webhook never rolls back the content write that produced it. A config removed
 * since enqueue → nothing to send.
 *
 * ## 🔒 Through the outbound boundary (#757)
 *
 * This URL is a SETTING, so an operator can point it anywhere — including at
 * the cloud metadata service, from inside the network perimeter, with the
 * instance's own credentials as the ceiling. It goes through `safeFetch` for
 * the same reason every other configured host does.
 *
 * 🔴 **The one deployment this would otherwise break has its own setting.** A
 * storefront beside this server — a sibling container, a compose service name,
 * a box on the LAN — is a normal way to run this product, and the boundary
 * refuses private addresses. `revalidate_allow_private_network` is the
 * operator's explicit claim that theirs is internal. It defaults to OFF, and
 * even ON it widens the table by private and loopback only: the metadata
 * service stays refused, because it is never a storefront.
 *
 * **Redirects are not followed on a POST**, by `safeFetch`'s own rule and
 * especially here — the body carries an HMAC, and following a 3xx would hand a
 * valid signature to a host the target chose rather than the operator.
 */
export async function processRevalidation(job: Job): Promise<void> {
  const config = await getRevalidationConfig();
  if (!config) return;

  const body = JSON.stringify(job.data);
  const signature = signWebhookBody(body, config.secret);
  try {
    const res = await safeFetch(config.url, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-revalidate-signature": `sha256=${signature}`,
      },
      allowPrivateNetwork: config.allowPrivateNetwork,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`revalidation webhook returned ${res.status}`);
    }
  } catch (error) {
    if (isPolicyRefusal(error)) {
      // 🔴 The failure names the setting that would allow it. An operator whose
      // revalidation stopped must not have to guess why: "refused by policy" and
      // "the frontend is down" are different problems with different fixes, and
      // one of them is a checkbox.
      throw new Error(
        `revalidation webhook refused by policy (${error.reason}). If this storefront is on a ` +
          `private network, enable the "revalidate_allow_private_network" setting.`,
        { cause: error },
      );
    }
    throw error;
  }
}

export function startRevalidationWorker(): Worker {
  const worker = new Worker(QueueName.Revalidation, processRevalidation, {
    connection: createRedisConnection(),
    concurrency: 5,
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { jobId: job?.id, attemptsMade: job?.attemptsMade, error: err.message },
      "revalidation job failed",
    );
  });

  return worker;
}
