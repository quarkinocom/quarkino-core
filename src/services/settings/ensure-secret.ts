import { randomBytes } from "node:crypto";
import {
  createSetting,
  findSetting,
  updateSetting,
} from "../../repositories/settings/setting.repository.js";
import { decryptSecret, encryptSecret, isSecretEnvelope } from "../../lib/crypto/secret-box.js";
import { notify } from "../notifications/notify.js";
import { PROVISIONED_SECRETS, type ProvisionedSecretKey } from "./secret-settings.js";

/**
 * Per-instance secret auto-provisioning (M23 T23.6). Generalizes the M16 pattern
 * so ANY DB-stored secret self-provisions on first run: generate-if-absent,
 * store **encrypted** via the M10 secret-box, and **never overwrite** an
 * existing value (idempotent). This is the white-label rule — a fresh instance
 * mints its own secrets with zero human step, and two instances never share one.
 *
 * ## Deliberately NOT on the overlay (T62.1, #674)
 *
 * Every other reader in this directory resolves through `resolveSettingValue`;
 * this one reads the instance row directly and must. It is provisioning, not
 * reading: it decides whether to WRITE a secret, and the only row that answers
 * that is the instance's own. Resolving would let an organisation's override
 * stand in for the instance value, so a tenant that had stored anything at all
 * under the key would make `ensureSecret` believe the instance was already
 * provisioned — and the instance would then run with no secret of its own.
 */

export interface EnsureSecretOptions {
  label: string;
  group?: string;
  /** Random byte length before base64url encoding (default 32). */
  bytes?: number;
}

/**
 * Ensure a DB-stored secret exists; returns its plaintext + whether it was just
 * generated.
 *
 * ## Three states, not two (#811)
 *
 * 🔴 It read the column expecting an envelope and nothing else, so an operator
 * who edited `content_preview_secret` in the settings form — a TEXT field, in a
 * list beside the site title, with no sign it was unlike its neighbours — wrote
 * a bare string into a column read as ciphertext. Every later call threw
 * "Malformed or unsupported encrypted secret", and there was NO path back: the
 * generate-if-absent branch is guarded on the value being empty, and the value
 * was not empty. It was wrong. Deleting the row healed the instance; editing it
 * wedged it, and the difference was which of two adjacent buttons was pressed.
 *
 * So the column now has three states rather than two:
 *
 * - **empty or absent** → generate, as before;
 * - **an envelope** → decrypt, and throw loudly if it will not open, because a
 *   well-formed blob that fails the auth check means the KEY is wrong, and an
 *   instance that quietly re-provisioned there would rotate every secret it has
 *   while reporting success;
 * - **anything else** → adopt it. Somebody with `settings:manage` put a string
 *   in a field meant for this secret; the write path (`settings.service.ts`)
 *   now encrypts on the way in, so this is the repair for a row already in the
 *   broken state, and it keeps the value the operator chose rather than
 *   rotating out from under whoever they shared it with.
 */
export async function ensureDbSecret(
  key: ProvisionedSecretKey,
  opts: EnsureSecretOptions,
): Promise<{ value: string; generated: boolean }> {
  const existing = await findSetting(key);
  if (existing && typeof existing.value === "string" && existing.value.length > 0) {
    if (isSecretEnvelope(existing.value)) {
      return { value: decryptSecret(existing.value), generated: false };
    }
    // Adopted, not generated: the caller's `generated` flag drives the ops
    // notification, and "the instance minted a secret" is not what happened.
    await updateSetting(key, { value: encryptSecret(existing.value) });
    return { value: existing.value, generated: false };
  }

  const plain = randomBytes(opts.bytes ?? 32).toString("base64url");
  const encrypted = encryptSecret(plain);
  if (existing) {
    await updateSetting(key, { value: encrypted });
  } else {
    await createSetting(key, {
      group: opts.group ?? "system",
      label: opts.label,
      type: "TEXT",
      value: encrypted,
      isPublic: false,
    });
  }
  return { value: plain, generated: true };
}

/**
 * The list moved to `secret-settings.ts` (#810). It was private to this module,
 * which meant the rest of the system had no way to ask "is this row a secret" —
 * so the public read published one and the settings form overwrote one. It is a
 * registry now because three places need the answer, not one.
 *
 * Provision every DB-stored secret this instance needs, firing a single ops
 * signal (`admin.secrets_provisioned`) when one or more were freshly generated
 * — so an operator sees the instance self-provisioned on first bring-up.
 */
export async function provisionInstanceSecrets(): Promise<{ generated: string[] }> {
  const generated: string[] = [];
  for (const spec of PROVISIONED_SECRETS) {
    const { generated: made } = await ensureDbSecret(spec.key, {
      label: spec.label,
      group: spec.group,
    });
    if (made) generated.push(spec.key);
  }
  if (generated.length > 0) {
    try {
      await notify(
        "admin.secrets_provisioned",
        { count: String(generated.length), keys: generated.join(", ") },
        { dedupeKey: `secrets-provisioned-${generated.sort().join("-")}` },
      );
    } catch {
      // best-effort: provisioning must never fail because the ops email couldn't enqueue
    }
  }
  return { generated };
}
