import { readSecurityOptIn } from "./security-opt-in.js";
import {
  resolveSettingValue,
  resolveSettingValues,
  type OrganizationContext,
} from "./setting-resolution.js";
import { decryptSecret } from "../../lib/crypto/secret-box.js";

/**
 * Content-workflow config from the dynamic settings store (M16). The owner chose
 * Settings over env so a white-label instance can self-provision these — the
 * seed auto-generates the secrets. Secrets are stored **encrypted** via the M10
 * secret-box (`ENCRYPTION_KEY`); this reader decrypts on use. A feature is
 * simply **off** (returns null) when its config is missing/unset.
 */

export const REVALIDATE_WEBHOOK_URL_KEY = "revalidate_webhook_url";
export const REVALIDATE_WEBHOOK_SECRET_KEY = "revalidate_webhook_secret";
/**
 * 🔴 Does this instance's storefront live on a private network? (#757)
 *
 * The revalidation webhook goes through the outbound boundary like everything
 * else, and the boundary refuses private addresses — which would silently stop
 * revalidation on a perfectly normal deployment: a container beside this one, a
 * service name on a compose network, a box on the office LAN.
 *
 * So this setting exists, it defaults to **off**, and it widens the boundary by
 * exactly two classes: private and loopback. **The cloud metadata service stays
 * refused with this on**, because it is never a storefront — see
 * `PRIVATE_NETWORK_ALLOWED` in `lib/http/ip-range.ts`. An operator turning this
 * on is saying "my storefront is internal", not "stop checking".
 */
export const REVALIDATE_ALLOW_PRIVATE_NETWORK_KEY = "revalidate_allow_private_network";
export const CONTENT_PREVIEW_SECRET_KEY = "content_preview_secret";
export const CONTENT_VERSION_KEEP_KEY = "content_version_keep";

const DEFAULT_VERSION_KEEP = 50;

/** Decrypt a stored secret-box blob; empty/corrupt → null (feature disabled). */
function readSecret(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    return decryptSecret(value);
  } catch {
    return null;
  }
}

export interface RevalidationConfig {
  url: string;
  secret: string;
  /** The operator's explicit claim that the storefront is internal (#757). */
  allowPrivateNetwork: boolean;
}

/** The frontend revalidation webhook config, or null when not fully configured. */
export async function getRevalidationConfig(
  organization?: OrganizationContext | null,
): Promise<RevalidationConfig | null> {
  const values = await resolveSettingValues(
    [
      REVALIDATE_WEBHOOK_URL_KEY,
      REVALIDATE_WEBHOOK_SECRET_KEY,
      REVALIDATE_ALLOW_PRIVATE_NETWORK_KEY,
    ],
    organization,
  );
  const rawUrl = values.get(REVALIDATE_WEBHOOK_URL_KEY);
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  const secret = readSecret(values.get(REVALIDATE_WEBHOOK_SECRET_KEY));
  if (!url || !secret) return null;
  const allowPrivateNetwork = readSecurityOptIn(values.get(REVALIDATE_ALLOW_PRIVATE_NETWORK_KEY));
  return { url, secret, allowPrivateNetwork };
}

/** The preview HMAC secret, or null when preview is disabled. */
export async function getPreviewSecret(
  organization?: OrganizationContext | null,
): Promise<string | null> {
  return readSecret(await resolveSettingValue(CONTENT_PREVIEW_SECRET_KEY, organization));
}

/** How many versions to keep per entry (default 50). */
export async function getVersionKeep(organization?: OrganizationContext | null): Promise<number> {
  const value = await resolveSettingValue(CONTENT_VERSION_KEEP_KEY, organization);
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_VERSION_KEEP;
}
