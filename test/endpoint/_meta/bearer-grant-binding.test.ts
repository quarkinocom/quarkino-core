import { describe, expect, it } from "vitest";
import { readSchemaSources } from "../../../src/data/models/schema-source.js";

/**
 * Every bearer token this system issues, and what its redemption binds to (#894, #945).
 *
 * ## The sentence this file exists for
 *
 * > A bearer token is whatever its redemption checks. If the redemption does not
 * > ask who is presenting it, the token belongs to whoever has it — and a token
 * > in a query string is in the access log, the proxy log and the browser
 * > history.
 *
 * #894 and #945 are one defect with two issue numbers: a case document's
 * download token was checked for its hash, its single use, its expiry and the
 * minting **address**, and never for the caller. #894 reports the customer
 * route, #945 the admin route, and `redeemDownloadToken` is the single function
 * behind both.
 *
 * 🔴 **Two of the five byte-serving grants had already reached the right
 * answer.** `collectDataExport` refuses a token whose `userId` is not the
 * caller's and answers the same 404 an unknown one gets; `resolveDownload`
 * refuses one whose `requestedById` is not the caller's, with the comment *"the
 * reason a forwarded link is useless to whoever receives it"*. The case-document
 * path is the one that did not — which is the shape a per-issue fix cannot see
 * and a census can: three places agreeing pairwise and one disagreeing.
 *
 * ## What the rows record
 *
 * The population is DERIVED: every model in `prisma/schema/` carrying both
 * a `tokenHash` and an `expiresAt` — the shape of a credential somebody holds
 * and presents. Each needs a row naming the subject its redemption binds to, or
 * saying why it has none. A new one with no row fails; a row whose model is gone
 * fails.
 *
 * ## What this cannot see
 *
 * A token hash stored under another column name. `User` carries four
 * (`emailVerificationTokenHash`, `pendingEmailTokenHash`,
 * `passwordResetTokenHash`, and the OTP's) and `Order.guestTokenHash` is a
 * fifth. They are excluded deliberately: none of them is presented to be
 * exchanged for a resource — they prove a round trip to an address the account
 * already owns, which is a different question with a different answer. Naming
 * the exclusion here is the point; discovering it later is not.
 */

interface Row {
  /** What the redemption requires of the presenter, beyond holding the token. */
  readonly binds: "caller" | "address-only" | "bearer";
  readonly reason: string;
}

const GRANTS: Record<string, Row> = {
  CaseDownloadToken: {
    binds: "caller",
    reason:
      "🔴 #894 + #945 — the defect. Redemption checked the hash, the single use, the expiry and the " +
      "minting ADDRESS, so a second signed-in account on the same address (a household, an office, " +
      "a carrier's CGNAT) that held the token downloaded a customer's identity document. It now " +
      "requires `mintedById === caller` AND re-runs `accessibleDocument`, which is the same check " +
      "the mint runs — the first makes a leaked token useless to anyone else, the second makes a " +
      "withdrawn access stop the redemption. Refusal is the surface's own 404, so the token cannot " +
      "become an oracle for document ids.",
  },
  DataExportRequest: {
    binds: "caller",
    reason:
      "`collectDataExport` refuses when `request.userId` is not the caller and answers exactly as " +
      "an unknown token does, with its own comment saying why. One of the two that were already " +
      "right, and the shape the case-document path should have copied.",
  },
  TransferJob: {
    binds: "caller",
    reason:
      '`resolveDownload` refuses when `job.requestedById` is not the caller — *"the reason a ' +
      'forwarded link is useless to whoever receives it"* — and audits the collection separately ' +
      "from the request, because an export downloaded three times is three disclosures.",
  },
  DownloadGrant: {
    binds: "address-only",
    reason:
      "a gated album/product download, redeemed by a LEAD who may have no account at all — the " +
      "link is mailed to an address they proved they control, and requiring a session would break " +
      "the feature. Bound instead by: a single use with an allowance, a reissue that kills the " +
      "previous token, the entry/field/index triple, and the minting IP when the instance's own " +
      "`bindIp` policy is on. The one grant here where `bearer` is the design rather than an " +
      "omission, and the compensations are named so a reader can weigh them.",
  },
  HelpdeskGuestLink: {
    binds: "address-only",
    reason:
      "a guest's way back to the one helpdesk conversation they opened (#182 C6): an address and no " +
      "account, so there is no caller to bind to, and requiring a session would end the feature. " +
      "Bound instead by: one conversation per link, the link mailed to the address the guest gave " +
      "(the email is what proves they hold it), an expiry, a new link revoking the old, an " +
      "operator's revoke, and the header transport that keeps the token out of every logged URL. " +
      "It opens a requester's view only: never a note, never another conversation.",
  },
  PaymentLink: {
    binds: "bearer",
    reason:
      "a pay-by-link handed to a customer who is deliberately not signed in — being a bearer token " +
      "is the product. Compensated by a constant-time hash comparison, an expiry, revocation, and " +
      "the fact that presenting it buys nothing but the chance to pay a specific order.",
  },
  RefreshToken: {
    binds: "caller",
    reason:
      "the session itself: the token IS the credential, and it is bound to its `userId`, rotated " +
      "on use and revocable. It is in the population because it matches the derivation, not " +
      "because it was ever in doubt.",
  },
  TrustedDevice: {
    binds: "caller",
    reason: "a second factor for one `userId`, presented alongside that user's own sign-in.",
  },
  OrganizationInvitation: {
    binds: "bearer",
    reason:
      "an invitation is addressed to an e-mail and redeemed by whoever proves control of it — the " +
      "acceptance writes `acceptedByUserId`, so the join is attributable even though the link is " +
      "not bound before it is used.",
  },
};

