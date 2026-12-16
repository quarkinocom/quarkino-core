import { getGoogleOAuthClient } from "./client.js";
import { requireEnv } from "../../config/load-env.js";
import { UnauthorizedError } from "../../utils/app-error.js";

export interface GoogleIdentityPayload {
  sub: string;
  email: string;
  givenName?: string;
  familyName?: string;
  picture?: string;
}

/**
 * Verifies a Google-issued id_token: checks the cryptographic signature
 * against Google's public keys, the audience (must match our own
 * GOOGLE_CLIENT_ID, so a token issued for a different app can't be replayed
 * here), and expiry — all handled internally by google-auth-library.
 */
export async function verifyGoogleIdToken(idToken: string): Promise<GoogleIdentityPayload> {
  const client = getGoogleOAuthClient();

  let ticket;
  try {
    ticket = await client.verifyIdToken({
      idToken,
      audience: requireEnv("GOOGLE_CLIENT_ID"),
    });
  } catch {
    throw new UnauthorizedError({ messageKey: "auth.invalid_or_expired_google_credential" });
  }

  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email) {
    throw new UnauthorizedError({
      messageKey: "auth.google_credential_is_missing_required_profile",
    });
  }

  // We back User.emailVerifiedAt off this claim — an unverified Google
  // email must not be trusted as proof of ownership.
  if (!payload.email_verified) {
    throw new UnauthorizedError({ messageKey: "auth.this_google_account_s_email_address" });
  }

  return {
    sub: payload.sub,
    email: payload.email,
    givenName: payload.given_name,
    familyName: payload.family_name,
    picture: payload.picture,
  };
}
