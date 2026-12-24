# The proof-of-work challenge

Two public doors can ask a client to spend a little CPU before they do anything: a password sign-in after a few
failures, and a comment or a review when the instance turns the brake on. Both use one hashcash-style puzzle
(`src/lib/security/pow.ts`). This page is what a client author needs to answer it without reading the code.

## Where it is asked

| Door                                                                                | When                                                                                                                                         | How the challenge arrives                                                                      | Bound to                       |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------ |
| `POST /auth/password`, `POST /admin/auth/login`                                     | The identifier and the caller's address have at least `security_pow_after_failures` (default 3) recent failures, below the lockout threshold | **200** `{challengeRequired: true, powChallenge: {prefix, difficulty}}`, and no session        | The identifier and the address |
| `POST /content/{typeKey}/{slug}/comments`, `POST /content/{typeKey}/{slug}/reviews` | `ugc_pow_bits` is above 0 (it is 0, off, by default)                                                                                         | **428** `{error: "POW_REQUIRED", challengeRequired: true, powChallenge: {prefix, difficulty}}` | The caller's address           |

On sign-in, when a CAPTCHA provider and its secret are configured (`security_captcha_provider`,
`security_captcha_secret`), the same threshold asks for a CAPTCHA instead: the answer then carries
`captcha: {provider}` in place of `powChallenge`, and the retry sends `captchaToken`.

## Solving it

Find a string `nonce` such that

```
sha256(prefix + ":" + nonce)
```

begins with at least `difficulty` zero **bits** (counted from the most significant bit of the first byte). The hash
is over the UTF-8 bytes of that string; `prefix` is used exactly as received. Any non-empty nonce up to 64 characters
is accepted; counting upwards in base 36 (`"0"`, `"1"`, … `"a"`, …) is what the server's own reference solver does.
At difficulty `d` it takes about `2^d` hashes on average: the sign-in default of 16 is some 65 000 hashes, well under
a second in a browser's `crypto.subtle`.

```js
async function solve(prefix, difficulty) {
  const encoder = new TextEncoder();
  for (let n = 0; ; n += 1) {
    const nonce = n.toString(36);
    const hash = new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(`${prefix}:${nonce}`)),
    );
    if (leadingZeroBits(hash) >= difficulty) return nonce;
  }
}

function leadingZeroBits(bytes) {
  let bits = 0;
  for (const byte of bytes) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}
```

## Answering it

Send the **same request again** with two more body fields:

- `powPrefix`: the `prefix` exactly as received (at most 1024 characters);
- `powSolution`: the nonce found (at most 64 characters).

A valid answer lets the request go on to its ordinary checks: a wrong password is still a wrong password and counts
as a failure. An answer that does not hold is not an error of its own: the door answers with a **fresh** challenge,
as it did the first time. That happens when the solution is wrong, when the challenge has expired, when it was issued
for another identifier or another address, or when it was signed with another secret.

## What the prefix is

`<body>.<signature>`: `body` is base64url JSON naming the binding, the difficulty, an expiry five minutes after it was
issued and a random value; `signature` is an HMAC-SHA256 of `body` under the instance's `JWT_SECRET`. A client should
treat it as opaque. The server keeps no state for it: it is checked by its signature and its expiry, so one solution
may be sent more than once within the five minutes. Rotating `JWT_SECRET` fails every challenge in flight
([rotating secrets](runbooks/rotate-secrets.md)).

## The settings

| Key                           | Default | Range  | What it does                                                           |
| ----------------------------- | ------- | ------ | ---------------------------------------------------------------------- |
| `security_pow_after_failures` | 3       | ≥ 1    | Recent failures of one identifier from one address before sign-in asks |
| `security_pow_difficulty`     | 16      | 4 – 24 | Leading zero bits a sign-in solution needs                             |
| `ugc_pow_bits`                | 0       | 0 – 24 | Leading zero bits a comment or review needs; 0 turns the brake off     |

The sign-in pair is the instance's, never an organisation's. The failures are counted in the same window as the
lockout (`security_lockout_minutes`); at `security_max_failures` the sign-in is locked and no puzzle opens it.
