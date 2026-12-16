/**
 * The one address a person is written to at (M80 T80.16).
 *
 * `notify` addresses a recipient by an email address or a phone number, and
 * sends by the channels whose kind takes that shape. An account used to have
 * an email by the schema, so every producer passed `user.email`. Which
 * identifier an account must have is now the instance's
 * (`auth_required_identifiers`), and an account may have a phone and nothing
 * else.
 *
 * The email where there is one, so an account that has both is written to
 * exactly as it was. The phone otherwise. `undefined` for an account with
 * neither, which `notify` reads as nobody to tell: it records nothing and
 * fails nothing.
 *
 * `phone` is required in the argument on purpose. A producer that selected the
 * email alone would compile against an optional field and quietly tell a
 * phone-only account nothing.
 */
export function contactAddressOf(user: {
  email: string | null;
  phone: string | null;
}): string | undefined {
  return user.email ?? user.phone ?? undefined;
}

/** The same, for a line of text that names the person: empty where they have neither. */
export function contactLabelOf(user: { email: string | null; phone: string | null }): string {
  return contactAddressOf(user) || "";
}