function grantModels(): string[] {
  const schema = readSchemaSources();
  const found: string[] = [];
  const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)];
  for (const match of models) {
    const start = match.index! + match[0].length;
    const end = schema.indexOf("\n}", start);
    const body = schema.slice(start, end);
    if (/^\s+tokenHash\s+String/m.test(body) && /^\s+expiresAt\s+DateTime/m.test(body)) {
      found.push(match[1]!);
    }
  }
  return found;
}

describe("every bearer token names what its redemption binds to (#894, #945)", () => {
  const models = grantModels();

  it("finds the grants at all — the derivation itself must not rot", () => {
    // Eight on 2026-09-18. A floor, so a broken matcher cannot report an empty
    // population and pass.
    expect(models.length).toBeGreaterThanOrEqual(8);
    expect(models).toContain("CaseDownloadToken");
    expect(models).toContain("DataExportRequest");
  });

  it("no token is issued without a row saying who may redeem it", () => {
    const missing = models.filter((m) => !(m in GRANTS));
    expect(
      missing,
      missing.length === 0
        ? ""
        : "These models hold a token hash and an expiry and are not in GRANTS. Add a row naming " +
            "the subject the redemption binds to — and if the answer is 'whoever has it', say what " +
            "compensates for that:\n  " +
            missing.join("\n  "),
    ).toEqual([]);
  });

  it("no row describes a grant that is gone", () => {
    const stale = Object.keys(GRANTS).filter((k) => !models.includes(k));
    expect(
      stale,
      `these rows name a model that no longer exists:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("🔒 every grant that serves BYTES to a signed-in caller binds to that caller", () => {
    // The class #894 and #945 are about, asserted rather than left to the prose:
    // a token exchanged for a file, on a route that already requires a session,
    // must check who is presenting it. `DownloadGrant` and `PaymentLink` are
    // excluded by their own rows — the first is redeemed by a lead who may have
    // no account, the second by a customer who deliberately has none.
    const BYTES_TO_A_SESSION = ["CaseDownloadToken", "DataExportRequest", "TransferJob"];
    for (const model of BYTES_TO_A_SESSION) {
      expect
        .soft(GRANTS[model]?.binds, `${model} serves bytes to a signed-in caller`)
        .toBe("caller");
    }
  });

  it("every row gives a reason somebody can disagree with", () => {
    const thin = Object.entries(GRANTS)
      .filter(([, row]) => row.reason.trim().length < 60)
      .map(([key]) => key);
    expect(thin, `these rows have no usable reason:\n  ${thin.join("\n  ")}`).toEqual([]);
  });
});
