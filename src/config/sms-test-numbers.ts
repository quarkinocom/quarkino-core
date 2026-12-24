/**
 * Test phone numbers with a fixed code (`SMS_TEST_NUMBERS`), for a staging
 * instance whose testers and automated checks must sign in by phone without a
 * real text message.
 *
 * The precedent is Firebase Authentication's "phone numbers for testing": a
 * short list of numbers, each with a fixed six-digit code, for which no text
 * is sent and the configured code is the code. Firebase's own warning is the
 * design brief: such a number signs in like a real one, so the list must not
 * reach a production app. Here that is enforced, not advised:
 *
 * - **Refused at boot in production.** `NODE_ENV=production` with the variable
 *   set stops the API and the worker before they serve anything
 *   ({@link assertSmsTestNumbersAllowed}). An environment variable, not a
 *   setting, so nobody with the panel can turn it on in a running instance.
 * - **Only the numbers on the list**, compared exactly in E.164. Every other
 *   number is sent its text, as always.
 * - **Audited**: each code issued for a listed number and each sign-in by one
 *   writes `auth.otp.test_number`.
 * - **Nothing else is bypassed.** The challenge, its lifetime, its tries, the
 *   wait between codes and the request limit are the real ones. Only the text
 *   is not sent, so no gateway is needed for the number, and the code is the
 *   fixed one.
 *
 * The format is `+<number>=<code>` pairs, comma-separated:
 * `SMS_TEST_NUMBERS=+15550100001=123456,+15550100002=654321`. A pair that is
 * not one refuses to boot, naming it. No number and no code is shipped.
 */

const PAIR = /^(\+[1-9]\d{6,14})=(\d{4,8})$/;

/** The parsed list, number to code. Throws naming the first pair that is not one. */
export function parseSmsTestNumbers(raw: string | undefined): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (!raw || !raw.trim()) return out;
  for (const part of raw.split(",")) {
    const pair = part.trim();
    if (!pair) continue;
    const match = PAIR.exec(pair);
    if (!match) {
      throw new Error(
        `SMS_TEST_NUMBERS: "${pair.replace(/=.*/, "=…")}" is not "+<E.164 number>=<4 to 8 digits>".`,
      );
    }
    out.set(match[1] as string, match[2] as string);
  }
  return out;
}

/**
 * Refuse to start a production process that carries test numbers. Called by
 * the API's env plugin and by the worker, before either serves anything.
 */
export function assertSmsTestNumbersAllowed(env: NodeJS.ProcessEnv): void {
  const list = parseSmsTestNumbers(env.SMS_TEST_NUMBERS);
  if (list.size > 0 && env.NODE_ENV === "production") {
    throw new Error(
      "SMS_TEST_NUMBERS is set and NODE_ENV is production. Test numbers sign in without a text " +
        "message, so a production instance refuses them: unset SMS_TEST_NUMBERS.",
    );
  }
}

/**
 * The fixed code of a listed number, or null. Read from the environment each
 * call (a handful of pairs), and never in production, whatever the boot check
 * saw: the second lock on the same door.
 */
export function smsTestCodeFor(phone: string): string | null {
  if (process.env.NODE_ENV === "production") return null;
  return parseSmsTestNumbers(process.env.SMS_TEST_NUMBERS).get(phone) ?? null;
}
