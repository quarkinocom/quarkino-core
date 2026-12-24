import { prisma } from "../../database/prisma.js";
import type { NavPref } from "../../services/admin-nav/types.js";

/**
 * Persistence for the per-admin sidebar personalization (M21 T21.2). The stored
 * JSON is normalized on read so a hand-edited or legacy row can never inject a
 * non-array into the compose step.
 */

/** Coerce an unknown JSON value into a clean `string[]`. */
function asKeyArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Coerce an unknown JSON value into `{ [groupKey]: itemKey[] }`. */
function asOrderMap(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = asKeyArray(v);
  return out;
}

export async function getNavPref(adminId: string): Promise<NavPref | null> {
  const row = await prisma.adminNavPref.findUnique({ where: { adminId } });
  if (!row) return null;
  return {
    pinned: asKeyArray(row.pinned),
    hidden: asKeyArray(row.hidden),
    order: asOrderMap(row.order),
  };
}

/** Writes the fields given and leaves the others as they are, in one statement. */
export async function upsertNavPref(adminId: string, pref: Partial<NavPref>): Promise<void> {
  await prisma.adminNavPref.upsert({
    where: { adminId },
    create: {
      adminId,
      pinned: pref.pinned ?? [],
      hidden: pref.hidden ?? [],
      order: pref.order ?? {},
    },
    update: pref,
  });
}
