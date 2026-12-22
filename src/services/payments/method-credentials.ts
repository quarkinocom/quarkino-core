import type { PaymentMethod } from "../../generated/prisma/client.js";
import { decryptSecret } from "../../lib/crypto/secret-box.js";
import type { PaymentProvider } from "./providers/types.js";

/*
 * What a provider needs from its payment method, kept apart from the method
 * service: that service reaches the provider registry, and a provider that
 * imported it would close a cycle through the registry.
 */

/**
 * Whether a method holds everything its provider declares as required (#157):
 * a registered provider, a stored value for each required credential and a
 * non-empty one for each required setting. A gateway whose merchant id was
 * never entered is not offered to a payer, who would otherwise choose it and
 * meet "not configured" at the bank's door. Read without decrypting anything:
 * a credential's presence is the stored field.
 */
export function isMethodConfigured(
  method: Pick<PaymentMethod, "credentials" | "settings">,
  provider: PaymentProvider | undefined,
): boolean {
  if (!provider) return false;
  const credentials = (method.credentials ?? {}) as Record<string, unknown>;
  const settings = (method.settings ?? {}) as Record<string, unknown>;
  const held = (value: unknown) =>
    typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null;
  return (
    (provider.credentialFields ?? []).every((f) => !f.required || held(credentials[f.key])) &&
    (provider.settingFields ?? []).every((f) => !f.required || held(settings[f.key]))
  );
}

/** Decrypt a method's stored credentials for provider use (never exposed). */
export function decryptMethodCredentials(method: PaymentMethod): Record<string, string> {
  const out: Record<string, string> = {};
  const stored = (method.credentials ?? {}) as Record<string, unknown>;
  for (const [field, blob] of Object.entries(stored)) {
    if (typeof blob === "string") {
      try {
        out[field] = decryptSecret(blob);
      } catch {
        // A credential that can't be decrypted (rotated key) is simply absent.
      }
    }
  }
  return out;
}
