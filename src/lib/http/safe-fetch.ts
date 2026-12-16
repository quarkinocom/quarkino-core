import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { isIP, type LookupFunction } from "node:net";
import { request as httpsRequest } from "node:https";

import { logger } from "../logger.js";
import {
  isAddressAllowed,
  PRIVATE_NETWORK_ALLOWED,
  type AddressRefusal,
  type DeniedRange,
} from "./ip-range.js";

/**
 * 🔒 The ONE sanctioned way out of this process (M65 T65.5, #503).
 *
 * **This is a server-side request forgery boundary, not a convenience
 * wrapper.** Nothing here is about ergonomics, and the resolution step in
 * particular is not an implementation detail that can be simplified away: it is
 * the whole control. If you are reading this because a caller wants something
 * `safeFetch` does not do, add it here rather than reaching for `fetch`.
 *
 * ## What the attack is, so the code below reads as a defence
 *
 * A feature that fetches a URL somebody else wrote — a link checker, a webhook,
 * an IndexNow submission — is a feature that will, on request, fetch
 * `http://169.254.169.254/latest/meta-data/iam/security-credentials/`. On most
 * cloud providers that address hands out credentials to anything asking from
 * inside the machine. The same feature reaches every internal service the
 * application can see and a stranger cannot.
 *
 * ## The three rules, and why each one is where it is
 *
 * **1. The check is on the RESOLVED ADDRESS, never on the string.** A hostname
 * an attacker controls resolves to whatever they point it at, and
 * `evil.example` is not a string any denylist would catch. So the hostname is
 * resolved and the ADDRESS is judged.
 *
 * 🔴 With one case that looks like an exception and is not: a URL whose host is
 * already an IP literal. **`http.request` does not call `lookup` for a
 * literal** — there is nothing to resolve, so it connects straight to it. The
 * first version of this file checked only inside the lookup, and
 * `http://169.254.169.254/latest/meta-data/` therefore walked through the
 * entire boundary untouched: the single most valuable target in the table,
 * reachable by the plainest input anyone would try. So a literal is judged
 * before the request is made. That is still rule 1 and not a retreat to string
 * matching — for a literal the string *is* the resolved address, and the two
 * cases together leave no third way for a host to become a socket.
 *
 * **2. The check runs inside the connection's own DNS lookup.** Resolving,
 * checking, and then calling `fetch` leaves a window: the second resolution —
 * the one the socket actually uses — can answer differently. That is DNS
 * rebinding, and it defeats every implementation that checks first and connects
 * afterwards. Node's `http.request` takes a `lookup` function, so the check
 * happens on the address the socket is about to use, and there is no second
 * resolution to disagree with it.
 *
 * **3. It runs on EVERY hop.** A public URL that 302s to `http://127.0.0.1:9200/`
 * is the same attack with one more step, and redirects are followed here rather
 * than by the client precisely so each hop goes through rule 2 again.
 *
 * ## Why not `fetch`
 *
 * `fetch` has no lookup seam. Vetting an address and then handing the URL to
 * `fetch` re-resolves it, which is rule 2 lost — and pinning the address by
 * connecting to the IP with a `Host` header breaks TLS SNI and certificate
 * validation. `http.request` gives the socket its address and keeps the
 * hostname for TLS, which is the combination that is both safe and correct.
 */

/** How long a single hop may take, and the whole exchange with it. */
export const REQUEST_TIMEOUT_MS = 10_000;

/**
 * How much of a response is read before the connection is destroyed.
 *
 * A link checker needs a status code, not a document, so this is generous
 * rather than tight — and it exists because a hostile target that streams
 * forever otherwise holds a worker and fills a disk with nothing.
 */
export const MAX_RESPONSE_BYTES = 256 * 1024;

/** How many redirects are followed before the chain is refused. */
export const MAX_REDIRECTS = 5;

/** The only schemes this process may navigate to. */
const NAVIGABLE = new Set(["http:", "https:"]);

export type OutboundRefusal =
  | AddressRefusal
  | "outbound.scheme_not_allowed"
  | "outbound.url_malformed"
  | "outbound.too_many_redirects"
  | "outbound.redirect_without_location"
  | "outbound.timeout"
  | "outbound.network_error";

