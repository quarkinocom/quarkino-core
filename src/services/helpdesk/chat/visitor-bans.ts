import {
  standingBanCovers,
  visitorHasStandingBan,
} from "../../../repositories/helpdesk/ban.repository.js";
import type { VisitorAddress } from "../../../repositories/helpdesk/visitor.repository.js";
import { addressHashKey } from "../../security/address-key.js";
import { hashAddress } from "../../security/ip-address.js";
import { visitorStartBucket } from "./address-bucket.js";

/**
 * Whether a ban stands in a widget call's way (#183 D9).
 *
 * A ban names a visitor, and perhaps the address it last came from: that one
 * address (`covers: "address"`), or every address of its bucket (`"bucket"`:
 * an IPv6 /64, an IPv4 address). The ban holds keyed digests, never an
 * address, so a request is matched by digesting its own address the way the
 * visitor's were digested ({@link addressDigests}), and comparing digests.
 *
 * ## No oracle
 *
 * A banned party is never told. Where it presented a token (or a site's signed
 * token) it is answered the 401 `helpdesk.visitor_token_invalid` an unknown
 * token is; where it starts a visitor with none, the 429
 * `helpdesk.visitor_start_limited` a busy address is. Both answers are ones an
 * unbanned visitor gets too, so neither says "banned". The design's 403
 * `helpdesk.blocked` (livechat-product §12) would; it is not used.
 *
 * Checked on every call, uncached: a lifted or expired ban lets the visitor
 * back on its next request. An open realtime connection is held to the
 * visitor's own ban by {@link visitorBanned}, asked at every recheck.
 */

/** The keyed digests of an address and of its bucket, as a visitor row keeps them. */
export async function addressDigests(ip: string): Promise<VisitorAddress> {
  const key = await addressHashKey();
  return { ipHash: hashAddress(ip, key), bucketHash: hashAddress(visitorStartBucket(ip), key) };
}

/** Whether a standing ban of the organisation covers the visitor (when known) or the address. */
export function banCovers(
  organizationId: string,
  visitorId: string | null,
  from: VisitorAddress,
  now: Date = new Date(),
): Promise<boolean> {
  return standingBanCovers(
    { organizationId, visitorId, addressHash: from.ipHash, bucketHash: from.bucketHash },
    now,
  );
}

/** Whether a standing ban names the visitor: an open connection's recheck. */
export function visitorBanned(visitorId: string, now: Date = new Date()): Promise<boolean> {
  return visitorHasStandingBan(visitorId, now);
}
