import type { FastifyBaseLogger } from "fastify";
import { logger as processLogger } from "../../../lib/logger.js";
import { MEMBERSHIP_CHANGED } from "../../../modules/kernel/public/events.js";
import {
  findEveryOwnedPlace,
  findOwnedConversationIds,
  findOwnedPlacesOf,
} from "../../../repositories/helpdesk/routing.repository.js";
import { AppError } from "../../../utils/app-error.js";
import { defineEventHandler } from "../../events/define.js";
import { canWorkIn, unassign } from "./assignment.service.js";
import { enqueueDepartedSweep, type DepartedTarget } from "./triggers.js";

/**
 * `helpdesk.unassign-departed` (#182 C8, D-011 §10): give back to their
 * team's queue the open conversations of somebody who may no longer work them.
 *
 * "May no longer" is the assignment's own test (`canWorkIn`): an ACTIVE
 * membership of the organisation holding `helpdesk:work`, and, for a
 * conversation on a team, a place on that team while it is active. So it
 * covers a membership removed, suspended, expired or given a role without
 * `helpdesk:work`, a person taken off a team, and a team deactivated under a
 * conversation it still held.
 *
 * Run for one person in one organisation when the kernel says their
 * membership or their place on a team changed (`kernel.membership.changed`),
 * and nightly for everybody, which catches what no event announces: an end
 * date passing, a role's capabilities edited.
 *
 * Each release is the assignment service's `unassign(…, { by: "system" })`,
 * one conversation per transaction, so a conversation claimed or moved
 * meanwhile is decided under its own lock. The released conversation is then
 * routed again, as every release is.
 */

export interface DepartedOutcome {
  /** The places (organisation, owner, team) looked at. */
  checked: number;
  /** Conversations given back to their queue. */
  released: number;
}

export async function runDepartedSweep(
  target: DepartedTarget,
  options: {
    logger?: FastifyBaseLogger;
    /** A seam for the race test: between reading a conversation's owner and releasing it. */
    hooks?: { beforeRelease?: (conversationId: string) => Promise<void> };
  } = {},
): Promise<DepartedOutcome> {
  const log = options.logger ?? processLogger;
  const places =
    target.organizationId !== undefined
      ? await findOwnedPlacesOf(target.organizationId, target.userId)
      : await findEveryOwnedPlace();
  let released = 0;
  for (const place of places) {
    if (await canWorkIn(place.assigneeId, place.organizationId, place.departmentId)) continue;
    for (const id of await findOwnedConversationIds(place)) {
      try {
        await options.hooks?.beforeRelease?.(id);
        // Only from the owner read above: one reassigned since is left alone.
        const move = await unassign(
          undefined,
          id,
          { by: "system", onlyIfAssigneeIs: place.assigneeId },
          log,
        );
        if (move.changed) released += 1;
      } catch (error) {
        // Gone, or moved since it was read: the next pass decides on what is there.
        if (error instanceof AppError && error.statusCode < 500) continue;
        throw error;
      }
    }
  }
  return { checked: places.length, released };
}

/**
 * The handler of `kernel.membership.changed`: delivered after the change
 * committed, by the worker, at least once. It enqueues the sweep for that one
 * person in that one organisation; a queue that cannot take it throws, and the
 * delivery is retried. The sweep itself decides on what is there when it runs.
 */
export const unassignDepartedHandler = defineEventHandler(MEMBERSHIP_CHANGED, {
  key: "helpdesk.unassignDeparted",
  description:
    "Gives back to their team's queue the open conversations of somebody whose membership or place on a team changed, if they may no longer work them.",
  handle: async (payload) => {
    await enqueueDepartedSweep({ organizationId: payload.organizationId, userId: payload.userId });
  },
});
