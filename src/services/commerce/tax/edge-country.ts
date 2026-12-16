import type { IncomingHttpHeaders } from "node:http";
import { PRODUCT_TYPE_KEY } from "../../catalog/catalog-read.service.js";
import { resolveSaleRules } from "../sale-rules/resolve.js";

/**
 * The country the edge in front of the instance says a request came from
 * (#1324): one of the items of evidence Implementing Regulation 282/2011
 * Art. 24f names for where a customer is. Nothing is looked up here. The shop
 * names the header its CDN or proxy sets (`tax_ip_country_header`), and with
 * none named nothing is read, because a header no edge overwrites is whatever
 * the client typed.
 */
export async function edgeCountry(headers: IncomingHttpHeaders): Promise<string | null> {
  const { values } = await resolveSaleRules(PRODUCT_TYPE_KEY);
  const name = values.tax_ip_country_header;
  if (typeof name !== "string" || name.trim() === "") return null;
  return readEdgeCountry(headers[name.trim().toLowerCase()]);
}

/**
 * A two-letter country out of a header's value. `XX` is what an edge sends
 * for an address it cannot place, and is no evidence of anywhere.
 */
export function readEdgeCountry(value: string | string[] | undefined): string | null {
  const code = (Array.isArray(value) ? value[0] : value)?.trim().toUpperCase();
  return code && /^[A-Z]{2}$/.test(code) && code !== "XX" ? code : null;
}
