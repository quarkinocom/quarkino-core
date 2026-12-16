/** Small, defensive readers for the untyped `rule.config` JSON, shared by the
 * gate and effect handlers. Each returns null when the value is missing or the
 * wrong shape, so a handler can fall back or reject cleanly. */

export function readInt(config: Record<string, unknown>, key: string): number | null {
  const v = config[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function readString(config: Record<string, unknown>, key: string): string | null {
  const v = config[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function readStringArray(config: Record<string, unknown>, key: string): string[] | null {
  const v = config[key];
  if (!Array.isArray(v) || v.length === 0) return null;
  return v.every((x) => typeof x === "string") ? v : null;
}
