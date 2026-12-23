import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import envSchemaValidate from "env-schema";
import { describe, expect, it } from "vitest";
import { envSchema } from "../../src/config/env.schema.js";
import { ENV_SECRET_KEYS } from "../../src/lib/secrets/env-provision.js";

/**
 * `cp .env.example .env` is the first step of every setup. A value the schema
 * refuses there stops `install` before anything else (an empty `S3_PUBLIC=`
 * did: "S3_PUBLIC must be boolean"). The secrets the example leaves blank are
 * filled by `npm run bootstrap:secrets`, so they are supplied here.
 */
describe(".env.example", () => {
  it("passes the environment schema as it is copied", () => {
    const example = parse(readFileSync(".env.example", "utf8"));
    const secrets = Object.fromEntries(ENV_SECRET_KEYS.map((key) => [key, "x".repeat(64)]));
    let refused = "";
    try {
      envSchemaValidate({
        schema: envSchema,
        data: { ...example, ...secrets },
        env: false,
        dotenv: false,
      });
    } catch (error) {
      refused = (error as Error).message;
    }
    expect(refused).toBe("");
  });
});
