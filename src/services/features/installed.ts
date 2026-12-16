import { currentComposition } from "../../modules/composed.js";
import type { FeatureDefinition } from "./types.js";

/**
 * Which features exist where this code is running (M70 T70.6): those of the
 * kernel and of every enabled module, and none of a module that is off.
 *
 * Asked per app, not per process: they are the composition's (M76 D76.4), so
 * a request answers with the features of the app it came through, and code
 * outside any request — a worker's job, a timer, a boot hook — with the
 * process's own, which `buildApp` and `startWorker` install. With nothing
 * composed at all the answer is `undefined`, which the registry refuses by
 * name: the kernel keeps no list of every feature to answer with instead.
 */
export function installedFeatures(): readonly FeatureDefinition[] | undefined {
  return currentComposition()?.features;
}

/** Every feature the units the composition knows declare, enabled or not. */
export function knownFeatures(): readonly FeatureDefinition[] | undefined {
  const composition = currentComposition();
  return composition ? (composition.known ?? composition).features : undefined;
}
