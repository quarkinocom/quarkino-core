import { isPolicyRefusal, safeFetch, type SafeFetchResult } from "../../../lib/http/safe-fetch.js";
import { numberSetting } from "./setting-fields.js";
import { ProviderError, type ProviderContext, type ProviderErrorClass } from "./types.js";

/**
 * One POST to a model vendor, and its answer as JSON: what every adapter that
 * speaks HTTP does the same way, whatever it says in the body.
 */

/** The vendor's HTTP status, classified. Its MESSAGE is never read. */
export function classifyStatus(status: number): ProviderErrorClass {
  if (status === 401 || status === 403) return "unauthorised";
  if (status === 429) return "rate_limited";
  if (status === 400 || status === 422) return "invalid_request";
  if (status >= 500) return "transient";
  return "provider_error";
}

export async function postForJson(args: {
  /** What the endpoint is for, in this process's own error text. */
  what: string;
  url: string | null;
  context: ProviderContext;
  defaultTimeoutMs: number;
  payload: unknown;
  classify?: (status: number) => ProviderErrorClass;
}): Promise<unknown> {
  const { what, url, context } = args;
  if (!url) {
    // A misconfiguration, classified rather than thrown as a bare Error: it
    // must reach a job's per-field failure record like any other refusal.
    throw new ProviderError("invalid_request", `${what} endpoint is not configured`);
  }
  const apiKey = context.credentials.apiKey;
  if (!apiKey) {
    throw new ProviderError("unauthorised", `${what} credential is not configured`);
  }

  /**
   * 🔒 Through the outbound boundary (#757).
   *
   * The address is operator-supplied, so without this an automation could be
   * pointed at the cloud metadata service and would fetch it from inside the
   * network perimeter. There is **no opt-out here**: unlike the revalidation
   * webhook, an automation endpoint on a private network is not a supported
   * deployment, so the boundary is unconditional.
   *
   * `readBody` is opted into deliberately: the caller needs the vendor's
   * answer, and the response is bounded by `MAX_RESPONSE_BYTES` and truncated
   * rather than streamed.
   */
  let response: SafeFetchResult;
  try {
    response = await safeFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(args.payload),
      timeoutMs: numberSetting(context.settings, "timeoutMs") ?? args.defaultTimeoutMs,
      readBody: true,
    });
  } catch (cause) {
    if (isPolicyRefusal(cause)) {
      // 🔴 `isPolicyRefusal`, not `instanceof OutboundRefusedError`. The
      // boundary raises the same type for "I will not go there" and "it did
      // not answer", and only the first is permanent: retrying a policy
      // refusal is waste, while a vendor that timed out is the ordinary
      // transient failure the line below already handles. Conflating them
      // would tell an operator their endpoint was refused when it was merely
      // down, and stop the job retrying.
      throw new ProviderError(
        "invalid_request",
        `${what} endpoint refused by policy (${cause.reason})`,
        cause,
      );
    }
    throw new ProviderError("transient", `${what} endpoint did not answer`, cause);
  }

  if (response.status < 200 || response.status >= 300) {
    throw new ProviderError(
      (args.classify ?? classifyStatus)(response.status),
      `${what} endpoint refused the request`,
    );
  }
  try {
    return JSON.parse(response.body ?? "");
  } catch {
    // 🔒 No `cause`: a JSON parse error quotes the start of what it was given,
    // which is the vendor's own words, and a logged error prints its cause.
    throw new ProviderError("provider_error", `${what} endpoint returned no usable JSON`);
  }
}
