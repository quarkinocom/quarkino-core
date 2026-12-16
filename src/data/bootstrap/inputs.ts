import { isKnownLocale, knownLocaleCodes } from "../../i18n/locales.js";
import { currencyDefaults } from "../../lib/money/currency-defaults.js";
import { DEFAULT_REFERENCE_CONTEXT, type ReferenceContext } from "../reference/define.js";

/**
 * What bootstrap is given (D71.5), and the one place it is checked (M71 T71.6).
 *
 * Every input is checked before anything is written, and every problem is
 * reported at once, each naming its input and, when it came from the
 * environment, the variable: an operator fixing a deploy should not learn of
 * the second mistake only after fixing the first.
 *
 * 🔒 There is no default owner. An install without `owner.email` is refused,
 * rather than given an `admin@…` account with a known password (CWE-1392).
 */

/** An input's name as the problems and the warnings print it. */
export type InputName =
  | "owner.email"
  | "owner.password"
  | "developer.email"
  | "developer.password"
  | "site.name"
  | "site.defaultLocale"
  | "site.baseCurrency";

export interface BootstrapInputs {
  owner?: { email?: string | undefined; password?: string | undefined } | undefined;
  /**
   * The withholdable install tier (M26 T26.4), when it is someone other than
   * the owner. Left out, the owner holds it: an instance always has somebody
   * who can manage locales and the instance itself.
   */
  developer?: { email?: string | undefined; password?: string | undefined } | undefined;
  site?:
    | {
        name?: string | undefined;
        defaultLocale?: string | undefined;
        baseCurrency?: string | undefined;
      }
    | undefined;
  /** Where an input came from, when it was not typed: `{ "owner.password": "ADMIN_PASSWORD" }`. */
  from?: Partial<Record<InputName, string>> | undefined;
}

export interface AccountInput {
  /** Trimmed and lower-cased, as every sign-in path compares it. */
  email: string;
  /** Null when none was given: bootstrap generates one and returns it once. */
  password: string | null;
}

export interface CheckedInputs {
  owner: AccountInput;
  developer: AccountInput | null;
  site: ReferenceContext;
  from: Partial<Record<InputName, string>>;
}

export interface InputProblem {
  input: InputName;
  message: string;
}

/** Bootstrap refused its inputs. Nothing was written. */
export class BootstrapInputError extends Error {
  constructor(
    readonly problems: readonly InputProblem[],
    from: Partial<Record<InputName, string>> = {},
  ) {
    super(
      "Bootstrap refused its inputs; nothing was written:\n" +
        problems
          .map(({ input, message }) => {
            const variable = from[input];
            return `  ✖ ${input}${variable ? ` (${variable})` : ""}: ${message}`;
          })
          .join("\n"),
    );
    this.name = "BootstrapInputError";
  }
}

/** The shape every address the core accepts has; the first sign-in proves the rest. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** RFC 5321's limit on a forward path. */
const EMAIL_MAX = 254;
const SITE_NAME_MAX = 120;
const CONTROL = /\p{Cc}/u;

/**
 * Passwords that ship in this repository's examples. A deploy that copied the
 * example unchanged would otherwise install with a password anyone can read.
 */
const EXAMPLE_PASSWORDS = new Set(["change-me-to-a-strong-passphrase"]);

function email(value: string | undefined): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed ? trimmed : undefined;
}

