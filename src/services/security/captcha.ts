import { logger } from "../../lib/logger.js";

/**
 * Optional external CAPTCHA verification (M20 T20.12). Off by default and with
 * no dependency; only used when a provider is configured in Settings. Isolated
 * in its own module so it can be mocked in tests and so the anti-automation
 * service stays free of network concerns.
 */

const SITEVERIFY_URLS: Record<string, string> = {
  turnstile: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
  hcaptcha: "https://hcaptcha.com/siteverify",
  recaptcha: "https://www.google.com/recaptcha/api/siteverify",
};

/** Verify a CAPTCHA token with the configured provider. Any failure → false. */
export async function verifyCaptcha(
  provider: string,
  secret: string,
  token: string | undefined,
): Promise<boolean> {
  if (!token) return false;
  const url = SITEVERIFY_URLS[provider.toLowerCase()];
  if (!url) {
    logger.warn({ provider }, "unknown CAPTCHA provider configured — treating as unverified");
    return false;
  }
  try {
    const body = new URLSearchParams({ secret, response: token });
    const res = await fetch(url, { method: "POST", body });
    if (!res.ok) return false;
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch (err) {
    logger.error({ err, provider }, "CAPTCHA verification request failed");
    return false;
  }
}
