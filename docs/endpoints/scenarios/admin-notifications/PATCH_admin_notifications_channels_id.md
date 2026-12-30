---
id: PATCH /admin/notifications/channels/{id}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-channels.test.ts
dependsOn:
  - POST /admin/notifications/channels/
  - POST /admin/notifications/channels/{id}/verify
settings: []
i18n: n/a
notes: "✅ #918 fixed in wave 8 — a scoped field cannot move away from a credential that is not re-supplied. ✅ #919 fixed — clearing `isDefault` no longer walks round the delete guard, because the guard is on reachability rather than on the flag; and `isActive: false` on the last reachable channel is refused too, naming the events."
---

# PATCH /admin/notifications/channels/{id} — editing a config

- **Auth:** admin (`notifications.edit` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-channels.test.ts`

## Already covered elsewhere

M11 T11.1 proves that a PATCH omitting the secret keeps the stored one. That behaviour is correct
and necessary — the form cannot echo a secret back, so it has nothing to resubmit — and it is also
the second of the three properties that compose into #918 below.

## ✅ The mask is a read control, and this endpoint is not a read — #918, fixed in wave 8

The secret is write-only through the API. `channel-admin.service.ts` states the intent plainly:

> so the form can say "a password is set" without the endpoint ever being a way to read one back out.

The read path holds. The egress path does not, and it takes three separately-correct properties to
get there:

1. `host` is an ordinary non-secret field and this endpoint will change it;
2. a PATCH that omits the secret keeps the stored one;
3. `POST /{id}/verify` then opens an authenticated connection to whatever `host` now says, and
   `buildTransport` decrypts the stored secret to do it.

So an operator who could not read the SMTP password could make the instance send it to a server they
chose, in two requests, and read the outcome of the attempt in the `/verify` body. That was a
privilege escalation from _may configure notifications_ to _may exfiltrate the notification
credential_, bounded by holding `notifications:manage`.

**What changed.** Property 1 is no longer true of `host`. `ChannelConfigField` gained
`scopesSecret` — _changing this invalidates the stored credential_ — declared on SMTP's `host` and
`user`, and on Twilio's `accountSid`. `buildStoredConfig` refuses a write that moves a scoped field
while a held secret is not re-supplied, with a 422 naming both the field that moved and the secret
that was about to travel. Properties 2 and 3 are untouched, because both are correct: a form still
cannot echo a secret back, and `/verify` still connects to what the config says.

`port` is deliberately not scoped. It picks a service on a host the credential was already given
for, and scoping it would make the common edit demand a password for no gain.

🔴 **This is not egress control.** An operator who supplies the password together with the new host
is taken at their word — the fix makes the stored credential unusable against a destination it was
not given for, and says nothing about which destinations are allowed. That is a different control;
it is filed as IDEA-8.1.

S5 asserts the precondition first — the secret really is unreadable through `GET` — then the 422 and
its two named fields, and then that a `/verify` afterwards still reaches the **stored** host. Without
the precondition the scenario could not tell "the mask works and the write is refused" from "the
mask never worked". S5b is the same request with the password supplied: 200, and the new secret is
the one that reaches the new host — a refusal that also blocked the legitimate edit would be a worse
answer than the hole. S5c pins the two edits that must stay 200.

## The delete guard's way round is closed (#919, repaired)

`DELETE` used to refuse a channel flagged `isDefault`, and `PATCH {isDefault: false}` cleared that
flag with no check at all. Demote, then delete: the refusal cost one extra request rather than
causing the thing it asked for.

**A guard on a property one of the guarded endpoints can change is not a guard.** The guard reads
REACHABILITY now — which enabled events would lose every channel they can reach — so clearing the
flag changes nothing it looks at. S6 still walks the sequence and the third step is still a 409.

### The other door, which lives entirely on this endpoint (AC5)

`candidateChannels` skips an inactive channel exactly as it skips a deleted one, so
`PATCH { isActive: false }` on the last reachable channel is the same silent drop. It is refused
here, by the same predicate, naming the same events. A repair on DELETE alone would have been a
patch — the operator who cannot delete it switches it off instead, and nothing says a word.

`isDefault` keeps its real job: an ordering preference, defaults first, and the last-resort fallback.
It loses only the protective meaning it was never able to carry.

## Round-trip and conflict

S1 renames and reads the row back, asserting the secret survived a write that never mentioned it.
S2 renames onto a taken name and asserts **both** rows are unchanged — a 409 that left the source
renamed would be worse than the collision it prevented.

## Scenarios

| #   | Class              | Expect                                                                         |
| --- | ------------------ | ------------------------------------------------------------------------------ |
| S1  | happy · round-trip | 200 — a renamed channel keeps its secret                                       |
| S2  | conflict           | 409 — renaming onto another channel's name, both rows unchanged                |
| S3  | notfound           | 404 — an id that is not a channel                                              |
| S4  | forbidden          | 403 — an admin without `notifications:manage`, name unchanged                  |
| S5  | pii ✅             | 422 — a scoped field may not move away from a credential that stays (#918)     |
| S5b | happy ✅           | 200 — host and secret changed together; the new secret reaches the new host    |
| S5c | happy ✅           | 200 — a `port` change, and a name-only edit, are not rebindings                |
| S6  | conflict ✅        | 200 — the flag clears, and DELETE still refuses: the guard is elsewhere (#919) |
| S6b | conflict ✅        | 409 — `isActive:false` on the last reachable channel, naming the events (#919) |
| A2  | forbidden ✅       | 422 — a field the system writes (`systemOwned`) is not an operator's to change |
| A2b | happy ✅           | 200 — the same edit without it, or sending back what the form read             |
| A2c | happy ✅           | 200 — re-pointing the channel drops what the system wrote for the old one      |

## 🔒 A field the system writes (M81 review A2)

The write-only mask stops an operator READING a secret. It did not stop them WRITING one they know,
and for a secret the instance checks on the way IN that is the whole of it: a bot channel's
`webhookSecret`, set through this route to a known value, let an operator with
`notifications:manage` post updates to the bot as any sender. A provider now marks such a field
`systemOwned`, and this route and the create refuse a request that would change it
(`validation.system_owned`, by field). A request that repeats what is stored, or sends a secret's
empty "leave it alone", is accepted, because a form built from the masked read sends those back.
When a `scopesSecret` field changes, a system-owned field is dropped rather than asked for again.
`test/endpoint/webhooks/chat-bots.test.ts` holds the cases, on both dialects, with the proof read
at the webhook afterwards.

The inbox channel the system made is named in the reader's language until somebody renames it, and saving that phrase
renames nothing (`test/endpoint/admin/notification-inbox-name.test.ts`).
