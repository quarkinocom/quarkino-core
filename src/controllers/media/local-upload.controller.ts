import type { FastifyReply, FastifyRequest } from "fastify";
import {
  acceptLocalUploadStream,
  LocalUploadRefused,
  readLocalConfigFromEnv,
} from "../../lib/storage/local-storage.js";
import { activeLocation, LOCAL_LOCATION } from "../../lib/storage/s3-storage.js";
import { BadRequestError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";

/**
 * The endpoint a LOCAL grant posts to — this instance standing in for a bucket
 * (M60 T60.7, #50).
 *
 * ## Why it has no authentication, and is not therefore open
 *
 * The signed policy document IS the credential, exactly as it is on S3. A
 * caller that holds one may write ONE object, under a key the server chose,
 * inside conditions the server set, until it expires. Requiring a session on
 * top would make the two modes disagree about who may upload — and the whole
 * claim of the mode flag is that they do not.
 *
 * Nothing here re-implements a condition. `acceptLocalUpload` refuses from
 * inside the signed document, before a byte reaches the disk; a second enforcer
 * at the route is D60.1's failure arriving by the other door, and it would
 * drift from the S3 path the first time either changed.
 */
export async function postLocalUpload(request: FastifyRequest, reply: FastifyReply) {
  // A 404, not a 400: on an instance whose active location is a bucket this
  // path is not an endpoint that refuses — it is an endpoint that does not
  // exist, and saying so is both the honest answer and the one that tells a
  // scanner nothing. The ACTIVE location rather than the environment's mode
  // (#158): named targets are buckets, so the disk receives a grant only when
  // it is where new objects go.
  if (activeLocation() !== LOCAL_LOCATION) {
    throw new NotFoundError({ messageKey: "upload_grant.not_found" });
  }

  const config = readLocalConfigFromEnv();
  const data = await request.file();
  if (!data) throw new BadRequestError({ messageKey: "media.expected_multipart" });

  // `data.fields` carries the parts that arrived BEFORE the file, which is the
  // order the grant's contract states. A client that appends them signs
  // nothing — the same property S3 has, for the same reason.
  const fields: Record<string, string> = {};
  for (const [name, part] of Object.entries(data.fields)) {
    if (part && !Array.isArray(part) && part.type === "field") {
      fields[name] = String(part.value);
    }
  }

  try {
    /*
     * 🔴 The STREAM, not a buffer (#1034).
     *
     * This used to pass `body: await data.toBuffer()`, so the whole file part
     * was in memory before the signature was looked at. The endpoint holds no
     * session on purpose — the signed policy IS the credential — which meant an
     * anonymous caller holding nothing could make this instance buffer up to
     * the multipart ceiling, 200 MB, per request. The check was right and it
     * ran after the cost it was meant to prevent.
     *
     * The repair stays on the driver's side of the line, which is the whole
     * point: this route still evaluates no condition and still has no opinion
     * about size. It hands over the fields and the stream, and the driver
     * decides — authorise, then read what the policy already allowed.
     */
    const { key } = await acceptLocalUploadStream(config, {
      fields,
      contentType: data.mimetype,
      file: data.file,
    });
    return reply.code(204).header("x-object-key", key).send();
  } catch (error) {
    if (error instanceof LocalUploadRefused) {
      // 403, which is what S3 answers a post that fails a policy condition.
      // The message names the condition and nothing else: the conditions came
      // from the server, so naming one discloses only what the server already
      // handed this caller.
      throw new ForbiddenError({
        messageKey: "upload_grant.condition_refused",
        params: { condition: error.condition },
      });
    }
    throw error;
  }
}
