export interface OtpRequestBody {
  /** An email address or a phone number (M80 T80.9). */
  identifier?: string;
  /** As 1.0 took it. */
  email?: string;
}

export interface OtpVerifyBody {
  /** The challenge the request answered with (M80 T80.9). */
  challengeId?: string;
  /** As 1.0 took it. */
  email?: string;
  code: string;
  /** What a first sign-in accepts (#1377). */
  acceptedDocuments?: { key: string; version: number }[];
}

export interface GoogleLoginBody {
  idToken: string;
  /** What a first sign-in accepts (#1377). */
  acceptedDocuments?: { key: string; version: number }[];
}

export interface AuthenticatedUser {
  id: string;
  /** Null for an account the instance does not require an email of (M80 T80.16). */
  email: string | null;
  firstName: string | null;
  lastName: string | null;
}
