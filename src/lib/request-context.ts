import { AsyncLocalStorage } from "node:async_hooks";
import type { VisitReadBuffer } from "../services/security/support-visit-recording.js";

/**
 * Per-request context that services can read without being handed it
 * (M34 T34.1d; extended by M37 T37.1b).
 *
 * Everything in here earned its place against the same bar. An audit row
 * written during a support session must name the operator answerable for it —
 * and audit rows are written from seventeen modules, most of which have no
 * `request` in scope and no business acquiring one. Threading an
 * `impersonatorId` parameter through all of them would work until the
 * eighteenth, and the eighteenth is the one that quietly records a support
 * action as the customer's own.
 *
 * So the fact travels with the async execution rather than with the call chain.
 * `createAuditLog` reads it, every writer keeps its current signature, and a
 * module added next year is covered without knowing this file exists.
 *
 * ## Why this is not a general-purpose bag
 *
 * An ambient store is a tempting place to put "the current user", and that is
 * how it becomes impossible to reason about which call sites depend on it. Each
 * field here holds a fact that (a) belongs to the REQUEST rather than to any
 * call chain in it, and (b) has a small, named set of readers. Anything else
 * that wants ambient state has to make that argument first.
 *
 * ## The two M37 added, and the argument for them
 *
 * A change record needs an actor and a batch, and both fail the "thread it
 * through" test for the reason the impersonator did.
 *
 * The ACTOR is read by the capture helper, which runs inside repositories that
 * have no request in scope and no business acquiring one. Passing it explicitly
 * would work until the writer that forgets — and a change record whose actor
 * defaulted to the system sentinel because a parameter was missed is worse than
 * no record: it is evidence that quietly names the wrong party.
 *
 * The BATCH is the thing that cannot be threaded even in principle. One save
 * that updates an order and its lines produces writes in three repositories,
 * and they have to share one batch id or the history reads as three unrelated
 * events (T37.1b AC3). The correlation is a property of the REQUEST, so it
 * lives with the request.
 */

/** Who a change made in this request is attributed to. */
export interface RequestActor {
  /** The account the request resolved as. Never empty — a worker uses the system sentinel. */
  id: string;
  /**
   * `SERVICE` is a service client (M81 T81.13, D81.11): `id` is the client's,
   * and there is no person behind the request at all.
   */
  kind: "ADMIN" | "CUSTOMER" | "SYSTEM" | "IMPERSONATED" | "SERVICE";
}

export interface RequestContext {
  /** The operator acting as the request's user, when there is one. */
  impersonatorId?: string;
  /**
   * WHICH support visit this request belongs to (M64 T64.2).
   *
   * Here for the reason `impersonatorId` is, one field above: audit rows are
   * written from seventeen modules and the eighteenth is the one that would
   * quietly record an act inside a visit as belonging to no visit at all. The
   * value comes off the verified token, so it cannot disagree with the session
   * it describes.
   */
  impersonationVisitId?: string;
  /**
   * What this request READ, while it belongs to a support visit (M64 T64.3).
   *
   * Here for the third time the same argument is made in this file: the Prisma
   * layer is the only place that knows which MODEL answered a query, and it has
   * no request in scope and no business acquiring one. The alternative is a
   * per-route declaration of the tables each surface reads, which is the
   * enumeration T64.3 AC 9 exists to refuse.
   *
   * Opened by the auth guard only when there IS a visit, so an ordinary request
   * carries nothing and the extension returns on its first line.
   */
  visitReads?: VisitReadBuffer;
  /** Who is answerable for the changes this request makes (M37 T37.1b). */
  actor?: RequestActor;
  /**
   * The organisation an operator's request is ACTING in (#1113).
   *
   * The same argument as the impersonator, made a fourth time and for the same
   * reader: an audit row belongs to the organisation the act was done in, and
   * audit rows are written from seventeen modules with no request in scope.
   * Without it every row defaulted to the root organisation, so a tenant's own
   * log could not be narrowed to the tenant without coming back empty. One
   * reader, `createAuditLog`; an explicit `organizationId` still wins.
   */
  organizationId?: string;
  /**
   * Who reads what this request answers, where they are an operator (#222).
   *
   * What a person without a name is called depends on it, and people are named
   * in some fifty places, most with no request in scope. A list that forgot to
   * say who is reading would show part of an address. One reader,
   * `services/actor/actor.ts`, which takes its absence for the narrower view.
   */
  reader?: NameReader;
  /**
   * The registries the answering app composed from its modules (M72 T72.1),
   * and with them its features (M70 T70.6, carried by the composition since
   * M76 D76.4).
   *
   * The same argument a fifth time, with one difference. What is composed is
   * asked from services that have no request in scope — the checkout, the
   * wallet, the admin navigation — and the answer depends on the APP, not the
   * call chain: one process can hold several apps with different modules (the
   * suite does, and a generator builds its own). Only the request knows which
   * app it came through. Typed `unknown` because `lib/` may not name a module
   * type; its one reader is `src/modules/composed.ts`, which falls back to the
   * process's own composition outside a request.
   */
  installedComposition?: unknown;
  /**
   * The batch every change captured in this request belongs to.
   *
   * Minted lazily by the first capture rather than by the hook that opens the
   * context: the overwhelming majority of requests change nothing tracked, and
   * a batch id generated for each of them would be work done to be thrown away.
   */
  batchId?: string;
  /**
   * How the session this request opens travels, and from which device (M80
   * T80.11). Set by the handlers that hand a session out, read where the
   * refresh token is written: five sign-in paths reach that one function
   * through four services, and a transport passed down each of them by hand is
   * a transport the sixth path forgets.
   */
  sessionOrigin?: SessionOrigin;
  /**
   * The language this request negotiated, once its guards have run (#312).
   * Read where text is made from a catalogue key deep inside a mapper that has
   * no request in scope, an order event's text among them; outside a request
   * there is none, and the reader falls back to the catalogue's own language.
   */
  locale?: string;
}

