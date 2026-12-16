---
id: DELETE /admin/notifications/channels/{id}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channels.test.ts
dependsOn:
  - POST /admin/notifications/channels/
settings: []
i18n: n/a
notes: "#919 repaired — the guard is on REACHABILITY, not on the `isDefault` flag that PATCH could clear. It refuses the last channel an enabled event can reach and names the events; a default nothing needs now deletes."
---

# DELETE /admin/notifications/channels/{id} — removing a config

- **Auth:** admin (`notifications.destroy` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channels.test.ts`

## The bundle's AC 3

> Deleting a channel still routed to by an enabled event is refused or falls back, never silently
> dropping notifications.

Measured, the answer is: not refused, not a fallback, and not silent either — but for a reason that
has nothing to do with this endpoint.

## The guard protects the last REACHABLE channel, not the flagged one (#919, repaired)

`deleteChannelForAdmin` refused a channel flagged `isDefault`, and its comment gave the rationale:

> routes bound to a deleted channel fall back to the kind default (SetNull), so deleting THE default
> would orphan them.

That is not how a channel is resolved. `candidateChannels` falls back to **every active channel of
the kind**, defaults first, and only then to `findDefaultChannel`. Which inverted the guard:

- deleting THE default while other active channels of the kind existed orphaned nothing — refused;
- deleting the **last** channel of a kind orphaned every route bound to it — allowed, because
  `isDefault` defaults to false and a channel created without it is not flagged.

The harmless case was refused. The harmful one was a 204.

### And the refusal was one PATCH away from nothing

`isDefault` is a flag, and `PATCH /admin/notifications/channels/{id}` clears a flag with no check.
Demote, then delete. **A guard on a property one of the guarded endpoints can change is not a
guard.** S6 is that sequence, and it is now the test of the repair rather than of the hole.

### What the guard reads instead

`eventsLosingTheirRoute` asks, for every ENABLED event and every enabled route group, whether the
group can reach any channel today and none afterwards. It is computed by `reachableChannels` — the
structural half of `candidateChannels`, split out so the guard asks the same question the send
answers rather than a second opinion that agrees until it does not.

It deliberately does **not** apply `channelsAccepting`: that filters on a destination, and a
destination belongs to a message that does not exist yet.

### 🔴 Delete and deactivate leave different states behind

The route's FK is `onDelete: SetNull`, so a **delete** unbinds the step — it stops naming a channel
and starts falling back to every active channel of its kind. A **deactivate** leaves the binding and
the step yields nothing. Simulating both as "the channel is absent" refuses a delete that is
perfectly safe because a spare of the same kind exists, which is S4d.

### §6.10 chose refusal, and the refusal names the events

A fallback needs a default guaranteed to exist, and that guarantee is exactly what this issue shows
is missing. So it refuses — and names which events would lose their route, because a refusal an
operator cannot act on is a wall.

### AC5: the other door

`candidateChannels` skips an inactive channel exactly as it skips a deleted one. An operator who
cannot delete it can switch it off — so `PATCH { isActive: false }` carries the same guard. A repair
on DELETE alone would have been a patch.

## Round-trip

S1 asserts `expectGone`. S3 asserts that a 403 leaves the row where it was — a forbidden delete that
deleted anyway is the failure this class exists to catch.

## Scenarios

| #   | Class              | Expect                                                                              |
| --- | ------------------ | ----------------------------------------------------------------------------------- |
| S1  | happy · round-trip | 204 — the row is gone                                                               |
| S2  | notfound           | 404 — an id that is not a channel                                                   |
| S3  | forbidden          | 403 — an admin without `notifications:manage`, row still present                    |
| S4  | conflict           | 409 — the last channel an enabled event can reach, naming the events (#919)         |
| S4b | happy              | 204 — a default channel no enabled event needs                                      |
| S4c | happy              | 204 — a channel only a DISABLED event routes to                                     |
| S4d | happy              | 204 — bound by a route, but a spare of the kind exists: `SetNull` falls back        |
| S6  | conflict           | 409 → PATCH `isDefault:false` 200 → DELETE still 409 — the guard is not on the flag |
