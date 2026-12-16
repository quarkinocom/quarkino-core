type DurationUnit = "s" | "m" | "h" | "d" | "w";

const UNIT_TO_MS: Record<DurationUnit, number> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
};

/**
 * Parses short duration strings like "15m", "30d", "1h" into milliseconds.
 * @fastify/jwt accepts the string form directly for `expiresIn`, but cookie
 * `maxAge` (seconds) and RefreshToken.expiresAt (a concrete Date) both need
 * an actual number, so ACCESS_TOKEN_TTL/REFRESH_TOKEN_TTL get parsed here.
 */
export function parseDurationToMs(input: string): number {
  const match = /^(\d+)(s|m|h|d|w)$/.exec(input.trim());
  if (!match) {
    throw new Error(`Invalid duration string: "${input}". Expected formats like "15m" or "30d".`);
  }
  // The regex guarantees group 2 is one of DurationUnit's literal values,
  // but TypeScript can't infer that from a capture group on its own.
  const amount = match[1] as string;
  const unit = match[2] as DurationUnit;
  return Number(amount) * UNIT_TO_MS[unit];
}
