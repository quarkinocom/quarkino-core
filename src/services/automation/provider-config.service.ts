import { decryptSecret, encryptSecret } from "../../lib/crypto/secret-box.js";
import { assertNoCredentialShapedKeys } from "../../lib/crypto/plaintext-config.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  createAutomationProvider,
  deleteAutomationProvider,
  findAutomationProviderById,
  listAutomationProviders,
  listEnabledProvidersForPurpose,
  updateAutomationProvider,
  type AutomationProviderRow,
} from "../../repositories/automation/automation.repository.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { isUniqueViolationOn } from "../../database/unique-violation.js";
import { keyExists, resolveMessage } from "../../i18n/message-catalog.js";
import {
  adapterForPurpose,
  adaptersForPurpose,
  type PurposeAdapter,
  providerKeysForPurpose,
  purposesRegisteredFor,
} from "./providers/by-purpose.js";
import { missingSettings, settingProblems } from "./providers/setting-fields.js";
import type { ProviderContext } from "./providers/types.js";
import { describeConfigField } from "../notifications/providers/describe.js";
import { PROVIDER_PURPOSES, type ProviderPurpose } from "./usage.service.js";

/**
 * Configuring an external model vendor (M45 T45.2a).
 *
 * The shape is `carrier.service.ts`, deliberately: credentials are written
 * through the M10 secret box and read back only as the NAMES of the fields that
 * are set. The precedent for a metered external vendor is already here and
 * already proven, and a second shape for one idea is how a codebase acquires
 * two.
 */

/** A resolved, usable provider: the adapter plus its decrypted context. */
export interface ResolvedProvider {
  id: string;
  key: string;
  providerKey: string;
  /**
   * The adapter, typed as only what every purpose's contract shares (#1002).
   *
   * It used to be `TranslationProvider` while `resolveProvidersFor` served all
   * three purposes — a type that was simply wrong for two of them, and which
   * `assist.service.ts` worked around by throwing the adapter away and looking
   * the key up again in the generation or vision registry. The translate job
   * now does the same, which is the shape that was already here and working —
   * a narrowed second resolver was written, found to have no caller, and
   * removed rather than left as an API nobody asked for.
   */
  adapter: PurposeAdapter;
  context: ProviderContext;
  /** Minor units per million of the vendor's own unit, from `settings`. */
  pricePerMillionMinor: number;
}

function decryptCredentials(row: AutomationProviderRow): Record<string, string> {
  const out: Record<string, string> = {};
  const stored = (row.credentials ?? {}) as Record<string, unknown>;
  for (const [field, blob] of Object.entries(stored)) {
    if (typeof blob !== "string") continue;
    try {
      out[field] = decryptSecret(blob);
    } catch {
      // A credential we cannot decrypt (key rotated, tampered) is dropped and
      // never logged. The adapter decides whether it can work without it.
    }
  }
  return out;
}

function priceOf(settings: Record<string, unknown>): number {
  const raw = settings.pricePerMillionMinor;
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
}

/** A row with its adapter and its decrypted context, enabled or not; null with no such adapter. */
export function toResolved(
  row: AutomationProviderRow,
  purpose: ProviderPurpose,
): ResolvedProvider | null {
  // Asked of the purpose's OWN registry (#1002). This used to ask the
  // translation registry whatever the route was for, so an `assist` route was
  // filtered by whether a TRANSLATION adapter of that key happened to exist.
  const adapter = adapterForPurpose(purpose, row.providerKey);
  if (!adapter) return null;
  const settings = (row.settings ?? {}) as Record<string, unknown>;
  return {
    id: row.id,
    key: row.key,
    providerKey: row.providerKey,
    adapter,
    context: { credentials: decryptCredentials(row), settings },
    pricePerMillionMinor: priceOf(settings),
  };
}

/**
 * The ordered route for a purpose (M61 T61.3, #460): position 0 is the
 * primary, the rest are its fallbacks — M41's route shape, reused.
 *
 * Empty — never a throw — when nothing is configured; a row whose adapter is
 * not registered is skipped, exactly as the single-provider resolution
 * treated it. A missing configuration is a reason to be unavailable, not a
 * crash; the caller turns it into a keyed refusal the operator can act on.
 */
export async function resolveProvidersFor(purpose: ProviderPurpose): Promise<ResolvedProvider[]> {
  const rows = await listEnabledProvidersForPurpose(purpose);
  return rows
    .map((row) => toResolved(row, purpose))
    .filter((p): p is ResolvedProvider => p !== null);
}

