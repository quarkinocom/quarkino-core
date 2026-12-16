import { resolveSettingValues, type OrganizationContext } from "./setting-resolution.js";

/**
 * The shipped defaults for document uploads (M18, superseded by M36).
 *
 * These were the values of two global settings that governed every upload path.
 * The settings are retired (D36.4) and the rules are `UploadPolicy` rows now;
 * what survives here is the DEFAULT an instance starts from — read by the M36
 * migration when it finds no setting to derive from, and by the seed.
 */

/** Sensible broad-but-safe default (comma/newline-separated in the Setting). */
export const DEFAULT_DOCUMENT_MIME = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/zip",
];

export const DEFAULT_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024; // 25 MB

/**
 * `getMediaUploadPolicy` and `isDocumentMimeAllowed` are gone (M36 T36.1c).
 *
 * They were what four upload paths each called in their own way, with their own
 * extra checks around them; there is now one `enforcePolicy` reading a named
 * `UploadPolicy` row, and `policy-enforcement.meta.test.ts` fails naming any
 * path that writes an Asset without it.
 */

// --- Gated (lead) download policy (M18 T18.5) -------------------------------

export const GATED_DOWNLOAD_TTL_HOURS_KEY = "gated_download_ttl_hours";
export const GATED_DOWNLOAD_BIND_IP_KEY = "gated_download_bind_ip";

export const DEFAULT_GATED_DOWNLOAD_TTL_HOURS = 24;

export interface GatedDownloadPolicy {
  ttlMs: number;
  /** When true, a lead download must come from the IP that requested the link. */
  bindIp: boolean;
}

export async function getGatedDownloadPolicy(
  organization?: OrganizationContext | null,
): Promise<GatedDownloadPolicy> {
  const values = await resolveSettingValues(
    [GATED_DOWNLOAD_TTL_HOURS_KEY, GATED_DOWNLOAD_BIND_IP_KEY],
    organization,
  );
  const raw = values.get(GATED_DOWNLOAD_TTL_HOURS_KEY);
  const hours = typeof raw === "number" ? raw : Number(raw);
  const ttlHours =
    Number.isFinite(hours) && hours > 0 ? Math.floor(hours) : DEFAULT_GATED_DOWNLOAD_TTL_HOURS;
  // Default to binding (safer); only an explicit `false` relaxes it.
  const bind = values.get(GATED_DOWNLOAD_BIND_IP_KEY);
  const bindIp = bind === false || bind === "false" ? false : true;
  return { ttlMs: ttlHours * 60 * 60 * 1000, bindIp };
}

// --- Direct-upload issuance quota (M60 T60.3 AC 5) --------------------------

export const UPLOAD_GRANT_DAILY_PER_ACTOR_KEY = "upload_grant_daily_limit_per_actor";
export const UPLOAD_GRANT_DAILY_PER_ORG_KEY = "upload_grant_daily_limit_per_organization";

/**
 * A day's worth of grants for one operator, and for one organisation.
 *
 * ## Why a DAY, when the endpoint is already rate-limited
 *
 * The `metered` tier caps the endpoint at 30 an hour per actor. That is a burst
 * control and it is not a spend control: 30 an hour, sustained, is 720 objects
 * a day from one account, and the storage bill is ours. The two layers answer
 * different questions — the limiter says "you are going too fast", the quota
 * says "you have spent the allowance" — which is also why the refusals carry
 * different error codes.
 *
 * The owner's metered-provider policy deliberately sets **no hard spend
 * ceiling**, so a limited and visible metered surface is the only control there
 * is. That is the reason this quota is not optional and its refusal is logged
 * at `warn` with the actor and the organisation on it.
 *
 * ## Why these numbers
 *
 * 200 a day per operator is far above any real editorial session — a heavy day
 * in a media library is tens of files — and far below what an automated caller
 * would produce. The organisation ceiling is 1,000 rather than a multiple of
 * the per-actor one: five operators uploading their full allowance on one day
 * is already unusual enough to be worth a look.
 *
 * Both are settings rather than constants because the right number depends on
 * an instance's storage bill, which we cannot know.
 */
export const DEFAULT_UPLOAD_GRANT_DAILY_PER_ACTOR = 200;
export const DEFAULT_UPLOAD_GRANT_DAILY_PER_ORG = 1000;

export interface UploadGrantQuota {
  perActor: number;
  perOrganization: number;
}

/** A configured positive integer, or the shipped default. */
function positiveInteger(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  // A zero or a negative would read as "no uploads at all" from a mistyped
  // setting, so it falls back rather than locking the library. An instance that
  // wants uploads off turns the feature off, it does not set the quota to nil.
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export async function getUploadGrantQuota(): Promise<UploadGrantQuota> {
  // Through the overlay, like every other reader in this directory (M62b
  // T62.1). No organisation is passed and none would change the answer: both
  // keys are classified instance-only in `setting-overrides.ts`, which is the
  // point of them — the ceiling exists to bound the tenant, and the storage
  // bill it protects is the instance's.
  const values = await resolveSettingValues([
    UPLOAD_GRANT_DAILY_PER_ACTOR_KEY,
    UPLOAD_GRANT_DAILY_PER_ORG_KEY,
  ]);
  return {
    perActor: positiveInteger(
      values.get(UPLOAD_GRANT_DAILY_PER_ACTOR_KEY),
      DEFAULT_UPLOAD_GRANT_DAILY_PER_ACTOR,
    ),
    perOrganization: positiveInteger(
      values.get(UPLOAD_GRANT_DAILY_PER_ORG_KEY),
      DEFAULT_UPLOAD_GRANT_DAILY_PER_ORG,
    ),
  };
}
