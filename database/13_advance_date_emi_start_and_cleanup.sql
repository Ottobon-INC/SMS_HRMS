-- ====================================================================
-- 13. ADVANCE TAKEN DATE, EMI START MONTH & PAYROLL CLARITY
-- Schema: dlabs
-- Run this query in your Supabase SQL Editor
-- ====================================================================

CREATE SCHEMA IF NOT EXISTS dlabs;

ALTER TABLE dlabs."sms_hrms_advance_requests"
  ADD COLUMN IF NOT EXISTS "taken_date" DATE,
  ADD COLUMN IF NOT EXISTS "emi_start_month" VARCHAR(7);

-- Backfill taken_date and emi_start_month cleanly for existing records in IST
UPDATE dlabs."sms_hrms_advance_requests"
SET
  "taken_date" = COALESCE(
    "taken_date",
    (COALESCE("approved_at", "submitted_at", "created_at", NOW()) AT TIME ZONE 'Asia/Kolkata')::DATE
  ),
  "emi_start_month" = COALESCE(
    "emi_start_month",
    TO_CHAR(
      COALESCE(
        "taken_date"::TIMESTAMPTZ,
        ("approved_at" AT TIME ZONE 'Asia/Kolkata'),
        ("submitted_at" AT TIME ZONE 'Asia/Kolkata'),
        ("created_at" AT TIME ZONE 'Asia/Kolkata'),
        NOW() AT TIME ZONE 'Asia/Kolkata'
      ),
      'YYYY-MM'
    )
  )
WHERE "taken_date" IS NULL OR "emi_start_month" IS NULL;

CREATE INDEX IF NOT EXISTS "idx_advance_requests_emi_start"
  ON dlabs."sms_hrms_advance_requests" ("employee_id", "emi_start_month", "status");

-- Ensure PostgREST / Supabase API picks up the new columns immediately
NOTIFY pgrst, 'reload schema';
