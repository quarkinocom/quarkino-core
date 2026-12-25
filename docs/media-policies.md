# Media policies and attachments (M36)

How a file gets in, what rules it is judged against, where it is recorded as
being used, and what happens when somebody tries to delete it.

## An upload policy is the rule, and it has a name

Before M36 the rules were two global settings — `media_document_max_bytes` and
`media_document_allowed_mime` — plus whatever each of four upload paths decided
for itself. A product photograph and a passport scan were governed by the same
two numbers, and nothing recorded which rules an asset had been accepted under.

An `UploadPolicy` now carries all of it: the file counts, the byte bounds, the
allowed media types, extensions and asset kinds, whether the asset is private,
and which renditions it implies. Three ship with the system:

| Key              | For                                                | Private |
| ---------------- | -------------------------------------------------- | ------- |
| `default`        | the media library, and the documented fallback     | no      |
| `form_file`      | a form's FILE field                                | no      |
| `ugc_attachment` | a comment or review attachment, and case documents | yes     |

**Sizes are whole numbers of bytes.** The precedent this is written against
stores float megabytes, and `10.0` MB is not a number of bytes anyone can assert
against.

**`kindMaxBytes` is why one policy can replace what it replaced.** A media
library upload is capped at three different numbers today — 15 MB for an image,
200 MB for a video, and the document setting for everything else — so a policy
with a single `maxBytes` could not reproduce it, and a policy that cannot
reproduce today's behaviour cannot replace it.

**Policies are instance-wide** (D36.3). A policy is part of the MODEL of an
upload, the way a content type is part of the model of an entry. If
per-organisation policies are ever wanted, the shape is the `OrganizationSetting`
overlay — additive — never a scoping column on `UploadPolicy`, which would
rewrite every row and every read.

## Choosing one

A field names its policy by key in its own configuration, and all three contexts
do it the same way because it is the same fact:

- a content `IMAGE`/`VIDEO`/`GALLERY`/`ALBUM` field, in the `config` it already had;
- a form `FILE` field, in the `config` column added for it;
- a content type's UGC attachment context, beside `attachmentMime`.

A key naming no policy is refused at DEFINITION-write time, where the operator
who typed it is still present. A policy something still names cannot be deleted:
the field would otherwise fall back to `default`, which is looser than any policy
anybody bothers to create, and nothing would say so.

Where no policy is named, `default` applies — which is what an unconfigured field
already did, since every context read the same two global settings before this.

## One enforcement path

`enforcePolicy(policy, file)` is the only place an upload is accepted or refused,
and `test/unit/policy-enforcement-meta.test.ts` fails naming any new path that
writes an `Asset` without going through it.

Four things it guarantees:

1. **The bytes decide, not the header.** The declared content type arrives in a
   multipart part and is attacker-controlled, so it is checked against a
   magic-byte sniff. A type with no signature (CSV, plain text, SVG) sniffs as
   nothing and the allow-list remains the gate; what this closes is a
   _recognised_ type lying about being another one. Zip- and OLE-family members
   are byte-identical at the header, so the family satisfies the sniff and the
   allow-list — which names the member — decides.
2. **The size ceiling is known before the body is.** The policy is resolved
   first and the multipart stream aborts at its ceiling. A size check that runs
   after buffering is a memory-exhaustion vector, not a validation.
3. **The client never carries a constraint.** No limit, type list or signed blob
   is read from the request. A caller sending a larger limit is not overridden —
   it is never looked at.
4. **It holds no reference to the request.** Enforcement is a pure function of
   the policy and the observed bytes, which is what keeps a later presigned
   upload path (T36.3, deferred) an addition rather than a rewrite.

Every accepted asset records the policy it passed, in `Asset.uploadPolicyId`.

## Attachments: where an asset is used

`Attachment(assetId, ownerType, ownerId, group, sortOrder, metadata)` is one
queryable place for "this record's media", replacing six private JSON shapes.

`group` is a role name **declared per owner type** and refused when undeclared.
The precedent has a bare indexed string with no constraint, which is exactly why
its free-form group names made the data unqueryable. `sortOrder` is NOT NULL and
has no default: a gallery's order has to be storable somewhere, and the
precedent has nowhere to put it.

A content entry's groups are its content type's media field keys — data, not
code — resolved the way the permission catalogue resolves content types. Every
other owner type declares a fixed set in
`src/services/media/attachments/groups.ts`, and the registry fails at BOOT on a
duplicate declaration.

