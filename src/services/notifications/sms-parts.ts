/**
 * How many parts a text message is sent, and billed, as (#1385).
 *
 * One count for every SMS gateway, worked out here and asked of no vendor. It
 * is the rule of the network, GSM 03.38 and 3GPP TS 23.040, which every
 * gateway's own calculator follows:
 *
 * - A text whose every character is in the GSM-7 alphabet is sent in it: 160
 *   septets in one part, 153 in each part of several (seven go to the header
 *   that joins them). A character of the alphabet's extension table, `€` or
 *   `{` or `|`, is an escape and the character, so it counts two.
 * - Any other character, a Persian letter or an emoji, sends the whole text as
 *   UCS-2: 70 UTF-16 units in one part, 67 in each of several. An emoji beyond
 *   the basic plane is two units.
 * - Neither a two-septet character nor a surrogate pair is cut between two
 *   parts: one that does not fit begins the next part, as the network does.
 *
 * What it does not know: a gateway that swaps characters before it sends
 * ("smart encoding") may send a text in fewer parts than this counts. The
 * gateway's own report of what it sent is the bill; this is the figure before.
 *
 * Sources: 3GPP TS 23.038 §6.2.1 (the alphabet and its extension table) and
 * TS 23.040 §9.2.3.24.1 (the concatenation header). Twilio documents the same
 * counts: 160/153 and 70/67 (twilio.com/docs/glossary/what-sms-character-limit),
 * and an escaped character counting two
 * (twilio.com/docs/glossary/what-is-gsm-7-character-encoding).
 */

/** The GSM 03.38 default alphabet, in table order. `\x1b` is its escape and no character. */
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
    "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);

/** The extension table: each is sent as the escape and itself, two septets. */
const GSM7_EXTENSION = new Set("\f^{}\\[~]|€");

export type SmsEncoding = "gsm7" | "ucs2";

/** One part, and each part of several, in the encoding's own units. */
export const SMS_PART_LIMITS: Readonly<Record<SmsEncoding, { single: number; each: number }>> = {
  gsm7: { single: 160, each: 153 },
  ucs2: { single: 70, each: 67 },
};

export interface SmsParts {
  encoding: SmsEncoding;
  /** Septets for GSM-7, UTF-16 units for UCS-2. */
  units: number;
  /** At least one: an empty text is still a message. */
  parts: number;
}

/** The encoding a text is sent in: GSM-7 when every character is in its alphabet. */
export function smsEncodingOf(text: string): SmsEncoding {
  for (const char of text) {
    if (!GSM7_BASIC.has(char) && !GSM7_EXTENSION.has(char)) return "ucs2";
  }
  return "gsm7";
}

/** How a text is sent: its encoding, its length in that encoding, and its parts. */
export function smsPartsOf(text: string): SmsParts {
  const encoding = smsEncodingOf(text);
  const weights = [...text].map((char) =>
    encoding === "gsm7" ? (GSM7_EXTENSION.has(char) ? 2 : 1) : char.length,
  );
  const units = weights.reduce((sum, weight) => sum + weight, 0);
  const { single, each } = SMS_PART_LIMITS[encoding];
  if (units <= single) return { encoding, units, parts: 1 };

  let parts = 1;
  let filled = 0;
  for (const weight of weights) {
    if (filled + weight > each) {
      parts += 1;
      filled = 0;
    }
    filled += weight;
  }
  return { encoding, units, parts };
}

/** How many parts a text is billed as. */
export function smsPartsFor(text: string): number {
  return smsPartsOf(text).parts;
}
