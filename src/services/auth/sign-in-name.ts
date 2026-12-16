/**
 * The name an account is known by in the sign-in ledger and on an
 * authenticator (M80 T80.16).
 *
 * Attempts are counted, locked out and listed per account under one string,
 * and an authenticator app shows one string beside the code. Both used the
 * email, which an account no longer has to have. So: the email where there is
 * one, exactly as before; else the phone; else the id, which is never shown to
 * anybody but an operator and still keeps one account's attempts apart from
 * another's.
 */
export function signInNameOf(user: {
  id: string;
  email: string | null;
  phone: string | null;
}): string {
  return user.email ?? user.phone ?? user.id;
}