The rows are a **derived index**; the domain's own storage stays authoritative.
For content entries the reconciler rebuilds the whole set on every write, exactly
as `syncEntryReferences` does for reference fields. Reconciled, never patched: a
mirror maintained by diffing drifts the first time a diff is computed wrongly,
and nothing afterwards compares the two again.

## Deleting an asset: refused, with the usages named

**Decided 2026-08-28 (D36.2).** Deleting an asset something is still attached to
is REFUSED, and the response says how many records use it.
`GET /admin/media/{id}/usages` says which. Three reasons that agree:

1. It is what content systems do — name the references and ask the operator to
   unlink first, rather than deleting through them.
2. It is already this repository's answer elsewhere: T35.2c refuses to remove an
   item field that still holds values, names the count, and audits the forced
   path.
3. Content-addressed keys make a cascade unsafe. Two assets may share a
   checksum, and every variant key is derived from it, so deleting one asset's
   objects can strip another's renditions.

`?force=true` proceeds and writes a `media.force_deleted` audit entry naming the
actor and the attachment count — the same shape as `content.item_field_removed`.
The unforced path is refused, so an entry in that log means somebody chose it.
Every delete, forced or not, also says why (`cause`): the file's name
(`originalName`) is kept only for an operator's own delete (`operator`); a
redaction, a purge, an erasure or a person taking their own file back keeps its
type and size instead, so the name does not outlive the file in the log
([privacy](privacy.md)).

**The row goes before the object.** The other order leaves a row pointing at an
object that may no longer exist — a broken asset every reader trips over — where
this one leaves an unreferenced object, which costs money and nothing else.

---

# Direct uploads (M60)

Everything above is about a file that arrives **through** this server. M60 adds
a second way in, and the rules are the same rules — that is the whole design.

## The grant, and why it is a POST policy

`POST /admin/media/uploads` returns a short-lived **presigned POST policy**, not
a presigned PUT URL, and the difference is the point (D60.1). A PUT URL pins the
bucket, the key and the expiry and **nothing about the body**: the holder
chooses how many bytes to send and what to call them. A POST policy carries
`content-length-range` and `starts-with` conditions that STORAGE evaluates
before it accepts a byte, which is the only reading of "the constraint is
enforced by storage" that survives contact with a client that lies.

The conditions come from the **policy**, through the same two functions the
in-process path composes and in the same order, so a grant is never issued for a
file the ordinary upload would refuse. The key is derived server-side under
`uploads/staging/<policyKey>/` and is itself a condition of the grant: a client
that posts a different `key` writes nothing, at either address.

The response carries **no storage key**. A key reaches bytes; the client posts
to a signed URL and names the grant's id at confirm.

## Confirm is where a rumour becomes a record

Until `POST /admin/media/uploads/{id}/confirm` runs, an object in the bucket is
something a client _says_ it put there. Confirm asks storage what it actually
holds, applies the policy to the **real** length rather than the declared one,
sniffs the type from the bytes, and then hands them to the **same acceptance
path the in-process upload uses**. That reuse is deliberate and it is asserted:
the same bytes through both paths produce `Asset` rows equal on every column the
pipeline fills. A second implementation is the thing this milestone must not
produce.

A confirm that the policy refuses marks the grant `REJECTED` and schedules the
object's removal. A confirm replayed after a successful one returns the same
asset, so a client that lost the response to a network blip is not told its
upload failed.

## The two deployment shapes

`MEDIA_STORAGE_MODE` chooses:

- **`direct`** (the default) — the browser posts straight to the bucket. The
  bytes never pass through this process.
- **`in_process`** — the browser posts to `POST /media/uploads/local` on this
  server, which enforces the same signed conditions itself and writes to disk.
  For an instance with no object storage, which is a first-class deployment
  shape for a white-label product and not a stub.

It is an environment variable and not a `Setting`, because it is a fact about
the machine rather than a preference an operator holds. **There is no fallback
between them**: an instance configured for `direct` whose bucket is unreachable
fails loudly and keeps failing, because a silent fallback is how a deployment
comes to believe it has been using object storage for a year while the objects
sit on a disk nobody backs up.

## Two things that run afterwards, each with a runbook

- **The sweep** deletes the objects of grants nobody confirmed —
  `docs/runbooks/upload-grant-sweep.md`. It is the only job in the system that
  deletes bytes, and it is **not** the orphan report; the runbook explains the
  difference and names the case that sits in both populations.
- **The scanner** gates whether bytes may be served —
  `docs/runbooks/media-scanner.md`. Off by default, and an unscanned file
  records **`SKIPPED`, never `CLEAN`**.
