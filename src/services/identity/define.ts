/**
 * A system outside this one that knows people by an id of its own (M81 T81.11,
 * D81.9): a messenger, a partner's sign-on.
 *
 * A provider is a key a unit declares through the `identityProviders` slot. An
 * identity names a provider that is composed here and nothing else: a row
 * whose provider no unit declares is refused where it would be written, so a
 * typing mistake in a module cannot open a second namespace of people.
 *
 * 🔒 Declaring a provider gives it no power by itself. `createsAccounts` says
 * the provider is ABLE to be a person's first way in; whether it may be, on
 * this instance, is the operator's list (`auth_identity_providers_creating_accounts`),
 * empty by default.
 */
export interface IdentityProvider {
  /** The provider's key, as `telegram`: lower case, digits and underscores. */
  readonly key: string;
  /** Its name, in English, where no translation is found. */
  readonly label: string;
  /** The message key of its name, as a person reads it among their identities. */
  readonly labelKey: string;
  /** Whether a first sign-in through it may make an account, where an operator lists it. */
  readonly createsAccounts: boolean;
  /** The feature that switches the provider off. */
  readonly feature?: string;
}

const PROVIDER_KEY = /^[a-z][a-z0-9_]{1,39}$/;
const MESSAGE_KEY = /^[a-z][a-zA-Z0-9_]*(?:\.[a-z][a-zA-Z0-9_]*)+$/;

export function assertIdentityProvider(provider: IdentityProvider): void {
  const name = `Identity provider "${String(provider?.key)}"`;
  if (typeof provider?.key !== "string" || !PROVIDER_KEY.test(provider.key)) {
    throw new Error(
      `${name}: its key is 2 to 40 of lower-case letters, digits and underscores, as telegram.`,
    );
  }
  if (typeof provider.label !== "string" || provider.label.trim() === "") {
    throw new Error(`${name}: it must have a label, the provider's name in English.`);
  }
  if (typeof provider.labelKey !== "string" || !MESSAGE_KEY.test(provider.labelKey)) {
    throw new Error(`${name}: \`labelKey\` is the message key of its name, as identity.telegram.`);
  }
  if (typeof provider.createsAccounts !== "boolean") {
    throw new Error(
      `${name}: \`createsAccounts\` says whether a first sign-in through it may make an account.`,
    );
  }
  if (
    provider.feature !== undefined &&
    (typeof provider.feature !== "string" || provider.feature === "")
  ) {
    throw new Error(`${name}: \`feature\` is the key of the feature that switches it off.`);
  }
}

export function defineIdentityProvider(provider: IdentityProvider): IdentityProvider {
  assertIdentityProvider(provider);
  return Object.freeze(provider);
}
