import { limitsApi } from "../../../modules/kernel/public/limits.js";
import { LimitReachedError } from "../../../utils/app-error.js";
import { addressHashKey } from "../../security/address-key.js";
import { hashAddress } from "../../security/ip-address.js";
import { visitorStartBucket } from "./address-bucket.js";

/**
 * How much one widget visitor, and one address, may do (#183 D3, rule 7 of
 * the D2 security review). Bans are D9's; these are the counts.
 *
 * Every limit is counted twice: per visitor, and per address bucket (an IPv4
 * address, or an IPv6 /64, `visitorStartBucket`), under the bucket's keyed
 * digest so no counter's key names an address. The visitor's count stops one
 * browser; the bucket's stops one machine minting visitor after visitor to
 * get round it (ten new visitors a minute, D2's limit, each with a fresh
 * budget). The bucket's numbers are a few visitors' worth, so an office or a
 * carrier's NAT, where several people chat at once behind one address, is not
 * stopped by one of them.
 *
 * | What                  | Visitor     | Address bucket | Why                                                                                         |
 * | --------------------- | ----------- | -------------- | ------------------------------------------------------------------------------------------- |
 * | Message sent          | 20 a minute | 60 a minute    | A person types a few a minute; 20 leaves room to paste a list line by line.                  |
 * | Conversation opened   | 5 an hour   | 20 an hour     | One chat is open at a time (the 409); five fresh ones an hour is a lot of separate questions. |
 * | File uploaded         | 20 an hour  | 60 an hour     | Screenshots and receipts, a few per chat; each is up to 10 MB of storage.                    |
 * | Receipt               | 120 a minute| 600 a minute   | Sent as messages arrive and are seen: two per message, at most.                              |
 * | Transcript emailed    | 5 a day     | 20 a day       | An email to an address the visitor typed: the instance's sending reputation is at stake.     |
 * | Realtime ticket       | 10 a minute | 60 a minute    | One per (re)connection; a reconnect loop is not a reason to mint hundreds.                    |
 *
 * Beside these: a transcript once per conversation an hour, and typing once
 * per two seconds per conversation (`typing` drops the rest silently: a typing
 * indicator over its rate is noise, not an error).
 */

export interface VisitorLimit {
  visitor: number;
  address: number;
  windowSeconds: number;
}

export const VISITOR_LIMITS = {
  message: { visitor: 20, address: 60, windowSeconds: 60 },
  conversation: { visitor: 5, address: 20, windowSeconds: 3600 },
  upload: { visitor: 20, address: 60, windowSeconds: 3600 },
  receipt: { visitor: 120, address: 600, windowSeconds: 60 },
  transcript: { visitor: 5, address: 20, windowSeconds: 86_400 },
  realtimeTicket: { visitor: 10, address: 60, windowSeconds: 60 },
} as const satisfies Record<string, VisitorLimit>;

export type VisitorLimitName = keyof typeof VISITOR_LIMITS;

/** A transcript of one conversation, once an hour. */
export const TRANSCRIPT_PER_CONVERSATION = { limit: 1, windowSeconds: 3600 } as const;
/** A typing indicator, once per two seconds per conversation. */
export const TYPING_EVERY = { limit: 1, windowSeconds: 2 } as const;

const limited = (retryAfterSeconds: number) =>
  new LimitReachedError(retryAfterSeconds, { messageKey: "helpdesk.rate_limited" });

/** The keyed digest of the address's bucket. */
async function bucketOf(ip: string): Promise<string> {
  return hashAddress(visitorStartBucket(ip), await addressHashKey());
}

/**
 * Count one `name` for the visitor and for its address bucket; 429
 * `helpdesk.rate_limited` (with `Retry-After`) when either is over. The
 * visitor's is counted first, so a visitor over its own limit spends nothing
 * of its neighbours' bucket.
 */
export async function spendVisitorLimit(
  name: VisitorLimitName,
  visitorId: string,
  ip: string,
): Promise<void> {
  const limit: VisitorLimit = VISITOR_LIMITS[name];
  const mine = await limitsApi.hit(`helpdesk:widget:${name}:v:${visitorId}`, {
    limit: limit.visitor,
    windowSeconds: limit.windowSeconds,
  });
  if (!mine.allowed) throw limited(mine.retryAfterSeconds);
  const theirs = await limitsApi.hit(`helpdesk:widget:${name}:a:${await bucketOf(ip)}`, {
    limit: limit.address,
    windowSeconds: limit.windowSeconds,
  });
  if (!theirs.allowed) throw limited(theirs.retryAfterSeconds);
}

/** Count one transcript of the conversation; 429 within the hour. */
export async function spendTranscriptOf(conversationId: string): Promise<void> {
  const verdict = await limitsApi.hit(
    `helpdesk:widget:transcript:c:${conversationId}`,
    TRANSCRIPT_PER_CONVERSATION,
  );
  if (!verdict.allowed) throw limited(verdict.retryAfterSeconds);
}

/** Whether a typing indicator for the conversation is due; false drops it. */
export async function typingDue(visitorId: string, conversationId: string): Promise<boolean> {
  const verdict = await limitsApi.hit(
    `helpdesk:widget:typing:${visitorId}:${conversationId}`,
    TYPING_EVERY,
  );
  return verdict.allowed;
}
