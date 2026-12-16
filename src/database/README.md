# Database layer

This folder holds the Prisma connection singleton.

The `prisma.ts` file was intentionally not created in phase 0, because it
depends on the client generated into `src/generated/prisma`, which does not
exist until the models are defined in `prisma/schema/` and
`npm run prisma:generate` has been run — creating it too early would only
produce spurious TypeScript errors.

**The exact contents of the file are added at the start of phase 1:**

```ts
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";

declare global {
  // eslint-disable-next-line no-var
  var __prisma: PrismaClient | undefined;
}

function createPrismaClient() {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
  return new PrismaClient({ adapter });
}

export const prisma = globalThis.__prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalThis.__prisma = prisma;
}
```
