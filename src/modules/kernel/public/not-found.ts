import { defineDecoratable } from "../../../services/decoration/define.js";

/**
 * A request no route matched, as a module may answer it (M76 T76.2). Part of
 * the kernel's public entry: a module wraps `NotFoundCall` from these types
 * alone, as content does to serve its redirects and collect its broken links.
 *
 * The kernel owns the not-found response, the one path Fastify takes around
 * the error handler, and answers it with the error envelope. It does not know
 * what a moved page is: that is content's redirect table. Django draws the same
 * line, where `RedirectFallbackMiddleware` checks the redirects "as a last
 * resort" each time an application raises a 404
 * (https://docs.djangoproject.com/en/5.1/ref/contrib/redirects/).
 */

/** What the not-found path knows about the request. */
export interface NotFoundRequest {
  /** The raw request URL, query string included. */
  readonly url: string;
  readonly method: string;
  /** The `Referer` header, if the request carried one. */
  readonly referrer: string | null;
}

/** The kernel's answer, or a module's redirect in its place. */
export type NotFoundAnswer =
  | { readonly kind: "not_found" }
  | {
      readonly kind: "redirect";
      /**
       * Where to send the reader: a path on this site or an absolute URL, as
       * stored. The kernel percent-encodes it for the header where it is not
       * ASCII, so a decorator hands it over as it reads.
       */
      readonly target: string;
      /** 301, 302, 307 or 308. */
      readonly statusCode: number;
    };

export type NotFoundCall = (request: NotFoundRequest) => Promise<NotFoundAnswer>;

/** The kernel's own answer: the envelope 404. */
export const NOT_FOUND: NotFoundAnswer = Object.freeze({ kind: "not_found" });

/**
 * The answer to a request no route matched, which a module may wrap. A
 * decorator calls what it wraps (`assertDecoratorCallsInner`) and may turn a
 * `not_found` into a redirect; it runs only for a request that matched no
 * route, so it costs a matched request nothing (M47 T47.1d AC3).
 */
export const HTTP_NOT_FOUND = defineDecoratable<NotFoundCall>({
  id: "kernel.http.notFound",
  since: "1.0.0",
  contractTest: "test/contract/kernel-points.test.ts",
  description:
    "The answer to a request no route matched: the envelope 404, unless a decorator redirects it.",
});
