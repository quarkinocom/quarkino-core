import {
  createTrustedDevice,
  findActiveTrustedDevice,
  listActiveTrustedDevicesForUserPage,
  revokeAllTrustedDevicesForUser,
  revokeTrustedDeviceForUser,
  touchTrustedDevice,
} from "../../repositories/security/trusted-device.repository.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { getTrustedDeviceDays } from "../settings/security-settings.js";
import { NotFoundError } from "../../utils/app-error.js";
import { pageMeta } from "../../utils/pagination.js";
import { defaultListContract, type ListQueryInput } from "../../utils/list-query.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * "Remember this browser" trusted devices (M20 T20.10). A trusted-device cookie
 * only ever lets a user skip the SECOND factor on a known browser — it can never
 * stand in for the first factor. The cookie value is a high-entropy opaque token
 * (stored only as a sha256 hash, like refresh tokens), so a forged or tampered
 * value simply matches nothing and is ignored.
 */

export interface MintedTrustedDevice {
  token: string;
  maxAgeSeconds: number;
}

export async function rememberDevice(
  userId: string,
  meta: { ipAddress?: string; userAgent?: string },
): Promise<MintedTrustedDevice> {
  const days = await getTrustedDeviceDays();
  const token = generateOpaqueToken();
  const maxAgeSeconds = days * 24 * 60 * 60;
  await createTrustedDevice({
    userId,
    tokenHash: hashOpaqueToken(token),
    expiresAt: new Date(Date.now() + maxAgeSeconds * 1000),
    ipAddress: meta.ipAddress ?? null,
    userAgent: meta.userAgent ?? null,
  });
  return { token, maxAgeSeconds };
}

/**
 * Whether `token` matches a live trusted device for the user. A hit touches
 * `lastUsedAt`. Anything unmatched (forged, expired, revoked, absent) is a
 * silent `false` — the caller just falls back to the 2FA challenge.
 */
export async function isTrustedDevice(userId: string, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const device = await findActiveTrustedDevice(userId, hashOpaqueToken(token));
  if (!device) return false;
  await touchTrustedDevice(device.id);
  return true;
}

export interface TrustedDeviceDTO {
  id: string;
  label: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

export async function listTrustedDevices(userId: string, query: ListQueryInput = {}) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = defaultListContract.resolve(query, dateContext);
  const { rows, total } = await listActiveTrustedDevicesForUserPage(userId, {
    filter: where,
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return {
    devices: rows.map((row) => ({
      id: row.id,
      label: row.label,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      expiresAt: row.expiresAt.toISOString(),
    })),
    ...pageMeta(total, page),
  };
}

export async function revokeTrustedDevice(userId: string, id: string): Promise<void> {
  const { count } = await revokeTrustedDeviceForUser(id, userId);
  if (count === 0) {
    throw new NotFoundError({ messageKey: "security.trusted_device_not_found" });
  }
}

export async function revokeAllTrustedDevices(userId: string): Promise<number> {
  const { count } = await revokeAllTrustedDevicesForUser(userId);
  return count;
}
