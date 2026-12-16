import { defineDecorator } from "../decoration/define.js";
import { HTTP_NOT_FOUND } from "../../modules/kernel/public/not-found.js";
import { collectNotFound } from "./not-found.service.js";
import { resolveRedirect } from "./redirect-resolver.js";

/**
 * Content's part of a request no route matched (M47 T47.1a, T47.1d; a
 * decorator of the kernel's `kernel.http.notFound` since M76 T76.2): a moved
 * page is redirected, and a broken link is collected for an operator.
 *
 * It calls the kernel's answer first, as a decorator must, and acts only on a
 * `not_found`, so an outer decorator's redirect is left alone. The kernel's
 * answer is a constant, so asking it first costs nothing and changes no order:
 * the redirect is still looked up before the 404 is collected.
 */
export const redirectsAndBrokenLinks = defineDecorator(HTTP_NOT_FOUND, {
  key: "content.redirects",
  // Room on both sides: a module that must see the request before content's
  // redirects wraps outside it, one that only refines the 404 inside it.
  order: 100,
  decorate: (inner) => async (request) => {
    const answer = await inner(request);
    if (answer.kind !== "not_found") return answer;

    // Here, and not in an `onRequest` hook, which is the whole of T47.1d AC3:
    // a request that matched a route never reaches the not-found path, so the
    // redirect table costs a successful request exactly nothing.
    const redirect = await resolveRedirect(request.url);
    if (redirect) {
      return { kind: "redirect", target: redirect.target, statusCode: redirect.statusCode };
    }

    // T47.1a: collected WITHOUT the response waiting. `collectNotFound`
    // returns at once and the write happens after: a 404 is the cheapest
    // response in the system and must stay that way, or asking for things that
    // do not exist becomes a way to slow the site down.
    collectNotFound({ url: request.url, referrer: request.referrer, method: request.method });
    return answer;
  },
});