/**
 * 🔴 Which refusals are a POLICY decision, and which are the target failing.
 *
 * `OutboundRefusedError` covers both, and every caller has to tell them apart:
 * a policy refusal will refuse again, so retrying is waste and reporting it as
 * "unreachable" sends somebody to fix a link or a vendor that is fine. A
 * timeout or a socket error is the ordinary transient failure it looks like.
 *
 * Written once here rather than at each call site, because it was already
 * wrong at one of them: the automation providers reported a vendor that did
 * not answer as "refused by policy" and classified it permanent — found by a
 * sabotage that passed (#757).
 */
const NOT_POLICY: ReadonlySet<OutboundRefusal> = new Set([
  "outbound.network_error",
  "outbound.timeout",
]);

/** Did the BOUNDARY refuse this, or did the target simply fail to answer? */
export function isPolicyRefusal(error: unknown): error is OutboundRefusedError {
  return error instanceof OutboundRefusedError && !NOT_POLICY.has(error.reason);
}

/** A refusal by the boundary, distinct from a target that answered badly. */
export class OutboundRefusedError extends Error {
  constructor(
    readonly reason: OutboundRefusal,
    /** The hop that was refused, for the operator's report. */
    readonly url: string,
    readonly detail?: string,
  ) {
    super(`${reason}: ${url}${detail ? ` (${detail})` : ""}`);
    this.name = "OutboundRefusedError";
  }
}

export interface SafeFetchOptions {
  method?: "GET" | "HEAD" | "POST";
  /** The request payload, for `POST`. Sent as-is; set `content-type` yourself. */
  body?: string;
  /**
   * Read the response body, bounded by `maxResponseBytes`, instead of counting
   * and discarding it.
   *
   * 🔒 **Off by default, and the default is the interesting half.** A caller
   * that only needs to know whether a URL answers must never have the content
   * available to store: the link checker relies on that, and
   * `safe-fetch.test.ts` asserts it does not ask for a body. A caller that
   * genuinely needs the answer — an automation provider reading a vendor's
   * JSON — opts in here, visibly, one call site at a time.
   */
  readBody?: boolean;
  timeoutMs?: number;
  maxRedirects?: number;
  maxResponseBytes?: number;
  headers?: Record<string, string>;
  /**
   * 🔴 The denied ranges, for THIS module's own tests and nothing else.
   *
   * Proving "the check runs on every hop" needs a first hop that is allowed and
   * a second that is not, and every address a test can actually listen on is in
   * the real table — so the table itself is the thing a test has to vary.
   *
   * `safe-fetch.test.ts` asserts that **no file under `src/` passes this**, so
   * the escape cannot become a production habit. The ranges themselves are
   * covered by their own corpus in `ip-range.test.ts`, at a hundred addresses
   * rather than at the one an HTTP test could reach.
   */
  deniedRanges?: { v4?: readonly DeniedRange[]; v6?: readonly DeniedRange[] };
  /**
   * 🔴 Permit private and loopback addresses — and NOTHING else (#757).
   *
   * For the one deployment shape that legitimately needs it: a storefront that
   * lives beside this server rather than on the public internet. See
   * `PRIVATE_NETWORK_ALLOWED` in `ip-range.ts` for exactly what stays refused,
   * of which the cloud metadata service is the one that matters.
   *
   * A caller passing this must be acting on an explicit operator setting, and
   * must say so at the call site. It is not a way to make a fetch work.
   */
  allowPrivateNetwork?: boolean;
}

export interface SafeFetchResult {
  /** The final URL, after any redirects. */
  url: string;
  status: number;
  /** How many redirects were followed to get here. */
  redirects: number;
  bytesRead: number;
  /** Present only when the caller passed `readBody`. */
  body?: string;
  /**
   * The response's `Retry-After`, as sent, when it carried one: a receiver
   * asking a caller that retries to wait (#1246). Nothing else of the headers
   * is handed back.
   */
  retryAfter?: string;
}

