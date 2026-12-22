import { logger } from "../../../../lib/logger.js";
import { callGateway, unreachable } from "./transport.js";

/**
 * The SOAP the bank gateways still speak (#157): Mellat and Parsian. Small on
 * purpose: a document/literal envelope with ordered children, and a reader
 * that takes one element's text out of the answer. No WSDL, no library: the
 * operations are few and fixed, and a hand-built envelope is what the mature
 * drivers send (Parbad builds the same strings).
 *
 * - **Values are escaped.** A password or a callback address holding `&` or
 *   `<` would otherwise break the envelope or, worse, add an element.
 * - **Element order is the XSD's.** The caller lists the children in order;
 *   ASMX services refuse or ignore an element out of sequence.
 * - **A fault, or an answer that is not SOAP, is a transport failure**, never a
 *   refusal: the attempt stays PENDING and the next return asks again.
 */

const SOAP_ENV = "http://schemas.xmlsoap.org/soap/envelope/";

export type SoapValue = string | number;

export interface SoapOperation {
  gateway: string;
  stage: string;
  url: string;
  /** The operation's namespace, bound to the prefix `ns`. */
  namespace: string;
  /** The operation element's name. */
  operation: string;
  /** The SOAPAction header; `""` is sent as an empty header, which some services require. */
  soapAction: string;
  /** The children, in the XSD's order. */
  params: readonly (readonly [string, SoapValue])[];
  /** A wrapper element the children sit in (Parsian's `requestData`). */
  wrapper?: string;
  /** Whether the children carry the namespace prefix too (Parsian) or not (Mellat). */
  qualified: boolean;
}

export function escapeXml(value: SoapValue): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&");
}

export function soapEnvelope(operation: Omit<SoapOperation, "gateway" | "stage" | "url">): string {
  const child = operation.qualified ? "ns:" : "";
  const children = operation.params
    .map(([name, value]) => `<${child}${name}>${escapeXml(value)}</${child}${name}>`)
    .join("");
  const inner = operation.wrapper
    ? `<${child}${operation.wrapper}>${children}</${child}${operation.wrapper}>`
    : children;
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soapenv:Envelope xmlns:soapenv="${SOAP_ENV}" xmlns:ns="${escapeXml(operation.namespace)}">` +
    `<soapenv:Body><ns:${operation.operation}>${inner}</ns:${operation.operation}></soapenv:Body>` +
    `</soapenv:Envelope>`
  );
}

/**
 * The text of the first element of this local name, whatever its prefix, with
 * entities read back; `""` for an empty or self-closing one, `null` where there
 * is none.
 */
export function soapValue(xml: string, name: string): string | null {
  const tag = name.replace(/[^A-Za-z0-9_.-]/g, "");
  const open = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${tag}(?:\\s[^>]*)?(/?)>`);
  const found = open.exec(xml);
  if (!found) return null;
  if (found[1] === "/") return "";
  const rest = xml.slice(found.index + found[0].length);
  const close = new RegExp(`</(?:[A-Za-z_][\\w.-]*:)?${tag}\\s*>`).exec(rest);
  if (!close) return null;
  return unescapeXml(rest.slice(0, close.index)).trim();
}

/** Call one operation; the answer's envelope, or a 502 for a fault or anything that is not SOAP. */
export async function callSoap(operation: SoapOperation): Promise<string> {
  const response = await callGateway({
    gateway: operation.gateway,
    stage: operation.stage,
    url: operation.url,
    xml: { body: soapEnvelope(operation), soapAction: operation.soapAction },
  });
  const isEnvelope = /<(?:[\w.-]+:)?Envelope[\s>]/.test(response.text);
  const isFault = /<(?:[\w.-]+:)?Fault[\s>]/.test(response.text);
  if (!isEnvelope || isFault) {
    logger.warn(
      {
        gateway: operation.gateway,
        stage: operation.stage,
        status: response.status,
        // The fault's text is not logged: a service may echo the request in it.
        fault: isFault,
      },
      "payment gateway: a SOAP fault or an answer that is not SOAP",
    );
    throw unreachable();
  }
  return response.text;
}
