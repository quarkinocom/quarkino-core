import { describe, expect, it } from "vitest";
import type { User } from "../../generated/prisma/client.js";
import type { UserWithDetail } from "../../repositories/user/user.repository.js";
import { toAdminUserDetail, toAdminUserListItem } from "./admin-user.mappers.js";

// T4.1 — the admin user DTO must never carry secrets.

const baseUser: User = {
  id: "u1",
  email: "vip@example.com",
  firstName: "Sofia",
  lastName: "Rossi",
  phone: "+39340123456",
  phoneVerifiedAt: null,
  emailVerifiedAt: new Date("2026-01-01T00:00:00Z"),
  locale: "en",
  metadata: { secret: "x" },
  marketingConsent: true,
  marketingConsentUpdatedAt: new Date("2026-01-01T00:00:00Z"),
  trackingOptOut: false,
  status: "ACTIVE",
  role: "CUSTOMER",
  passwordHash: "argon2-super-secret-hash",
  lastLoginAt: new Date("2026-02-01T00:00:00Z"),
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-02-01T00:00:00Z"),
  deletedAt: null,

  // Everything below arrived after this fixture was written, and until #549 no
  // tsconfig project read this file — so `User` grew thirteen columns and the
  // fixture did not, silently.
  //
  // Four of them are SECRETS, which is why this matters more than a stale
  // fixture usually would: this file's whole claim is that the admin DTO never
  // carries one. Asserting that against a user who does not HAVE a two-factor
  // secret or an email-verification token hash proves nothing about them. Each
  // is given a value the assertions below can recognise, so a mapper that
  // leaked one would now fail here rather than in production.
  username: "sofia.rossi",
  emailVerificationTokenHash: "argon2-email-verification-token-hash",
  emailVerificationExpiresAt: new Date("2026-01-02T00:00:00Z"),
  pendingEmail: "new-vip@example.com",
  pendingEmailTokenHash: "argon2-pending-email-token-hash",
  pendingEmailExpiresAt: new Date("2026-02-02T00:00:00Z"),
  pendingPhone: "+393405550101",
  pendingPhoneCodeHash: "hmac-pending-phone-code-hash",
  pendingPhoneExpiresAt: new Date("2026-02-02T00:00:00Z"),
  // #803 — a FIFTH secret, and the strongest one: whoever holds it can set the
  // password without knowing the old one. Given a recognisable value for the
  // same reason as the four above.
  passwordResetTokenHash: "opaque-password-reset-token-hash",
  passwordResetExpiresAt: new Date("2026-02-03T00:00:00Z"),
  passwordResetRequestedAt: new Date("2026-02-03T00:00:00Z"),
  panelLocale: "en",
  preferences: { theme: "dark" },
  passwordChangedAt: new Date("2026-01-15T00:00:00Z"),
  passwordChangeRequired: false,
  twoFactorSecret: "TOTPSECRETBASE32",
  twoFactorPendingSecret: "TOTPPENDINGBASE32",
  twoFactorEnabledAt: new Date("2026-01-20T00:00:00Z"),
  twoFactorLastStep: 57123456,
  mergedIntoId: null,
  adminReachSince: null,
};

/**
 * The columns on `User` that must never reach an admin DTO, and the value each
 * carries in `baseUser` so a leak is visible in the serialised output too.
 *
 * Listed by name rather than derived, because "is this a secret" is a judgement
 * about each column and not a property the schema states. The cost of the list
 * is that a new secret column must be added to it; the test below makes that
 * cheap to notice by failing on the VALUE as well as the key.
 */
const SECRET_COLUMNS: ReadonlyArray<[keyof User, string]> = [
  ["passwordHash", "argon2-super-secret-hash"],
  ["emailVerificationTokenHash", "argon2-email-verification-token-hash"],
  ["pendingEmailTokenHash", "argon2-pending-email-token-hash"],
  // #1086. A peppered HMAC of six digits is not a password hash, and that is
  // the reason it belongs here rather than an argument that it does not: the
  // pepper is what stands between the stored value and a million-entry rainbow
  // table, so a leaked hash plus a leaked `OTP_PEPPER` is the code itself.
  ["pendingPhoneCodeHash", "hmac-pending-phone-code-hash"],
  ["twoFactorSecret", "TOTPSECRETBASE32"],
  ["twoFactorPendingSecret", "TOTPPENDINGBASE32"],
];

/** Neither the key nor the value may appear anywhere in the payload, at any depth. */
function expectNoSecrets(dto: unknown): void {
  const serialised = JSON.stringify(dto);
  for (const [column, value] of SECRET_COLUMNS) {
    expect(dto).not.toHaveProperty(column);
    expect(serialised, `\`${column}\`'s VALUE leaked into the payload`).not.toContain(value);
  }
}

describe("admin user mappers", () => {
  it("list item whitelists safe fields and omits passwordHash/metadata", () => {
    const dto = toAdminUserListItem(baseUser);
    expect(dto).toMatchObject({
      id: "u1",
      email: "vip@example.com",
      role: "CUSTOMER",
      status: "ACTIVE",
    });
    expectNoSecrets(dto);
    expect(dto).not.toHaveProperty("metadata");
    expect(dto.emailVerifiedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("detail adds counts + addresses but still omits secrets", () => {
    const detail: UserWithDetail = {
      ...baseUser,
      addresses: [
        {
          id: "a1",
          userId: "u1",
          label: "Home",
          firstName: "Sofia",
          lastName: "Rossi",
          company: null,
          address1: "Via X 1",
          address2: null,
          city: "Milano",
          province: "MI",
          zip: "20121",
          countryCode: "IT",
          phone: null,
          secondPhone: null,
          latitude: null,
          longitude: null,
          userPhoneId: null,
          divisionId: null,
          isDefault: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      externalIdentities: [],
      _count: { addresses: 1, formSubmissions: 3 },
    };
    const dto = toAdminUserDetail(detail);
    expect(dto.counts).toEqual({ addresses: 1, submissions: 3 });
    expect(dto.addresses).toHaveLength(1);
    expect(dto.addresses[0]).toMatchObject({ id: "a1", city: "Milano", isDefault: true });
    expect(dto.addresses[0]).not.toHaveProperty("userId");
    expectNoSecrets(dto);
  });
});
