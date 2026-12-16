import "dotenv/config";
import path from "node:path";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: path.join("prisma", "schema"),
  migrations: {
    path: path.join("prisma", "migrations"),
    // The dev profile (M71 T71.10): `quarkino install`, then the four first-party recipes.
    seed: "tsx src/cli.ts install --profile dev",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
