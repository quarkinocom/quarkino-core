import { setReaderCacheControl } from "../../utils/vary.js";
import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  actorFromUser,
  createPost,
  deleteOwnPost,
  editOwnPost,
  listOwnPosts,
  type CreateUgcInput,
} from "../../services/ugc/ugc-post.service.js";
import { uploadUgcAttachment } from "../../services/ugc/ugc-attachment.service.js";
import { reactToPost, reportPost } from "../../services/ugc/ugc-engagement.service.js";
import { ensureUgcPow } from "../../services/ugc/ugc-antiabuse.service.js";
import { getPublicComments, getPublicReviews } from "../../services/ugc/ugc-read.service.js";
import type { CommentSort, ReviewSort } from "../../repositories/ugc/ugc-post.repository.js";
import { createHash } from "node:crypto";
import { BadRequestError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";

type PostBody = CreateUgcInput & {
  bodyFormat?: string;
  powPrefix?: string;
  powSolution?: string;
};

async function postActor(request: FastifyRequest) {
  return actorFromUser(request.authUserId, {
    ip: request.ip,
    userAgent: request.headers["user-agent"] ?? null,
  });
}

function noStore(reply: FastifyReply) {
  return reply.header("cache-control", "private, no-store");
}

/**
 * Enforce the optional proof-of-work gate. Returns true when the request may
 * proceed; otherwise it has already sent a 428 with a fresh challenge.
 */
async function powCleared(request: FastifyRequest, reply: FastifyReply, body: PostBody) {
  const result = await ensureUgcPow(request.server, request.ip, {
    powPrefix: body.powPrefix,
    powSolution: body.powSolution,
  });
  if ("satisfied" in result) return true;
  await noStore(reply)
    .code(428)
    .send({ error: "POW_REQUIRED", ...result });
  return false;
}

export async function postComment(
  request: FastifyRequest<{ Params: { typeKey: string; slug: string }; Body: PostBody }>,
  reply: FastifyReply,
) {
  if (!(await powCleared(request, reply, request.body))) return reply;
  const actor = await postActor(request);
  const post = await createPost(
    {
      type: request.params.typeKey,
      slug: request.params.slug,
      kind: "COMMENT",
      storefront: storefrontReadScope(request),
    },
    actor,
    request.body,
  );
  return noStore(reply).code(201).send(post);
}

export async function postReview(
  request: FastifyRequest<{ Params: { typeKey: string; slug: string }; Body: PostBody }>,
  reply: FastifyReply,
) {
  if (!(await powCleared(request, reply, request.body))) return reply;
  const actor = await postActor(request);
  const post = await createPost(
    {
      type: request.params.typeKey,
      slug: request.params.slug,
      kind: "REVIEW",
      storefront: storefrontReadScope(request),
    },
    actor,
    request.body,
  );
  return noStore(reply).code(201).send(post);
}

export async function postAttachment(
  request: FastifyRequest<{ Params: { typeKey: string; slug: string } }>,
  reply: FastifyReply,
) {
  const file = await request.file();
  if (!file) throw new BadRequestError({ messageKey: "media.file_required" });
  const body = await file.toBuffer();
  const actor = await postActor(request);
  const result = await uploadUgcAttachment(
    {
      type: request.params.typeKey,
      slug: request.params.slug,
      storefront: storefrontReadScope(request),
    },
    actor,
    { filename: file.filename, mimeType: file.mimetype, body },
  );
  return noStore(reply).code(201).send(result);
}

function etagOf(body: unknown): string {
  return `"${createHash("sha1").update(JSON.stringify(body)).digest("base64url")}"`;
}

/** Send a public read with an ETag + short cache; 304 on a matching If-None-Match. */
function sendCached(request: FastifyRequest, reply: FastifyReply, body: unknown) {
  const etag = etagOf(body);
  reply.header("etag", etag);
  // A signed-in reader's thread carries their own reactions (F-057).
  setReaderCacheControl(reply, Boolean(request.authUserId), "public, max-age=30");
  if (request.headers["if-none-match"] === etag) return reply.code(304).send();
  return reply.code(200).send(body);
}

export async function getComments(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { page?: number; pageSize?: number; sort?: CommentSort; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const result = await getPublicComments(request.params.typeKey, request.params.slug, {
    page: request.query.page,
    pageSize: request.query.pageSize,
    sort: request.query.sort,
    locale: request.query.locale,
    viewerId: request.authUserId ?? null,
    storefront: storefrontReadScope(request),
  });
  return sendCached(request, reply, result);
}

export async function getReviews(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string };
    Querystring: { page?: number; pageSize?: number; sort?: ReviewSort; locale?: string };
  }>,
  reply: FastifyReply,
) {
  const result = await getPublicReviews(request.params.typeKey, request.params.slug, {
    page: request.query.page,
    pageSize: request.query.pageSize,
    sort: request.query.sort,
    locale: request.query.locale,
    viewerId: request.authUserId ?? null,
    storefront: storefrontReadScope(request),
  });
  return sendCached(request, reply, result);
}

export async function getMyUgc(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  const result = await listOwnPosts(request.user.userId, request.query);
  return noStore(reply).code(200).send(result);
}

export async function patchMyUgc(
  request: FastifyRequest<{
    Params: { id: string };
    Body: { bodySource: string; bodyFormat?: string; title?: string };
  }>,
  reply: FastifyReply,
) {
  const post = await editOwnPost(request.user.userId, request.params.id, request.body);
  return noStore(reply).code(200).send(post);
}

export async function deleteMyUgc(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteOwnPost(request.user.userId, request.params.id);
  return reply.code(204).send();
}

export async function postReact(
  request: FastifyRequest<{ Params: { id: string }; Body: { value: 1 | -1 | 0 } }>,
  reply: FastifyReply,
) {
  const result = await reactToPost(request.user.userId, request.params.id, request.body.value);
  return noStore(reply).code(200).send(result);
}

export async function postReport(
  request: FastifyRequest<{ Params: { id: string }; Body: { reason?: string } }>,
  reply: FastifyReply,
) {
  const result = await reportPost(
    request.user.userId,
    request.params.id,
    request.body.reason ?? "",
  );
  return noStore(reply).code(201).send(result);
}