/** The route's primary, or null — the pre-fallback read, kept for its callers. */
export async function resolveProviderFor(
  purpose: ProviderPurpose,
): Promise<ResolvedProvider | null> {
  const providers = await resolveProvidersFor(purpose);
  return providers[0] ?? null;
}

// --- admin CRUD (credentials write-only, field names on read) ---------------

export interface AutomationProviderDTO {
  id: string;
  key: string;
  name: string;
  providerKey: string;
  purpose: string;
  enabled: boolean;
  /** Place in the purpose's route: 0 is the primary, the rest fall back in order. */
  position: number;
  settings: Record<string, unknown>;
  /** Which credential FIELDS are set — never the values (AC1). */
  credentialFields: string[];
  /** The fields this adapter needs, so a panel can ask for exactly them. */
  requiredCredentialFields: string[];
  createdAt: Date;
  updatedAt: Date;
}

export function toProviderDTO(row: AutomationProviderRow): AutomationProviderDTO {
  const stored = (row.credentials ?? {}) as Record<string, unknown>;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    providerKey: row.providerKey,
    purpose: row.purpose,
    enabled: row.enabled,
    position: row.position,
    settings: (row.settings ?? {}) as Record<string, unknown>,
    credentialFields: Object.keys(stored),
    // The fields THIS row's adapter needs — read from its own purpose's
    // registry (#1002). A vision row used to be told a translation adapter's
    // required fields, or none at all.
    requiredCredentialFields: [
      ...(adapterForPurpose(row.purpose as ProviderPurpose, row.providerKey)?.credentialFields ??
        []),
    ],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface AutomationProviderInput {
  key?: string;
  name?: string;
  providerKey?: string;
  purpose?: ProviderPurpose;
  enabled?: boolean;
  /** Place in the purpose's route: 0 is the primary (M61 T61.3). */
  position?: number;
  settings?: Record<string, unknown>;
  /** Plaintext credentials to encrypt; an omitted or empty field keeps its stored value. */
  credentials?: Record<string, string>;
}

/**
 * The adapter must be registered FOR THIS PURPOSE (#1002).
 *
 * It used to ask the translation registry, whatever the row was for — so a
 * generation-only or vision-only adapter could not be configured at all, and
 * an `assist` provider was refused with `automation.provider_unknown` until an
 * unrelated translation adapter of the same key happened to be registered
 * beside it.
 *
 * The two refusals are told apart because they send an operator to different
 * places. "We have never heard of this key" means check the spelling or ship
 * an adapter; "we know this key, for translation, and you asked for vision"
 * means pick a different provider — and the second names both what was asked
 * and what the key can actually do (AC3). One message for both is the wall
 * #931 named on the notification test surface.
 */
function assertAdapterRegistered(
  providerKey: string | undefined,
  purpose: ProviderPurpose | undefined,
): void {
  if (providerKey === undefined || purpose === undefined) return;
  if (adapterForPurpose(purpose, providerKey)) return;

  const elsewhere = purposesRegisteredFor(providerKey);
  if (elsewhere.length > 0) {
    throw new ValidationError(
      { purpose: "automation.provider_wrong_purpose" },
      {
        messageKey: "automation.provider_wrong_purpose",
        params: { provider: providerKey, purpose, purposes: elsewhere.join(", ") },
      },
    );
  }
  throw new ValidationError(
    { providerKey: "automation.provider_unknown" },
    {
      messageKey: "automation.provider_unknown",
      params: { provider: providerKey, purpose, known: providerKeysForPurpose(purpose).join(", ") },
    },
  );
}

/** Encrypts supplied credentials over the existing blob (omitted fields kept). */
function mergeCredentials(
  input: Record<string, string> | undefined,
  existing: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing };
  for (const [field, value] of Object.entries(input ?? {})) {
    if (value === "") continue; // empty = leave as-is (the masking convention)
    merged[field] = encryptSecret(value);
  }
  return merged;
}

/**
 * A provider may only be ENABLED once every credential its adapter declares is
 * present.
 *
 * At configuration time rather than on the first job: an operator who switched
 * something on and walked away should learn it is incomplete now, not when a
 * translation quietly fails at three in the morning.
 */
