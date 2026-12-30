import { defineFieldType } from "../define.js";
import { accept, reject } from "./helpers.js";
import type { FieldTypeDefinition } from "../types.js";
import { navigableLink } from "../../../lib/navigable-link.js";
import { isEmailShaped } from "../../../utils/email.js";

/**
 * An address, a number, a link (M35 T35.1c).
 *
 * The email and phone rules are the form and setting validators' — identical to
 * each other, and ported unchanged. They are deliberately NOT the ones in
 * `src/services/auth/identifiers.ts`: a sign-in identifier is a lookup key with
 * a uniqueness constraint defined in terms of its own normalisation, and
 * redefining it here would change which accounts are reachable
 * (`docs/field-registry.md` D12). The difference is recorded there so a phone
 * profile field does not quietly become a fifth rule.
 */

/** E.164-ish: optional `+`, leading non-zero, 7–15 digits. */
const PHONE_RE = /^\+?[1-9]\d{6,14}$/;

/**
 * A link an author typed, decided by the one validator that answers this
 * question in this repository (#939).
 *
 * This used to be a local `new URL()` + protocol check. It was RIGHT about the
 * thing its comment names — `javascript:` and `data:` were already refused —
 * and it was the fourth partial copy of a decision that has a corpus-tested
 * implementation, the kernel's `lib/navigable-link.ts` since M76 T76.2 (it was
 * `seo/redirect-target.ts`, content's). Routing it there adds the three rules
 * the local copy never had: the browser-stripped control characters
 * (`ht\ttps://…` is a URL to a browser and was not to this function), the
 * userinfo refusal (`https://ourbank.example@evil.example` renders as a link to
 * the bank), and the length bound.
 *
 * `null` for the allow-list: a contact link is meant to leave. `"external"`
 * because a field's URL is an address, not a path — which is what the previous
 * implementation did too, since `new URL("/x")` throws.
 */
function normalisedHttpUrl(value: string): string | null {
  try {
    const verdict = navigableLink(value, null);
    // 🔴 The NORMALISED string, not the input. `navigableLink` removes what a
    // browser removes — tab, LF, CR — before deciding, so `ht\ttps://x` is
    // judged as the URL a browser will follow. Returning the raw value would
    // store a string this function never approved, which is the same two-strings
    // failure `navigable-link.ts` describes. Both other consumers
    // store `verdict.target`; this one nearly did not.
    return verdict.kind === "external" ? verdict.target : null;
  } catch {
    return null;
  }
}

export const contactFieldTypes: FieldTypeDefinition[] = [
  defineFieldType({
    key: "email",
    label: "Email address",
    kind: "string",
    strictness: "coercing",
    onEmpty: "null",
    /** An address, a number, a link: content the author typed. */
    copyBehaviour: "value",
    /** An address, a number, a link. Translating one would break it. */
    translatability: "copy",
    valueSchema: { type: "string", format: "email" },
    capabilities: { sortable: true, filterable: true, searchable: true, localisable: false },
    validate: (_spec, raw) => {
      const value = String(raw).trim();
      // Lower-cased on the way in, as both source validators did: an address is
      // case-insensitive and storing two spellings makes one account look like
      // two.
      return isEmailShaped(value) ? accept(value.toLowerCase()) : reject("field.email.invalid");
    },
  }),

  defineFieldType({
    key: "phone",
    label: "Phone number",
    kind: "string",
    strictness: "coercing",
    onEmpty: "null",
    /** An address, a number, a link: content the author typed. */
    copyBehaviour: "value",
    /** An address, a number, a link. Translating one would break it. */
    translatability: "copy",
    valueSchema: { type: "string" },
    capabilities: { sortable: false, filterable: true, searchable: true, localisable: false },
    validate: (_spec, raw) => {
      // Punctuation is presentation: a number typed with spaces or brackets is
      // the same number.
      const value = String(raw).replace(/[\s()-]/g, "");
      return PHONE_RE.test(value) ? accept(value) : reject("field.phone.invalid");
    },
  }),

  defineFieldType({
    key: "url",
    label: "Link",
    kind: "string",
    strictness: "coercing",
    onEmpty: "null",
    /** An address, a number, a link: content the author typed. */
    copyBehaviour: "value",
    /** An address, a number, a link. Translating one would break it. */
    translatability: "copy",
    valueSchema: { type: "string", format: "uri" },
    capabilities: { sortable: false, filterable: false, searchable: true, localisable: true },
    validate: (_spec, raw) => {
      // http and https only — a `javascript:` or `data:` link in content is a
      // stored cross-site script with a friendly name.
      const url = normalisedHttpUrl(String(raw).trim());
      return url === null ? reject("field.url.invalid") : accept(url);
    },
  }),
];
