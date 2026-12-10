-- ====================================================================
-- 12. ADMIN ATTENDANCE FULL OVERRIDE & MULTI-SESSION CLEANUP
-- Schema: dlabs
-- Run this query in your Supabase SQL Editor
-- ====================================================================

CREATE SCHEMA IF NOT EXISTS dlabs;

-- 1. Add unrestricted Admin override & audit columns to sms_hrms_attendance
ALTER TABLE dlabs."sms_hrms_attendance"
  ADD COLUMN IF NOT EXISTS "is_admin_override" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "updated_by" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMPTZ DEFAULT NOW();

-- 2. Remove stale auto-expire stamps mistakenly written to Absent/Leave/Weekoff rows (where check_in_time was NULL)
UPDATE dlabs."sms_hrms_attendance"
SET
  "check_out_time" = NULL,
  "punch_note" = NULL
WHERE "check_in_time" IS NULL
  AND LOWER(COALESCE("status", '')) IN ('absent', 'leave', 'weekoff', 'holiday')
  AND LOWER(COALESCE("punch_note", '')) LIKE '%auto punch-out%';

-- 3. Safely deduplicate multi-session duplicates per (employee_id, date) that caused inflated payroll counts
-- Keeps the best row (Admin Override > Completed Check-In+Out > Punched In > Earliest Session)
WITH ranked_sessions AS (
  SELECT
    "id",
    "employee_id",
    "date",
    ROW_NUMBER() OVER (
      PARTITION BY "employee_id", "date"
      ORDER BY
        COALESCE("is_admin_override", FALSE) DESC,
        CASE WHEN "check_in_time" IS NOT NULL AND "check_out_time" IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN "check_in_time" IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE WHEN LOWER(COALESCE("status", '')) IN ('present', 'mispunch') THEN 0 ELSE 1 END ASC,
        COALESCE("session_number", 1) ASC,
        "created_at" ASC
    ) AS rn
  FROM dlabs."sms_hrms_attendance"
)
DELETE FROM dlabs."sms_hrms_attendance" target
USING ranked_sessions rs
WHERE target."id" = rs."id"
  AND rs.rn > 1;

-- Normalize remaining kept session_number to 1 so unique_employee_date_session stays tidy
UPDATE dlabs."sms_hrms_attendance"
SET "session_number" = 1
WHERE "session_number" <> 1;

-- 4. Index for fast Admin Override & date lookups
CREATE INDEX IF NOT EXISTS "idx_attendance_emp_date_override"
  ON dlabs."sms_hrms_attendance" ("employee_id", "date", "is_admin_override");

-- 5. Refresh PostgREST / Supabase schema cache immediately
NOTIFY pgrst, 'reload schema';
