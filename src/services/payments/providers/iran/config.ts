import type { PaymentMethod } from "../../../../generated/prisma/client.js";
import {
  findPaymentMethodsByKeys,
  listActivePaymentMethods,
} from "../../../../repositories/payments/payment-method.repository.js";
import { BadRequestError } from "../../../../utils/app-error.js";
import { apiBaseUrl } from "../../../notifications/api-base-url.js";
import { decryptMethodCredentials, isMethodConfigured } from "../../method-credentials.js";
import type { PaymentProvider, PaymentProviderField } from "../types.js";

/**
 * A gateway's configuration, read from its payment method (#157), the way
 * ZarinPal's is: credentials from the secret box, everything else from
 * `settings`, nothing from the environment. A white-label instance provisions a
 * gateway from the panel, and the provider's declared fields are what the panel
 * draws and what this reads.
 */

/** Where the gateway sends the payer back. Optional: the instance's own return route by default. */
export const CALLBACK_URL_FIELD: PaymentProviderField = {
  key: "callback_url",
  labelKey: "payment.setting.callback_url",
  required: false,
  type: "url",
};

/** Talk to the gateway's test host. Opt-in: an instance that says nothing is live. */
export const SANDBOX_FIELD: PaymentProviderField = {
  key: "sandbox",
  labelKey: "payment.setting.sandbox",
  required: false,
  type: "boolean",
};

/** A credential field, labelled by the shared catalogue key for its name. */
export function credential(key: string, type: PaymentProviderField["type"] = "text") {
  return { key, labelKey: `payment.credential.${key}`, required: true, type } as const;
}

/** A required non-secret setting (a terminal number), labelled the same way. */
export function setting(key: string, type: PaymentProviderField["type"] = "text") {
  return { key, labelKey: `payment.setting.${key}`, required: true, type } as const;
}

export interface GatewayMethod {
  /** The payment method's own key. */
  key: string;
  /** Decrypted. Never logged, never returned. */
  credentials: Readonly<Record<string, string>>;
  settings: Readonly<Record<string, unknown>>;
  callbackUrl: string;
  sandbox: boolean;
  /** A credential or a setting by key, trimmed; `""` where it is not held. */
  value(key: string): string;
}

type Declared = Pick<PaymentProvider, "key" | "credentialFields" | "settingFields">;

const notConfigured = () => new BadRequestError({ messageKey: "payment_gateway.not_configured" });

/**
 * The enabled, configured method a START goes through: the one the attempt
 * names, or the first in the operator's order where it names none. A refusal
 * where there is none, before anything is sent anywhere.
 */
export async function resolveGatewayMethod(
  provider: Declared,
  methodKey?: string | null,
): Promise<GatewayMethod> {
  const candidates = (await listActivePaymentMethods()).filter(
    (m) => m.providerKey === provider.key && isMethodConfigured(m, provider as PaymentProvider),
  );
  const method = methodKey ? candidates.find((m) => m.key === methodKey) : candidates[0];
  if (!method) throw notConfigured();
  return readMethod(provider, method);
}

/**
 * The method an attempt was STARTED on, to ask about it (#338): whether it has
 * since been switched off or put in the trash, because the payer is at the
 * bank or has paid. 🔒 Never another method of the provider: its terminal does
 * not know the payment, and "not known" from it would read as "not paid". One
 * that is gone is a refusal, and the attempt waits.
 *
 * An attempt from before the start recorded its method (#338) names none, and
 * is asked about as it always was.
 */
export async function startedMethod(
  provider: Declared,
  methodKey: string | null,
): Promise<GatewayMethod> {
  if (!methodKey) return resolveGatewayMethod(provider);
  const [method] = await findPaymentMethodsByKeys([methodKey]);
  if (!method || method.providerKey !== provider.key) throw notConfigured();
  return readMethod(provider, method);
}

function readMethod(provider: Declared, method: PaymentMethod): GatewayMethod {
  const credentials = decryptMethodCredentials(method);
  const settings = (method.settings ?? {}) as Record<string, unknown>;
  const value = (key: string): string => {
    const raw = credentials[key] ?? settings[key];
    return typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
  };
  // A credential stored under a key the secret box can no longer open (a
  // rotated key) reads as absent, and a gateway called without it would refuse
  // with a code that reads like a wrong merchant id.
  for (const field of provider.credentialFields ?? []) {
    if (field.required && !value(field.key)) throw notConfigured();
  }
  const configured = value(CALLBACK_URL_FIELD.key);
  return {
    key: method.key,
    credentials,
    settings,
    callbackUrl: configured || `${apiBaseUrl()}/payments/return/${provider.key}`,
    // Opt-IN, as ZarinPal's: the reverse default would let a misconfigured
    // production instance take payments nobody ever receives.
    sandbox: settings[SANDBOX_FIELD.key] === true || settings[SANDBOX_FIELD.key] === "true",
    value,
  };
}
