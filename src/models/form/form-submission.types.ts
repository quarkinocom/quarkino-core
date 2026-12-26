import type { FormFieldType, FormSubmissionStatus } from "../../generated/prisma/enums.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type { AssetScanDto } from "../media/media-view.js";
import type { ActorRef } from "../../services/actor/actor.js";

export interface SubmitFormBody {
  values: Record<string, unknown>;
}

/** A file a visitor attached to a lead, and where an operator opens it (F-222). */
export interface SubmissionFileDTO {
  assetId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** Relative to the API; answered to the operator's own session, never a public address. */
  downloadUrl: string;
  /** What the virus scanner said: the download is a 404 unless it is `CLEAN` or `SKIPPED`. */
  scan: AssetScanDto;
}

export interface SubmissionValueDTO {
  key: string;
  label: string;
  type: FormFieldType;
  value: string | number | boolean | string[] | null;
  /** On a FILE answer whose file still exists; null when it is gone. */
  file?: SubmissionFileDTO | null;
}

/**
 * Where a reply's notification got to (#915).
 *
 * Three states, not two, because `deliveredAt: null` on its own cannot tell
 * "still on its way" from "it will never arrive" — and those are the two
 * answers an operator acts on differently.
 */
export type ReplyDeliveryState = "queued" | "delivered" | "failed";

export interface SubmissionReplyDTO {
  id: string;
  body: string;
  adminEmail: string | null;
  /**
   * When the notifier was handed this reply (#915).
   *
   * This field was called `emailedAt`, and it recorded exactly this value: the
   * hand-off. `notify()` returns `Promise<void>` and swallows every failure by
   * design, so nothing downstream ever corrected it — a reply the provider
   * refused still read "emailed", and the panel showed a green tick over a
   * message the customer never received.
   */
  queuedAt: string | null;
  /** When a provider actually accepted it, from the delivery log. */
  deliveredAt: string | null;
  /** `null` when no delivery row exists at all — the event is switched off. */
  deliveryState: ReplyDeliveryState | null;
  /** Why it did not arrive, on a `failed` state. The redacted reason. */
  deliveryError: string | null;
  createdAt: string;
}

export interface SubmissionListItemDTO {
  id: string;
  formSlug: string;
  formTitle: string;
  contactName: string | null;
  /** Null when the sender gave only a phone. */
  contactEmail: string | null;
  contactPhone: string | null;
  isRead: boolean;
  status: FormSubmissionStatus;
  replyCount: number;
  createdAt: string;
}

export interface SubmissionDetailDTO {
  id: string;
  formSlug: string;
  formTitle: string;
  userId: string | null;
  /** The account it was submitted from, resolved (#545); null for a guest. */
  user: ActorRef | null;
  contactName: string | null;
  /** Null when the sender gave only a phone; a reply then cannot be emailed. */
  contactEmail: string | null;
  contactPhone: string | null;
  values: SubmissionValueDTO[];
  isRead: boolean;
  status: FormSubmissionStatus;
  createdAt: string;
  replies: SubmissionReplyDTO[];
}

export interface SubmissionListResult {
  submissions: SubmissionListItemDTO[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ListSubmissionsQuery extends ListQueryInput {
  formSlug?: string;
  isRead?: boolean;
  status?: FormSubmissionStatus;
  page?: number;
  pageSize?: number;
}

export interface ReplyBody {
  body: string;
}

export interface MarkReadBody {
  isRead: boolean;
}

export interface UpdateStatusBody {
  status: FormSubmissionStatus;
}
