import { readObjectBytes } from "../../lib/storage/media-storage.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import { isServableToAuthorised } from "../media/scan/resolution.js";
import type { ChatBotDialect } from "./dialects.js";
import type { ChatBotFile } from "./transport.js";

/**
 * An asset as a messenger is sent it (M81 T81.16).
 *
 * The bytes are read from storage by the kernel's own reader and uploaded: a
 * messenger is never handed a URL of ours to fetch. A private asset has no
 * public URL to hand, and a signed one would put a credential of the
 * instance's in a third party's log. Who may be sent the asset was decided by
 * whoever composed the message; this reads what it was told to send.
 */

/** An asset that cannot be sent: gone, or larger than the messenger takes. */
export class ChatBotMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatBotMediaError";
  }
}

/** The asset as a photo where it is an image the messenger takes as one, else as a document. */
export async function mediaFileFor(dialect: ChatBotDialect, assetId: string): Promise<ChatBotFile> {
  const asset = await findAssetById(assetId);
  if (!asset) throw new ChatBotMediaError("the asset to send does not exist");
  // 🔒 The message's author decided WHO may have the file. Whether the bytes
  // may leave at all is the scan's verdict, which is about the bytes and not
  // the audience: a file not cleared is sent to nobody.
  if (!isServableToAuthorised(asset)) {
    throw new ChatBotMediaError("the asset has not been cleared to leave the instance");
  }
  const photo =
    /^image\/(?:jpeg|png|webp)$/.test(asset.mimeType) && asset.sizeBytes <= dialect.photoBytes;
  if (!photo && asset.sizeBytes > dialect.documentBytes) {
    throw new ChatBotMediaError("the asset is larger than the messenger takes");
  }
  const bytes = await readObjectBytes(storageForTarget(asset.storageTarget), asset.storageKey);
  return {
    field: photo ? "photo" : "document",
    filename: asset.originalName,
    mimeType: asset.mimeType,
    bytes,
  };
}
