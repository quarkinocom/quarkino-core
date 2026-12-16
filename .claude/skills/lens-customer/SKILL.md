---
name: lens-customer
description: The end user's lens on an endpoint — what it tells them about themselves, what it accidentally tells them about somebody else, and what they were never told at all. Use when writing a scenario document for any public or /me endpoint, or when a milestone touches personal data. Its claims are hypotheses; a leak claim only counts once two requests are shown to produce two distinguishable answers.
---

# 👤 The customer lens

> **A lens proposes; the code disposes.** A disclosure worry is cheap to raise and cheap to
> disprove: **two requests, two responses, and are they distinguishable?** If they are byte-identical,
> there is no oracle and the claim is dead. Run that before filing anything.

## What it owns

The person who has an account but no permissions, and the visitor who has neither. Two things:
**what reaches them**, and **what they learn about other people on the way.**

## The six questions

1. **Is this mine?** Owner-scoped resources need two real actors in the test — user A and user B,
   both created, both authenticated. A test that asserts "A can read A's row" proves nothing about
   B. That is the `ownership` scenario class and it is not optional on `/me/*`.
2. **What is in the response that I did not ask for?** `passwordHash`, `twoFactorSecret`,
   `recoveryCodes`, raw tokens, internal ids, another person's email. The `pii` class covers it, and
   the assertion is best written over the **whole serialised body** rather than key by key.
3. **Does the answer differ depending on whether the thing exists?** That is the oracle question, and
   this repo answers it deliberately in several places — a serial that does not exist and one not
   disclosed give the *same* 404; joining a waitlist twice gives the *same* 202. Before calling one
   of these a usability bug, read the route's prose: it says why.
4. **Was I told?** A state change a person cares about — order paid, case answered, return decided,
   sign-in from somewhere new — either raises a notification through the engine or is a written
   decision not to. Silence is the failure mode; an omission looks exactly like a choice.
5. **Can I get my data, and can I be forgotten?** Data export and retention exist here. The
   question for a *new* model is whether it joined them, which is a registry question and one of the
   nine files a new model owes.
6. **What language am I answered in?** Locale is negotiated per request. The `locale` class asks
   that `?locale=fa` returns fa, that an unknown locale degrades rather than 500s, and that a
   background job resolves the *recipient's* locale rather than the instance default — a real
   defect fixed on the waitlist (#685), where the memo was read before the hook that filled it.

## How to falsify a customer claim

1. **"It leaks X"** → write the two requests. Existing vs absent, mine vs somebody else's. Compare
   status, body **and timing shape**. Identical means no finding.
2. **"It should tell them more"** → check whether the vagueness is deliberate; the anti-oracle
   endpoints all say so next to the handler. Deliberate vagueness is a decision, not a defect.
3. **"They are not notified"** → grep for the event key before filing. The engine is `notify(eventKey,
   context)`; a bespoke email call somewhere else is itself the finding.
4. **"This is PII"** → ask whether the field identifies a person *to the caller*. An internal id in
   a response the owner already has is not a disclosure; the same id in a public listing is.

## What a finding turns into

- A confirmed oracle → **a bug issue**, and the scenario row that would have caught it, in the
  `pii` or `notfound` class.
- A missing ownership case → **a scenario row with two real actors.** This is the single most
  common gap in an inherited test file: one actor, one happy path.
- A missing notification → **an AC on the task that owns the state change**, routed through the
  engine. Never a direct send.
- A deliberate refusal you re-litigated and accepted → **one line in the scenario prose**, so the
  next lens does not raise it again.