/**
 * Fetch a URL, or refuse to.
 *
 * Throws `OutboundRefusedError` for anything the boundary itself decided — a
 * private address, a bad scheme, a redirect loop, a timeout. A target that
 * answers 404 or 500 is NOT a refusal: it is an answer, and the caller wants it.
 * The two are different facts and an operator acts differently on each.
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  // 🔴 A POST is never redirected by this function, and that is a security
  // decision rather than an omission. Following a 3xx on a POST means sending
  // the SAME BODY to a host the original target chose — for the revalidation
  // webhook that body is signed, so a redirect would hand a valid signature to
  // somewhere the operator never configured. A 3xx is returned as the status it
  // is, and the caller treats it as the misconfiguration it almost certainly is.
  const followRedirects = (options.method ?? "GET") !== "POST";
  let current = rawUrl;
  let redirects = 0;

  for (;;) {
    const url = parse(current);
    const response = await oneHop(url, options);

    if (followRedirects && isRedirect(response.statusCode ?? 0)) {
      const location = response.headers.location;
      response.destroy();
      if (!location) {
        throw new OutboundRefusedError("outbound.redirect_without_location", url.toString());
      }
      if (redirects >= maxRedirects) {
        throw new OutboundRefusedError("outbound.too_many_redirects", url.toString());
      }
      // Resolved against the CURRENT url, so a relative `Location` lands where
      // a browser would put it — and then goes through the whole check again,
      // because the next hop is a new decision and not a continuation.
      current = new URL(location, url).toString();
      redirects += 1;
      continue;
    }

    const cap = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
    const read = options.readBody === true ? await collect(response, cap) : null;
    const bytesRead = read ? read.bytes : await drain(response, cap);
    const retryAfter = response.headers["retry-after"];
    return {
      url: url.toString(),
      status: response.statusCode ?? 0,
      redirects,
      bytesRead,
      ...(read ? { body: read.text } : {}),
      ...(typeof retryAfter === "string" ? { retryAfter } : {}),
    };
  }
}

function parse(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundRefusedError("outbound.url_malformed", raw);
  }
  if (!NAVIGABLE.has(url.protocol.toLowerCase())) {
    // `file:`, `gopher:`, `ftp:` and friends. A scheme this process does not
    // navigate is refused rather than attempted, because "what happens if" is
    // the wrong way to find out what a URL library does with `file:///etc/passwd`.
    throw new OutboundRefusedError("outbound.scheme_not_allowed", raw, url.protocol);
  }
  return url;
}

const isRedirect = (status: number) => status >= 300 && status < 400;

/**
 * Which table this call is judged against.
 *
 * `deniedRanges` is this module's own test seam; `allowPrivateNetwork` is the
 * operator-facing opt-out and is a NAMED, bounded widening rather than an
 * arbitrary table — which is why the two are separate options and only one of
 * them is allowed to appear in `src/`.
 */
function rangesFor(
  options: SafeFetchOptions,
): { v4?: readonly DeniedRange[]; v6?: readonly DeniedRange[] } | undefined {
  if (options.deniedRanges) return options.deniedRanges;
  return options.allowPrivateNetwork === true ? PRIVATE_NETWORK_ALLOWED : undefined;
}

/**
 * One request, with the address check wired into its DNS lookup.
 *
 * 🔴 `guardedLookup` is where the boundary actually lives. Everything else in
 * this file is plumbing around it.
 */