function password(value: string | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

function emailProblem(address: string): string | null {
  if (address.length > EMAIL_MAX) return `is longer than ${EMAIL_MAX} characters`;
  return EMAIL.test(address) ? null : `"${address}" is not an e-mail address`;
}

/** Check every input and normalise it, or throw one error naming each problem. */
export function checkBootstrapInputs(raw: BootstrapInputs): CheckedInputs {
  const problems: InputProblem[] = [];
  const problem = (input: InputName, message: string) => problems.push({ input, message });

  const ownerEmail = email(raw.owner?.email);
  if (!ownerEmail) {
    problem("owner.email", "is required. There is no default owner account, ever");
  } else {
    const wrong = emailProblem(ownerEmail);
    if (wrong) problem("owner.email", wrong);
  }
  const ownerPassword = password(raw.owner?.password);

  const developerEmail = email(raw.developer?.email);
  const developerPassword = password(raw.developer?.password);
  if (developerEmail) {
    const wrong = emailProblem(developerEmail);
    if (wrong) problem("developer.email", wrong);
    else if (developerEmail === ownerEmail) {
      problem(
        "developer.email",
        "is the owner's address. The developer tier is withheld from the owner by giving it to " +
          "someone else; leave it out and the owner holds both",
      );
    }
  } else if (developerPassword) {
    problem("developer.password", "is given without developer.email");
  }

  for (const [input, value] of [
    ["owner.password", ownerPassword],
    ["developer.password", developerPassword],
  ] as const) {
    if (value && EXAMPLE_PASSWORDS.has(value)) {
      problem(input, "is the example's placeholder, which anyone can read");
    }
  }

  const siteName = raw.site?.name?.trim() || DEFAULT_REFERENCE_CONTEXT.siteName;
  if (siteName.length > SITE_NAME_MAX) {
    problem("site.name", `is longer than ${SITE_NAME_MAX} characters`);
  } else if (CONTROL.test(siteName)) {
    problem("site.name", "contains a control character");
  }

  const defaultLocale =
    raw.site?.defaultLocale?.trim().toLowerCase() || DEFAULT_REFERENCE_CONTEXT.defaultLocale;
  if (!isKnownLocale(defaultLocale)) {
    problem(
      "site.defaultLocale",
      `"${defaultLocale}" is not a locale the platform knows (${knownLocaleCodes().join(", ")})`,
    );
  }

  const baseCurrency =
    raw.site?.baseCurrency?.trim().toUpperCase() || DEFAULT_REFERENCE_CONTEXT.baseCurrency;
  try {
    currencyDefaults(baseCurrency);
  } catch (error) {
    problem("site.baseCurrency", error instanceof Error ? error.message : String(error));
  }

  const from = raw.from ?? {};
  if (problems.length > 0) throw new BootstrapInputError(problems, from);
  return {
    owner: { email: ownerEmail!, password: ownerPassword },
    developer: developerEmail ? { email: developerEmail, password: developerPassword } : null,
    site: { siteName, defaultLocale, baseCurrency },
    from,
  };
}

/**
 * The variables an automated install sets, and the inputs they fill.
 *
 * `ADMIN_*` and `DEVELOPER_*` keep the names the seed has always read, so a
 * deploy that sets them keeps working; the site's inputs are new, and take the
 * prefix `QUARKINO_MODULES` already has.
 */
export const BOOTSTRAP_VARIABLES: Readonly<Record<InputName, string>> = {
  "owner.email": "ADMIN_EMAIL",
  "owner.password": "ADMIN_PASSWORD",
  "developer.email": "DEVELOPER_EMAIL",
  "developer.password": "DEVELOPER_PASSWORD",
  "site.name": "QUARKINO_SITE_NAME",
  "site.defaultLocale": "QUARKINO_DEFAULT_LOCALE",
  "site.baseCurrency": "QUARKINO_BASE_CURRENCY",
};

/** Bootstrap's inputs, read from the environment, each remembering its variable. */
export function bootstrapInputsFromEnv(env: NodeJS.ProcessEnv): BootstrapInputs {
  const read = (input: InputName) => env[BOOTSTRAP_VARIABLES[input]];
  const from = Object.fromEntries(
    (Object.keys(BOOTSTRAP_VARIABLES) as InputName[])
      .filter((input) => (read(input) ?? "").trim() !== "")
      .map((input) => [input, BOOTSTRAP_VARIABLES[input]]),
  );
  return {
    owner: { email: read("owner.email"), password: read("owner.password") },
    developer: { email: read("developer.email"), password: read("developer.password") },
    site: {
      name: read("site.name"),
      defaultLocale: read("site.defaultLocale"),
      baseCurrency: read("site.baseCurrency"),
    },
    from,
  };
}
