import type { NewsletterSource } from "../../../../generated/prisma/enums.js";

export interface SubscribeBody {
  email: string;
  source?: NewsletterSource;
}
