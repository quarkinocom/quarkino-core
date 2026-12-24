import { EMAIL_VERIFICATION_TTL_HOURS } from "../../config/constants.js";
import { notify } from "../notifications/notify.js";
import {
  findUserByEmailVerificationToken,
  markEmailVerified,
  setEmailVerificationToken,
} from "../../repositories/user/user.repository.js";
import { generateOpaqueToken, hashOpaqueToken } from "../../utils/crypto.js";
import { confirmEmailChange } from "./email-change.service.js";
import type { LinkAccount } from "./email-link-landing.js";
import { linkVerifiedAddressHistory } from "../notifications/history-linking.js";

export interface IssueEmailVerificationParams {
  userId: string;
  email: string;
  /** "" when the account holds none (`addresseeOf`). */
  firstName: string;
  /** Base URL of THIS API — the verify link points back at us (config.PUBLIC_APP_URL). */
  baseUrl: string;
}

/**
 * Issues a single-use email-verification link and emails it to the (new)
 * address. The raw token travels only in the email; its hash is what we store,
 * so a leaked DB row can't be used to verify. Deduped per user so a repeated
 * issue doesn't fan out duplicate mails.
 */
export async function issueEmailVerification(params: IssueEmailVerificationParams): Promise<void> {
  const rawToken = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_HOURS * 60 * 60 * 1000);
  await setEmailVerificationToken(params.userId, hashOpaqueToken(rawToken), expiresAt);

  const verifyUrl = `${params.baseUrl}/auth/verify-email/${rawToken}`;
  await notify(
    "account.email_verify",
    { verifyUrl, firstName: params.firstName },
    { user: params.email, dedupeKey: `email-verify-${params.userId}` },
  );
}

/**
 * Outcome of following a verification link — drives the branded redirect.
 *
 * `changed` and `unavailable` belong to the two-phase email change (M34
 * T34.6b), which is followed from the same kind of link. They are separate
 * outcomes rather than folded into `verified`/`invalid` because the page has
 * genuinely different things to say: one account now signs in with a new
 * address, and the other asked for an address somebody else took in the
 * meantime.
 */
export const VERIFY_EMAIL_OUTCOMES = [
  "verified",
  "changed",
  "unavailable",
  "invalid",
  "expired",
] as const;
export type VerifyEmailOutcome = (typeof VERIFY_EMAIL_OUTCOMES)[number];

/**
 * Confirms an email link. Returns an outcome (rather than throwing) because the
 * caller is a browser following an email link and redirects to a branded page
 * per outcome. The token is single-use (burned on success), so a replayed link
 * resolves to "invalid".
 *
 * A link may be either kind — an address being VERIFIED or an address being
 * CHANGED — and nothing in the URL says which, so both are tried. They live in
 * different columns precisely so that an account can have one of each open at
 * once.
 *
 * `account` is whose link it was, or null for a token nobody holds.
 */
export async function verifyEmailToken(
  rawToken: string,
): Promise<{ status: VerifyEmailOutcome; account: LinkAccount | null }> {
  const tokenHash = hashOpaqueToken(rawToken);

  const change = await confirmEmailChange(tokenHash);
  if (change) return change;

  const user = await findUserByEmailVerificationToken(tokenHash);
  if (!user) return { status: "invalid", account: null };
  if (user.emailVerificationExpiresAt && user.emailVerificationExpiresAt.getTime() < Date.now()) {
    return { status: "expired", account: user };
  }
  await markEmailVerified(user.id);
  // The address is now PROVED, which is the only moment a guest's history may
  // be attached to it (M41 T41.4c). Doing it anywhere earlier would let anybody
  // claim another person's order history by registering with their email.
  if (user.email) await linkVerifiedAddressHistory(user.id, user.email);
  return { status: "verified", account: user };
}
