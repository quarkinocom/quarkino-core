import { parse, UsageError, type Command } from "./command.js";
import { EXIT } from "./reporter.js";

/**
 * `quarkino events dead | retry` (M76 IDEA-76.1): the dead deliveries of the
 * domain event queue, listed and run again.
 *
 * `dead` exits 0 whatever it finds: it is a read. `retry` exits 1 when an id it
 * was given is not a dead delivery, having retried the ones that were, so a
 * script that names ids learns that one of them was wrong.
 */
export const eventsCommand: Command = async (args, context) => {
  const { values, positionals } = parse(args, {
    handler: { type: "string" },
    all: { type: "boolean" },
  });
  const [action, ...ids] = positionals;
  // The command line is read whole before the queue is opened: a line it
  // cannot read costs no connection.
  if (action !== "dead" && action !== "retry") {
    throw new UsageError("`events` takes `dead` or `retry`");
  }
  if (action === "dead" && (ids.length > 0 || values.all)) {
    throw new UsageError("`events dead` takes --handler only");
  }
  if (action === "retry") {
    if (values.all ? ids.length > 0 : ids.length === 0) {
      throw new UsageError("`events retry` takes delivery ids, or --all [--handler <key>]");
    }
    if (!values.all && values.handler) {
      throw new UsageError("--handler narrows --all; an id names its own handler");
    }
  }
  const handler = values.handler ? { handlerKey: values.handler } : {};

  const { domainEventQueue } = await import("../lib/queue/queues.js");
  const { listDeadDeliveries, retryDeadDeliveries } = await import("../services/events/dead.js");
  // The queue's connection is closed by the process entry, as every command's
  // is (`src/lib/open-connections.ts`).
  if (action === "dead") {
    const dead = await listDeadDeliveries(domainEventQueue, handler);
    for (const delivery of dead) {
      context.reporter.say(
        `✖ ${delivery.deliveryId}  ${delivery.eventKey} → ${delivery.handlerKey}  ` +
          `${delivery.attempts} attempts, failed ${delivery.failedAt ?? "at an unknown time"}: ${delivery.error}`,
      );
    }
    context.reporter.say(
      dead.length === 0 ? "No dead deliveries." : `${dead.length} dead deliveries.`,
    );
    return { exitCode: EXIT.ok, result: { dead } };
  }
  const report = await retryDeadDeliveries(
    domainEventQueue,
    values.all ? { all: true, ...handler } : { deliveryIds: ids },
  );
  for (const id of report.retried) context.reporter.say(`✓ retried ${id}`);
  for (const id of report.notDead) context.reporter.error(`✖ ${id} is not a dead delivery`);
  context.reporter.say(`${report.retried.length} retried.`);
  return { exitCode: report.notDead.length > 0 ? EXIT.failed : EXIT.ok, result: report };
};
