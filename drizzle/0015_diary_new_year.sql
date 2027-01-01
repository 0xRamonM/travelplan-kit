-- The diary used to file anything added before four in the morning under the day before.
-- It now changes at midnight. Put back what was added in the first hours of 2027, when that
-- landed on the wrong side of the new year.
UPDATE "diary_media" m SET "day" = '2027-01-01'
FROM "users" u
WHERE u."id" = m."user_id" AND u."tz" IS NOT NULL AND m."day" = '2026-12-31'
  AND (m."created_at" AT TIME ZONE u."tz") >= '2027-01-01 00:00' AND (m."created_at" AT TIME ZONE u."tz") < '2027-01-01 04:00';
--> statement-breakpoint
UPDATE "diary_notes" n SET "day" = '2027-01-01'
FROM "users" u
WHERE u."id" = n."user_id" AND u."tz" IS NOT NULL AND n."day" = '2026-12-31'
  AND (n."updated_at" AT TIME ZONE u."tz") >= '2027-01-01 00:00' AND (n."updated_at" AT TIME ZONE u."tz") < '2027-01-01 04:00'
  AND NOT EXISTS (SELECT 1 FROM "diary_notes" x WHERE x."user_id" = n."user_id" AND x."day" = '2027-01-01');
