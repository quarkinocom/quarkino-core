import type { FastifyReply, FastifyRequest } from "fastify";
import { currentComposition } from "../../modules/composed.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  listFailedJobs,
  listQueues,
  retryFailedJob,
} from "../../services/system/queues.service.js";
import type { PageRequest } from "../../utils/pagination.js";
import {
  cataloguedPoints,
  extensionPoints,
  systemInfo,
} from "../../services/system/system-info.service.js";

function composed() {
  const composition = currentComposition();
  if (!composition) throw new Error("no composition: the app composes one at boot");
  return composition;
}

/** GET /admin/system/info: what this app runs (M74 T74.5). */
export async function getSystemInfo(request: FastifyRequest, reply: FastifyReply) {
  return reply.send(await systemInfo(request.server.moduleSelection, composed()));
}

/** GET /admin/system/extension-points: every slot, and what this app composed into it. */
export function listExtensionPoints(request: FastifyRequest, reply: FastifyReply) {
  const composition = composed();
  return reply.send({
    slots: extensionPoints(request.server.moduleSelection, composition),
    points: cataloguedPoints(composition),
  });
}

/** GET /admin/system/queues: the queues this app's workers consume (D9 of #1470). */
export async function getQueues(request: FastifyRequest, reply: FastifyReply) {
  return reply.send({ queues: await listQueues(request.server.moduleSelection) });
}

/** GET /admin/system/queues/{queue}/failed: the jobs that used their last attempt. */
export async function getFailedJobs(
  request: FastifyRequest<{ Params: { queue: string }; Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.send(
    await listFailedJobs(request.server.moduleSelection, request.params.queue, request.query),
  );
}

/** POST /admin/system/queues/{queue}/failed/{jobId}/retry: one more attempt. */
export async function postFailedJobRetry(
  request: FastifyRequest<{ Params: { queue: string; jobId: string } }>,
  reply: FastifyReply,
) {
  const { queue, jobId } = request.params;
  const job = await retryFailedJob(request.server.moduleSelection, queue, jobId);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.QueueJobRetried,
      targetType: AuditTargetType.Queue,
      targetId: queue,
      metadata: { jobId: job.id, jobName: job.name, attempts: job.attempts },
    },
    request.log,
  );
  return reply.code(202).send({ job });
}
