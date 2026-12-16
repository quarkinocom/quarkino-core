/**
 * Passwords that are already public (M34 T34.4c).
 *
 * A BUNDLED list, and that is the decision rather than a shortcut. An online
 * breach service in the password-change path is a latency dependency on every
 * change and an outage that stops somebody moving to a safer password — so
 * there is no network call here and no availability question to answer, which
 * is AC5's degradation question resolved by not having the failure mode.
 *
 * Deliberately small and deliberately the obvious ones. The point is not to
 * approximate a hundred-million-row corpus; it is to refuse the passwords that
 * appear at the top of every credential-stuffing list, where the cost of a
 * false negative is somebody's account and the cost of the check is a set
 * lookup. An instance wanting the full corpus should add a provider — and it
 * must fail OPEN, for the reason above.
 */
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  "123456",
  "123456789",
  "12345678",
  "1234567890",
  "password",
  "password1",
  "password123",
  "qwerty",
  "qwerty123",
  "qwertyuiop",
  "111111",
  "123123",
  "abc123",
  "1234567",
  "iloveyou",
  "000000",
  "monkey",
  "dragon",
  "letmein",
  "welcome",
  "welcome1",
  "admin",
  "admin123",
  "administrator",
  "login",
  "passw0rd",
  "p@ssw0rd",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "starwars",
  "whatever",
  "trustno1",
  "superman",
  "michael",
  "shadow",
  "master",
  "hello123",
  "freedom",
  "changeme",
  "secret",
  "default",
  "root",
  "toor",
  "test123",
  "guest",
  "1q2w3e4r",
  "zaq12wsx",
  "asdfghjkl",
]);