function oneHop(url: URL, options: SafeFetchOptions): Promise<IncomingMessage> {
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;

  // 🔴 A literal never reaches `guardedLookup` — see rule 1. This is the other
  // half of the same check, not a second policy: same table, same reasons.
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(literal) !== 0) {
    const verdict = isAddressAllowed(literal, rangesFor(options));
    if (!verdict.allowed) {
      logger.warn(
        { address: literal, range: verdict.label, url: url.toString() },
        "outbound request refused: the URL names an address this process may not reach",
      );
      return Promise.reject(
        new OutboundRefusedError(verdict.reason!, url.toString(), verdict.label),
      );
    }
  }

  return new Promise<IncomingMessage>((resolve, reject) => {
    let request: ClientRequest;
    try {
      request = send(
        url,
        {
          method: options.method ?? "GET",
          headers: options.headers,
          // The socket resolves through this and connects to what it returns,
          // so there is no second resolution to disagree with the check.
          lookup: guardedLookup(url, rangesFor(options)),
          // Followed here, hop by hop, rather than by the client — see rule 3.
          // `http.request` does not follow redirects at all, which is the
          // behaviour this needs.
        },
        resolve,
      );
    } catch {
      reject(new OutboundRefusedError("outbound.network_error", url.toString()));
      return;
    }

    request.setTimeout(timeoutMs, () => {
      request.destroy();
      reject(new OutboundRefusedError("outbound.timeout", url.toString()));
    });
    request.on("error", (error: NodeJS.ErrnoException & { refusal?: OutboundRefusal }) => {
      // A refusal raised inside the lookup arrives here as a socket error, and
      // it must not be reported as "the host is unreachable": those are
      // different facts and an operator acts differently on each.
      if (error.refusal) {
        reject(new OutboundRefusedError(error.refusal, url.toString(), error.message));
        return;
      }
      reject(new OutboundRefusedError("outbound.network_error", url.toString(), error.code));
    });
    request.end(options.body);
  });
}

/**
 * A DNS lookup that refuses an address this process may not reach.
 *
 * Written against the `all` and single-address call shapes because `net` uses
 * both, and getting one of them wrong would leave a path with no check on it.
 * Every returned address is judged — not the first one — because a resolver
 * that answers with one public address and one private one must not be able to
 * hand the socket the second.
 */
type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address?: string | LookupAddress[],
  family?: number,
) => void;

function guardedLookup(url: URL, denied: SafeFetchOptions["deniedRanges"]): LookupFunction {
  return ((hostname: string, optionsOrCallback: unknown, maybeCallback?: LookupCallback) => {
    const callback = (
      typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback
    ) as LookupCallback;
    const lookupOptions =
      typeof optionsOrCallback === "object" && optionsOrCallback !== null
        ? (optionsOrCallback as Record<string, unknown>)
        : {};

    dnsLookup(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
      if (error) {
        callback(error);
        return;
      }
      for (const entry of addresses) {
        const verdict = isAddressAllowed(entry.address, denied);
        if (verdict.allowed) continue;

        logger.warn(
          { host: hostname, address: entry.address, range: verdict.label, url: url.toString() },
          "outbound request refused: the hostname resolves into a range this process may not reach",
        );
        const refusal = Object.assign(
          new Error(`${entry.address} is ${verdict.label}`) as NodeJS.ErrnoException & {
            refusal?: OutboundRefusal;
          },
          { refusal: verdict.reason },
        );
        callback(refusal);
        return;
      }

      if (lookupOptions.all === true) {
        callback(null, addresses);
        return;
      }
      const first = addresses[0]!;
      callback(null, first.address, first.family);
    });
  }) as LookupFunction;
}

/**
 * Read the response, but never more than the cap.
 *
 * 🔒 AC 10 of the checker rides on this: the bytes are COUNTED and discarded,
 * never accumulated. A link checker that kept what it read would be a crawler
 * with a database, and the results table would quietly hold whatever an
 * editor's link pointed at.
 */
function collect(response: IncomingMessage, cap: number): Promise<{ bytes: number; text: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    const done = () => resolve({ bytes, text: Buffer.concat(chunks).toString("utf8") });
    response.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      // The cap still holds. A caller that asked for the body gets at most the
      // cap's worth of it, TRUNCATED rather than streamed — a hostile target
      // must not be able to fill a worker's memory just because somebody
      // wanted to read its answer.
      chunks.push(bytes > cap ? chunk.subarray(0, chunk.length - (bytes - cap)) : chunk);
      if (bytes >= cap) {
        response.destroy();
        bytes = cap;
        done();
      }
    });
    response.on("end", done);
    response.on("error", done);
    response.on("close", done);
  });
}

function drain(response: IncomingMessage, cap: number): Promise<number> {
  return new Promise((resolve) => {
    let bytes = 0;
    response.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes >= cap) {
        // One hostile target must not be able to hold a worker or fill a disk.
        response.destroy();
        resolve(cap);
      }
    });
    response.on("end", () => resolve(bytes));
    response.on("error", () => resolve(bytes));
    response.on("close", () => resolve(bytes));
  });
}
