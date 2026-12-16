/**
 * The email shell's look, and the instance brand that dresses it (#1275).
 *
 * This file used to hold one client's storefront palette — a dark ground, a
 * gold border, two display faces — and the shell attached that client's logo to
 * every message any instance sent. A white-label core has no palette of its
 * own to impose, so what is left here is deliberately plain: a light ground,
 * dark text, grey rules. The instance supplies the rest from its `branding`
 * settings — its logo, its colour, its font — through `EmailBrand`.
 *
 * Everything in `EmailBrand` except the name is operator-written text on its way
 * into a `style` or `src` attribute, so each value is accepted only in a shape
 * that cannot leave its declaration (a hex colour, a plain family name, an
 * absolute http(s) URL). Anything else is dropped for the default, silently: a
 * mistyped colour must not stop an order confirmation.
 */
export const theme = {
  colors: {
    page: "#f4f5f7",
    surface: "#ffffff",
    text: "#1f2328",
    muted: "#6b7280",
    divider: "#e5e7eb",
    /** The accent when the instance has not set `primary_color`. */
    accent: "#1f2328",
  },
  /** Faces every mail client has; an instance font is put in front of them. */
  fontStack: "Arial, Helvetica, sans-serif",
} as const;

/** What an instance says about itself in its mail. */
export interface EmailBrand {
  /** `site_title` — shown in the header when there is no logo, and in the footer. */
  name: string;
  /** An absolute URL of the `logo` setting's image, or null for a text header. */
  logoUrl: string | null;
  /** `primary_color` as stored. Only a hex colour is used. */
  accentColor: string | null;
  /** `font_family` as stored. Only a plain family name is used. */
  fontFamily: string | null;
}

/**
 * The name shown in the header and footer when the render has none — no brand
 * resolved and no `siteName` in the context. Generic on purpose (#121).
 */
export const FALLBACK_BRAND_NAME = "Quarkino";

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A family name and nothing else: no quotes, no `;`, no second declaration. */
const FONT_NAME = /^[a-z0-9][a-z0-9 -]{0,47}$/i;

/** The colour if it is a hex colour, otherwise the fallback. */
export function safeColor(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? "";
  return HEX_COLOR.test(trimmed) ? trimmed : fallback;
}

/** The instance font in front of the stack every client has, or the stack alone. */
export function safeFontStack(value: string | null | undefined): string {
  const trimmed = value?.trim().replace(/\s+/g, " ") ?? "";
  return FONT_NAME.test(trimmed) ? `'${trimmed}', ${theme.fontStack}` : theme.fontStack;
}

/** The URL if it is an absolute http(s) URL, otherwise null. */
export function safeImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}
