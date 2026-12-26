/**
 * The bucket a visitor counter and a bucket ban key an address by (#183 D2): the
 * core's own (#310), so the helpdesk and every other limit count one person alike.
 */
export { rateLimitAddress as visitorStartBucket } from "../../security/rate-limit-address.js";
