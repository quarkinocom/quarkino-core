/**
 * The rails a demo recipe runs between (M71 T71.8; moved from
 * `scripts/dummy/plan.ts`, M62b T62.6).
 *
 * A demo recipe creates accounts. Two rules keep that from ever touching a
 * person: it does not run in production unless whoever applies it says so,
 * and every address it creates is one no mail server can deliver to.
 */

/** TLDs and domains reserved by RFC 2606 / RFC 6761 — they can never be real. */
const RESERVED_EMAIL_SUFFIXES = [
  ".test",
  ".example",
  ".invalid",
  ".localhost",
  "@example.com",
  "@example.net",
  "@example.org",
  // A bare `@localhost` is reserved by RFC 6761 in its own right, and is not
  // caught by the `.localhost` suffix above — it has no dot.
  "@localhost",
];

/**
 * Whether an address is unroutable BY STANDARD.
 *
 * Not a blocklist of domains somebody remembered: these are reserved forever by
 * the RFCs, so no demo address can ever be delivered to a person. A generator
 * that invents `firstname.lastname@gmail.com` will eventually email a stranger
 * the day somebody points a real SMTP provider at a demo box.
 */
export function isReservedEmail(email: string): boolean {
  const value = email.trim().toLowerCase();
  return RESERVED_EMAIL_SUFFIXES.some((suffix) => value.endsWith(suffix));
}

/**
 * Refuse a demo recipe in production unless `allowDemo` was passed. Every
 * other environment is a development or a staging box, where demo data is
 * the point.
 */
export function assertDemoAllowed(
  recipe: { id: string; demo?: boolean },
  options: { nodeEnv?: string | undefined; allowDemo?: boolean | undefined },
): void {
  if (recipe.demo !== true || options.nodeEnv !== "production" || options.allowDemo === true) {
    return;
  }
  throw new Error(
    `Refusing to apply "${recipe.id}" in production: it is a demo recipe, and creates accounts. ` +
      "Pass allowDemo if this production instance is a demonstration.",
  );
}
