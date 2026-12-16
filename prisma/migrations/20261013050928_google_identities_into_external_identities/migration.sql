-- Google's identity becomes one of the outside identities (M81 T81.22). Every
-- row of `google_identities` is copied into `external_identities` under the
-- provider `google`, with the id Google gives the person (`sub`) as its
-- subject. Expand only: `google_identities` is not changed, and from this
-- release on it is still written and no longer read, so the release before
-- signs people in on the upgraded database as it did. It is dropped by a
-- contract migration a release after the one that stops writing it.
--
-- The copy keeps the row's own id, so it can be run again: a row already
-- copied is refused by the primary key and skipped. A link is as old as the
-- old row (`verified_at`, `created_at`), and the person was last seen through
-- it when the old door last refreshed its snapshot (`updated_at`).
INSERT INTO "external_identities" (
    "id", "user_id", "provider", "subject", "profile",
    "verified_at", "last_seen_at", "created_at", "updated_at"
)
SELECT g."id", g."user_id", 'google', g."google_sub",
       jsonb_strip_nulls(jsonb_build_object('email', g."email", 'picture', g."picture")),
       g."created_at", g."updated_at", g."created_at", g."updated_at"
  FROM "google_identities" AS g
ON CONFLICT DO NOTHING;

-- Every row is accounted for. `ON CONFLICT DO NOTHING` also skips a row that
-- one of the two unique indexes refuses (the subject under another account, or
-- another `google` identity on the account), and a link dropped in silence is a
-- person who can no longer sign in. Nothing writes such a row before this
-- release, so this is expected to find none; where it finds one the migration
-- fails with the count, what was copied stays, and it can be run again.
DO $$
DECLARE
    uncopied integer;
BEGIN
    SELECT count(*) INTO uncopied
      FROM "google_identities" AS g
     WHERE NOT EXISTS (
               SELECT 1
                 FROM "external_identities" AS e
                WHERE e."provider" = 'google'
                  AND e."subject" = g."google_sub"
                  AND e."user_id" = g."user_id"
           );
    IF uncopied > 0 THEN
        RAISE EXCEPTION 'google_identities: % row(s) have no copy in external_identities', uncopied;
    END IF;
END
$$;

-- The copy may be most of the table.
ANALYZE "external_identities";
