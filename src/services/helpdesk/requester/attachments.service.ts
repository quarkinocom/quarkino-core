import { randomUUID } from "node:crypto";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
  PRIVATE_FILE_DOORS,
  type PrivateFileDoor,
} from "../../../modules/kernel/public/private-files.js";
import {
  findAttachableAssets,
  findMessageAttachments,
  findMessagesCarryingAsset,
  insertMessageAttachments,
  spendIntents,
} from "../../../repositories/helpdesk/attachment.repository.js";
import { findLiveGuestLinkById } from "../../../repositories/helpdesk/guest-link.repository.js";
import { findVisitorStanding } from "../../../repositories/helpdesk/visitor.repository.js";
import type { RequesterTicketRow } from "../../../repositories/helpdesk/requester.repository.js";
import { operatorMayReadFile, operatorReaderId } from "../core/desk-file-access.js";
import { ValidationError } from "../../../utils/app-error.js";
import { assetIntent, defineAssetIntent, mayReferenceAsset } from "../../media/asset-intent.js";
import { defineUploadPolicy } from "../../media/define.js";
import { acceptUpload } from "../../media/media.service.js";
import { FORM_FILE_MIME, MAX_FORM_FILE_BYTES } from "../../media/policy-defaults.js";
import { mintDoorLink, type MintedLink } from "../../media/private-link.service.js";
import { defineStrategy } from "../../strategies/define.js";
import type { RequesterAttachmentView } from "./ticket-view.js";

/**
 * The files of a conversation's thread, as its requester and its operators send
 * and read them (#182 C6, #329, D-011 §9.4).
 *
 * - **Upload** is bound to the conversation: the asset is accepted under the
 *   `helpdesk_attachment` policy (private, 10 MB, images and PDF), in the
 *   conversation's organisation, with the intent
 *   `helpdesk_message:<id>:<this upload's own id>`.
 * - **Attach**: a reply names its files by id; each must have been uploaded by
 *   whoever sends it, for this conversation, not yet attached, and not infected.
 *   So an operator cannot send what the requester uploaded and thought better
 *   of, and a requester cannot send, and so open, an operator's file.
 *   The rows are written in the reply's transaction.
 * - **Read**: the thread lists a message's files (an infected one never; one
 *   not yet scanned as `pending`), and a file opens only through the kernel's
 *   signed link, minted through the helpdesk's door: the reader must be the
 *   requester of a conversation where the file is on a PUBLIC message. A note's
 *   file is never theirs, and a revoked guest link closes its file links too,
 *   as a revoked widget visitor closes theirs (#183 D3).
 * - **The desk** reads the same files on every message it lists, and opens
 *   one through the same door as an operator who may see the conversation, a
 *   note's file included (`desk-file-access.ts`).
 */

export const HELPDESK_ATTACHMENT_POLICY = "helpdesk_attachment";

/** The upload policy a helpdesk message's files are accepted under. */
export const helpdeskAttachmentPolicy = defineUploadPolicy({
  key: HELPDESK_ATTACHMENT_POLICY,
  name: "Helpdesk attachments",
  description:
    "Files sent on a helpdesk conversation: a requester's screenshot or receipt, an operator's instructions. Private: what somebody sends their support team is theirs and the team's.",
  maxFiles: 5,
  minBytes: 1,
  maxBytes: MAX_FORM_FILE_BYTES,
  // The things a member of the public may send us, as the form file and the
  // return evidence say it: one answer, so the three cannot drift.
  allowedMimeTypes: [...FORM_FILE_MIME],
  allowedKinds: ["IMAGE", "RAW"],
  isPrivate: true,
  fa: {
    name: "پیوست‌های پشتیبانی",
    description:
      "فایل‌هایی که در یک گفت‌وگوی پشتیبانی فرستاده می‌شوند: تصویر یا رسید درخواست‌کننده، یا راهنمای کارشناس. خصوصی‌اند.",
  },
});

