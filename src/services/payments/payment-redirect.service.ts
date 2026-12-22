import { createHash } from "node:crypto";
import { NotFoundError } from "../../utils/app-error.js";
import { getPaymentProvider } from "./providers/registry.js";

/**
 * The page that sends a payer to a gateway that takes a POSTed form (#157).
 *
 * Behpardakht Mellat, Iran Kish and Asan Pardakht accept no link: the payer's
 * browser must POST the token to the bank's page. Rather than teach every
 * client a second way to redirect, such a gateway's start answers a
 * `redirectUrl` on this page, which asks the provider for the form and submits
 * it. Every client keeps doing what it does for ZarinPal: send the browser to
 * `redirectUrl`.
 *
 * 🔒 What it discloses is a token that pays for a payment the caller already
 * holds the reference of, and nothing for a reference the provider did not
 * start or that is no longer waiting: one 404 for all of those, as the return
 * answers one "cancelled" for every reference it cannot attribute. The form's
 * address is the provider's compiled-in constant, never a request's.
 */

const SUBMIT = "document.forms[0].submit();";
const SUBMIT_HASH = createHash("sha256").update(SUBMIT).digest("base64");

const escape = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

export interface GatewayRedirectPage {
  html: string;
  /** The page's own policy: the one script, and a form that may go only to the gateway. */
  policy: string;
}

export async function gatewayRedirectPage(
  providerKey: string,
  providerRef: string | undefined,
): Promise<GatewayRedirectPage> {
  const provider = getPaymentProvider(providerKey);
  const form =
    provider?.redirectForm && providerRef ? await provider.redirectForm(providerRef) : null;
  if (!form) throw new NotFoundError({ messageKey: "payment.provider_unknown" });

  const action = new URL(form.action);
  const inputs = Object.entries(form.fields)
    .map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`)
    .join("");
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex">` +
    `<title>…</title></head><body>` +
    `<form method="post" action="${escape(action.toString())}">${inputs}` +
    `<noscript><button type="submit">→</button></noscript></form>` +
    `<script>${SUBMIT}</script></body></html>`;
  return {
    html,
    policy:
      `default-src 'none'; script-src 'sha256-${SUBMIT_HASH}'; ` +
      `form-action ${action.origin}; base-uri 'none'; frame-ancestors 'none'`,
  };
}
