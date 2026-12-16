import type { FastifyInstance, FastifyPluginAsync, FastifyPluginCallback } from "fastify";
import { assertFeatureEnabled } from "../services/features/feature-flags.service.js";

/** A route plugin in either the sync-callback or async style (both `register`-able). */
type RoutePlugin = FastifyPluginCallback | FastifyPluginAsync;

/**
 * White-label feature gating (M23 T23.4). Wraps a route plugin so that when its
 * feature is disabled on this instance, every request under it 404s — the
 * feature behaves as if it were never installed (hiding its existence, D3). The
 * check runs in `onRequest` on the wrapping scope, so it still lands ahead of
 * the route group's own `onRequest` guards (an outer scope's hooks run first) —
 * a disabled feature reveals nothing to anyone, even after #78 moved auth into
 * the same phase. Only optional features are wrapped; core features are never
 * gated.
 */
export function featureGated(feature: string, routes: RoutePlugin): FastifyPluginAsync {
  return async function gatedRoutes(instance: FastifyInstance) {
    instance.addHook("onRequest", async () => {
      await assertFeatureEnabled(feature);
    });
    await instance.register(routes);
  };
}

/**
 * The same 404 on one route, for a group only part of which is the feature's
 * (M72 T72.9): comments and reviews on one content plugin, the enrolment half
 * of the account-security routes. A route's `onRequest` runs after its
 * group's, so the caller is authenticated first.
 */
export function requireFeature(feature: string): () => Promise<void> {
  return async function featureGate(): Promise<void> {
    await assertFeatureEnabled(feature);
  };
}
