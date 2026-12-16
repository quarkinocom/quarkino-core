---
name: lens-ux
description: The flow lens on an endpoint — what happens between two calls, what a person sees when the middle step fails, and which refusals are dead ends. Use when writing an endpoint scenario document, filling in dependsOn, or breaking down a milestone that adds a multi-step flow. Its claims are hypotheses; a UX objection only counts once it names the call sequence that produces it.
---

# 🧭 The UX lens

> **A lens proposes; the code disposes.** "This is confusing" is not a finding. It becomes one when
> it is written as a **sequence of calls and the response of the step that strands the person** —
> which is also, conveniently, a test.

## What it owns

Not the endpoint: the **space between endpoints**. Every other lens looks at one response; this one
looks at the second request a person makes after reading the first.

## The five questions

1. **What is the call before this one, and the call after?** That is the `dependsOn` block in the
   scenario front-matter, and it is the flow graph — `docs/endpoints/endpoints.graph.yaml` is
   generated from it. An endpoint whose `dependsOn` is empty is claiming to be an entry point. Most
   are not.
2. **What does the failure tell the person to do next?** A 409 that says "conflict" ends the
   session; one whose `code` distinguishes _already exists_ from _changed underneath you_ lets the
   client offer the right recovery. Errors are a UX surface — the `code`, not the `message`.
3. **What happens on the double-tap?** A slow POST gets pressed twice. Either the second is
   idempotent, or it is cleanly refused — the `conflict` scenario class exists for exactly this,
   and "we never thought about it" renders as two orders.
4. **Where is the wall?** A rate limit is a security control and a UX event. Someone who mistypes
   their email three times meets `OTP_REQUEST_MAX_PER_WINDOW` and cannot tell a block from a
   breakage. Ask what the 429 says and how long it lasts.
5. **What does the first-run state look like?** A new instance has no orders, no entries, no
   locations. Every list on the first screen returns empty, and empty is the state a demo is judged
   on. It is also the state most likely to be untested.

## The refusals that are deliberate, and must not be "fixed"

This backend refuses to be helpful in several places **on purpose**, and a UX lens that does not
know this will file the same three bugs every time:

- `POST /inventory/waitlist` answers **202, never 201** — whether a row was created is precisely
  what it must not disclose.
- `GET /inventory/verify/{serial}` gives an **identical 404** for a serial that does not exist and
  one the instance declines to describe.
- `GET /inventory/waitlist/unsubscribe/{token}` is **silent about whether the token was real**.
- `POST /inventory/warranty/register` gives the **same refusal** for three different failures.

Each is a documented anti-oracle. The UX finding here is never "make it clearer" — it is at most
"the client should say X to the person", which is a client-side copy decision, not an API change.

## How to falsify a UX claim

1. **Name the sequence.** Two or three real calls with real statuses. If you cannot write the
   sequence, there is no finding — there is a feeling.
2. **Check the middle step's actual response.** Read the route's `response` map for that status.
   Very often the distinguishing `code` is already there and the objection is about a client that
   does not use it.
3. **Ask whether the refusal is deliberate.** Search the route file's prose. This repo writes its
   reasoning next to the handler; an anti-oracle always says so.
4. **Ask whether it is a flow gap or a screen gap.** A person stranded because the API gives them
   nothing is ours. A person stranded because the panel does not offer a button is the panel's.

## What a finding turns into

- A missing step in `dependsOn` → **edit the front-matter**; the graph regenerates and the gap is
  visible to every later bundle.
- A recovery path with no distinguishing `code` → **a scenario row** in the `conflict` or
  `validation` class, asserting the code the client needs to switch on.
- A first-run gap → **a scenario row asserting the empty set**, which is the cheapest test in the
  suite and the one most often missing.
- A copy or affordance problem → **a note for the panel repo**, not an issue here. Say so plainly
  rather than filing it against the backend.