function assertCredentialsComplete(
  providerKey: string,
  purpose: ProviderPurpose,
  credentials: Record<string, unknown>,
): void {
  // The purpose's own registry (#1002): a vision adapter's required fields are
  // not a translation adapter's, and reading the wrong one either demands a
  // field this vendor has no use for or waves through a row with no key at all.
  const adapter = adapterForPurpose(purpose, providerKey);
  const missing = (adapter?.credentialFields ?? []).filter((field) => !(field in credentials));
  if (missing.length > 0) {
    throw new ValidationError(
      { credentials: "automation.provider_credentials_missing" },
      {
        messageKey: "automation.provider_credentials_missing",
        params: { fields: missing.join(", ") },
      },
    );
  }
}

/**
 * A row's settings against what its adapter declares.
 *
 * What is given has to be what the adapter reads, on or off. What is required
 * has to be there before the row is switched on, for the reason credentials
 * are: a vendor with no address or no model fails at every job, and the person
 * who can put it right is the one saving this form.
 */
function assertSettingsFit(
  providerKey: string,
  purpose: ProviderPurpose,
  settings: Record<string, unknown>,
  enabled: boolean,
): void {
  const fields = adapterForPurpose(purpose, providerKey)?.settingFields ?? [];
  const problems = settingProblems(fields, settings);
  const missing = enabled ? missingSettings(fields, settings) : [];
  const errors: Record<string, string> = {};
  for (const [name, key] of Object.entries(problems)) errors[`settings.${name}`] = key;
  for (const name of missing) errors[`settings.${name}`] = "validation.required";
  if (Object.keys(errors).length === 0) return;
  throw new ValidationError(
    errors,
    missing.length > 0
      ? {
          messageKey: "automation.provider_settings_missing",
          params: { fields: missing.join(", ") },
        }
      : { messageKey: "validation.failed" },
  );
}

/**
 * The adapters a row may name, with everything a form for one needs: which
 * purpose, which credentials, which settings. Without it a panel had to know
 * them by heart.
 */
export function describeAdapters(locale: string, purpose?: string) {
  const say = (key: string) => resolveMessage(key, locale, { fallback: key });
  return PROVIDER_PURPOSES.filter((one) => purpose === undefined || one === purpose).flatMap(
    (one) =>
      adaptersForPurpose(one).map((adapter) => ({
        providerKey: adapter.key,
        purpose: one,
        labelKey: adapter.labelKey ?? null,
        label: adapter.labelKey
          ? resolveMessage(adapter.labelKey, locale, { fallback: adapter.label })
          : adapter.label,
        metered: adapter.metered !== false,
        credentialFields: adapter.credentialFields.map((name) => {
          // A module's adapter names its own credentials; one the catalogue
          // has no word for is shown by its name.
          const labelKey = `automation.credential.${name}`;
          const known = keyExists(labelKey);
          return { name, labelKey: known ? labelKey : null, label: known ? say(labelKey) : name };
        }),
        settingFields:
          adapter.settingFields?.map((field) => {
            const { name, labelKey, type, kind, required, ...rest } = describeConfigField(field);
            return {
              name,
              labelKey,
              label: say(labelKey),
              hintKey: field.hintKey ?? null,
              hint: field.hintKey ? say(field.hintKey) : null,
              type,
              kind,
              required,
              ...(rest.min !== undefined ? { min: rest.min } : {}),
              ...(rest.max !== undefined ? { max: rest.max } : {}),
              ...(rest.default !== undefined ? { default: rest.default } : {}),
              ...(rest.pattern !== undefined ? { pattern: rest.pattern } : {}),
              ...(rest.patternMessageKey !== undefined
                ? { patternMessageKey: rest.patternMessageKey }
                : {}),
            };
          }) ?? null,
      })),
  );
}

export async function listProvidersForAdmin(purpose?: string): Promise<AutomationProviderDTO[]> {
  return (await listAutomationProviders(purpose)).map(toProviderDTO);
}

/**
 * The provider's `key` is unique, and a collision is a 409 (#977's census).
 *
 * Both writes go through it, because #954's whole lesson is that the create
 * path having a translator says nothing about the rename path — and the rename
 * is the one somebody reaches for when they mistyped the key the first time.
 */
async function translatingKeyCollision<T>(key: string | undefined, write: () => Promise<T>) {
  try {
    return await write();
  } catch (error) {
    if (isUniqueViolationOn(error, "key")) {
      throw new ConflictError({
        messageKey: "automation.provider_key_exists",
        params: { key: key ?? "" },
      });
    }
    throw error;
  }
}

