-- Migration 14: Clean up historical orphan punch-out-only rows (--:-- -> HH:MM:SS)
-- Safely preserves ALL actual check-in/check-out timestamps while fixing multi-row collisions:
-- 1. If an orphan row (check_in_time IS NULL AND check_out_time IS NOT NULL) exists on the morning AFTER
--    an unclosed Afternoon/Night shift on the previous day, move check_out_time onto the unclosed
--    previous-day row cleanly and remove the orphan duplicate.
-- 2. Remove remaining orphan out-only rows on days that already have a valid punch-in session row.

BEGIN;

-- 1. Merge orphan early-morning checkout rows onto yesterday's unclosed session (Afternoon/Night rollover)
WITH matched_overnight AS (
  SELECT
    orphan.id AS orphan_id,
    orphan.check_out_time AS out_time,
    orphan.check_out_location AS out_loc,
    orphan.check_out_lat_lng AS out_lat_lng,
    orphan.check_out_photo_url AS out_photo,
    orphan.punch_note AS out_note,
    prev.id AS prev_id
  FROM dlabs.sms_hrms_attendance orphan
  JOIN dlabs.sms_hrms_attendance prev
    ON prev.employee_id = orphan.employee_id
   AND prev.date = (orphan.date::date - INTERVAL '1 day')::date
   AND prev.check_in_time IS NOT NULL
   AND prev.check_out_time IS NULL
  WHERE orphan.check_in_time IS NULL
    AND orphan.check_out_time IS NOT NULL
    AND orphan.check_out_time < '12:00:00'::time
)
UPDATE dlabs.sms_hrms_attendance prev
SET
  check_out_time = m.out_time,
  check_out_location = COALESCE(prev.check_out_location, m.out_loc),
  check_out_lat_lng = COALESCE(prev.check_out_lat_lng, m.out_lat_lng),
  check_out_photo_url = COALESCE(prev.check_out_photo_url, m.out_photo),
  punch_note = CASE
    WHEN m.out_note IS NOT NULL AND prev.punch_note IS NOT NULL THEN prev.punch_note || ' | ' || m.out_note
    ELSE COALESCE(prev.punch_note, m.out_note)
  END
FROM matched_overnight m
WHERE prev.id = m.prev_id;

DELETE FROM dlabs.sms_hrms_attendance orphan
WHERE orphan.check_in_time IS NULL
  AND orphan.check_out_time IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM dlabs.sms_hrms_attendance prev
    WHERE prev.employee_id = orphan.employee_id
      AND prev.date = (orphan.date::date - INTERVAL '1 day')::date
      AND prev.check_in_time IS NOT NULL
      AND prev.check_out_time = orphan.check_out_time
  );

-- 2. Remove same-day orphan out-only rows when a real check-in session row already exists on that date
DELETE FROM dlabs.sms_hrms_attendance orphan
WHERE orphan.check_in_time IS NULL
  AND orphan.check_out_time IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM dlabs.sms_hrms_attendance real_row
    WHERE real_row.employee_id = orphan.employee_id
      AND real_row.date = orphan.date
      AND real_row.id <> orphan.id
      AND real_row.check_in_time IS NOT NULL
  );

COMMIT;
