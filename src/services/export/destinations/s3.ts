import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type {
  DeliveryRequest,
  DeliveryResult,
  DestinationDriver,
  ResolvedDestination,
} from "./types.js";

/**
 * The S3-compatible delivery driver (M57 T57.10, D57.9).
 *
 * `@aws-sdk/client-s3` is already a dependency — `src/lib/storage/s3-storage.ts`
 * speaks it for the media store — so this adds no package. It is a separate
 * client rather than a reuse of that one because the two answer different
 * questions: the media store is THIS instance's own bucket, configured from the
 * environment; a destination is SOMEBODY ELSE'S bucket, configured from a row,
 * with a credential that must never be logged.
 *
 * ## `forcePathStyle` is on, and it is not a preference
 *
 * Virtual-host addressing puts the bucket name in the hostname, which means the
 * host actually connected to is derived from operator-supplied data AFTER the
 * endpoint has been validated. Path style keeps the connection going to the
 * host that was checked.
 */
export const s3DestinationDriver: DestinationDriver = {
  kind: "S3",

  async deliver(
    destination: ResolvedDestination,
    request: DeliveryRequest,
  ): Promise<DeliveryResult> {
    const client = new S3Client({
      endpoint: destination.endpoint,
      region: destination.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: destination.credentials.accessKeyId,
        secretAccessKey: destination.credentials.secretAccessKey,
      },
    });

    try {
      await client.send(
        new PutObjectCommand({
          Bucket: destination.bucket,
          Key: request.key,
          Body: request.body,
          ContentType: request.contentType,
          ...(request.contentLength === undefined ? {} : { ContentLength: request.contentLength }),
        }),
      );
    } finally {
      // The client holds a socket pool. A schedule that fires nightly for a
      // year would otherwise leave three hundred of them behind in the worker.
      client.destroy();
    }

    return { objectKey: request.key, bytes: request.contentLength ?? 0 };
  },
};