export async function createProviderForAdmin(
  input: AutomationProviderInput,
): Promise<AutomationProviderDTO> {
  if (!input.key || !input.name || !input.providerKey || !input.purpose) {
    throw new ValidationError(
      { key: "validation.required" },
      { messageKey: "automation.provider_incomplete" },
    );
  }
  assertAdapterRegistered(input.providerKey, input.purpose);
  assertNoCredentialShapedKeys(input.settings);
  assertSettingsFit(input.providerKey, input.purpose, input.settings ?? {}, input.enabled ?? false);
  const credentials = mergeCredentials(input.credentials, {});
  if (input.enabled) {
    assertCredentialsComplete(input.providerKey, input.purpose, credentials);
  }
  // Read out of `input` once, so the guard above still narrows them inside the
  // closure below.
  const { key, name, providerKey, purpose } = input;
  // `AutomationProvider.key` is unique and nothing translated the violation, so
  // a duplicate key would have been a **500** — the same defect #954 reports on
  // the field-set rename, found by that issue's census.
  //
  // No route reaches this function today, which is why nobody has seen it. That
  // is the reason to fix it now rather than the reason not to: the wiring is
  // what a later task adds, and it will not come back to read this.
  const row = await translatingKeyCollision(key, () =>
    createAutomationProvider({
      key,
      name,
      providerKey,
      purpose,
      enabled: input.enabled ?? false,
      position: input.position ?? 0,
      credentials: credentials as Prisma.InputJsonValue,
      settings: (input.settings ?? {}) as Prisma.InputJsonValue,
    }),
  );
  return toProviderDTO(row);
}

export async function updateProviderForAdmin(
  id: string,
  input: AutomationProviderInput,
): Promise<AutomationProviderDTO> {
  const existing = await findAutomationProviderById(id);
  if (!existing) throw new NotFoundError({ messageKey: "automation.provider_not_found" });
  // Judged on the EFFECTIVE pair, and only when the request mentions one of
  // them. Either half can change alone — a row can be pointed at a different
  // adapter, or repurposed — so judging only what was SENT would let a purpose
  // change land on a stored adapter that cannot serve it. Judging the pair on
  // every update would be the opposite mistake, the one #934 cost a scenario:
  // refusing an unrelated edit over a value the caller never sent, on a row
  // that went stale because an adapter stopped being registered.
  if (input.providerKey !== undefined || input.purpose !== undefined) {
    assertAdapterRegistered(
      input.providerKey ?? existing.providerKey,
      input.purpose ?? (existing.purpose as ProviderPurpose),
    );
  }
  assertNoCredentialShapedKeys(input.settings);

  const providerKey = input.providerKey ?? existing.providerKey;
  const purpose = input.purpose ?? (existing.purpose as ProviderPurpose);
  const credentials = mergeCredentials(
    input.credentials,
    (existing.credentials ?? {}) as Record<string, unknown>,
  );
  const enabled = input.enabled ?? existing.enabled;
  // Judged only when the request touches what decides it: a rename of a row
  // that was enabled before its adapter declared anything is not refused over
  // settings nobody sent.
  if (
    input.settings !== undefined ||
    input.providerKey !== undefined ||
    input.purpose !== undefined ||
    input.enabled === true
  ) {
    assertSettingsFit(
      providerKey,
      purpose,
      input.settings ?? ((existing.settings ?? {}) as Record<string, unknown>),
      enabled,
    );
  }
  if (enabled) {
    assertCredentialsComplete(providerKey, purpose, credentials);
  }

  // The rename path, for #954's reason: the create having a translator says
  // nothing about this one, and this is where a mistyped key gets corrected.
  //
  // `input.key` and not a fallback on the stored one: `key` is the only unique
  // column here, so a collision means a key WAS sent, and naming the stored key
  // in the refusal would tell the operator their old key is taken — by
  // themselves.
  const row = await translatingKeyCollision(input.key, () =>
    updateAutomationProvider(id, {
      ...(input.key !== undefined ? { key: input.key } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.providerKey !== undefined ? { providerKey: input.providerKey } : {}),
      ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.position !== undefined ? { position: input.position } : {}),
      ...(input.settings !== undefined
        ? { settings: input.settings as Prisma.InputJsonValue }
        : {}),
      credentials: credentials as Prisma.InputJsonValue,
    }),
  );
  return toProviderDTO(row);
}

export async function deleteProviderForAdmin(id: string): Promise<void> {
  const existing = await findAutomationProviderById(id);
  if (!existing) throw new NotFoundError({ messageKey: "automation.provider_not_found" });
  // The LEDGER survives: `model_usage.provider_id` is SetNull and its
  // `provider_key` is a recorded value, so deleting a configuration cannot
  // delete the record of what it spent.
  await deleteAutomationProvider(id);
}
