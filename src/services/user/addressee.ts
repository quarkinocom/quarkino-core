/**
 * Who a message to an account is written to: the name it greets, and the
 * language it is written in (#214).
 */

/**
 * The names the installer gives the accounts it makes. They say what an account
 * is for, not what anybody is called, so a message never greets one: "Dear
 * Instance," reached an operator who had not typed a name yet.
 */
export const INSTALL_ACCOUNT_NAMES = {
  owner: { firstName: "Instance", lastName: "Owner" },
  developer: { firstName: "Instance", lastName: "Developer" },
} as const;

export interface NamedAccount {
  firstName: string | null;
  lastName: string | null;
}

export interface AddressedAccount extends NamedAccount {
  /** The panel's language, for an operator who chose one. */
  panelLocale?: string | null;
  locale: string;
}

export interface Addressee {
  firstName: string;
  /**
   * The account's own language. A send that goes to an address the account does
   * not hold (a new one being confirmed, an old one it has left) has to pass
   * it: nothing at that address says who is reading.
   */
  locale: string;
}

const isInstallName = (firstName: string, lastName: string): boolean =>
  Object.values(INSTALL_ACCOUNT_NAMES).some(
    (name) => name.firstName === firstName && name.lastName === lastName,
  );

/** The person's first name, or "" when the account holds none: the greeting is then neutral. */
export function firstNameOf(account: NamedAccount): string {
  const firstName = account.firstName?.trim() ?? "";
  const lastName = account.lastName?.trim() ?? "";
  return isInstallName(firstName, lastName) ? "" : firstName;
}

export function addresseeOf(account: AddressedAccount): Addressee {
  return { firstName: firstNameOf(account), locale: account.panelLocale ?? account.locale };
}
