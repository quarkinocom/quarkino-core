import type { GoogleIdentityPayload } from "../../lib/google/verify-id-token.js";
import { defineIdentityProvider } from "./define.js";

/** The provider key Google's identities are kept under in `external_identities`. */
export const GOOGLE_PROVIDER_KEY = "google";

/**
 * Google, as one of the outside identities (M81 T81.22).
 *
 * The kernel's own provider, contributed through the slot a module's is, so
 * that "which account is this outside person" has one answer and one table
 * whoever the outside system is. The subject is Google's `sub`, which OpenID
 * Connect makes the only stable name of a person at an issuer (Core 1.0 §5.7).
 *
 * `createsAccounts` is false, and that is not a switch on Google sign-up. The
 * contract's way of making an account (`identityApi.signIn` on a new subject)
 * makes one with no email and no phone; a first Google sign-in makes one BY
 * the address Google verified, which the door does itself
 * (`google-auth.service.ts`) under the instance's own rule for that
 * (`assertDoorMayCreateBy("email")`). So no operator's list opens or closes
 * Google here, and no module can make an account by naming a Google subject.
 */
export const GOOGLE_IDENTITY_PROVIDER = defineIdentityProvider({
  key: GOOGLE_PROVIDER_KEY,
  label: "Google",
  labelKey: "identity.google",
  createsAccounts: false,
});

/** A picture is a link Google hosts; one this long is not one. */
const PICTURE_MAX = 2048;

/**
 * What Google said of the person, as an identity's `profile`: the two things
 * the old `google_identities` row kept, refreshed at every sign-in. Kept and
 * never matched on, as every provider's profile is.
 */
export function googleProfile(payload: GoogleIdentityPayload): Record<string, unknown> {
  return {
    email: payload.email,
    ...(payload.picture && payload.picture.length <= PICTURE_MAX
      ? { picture: payload.picture }
      : {}),
  };
}
