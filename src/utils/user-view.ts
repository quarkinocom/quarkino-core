import type { AuthenticatedUser } from "../models/auth/auth.types.js";

/**
 * Shared shape returned to the client for "who is logged in" across every
 * login path (OTP, Google, and whatever comes later) — one canonical
 * mapper so the public user shape can't quietly drift between them.
 */
export function toAuthenticatedUser(user: {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
}): AuthenticatedUser {
  return { id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName };
}
