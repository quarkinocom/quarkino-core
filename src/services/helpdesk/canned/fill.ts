/**
 * A canned reply's placeholders, filled (#182 C11, `shared-foundations.md`
 * §11). Pure: no I/O, no clock, nothing read but the context it is given.
 *
 * The notifications' `interpolate` takes flat identifiers only, and the
 * design's placeholders are dotted (`{{requester.name}}`), so this is its own
 * small primitive with the same rules: `{{ name }}` with optional spaces, the
 * value substituted as it is (a message body is plain text, never HTML), and
 * a placeholder this file does not know left visible as written, so a typo is
 * seen in the thread rather than silently dropped.
 *
 * A KNOWN placeholder with no value (a guest who gave no name) is filled with
 * nothing: "Hello {{requester.name}}," becomes "Hello ,", never a raw marker
 * sent to a requester.
 *
 * 🔒 Every value comes from what the conversation holds and from the acting
 * operator: `requester.name` is the conversation's `requesterName`, never an
 * account's profile, so a reply tells the requester only what they told the
 * organisation (the marketplace rule).
 */

/** The placeholders a canned reply may carry, and what each is filled with. */
export const CANNED_PLACEHOLDERS = ["requester.name", "agent.name", "conversation.number"] as const;
export type CannedPlaceholder = (typeof CANNED_PLACEHOLDERS)[number];

/** What a fill reads: each value, or null where the conversation has none. */
export type CannedFillContext = Readonly<Record<CannedPlaceholder, string | null>>;

const PLACEHOLDER = /\{\{\s*([a-z]+(?:\.[a-z]+)*)\s*\}\}/g;
const KNOWN: ReadonlySet<string> = new Set(CANNED_PLACEHOLDERS);

/** Fill the known placeholders of `text`; leave any other `{{…}}` as written. */
export function fillCannedReply(text: string, context: CannedFillContext): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    if (!KNOWN.has(name)) return whole;
    return context[name as CannedPlaceholder] ?? "";
  });
}
