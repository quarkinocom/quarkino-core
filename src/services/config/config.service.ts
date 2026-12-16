import { getPublicSettings } from "../settings/settings.service.js";
import { enabledPublicFeatures } from "../features/feature-flags.service.js";
import { getPublicCurrencies } from "../currency/currency-names.service.js";
import { getDefaultCurrency } from "../currency/currency.service.js";
import type { SettingValue } from "../../models/settings/setting.types.js";
import {
  clientPolicyFor,
  maintenanceMessage,
  parseClientId,
  type ClientPolicy,
} from "../clients/client-versions.js";

/**
 * The public white-label bootstrap (M23 T23.5). One call the storefront makes on
 * boot to (1) know which features to render and (2) theme itself — the client
 * half of white-labeling. Composes the enabled *public* feature list, a branding
 * **theme** drawn from the curated public settings, and the curated settings
 * themselves. Never exposes a disabled feature or a non-public setting.
 */

export interface BrandingTheme {
  siteTitle: SettingValue;
  logo: SettingValue;
  favicon: SettingValue;
  primaryColor: SettingValue;
  secondaryColor: SettingValue;
  fontFamily: SettingValue;
  defaultLocale: SettingValue;
  textDirection: SettingValue;
}

/**
 * The money facts a storefront needs to render a price (M29 T29.5). Under the
 * `commerce` key a client has always read; the currencies are the kernel's
 * since M76 T76.2 (IDEA-76.4), so an instance without commerce lists its own.
 */
export interface CommerceConfig {
  /** The instance default currency's code, or null when none is configured. */
  defaultCurrency: string | null;
  /** Every ACTIVE currency, with what a client needs to format an amount. */
  currencies: {
    code: string;
    name: string;
    symbol: string;
    minorUnit: number;
    symbolPosition: "BEFORE" | "AFTER";
  }[];
}

/** What the instance says about the client that asked, by the id it named. */
export interface ClientConfig extends ClientPolicy {
  id: string;
}

export interface PublicConfig {
  features: string[];
  branding: BrandingTheme;
  commerce: CommerceConfig;
  settings: Record<string, Record<string, SettingValue>>;
  /**
   * The versions and the store URL for the caller's `X-Client-Id` (M80
   * T80.12). `null` when the request named no client, or one the instance has
   * no line for: such a client is served whatever its version.
   */
  client: ClientConfig | null;
  /** The notice an operator set for every client, when there is one. */
  maintenance: { message: string } | null;
}

/** Pick a curated public setting by group + key, or null when unset. */
function pick(
  settings: Record<string, Record<string, SettingValue>>,
  group: string,
  key: string,
): SettingValue {
  return settings[group]?.[key] ?? null;
}

export async function getPublicConfig(
  baseUrl: string,
  locale = "en",
  clientIdHeader?: unknown,
): Promise<PublicConfig> {
  const clientId = parseClientId(clientIdHeader);
  const [features, settings, currencies, policy, notice] = await Promise.all([
    enabledPublicFeatures(),
    getPublicSettings(baseUrl),
    // Public projection only — never rates, provider config or activation flags.
    getPublicCurrencies(locale),
    clientId ? clientPolicyFor(clientId) : null,
    maintenanceMessage(),
  ]);

  // Branding is a curated view over the public settings (logo/favicon already
  // resolve to /media URLs via getPublicSettings). Absent tokens are null.
  const branding: BrandingTheme = {
    siteTitle: pick(settings, "general", "site_title"),
    logo: pick(settings, "branding", "logo"),
    favicon: pick(settings, "branding", "favicon"),
    primaryColor: pick(settings, "branding", "primary_color"),
    secondaryColor: pick(settings, "branding", "secondary_color"),
    fontFamily: pick(settings, "branding", "font_family"),
    defaultLocale: pick(settings, "branding", "default_locale"),
    textDirection: pick(settings, "branding", "text_direction"),
  };

  const defaultCurrencyCode = await resolveDefaultCurrencyCode();
  return {
    features,
    branding,
    commerce: { defaultCurrency: defaultCurrencyCode, currencies },
    settings,
    client: clientId && policy ? { id: clientId, ...policy } : null,
    maintenance: notice ? { message: notice } : null,
  };
}

/** The default currency's code, or null when the instance has none yet. */
async function resolveDefaultCurrencyCode(): Promise<string | null> {
  try {
    return (await getDefaultCurrency()).code;
  } catch {
    // A fresh instance with no currency configured is a valid state — the
    // storefront simply has no money surface yet.
    return null;
  }
}
