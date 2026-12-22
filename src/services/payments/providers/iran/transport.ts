import { logger } from "../../../../lib/logger.js";
import { BadGatewayError } from "../../../../utils/app-error.js";

/**
 * The one outbound call every Iranian gateway makes (#157).
 *
 * 🔒 **Hosts are compiled in.** Every gateway passes a URL built from its own
 * module constants (a live host and, where the gateway has one, a sandbox host
 * chosen by a boolean setting). No operator setting and no request ever names
 * the host, which is why this file is the single declared exemption from
 * `safeFetch` for all of them (`test/unit/safe-fetch.test.ts`) rather than one
 * exemption per gateway.
 *
 * **A transport failure is an error, never an answer.** A timeout, a refused
 * connection or a body nobody can read throws a 502 here. The caller must not
 * turn it into `failed` or `cancelled`: a verify that timed out may have been
 * the one that moved the money, so the attempt stays PENDING and the next
 * return, or a reconciliation, asks again.
 *
 * None of the gateway's own words reaches the log: the gateway's name, the
 * stage and the HTTP status do (M45).
 */

/** Ten seconds. A gateway that has not answered by then has not answered. */
export const GATEWAY_TIMEOUT_MS = 10_000;

export interface GatewayRequest {
  /** Which gateway, for the log. */
  gateway: string;
  /** Which step (`request`, `verify`, `settle`, `reverse`), for the log. */
  stage: string;
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  /** One of the three bodies, or none. */
  json?: unknown;
  form?: Record<string, string>;
  /** A SOAP envelope, sent as `text/xml`. */
  xml?: { body: string; soapAction?: string };
}

export interface GatewayResponse {
  status: number;
  text: string;
}

function bodyOf(request: GatewayRequest): { body?: string; contentType?: string } {
  if (request.json !== undefined) {
    return { body: JSON.stringify(request.json), contentType: "application/json" };
  }
  if (request.form) {
    return {
      body: new URLSearchParams(request.form).toString(),
      contentType: "application/x-www-form-urlencoded",
    };
  }
  if (request.xml) return { body: request.xml.body, contentType: "text/xml; charset=utf-8" };
  return {};
}

export async function callGateway(request: GatewayRequest): Promise<GatewayResponse> {
  const { body, contentType } = bodyOf(request);
  try {
    const response = await fetch(request.url, {
      method: request.method ?? "POST",
      headers: {
        accept: request.xml ? "text/xml" : "application/json",
        ...(contentType ? { "content-type": contentType } : {}),
        ...(request.xml?.soapAction !== undefined ? { soapaction: request.xml.soapAction } : {}),
        ...request.headers,
      },
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
    });
    return { status: response.status, text: await response.text() };
  } catch (error) {
    logger.warn(
      {
        gateway: request.gateway,
        stage: request.stage,
        timeout: error instanceof Error && error.name === "TimeoutError",
      },
      "payment gateway: no answer",
    );
    throw unreachable();
  }
}

/**
 * The response's JSON, or a 502 where there is none. A gateway that answers a
 * refusal with a non-2xx status still answers JSON (most of them do), so the
 * status is not judged here; the body is the gateway's answer either way.
 */
export async function callGatewayJson<T>(request: GatewayRequest): Promise<T> {
  return (await callGatewayAnswer<T>(request)).body;
}

/** The JSON and the HTTP status, for a gateway whose status carries meaning (PayPing's 409). */
export async function callGatewayAnswer<T>(
  request: GatewayRequest,
): Promise<{ status: number; body: T }> {
  const response = await callGateway(request);
  try {
    // Some gateways answer a bare number or string (a token, a result code).
    return { status: response.status, body: JSON.parse(response.text) as T };
  } catch {
    logger.warn(
      { gateway: request.gateway, stage: request.stage, status: response.status },
      "payment gateway: an answer that is not JSON",
    );
    throw unreachable();
  }
}

export function unreachable(): BadGatewayError {
  return new BadGatewayError(undefined, { messageKey: "payment_gateway.gateway_unavailable" });
}