/** What a helpdesk upload is for: one conversation. */
export const helpdeskMessageIntent = defineAssetIntent({
  key: "helpdesk_message",
  description:
    "A file for a message on one helpdesk conversation: the conversation's id, then the upload's own.",
});

/**
 * What one upload is bound to: the conversation, and itself. The kernel answers
 * an upload of the same bytes for the same intent with the row it already has,
 * whoever uploaded it. Two sides and several operators upload to one
 * conversation, so with the conversation alone the second person to send a
 * file, or the same one sending it twice, was handed a row that is somebody
 * else's or already spent, and could never send it (#329). The stored object
 * is still shared: it is named by its bytes.
 */
const intentFor = (conversationId: string) =>
  assetIntent(helpdeskMessageIntent.key, conversationId, randomUUID());

/**
 * Whether this upload is bound to the conversation. One accepted before #329
 * names the conversation alone, and is still its uploader's to send.
 */
function boundTo(conversationId: string, uploadIntent: string): boolean {
  const conversation = assetIntent(helpdeskMessageIntent.key, conversationId);
  return uploadIntent === conversation || uploadIntent.startsWith(`${conversation}:`);
}

export interface ConversationUpload {
  body: Buffer;
  contentType: string;
  originalName: string;
}

/**
 * Accept a file somebody will send on the conversation: a signed-in
 * requester's or an operator's (`userId`), or a widget visitor's (#183 D3), uploaded as nobody
 * (null) unless the visitor acts as their linked account. The asset is bound to
 * the conversation, and only its uploader may then send it.
 */
export async function uploadConversationFile(
  conversation: Pick<RequesterTicketRow, "id" | "organizationId">,
  userId: string | null,
  file: ConversationUpload,
): Promise<RequesterAttachmentView> {
  const asset = await acceptUpload({
    organizationId: conversation.organizationId,
    body: file.body,
    contentType: file.contentType,
    originalName: file.originalName,
    createdById: userId,
    uploadIntent: intentFor(conversation.id),
    policyKey: HELPDESK_ATTACHMENT_POLICY,
  });
  return viewOf(asset);
}

function viewOf(asset: {
  id: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
  scanStatus: string;
}): RequesterAttachmentView {
  return {
    id: asset.id,
    name: asset.originalName,
    size: asset.sizeBytes,
    mime: asset.mimeType,
    state: asset.scanStatus === "PENDING" ? "pending" : "available",
  };
}

const notUsable = () => new ValidationError({ attachmentIds: "helpdesk.attachment_not_usable" });

/**
 * File these assets under the message, in the reply's transaction. One
 * refusal for every reason (missing, another conversation's, somebody else's,
 * already attached, infected), so the field is not an oracle over asset ids.
 */
export async function linkAttachments(
  tx: Prisma.TransactionClient,
  conversation: Pick<RequesterTicketRow, "id" | "organizationId">,
  /** Who sends the message: the account, or nobody's (a visitor with no account). */
  author: { userId?: string | null },
  messageId: string,
  ids: readonly string[],
  now: Date = new Date(),
): Promise<void> {
  const unique = [...new Set(ids)];
  const assets = await findAttachableAssets(tx, conversation.organizationId, unique);
  const usable = assets.filter(
    (asset) =>
      asset.scanStatus !== "INFECTED" &&
      asset.scanStatus !== "FAILED" &&
      boundTo(conversation.id, asset.uploadIntent) &&
      mayReferenceAsset(asset, asset.uploadIntent, author.userId ?? null),
  );
  if (usable.length !== unique.length) throw notUsable();
  // A second reply racing this one for the same file spends nothing.
  if ((await spendIntents(tx, unique, now)) !== unique.length) throw notUsable();
  await insertMessageAttachments(tx, messageId, unique);
}