/** An operator, as far as what they may be told of a person goes. */
export interface NameReader {
  /** The organisation they act in. */
  readonly organizationId: string;
  /** Whether they may open an account: they speak for the instance. */
  readonly opensAccounts: boolean;
  /** The language to name somebody in; the instance's default when unsaid. */
  readonly locale?: string;
}

/** The transport a session was asked for on, and the device the client named. */
export interface SessionOrigin {
  readonly transport: "cookie" | "token";
  readonly deviceId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Open a context for this request.
 *
 * `enterWith`, not `run`: a Fastify hook returns rather than wrapping the
 * remainder of the request, and `enterWith` is what makes the store visible for
 * the rest of this async execution. The object is mutable on purpose — the
 * context is opened before authentication, and filled once the guards know who
 * is answerable.
 */
export function beginRequestContext(): void {
  storage.enterWith({});
}

/**
 * Close the context this request opened.
 *
 * The counterpart to {@link beginRequestContext}, and it exists because
 * `enterWith` has no un-enter: it mutates the CURRENT async execution rather
 * than wrapping a callback, so the only way to end a context is to enter an
 * empty one over it.
 *
 * Under a real server this is housekeeping — the request is answered, and each
 * one has its own async root, so nothing was going to see the old store anyway.
 * Under `app.inject` it is the fix for #669: the injected request shares the
 * async scope of the test body that awaited it, so without this the actor set
 * by the injection stays visible to whatever the test does next. A file then
 * passes alone and fails inside the suite, attributing a timeline node to the
 * previous request's admin.
 *
 * What it deliberately does NOT do is reach backwards. Work already detached
 * inside the handler — a promise created before the response went out —
 * captured the context at the moment it was created and keeps it, so an audit
 * row written by a fire-and-forget continuation still names the operator who
 * caused it. Only executions created AFTER this point see the empty store, and
 * after the response there is no request left for them to be answerable to.
 */
export function endRequestContext(): void {
  storage.enterWith({});
}

/** Record how the session this request opens travels (M80 T80.11). */
export function setRequestSessionOrigin(origin: SessionOrigin): void {
  const store = storage.getStore();
  if (store) store.sessionOrigin = origin;
}

/** How the session this request opens travels. A cookie, unless a handler said otherwise. */
export function currentSessionOrigin(): SessionOrigin {
  return storage.getStore()?.sessionOrigin ?? { transport: "cookie" };
}

/** Record the registries the app answering this request composed (M72 T72.1). */
export function setRequestComposition(composition: unknown): void {
  const store = storage.getStore();
  if (store) store.installedComposition = composition;
}

/** The answering app's composition, or undefined outside a request. */
export function currentRequestComposition(): unknown {
  return storage.getStore()?.installedComposition;
}

/** Record the operator answerable for this request. */
export function setRequestImpersonator(impersonatorId: string | undefined): void {
  const store = storage.getStore();
  if (store) store.impersonatorId = impersonatorId;
}

/**
 * The operator answerable for whatever is running now, if any.
 *
 * Returns undefined outside a request — a worker, a seed, a test calling a
 * service directly — which is correct: nothing is being impersonated there.
 */
export function currentImpersonatorId(): string | undefined {
  return storage.getStore()?.impersonatorId;
}

/** Open the read buffer for a request that is inside a support visit (M64 T64.3). */
export function beginVisitReads(buffer: VisitReadBuffer): void {
  const store = storage.getStore();
  if (store) store.visitReads = buffer;
}

/** The buffer this request is filling, or undefined when it is not in a visit. */
export function currentVisitReads(): VisitReadBuffer | undefined {
  return storage.getStore()?.visitReads;
}

/** Record which support visit this request belongs to (M64 T64.2). */
export function setRequestImpersonationVisit(visitId: string | undefined): void {
  const store = storage.getStore();
  if (store) store.impersonationVisitId = visitId;
}

/** The visit this request belongs to, or undefined when it belongs to none. */
export function currentImpersonationVisitId(): string | undefined {
  return storage.getStore()?.impersonationVisitId;
}

/** Record the language the running request negotiated (#312). */
export function setRequestLocale(locale: string): void {
  const store = storage.getStore();
  if (store) store.locale = locale;
}

/** The language the running request negotiated, or undefined outside one. */
export function currentRequestLocale(): string | undefined {
  return storage.getStore()?.locale;
}

/** Record the organisation an operator's request is acting in (#1113). */
export function setRequestOrganization(organizationId: string | undefined): void {
  const store = storage.getStore();
  if (store) store.organizationId = organizationId;
}

/**
 * The organisation the running request acts in, or undefined outside one — a
 * worker, a seed, a customer's request — where the audit default of the root
 * organisation is the true answer.
 */
export function currentOrganizationId(): string | undefined {
  return storage.getStore()?.organizationId;
}

/** Record who reads what this request answers (#222). */
export function setRequestReader(reader: NameReader): void {
  const store = storage.getStore();
  if (store) store.reader = reader;
}

/** The operator reading, or undefined: a customer's request, a worker, a seed. */
export function currentReader(): NameReader | undefined {
  return storage.getStore()?.reader;
}

/** Record who is answerable for the changes this request makes (M37 T37.1b). */
export function setRequestActor(actor: RequestActor | undefined): void {
  const store = storage.getStore();
  if (store) store.actor = actor;
}

/**
 * Who is acting now, or undefined outside a request.
 *
 * Undefined is a real answer, not a gap: a worker sweep, a seed and a migration
 * are all genuinely "the system", and the capture helper turns this absence
 * into the named system sentinel rather than into a null actor (AC5).
 */
export function currentActor(): RequestActor | undefined {
  return storage.getStore()?.actor;
}

/**
 * The kind a change record and a timeline node store for an actor.
 *
 * A service client's (M81 T81.13) is stored `SYSTEM`, under the CLIENT's id
 * and not the system sentinel's, so the row still names exactly who wrote it.
 * The stored vocabulary (`change_actor_kind`) has no value for a client yet:
 * a fifth one is a new value on the `actorKind` enums the history and timeline
 * reads answer with, which is a breaking change this task was not given. Until
 * it is decided, "not a person" is the true half of what `SYSTEM` says.
 */
export function storedActorKind(
  kind: RequestActor["kind"],
): Exclude<RequestActor["kind"], "SERVICE"> {
  return kind === "SERVICE" ? "SYSTEM" : kind;
}

/**
 * The batch this request's changes belong to, minted on first use.
 *
 * Outside a request there is no store to mint into, so each call returns a
 * fresh id — which is the correct behaviour for a worker doing one thing per
 * job, and is what makes the capture helper safe to call from anywhere.
 */
export function currentBatchId(mint: () => string): string {
  const store = storage.getStore();
  if (!store) return mint();
  return (store.batchId ??= mint());
}

/** Test seam: run `fn` inside a context, without a request. */
export function withRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}
