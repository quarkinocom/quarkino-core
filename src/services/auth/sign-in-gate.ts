import type { User } from "../../generated/prisma/client.js";

/**
 * The one question every sign-in door has to ask: may this account be signed in
 * on this surface at all?
 *
 * ## Why it is here and not in the door that had it (#835, W4.1)
 *
 * The rule was written four times and agreed three times:
 *
 * - `eligible()` in `password-login.ts` — the full statement, and the one this
 *   file is lifted from.
 * - `completeTwoFactorLogin` — the same three columns written out inline, and
 *   **missing the admin-surface clause**. An account demoted between the
 *   challenge being minted and redeemed still completed an `admin` challenge.
 * - `POST /auth/otp/verify` — nothing.
 * - `POST /auth/google` — nothing.
 *
 * Two doors let a `DISABLED` or tombstoned account through, one door answered a
 * slightly different question, and the fourth was correct. "Is this account
 * allowed in" had three answers depending on which door you used, which is the
 * drift M34 T34.4b unified the password paths to prevent — undone by the two
 * paths that never joined them.
 *
 * ## The refusal is the caller's problem, not this function's
 *
 * It returns a boolean and throws nothing, deliberately. Each door already has a
 * refusal whose whole job is to be indistinguishable from its other failures —
 * `auth.invalid_credentials` on the password path, an invalid-code answer on the
 * OTP path — and a shared throw here would either pick one of them or invent a
 * third that tells an attacker which door they are standing at. The rule is
 * shared; the way each surface declines to explain itself is not.
 *
 * Not a type guard, for the reason the original said: a guard narrows the
 * FAILING branch to `never`, and that branch is where the enumeration-blunting
 * comparison needs the row it may or may not have.
 */
export type SignInSurface = "admin" | "customer";

/** The columns this decision reads. A `User` satisfies it; so does a narrow select. */
export interface SignInCandidate {
  deletedAt: Date | null;
  status: User["status"];
  role: User["role"];
}

export function accountMaySignIn(user: SignInCandidate | null, surface: SignInSurface): boolean {
  if (!user || user.deletedAt || user.status !== "ACTIVE") return false;
  return surface === "admin" ? user.role === "ADMIN" : true;
}
