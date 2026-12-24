/**
 * How long the API leaves a connection open that nobody is using (#192).
 *
 * A proxy keeps its connections to the API between requests, and whichever
 * side closes one first must be the proxy. Where it is the API, a request can
 * be on its way down the connection as it closes: the proxy answers 502, and
 * the API has nothing in its log. It is rare, on any endpoint, and commonest
 * on a quiet instance.
 *
 * So both are longer than the proxy's idle time to its backends, which is 90
 * seconds in Traefik by default (`idleConnTimeout`). A proxy set to keep them
 * longer than this has to be shortened (`docs/production-checklist.md`).
 *
 * Neither holds a shutdown: `shutdown.ts` closes idle connections itself.
 */
export const KEEP_ALIVE_TIMEOUT_MS = 100_000;

/**
 * How long a request's headers may take to arrive. Node also closes a
 * connection that was opened and has sent nothing by this, measured on Node
 * 26, and a proxy's pool holds such spare ones: its default of 60 seconds
 * would close them under the proxy.
 */
export const HEADERS_TIMEOUT_MS = KEEP_ALIVE_TIMEOUT_MS + 10_000;
