import { revalidationQueue } from "../../lib/queue/queues.js";
import { getRevalidationConfig } from "../settings/workflow-settings.js";

/**
 * On-demand revalidation of the frontend (M16 T16.5). A content change enqueues a
 * signed webhook telling the Next.js frontend to re-render exactly the affected
 * pages. Called from `bustContentPagesForEntry` with the SAME fan-out keys as the
 * cache bust (self + incoming + outgoing), so one write busts our cache AND asks
 * the frontend to ISR-revalidate the same paths. A no-op when unconfigured — a
 * content write must never fail because the frontend is unreachable.
 */

export interface RevalidationTarget {
  typeKey: string;
  slug: string;
}

export interface RevalidationPayload {
  paths: string[];
  tags: string[];
  at: string;
}

/** Build the de-duplicated `{paths, tags}` payload from the affected page keys. */
export function buildRevalidationPayload(targets: RevalidationTarget[]): RevalidationPayload {
  const paths = [...new Set(targets.map((t) => `/${t.typeKey}/${t.slug}`))];
  const tags = [...new Set(targets.map((t) => `type:${t.typeKey}`))];
  return { paths, tags, at: new Date().toISOString() };
}

/**
 * Enqueue one signed revalidation webhook for the affected pages. No-op when the
 * revalidation config (URL + secret in Settings) is absent, or when nothing is
 * affected. The signed POST + retry/dead-letter happen in the worker.
 */
export async function enqueueRevalidation(targets: RevalidationTarget[]): Promise<void> {
  if (targets.length === 0) return;
  const config = await getRevalidationConfig();
  if (!config) return; // feature off → silent no-op

  const payload = buildRevalidationPayload(targets);
  await revalidationQueue.add("revalidate", payload);
}
