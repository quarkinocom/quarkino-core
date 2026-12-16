import { prisma } from "../../database/prisma.js";

/**
 * Per-user onboarding progress (M62b T62.7).
 *
 * Rows are keyed by (userId, stepKey) — never by entry id. See the service for
 * why that choice is the whole of AC 6.
 */

export interface StepProgressRow {
  stepKey: string;
  completedAt: Date;
}

/** Every step this user has completed. Small by construction: a tour is a tour. */
export function listProgressForUser(userId: string): Promise<StepProgressRow[]> {
  return prisma.onboardingProgress.findMany({
    where: { userId },
    select: { stepKey: true, completedAt: true },
    orderBy: { completedAt: "asc" },
  });
}

/**
 * Records a step as complete, idempotently (AC 2).
 *
 * `update: {}` on purpose: re-completing a step keeps the ORIGINAL
 * `completedAt` rather than refreshing it. "When did they first finish this"
 * is the answer worth keeping, and a timestamp that moves every time a client
 * re-posts is not a fact about the user at all.
 */
export async function markStepComplete(userId: string, stepKey: string): Promise<StepProgressRow> {
  return prisma.onboardingProgress.upsert({
    where: { userId_stepKey: { userId, stepKey } },
    update: {},
    create: { userId, stepKey },
    select: { stepKey: true, completedAt: true },
  });
}