/** The files of these messages, by message, as a reader is shown them. */
export async function attachmentsOfMessages(
  messageIds: readonly string[],
): Promise<Map<string, RequesterAttachmentView[]>> {
  const rows = await findMessageAttachments(messageIds);
  const byMessage = new Map<string, RequesterAttachmentView[]>();
  for (const row of rows) {
    // An infected file is withheld from everyone; a failed scan is not a verdict.
    if (row.asset.scanStatus === "INFECTED" || row.asset.scanStatus === "FAILED") continue;
    const list = byMessage.get(row.ownerId) ?? [];
    list.push(viewOf(row.asset));
    byMessage.set(row.ownerId, list);
  }
  return byMessage;
}

/**
 * The reader a link is minted for: an account, a guest link, a widget visitor
 * (#183 D3), or an operator reading one conversation in the organisation they
 * act in.
 */
export type AttachmentReader =
  | { userId: string }
  | { guestLinkId: string }
  | { visitorId: string }
  | { operatorId: string; actingOrganizationId: string; conversationId: string };

const readerString = (reader: AttachmentReader): string =>
  "operatorId" in reader
    ? `operator:${operatorReaderId(reader.operatorId, reader.actingOrganizationId, reader.conversationId)}`
    : "userId" in reader
      ? `user:${reader.userId}`
      : "guestLinkId" in reader
        ? `guest:${reader.guestLinkId}`
        : `visitor:${reader.visitorId}`;

/**
 * Whether this reader may read this file now: for a requester, it is on a
 * PUBLIC message of a conversation that is theirs (their account's, or the one
 * their live guest link opens); for an operator, it is on a message of the
 * conversation their link names, which they may still see.
 */
async function mayRead(reader: string, assetId: string): Promise<boolean> {
  const colon = reader.indexOf(":");
  const kind = reader.slice(0, colon);
  const id = reader.slice(colon + 1);
  if (colon <= 0 || id === "") return false;
  const carrying = (await findMessagesCarryingAsset(assetId)).filter(
    (message) => message.kind === "TEXT",
  );
  if (kind === "operator") {
    // A note's file is the desk's: every visibility, before the requester's filter.
    return operatorMayReadFile(
      id,
      carrying.map((message) => message.conversation.id),
    );
  }
  const messages = carrying.filter((message) => message.visibility === "PUBLIC");
  if (messages.length === 0) return false;
  if (kind === "user") {
    return messages.some((message) => message.conversation.requesterUserId === id);
  }
  if (kind === "guest") {
    const link = await findLiveGuestLinkById(id, new Date());
    if (!link) return false;
    return messages.some(
      (message) =>
        message.conversation.id === link.conversationId &&
        message.conversation.organizationId === link.organizationId &&
        message.conversation.requesterUserId === null,
    );
  }
  if (kind === "visitor") {
    // A visitor's own conversation that names no account: a linked one is the
    // account's, read through the account's door (rule 1 of the D2 review).
    const visitor = await findVisitorStanding(id);
    if (!visitor || visitor.revokedAt !== null) return false;
    return messages.some(
      (message) =>
        message.conversation.requesterVisitorId === id &&
        message.conversation.requesterUserId === null,
    );
  }
  return false;
}

/** The helpdesk's door to its files, in the kernel's `kernel.media.privateFileDoors`. */
export const helpdeskAttachmentDoor = defineStrategy<PrivateFileDoor>(PRIVATE_FILE_DOORS, {
  key: HELPDESK_ATTACHMENT_POLICY,
  label: "Helpdesk attachments",
  implementation: { mayRead },
});

/**
 * A short-lived signed link to one file of the reader's conversation. A file
 * they may not read (a note's, another conversation's, one that does not
 * exist) is one 404, the kernel's.
 */
export function mintAttachmentLink(reader: AttachmentReader, assetId: string): Promise<MintedLink> {
  return mintDoorLink(HELPDESK_ATTACHMENT_POLICY, readerString(reader), assetId);
}
