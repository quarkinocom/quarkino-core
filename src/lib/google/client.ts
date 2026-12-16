import { OAuth2Client } from "google-auth-library";
import { requireEnv } from "../../config/load-env.js";

let client: OAuth2Client | undefined;

/**
 * Single shared OAuth2Client instance — it internally caches Google's
 * public signing keys after the first verification call, so reusing one
 * instance across requests avoids re-fetching them every time.
 */
export function getGoogleOAuthClient(): OAuth2Client {
  client ??= new OAuth2Client(requireEnv("GOOGLE_CLIENT_ID"));
  return client;
}
