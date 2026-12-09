-- ====================================================================
-- 10. DUTY ROSTER CUSTOM DATE RANGE & COLOR/OVERNIGHT ENHANCEMENTS
-- Schema: dlabs
-- Run this single query in your Supabase SQL Editor
-- ====================================================================

CREATE SCHEMA IF NOT EXISTS dlabs;

ALTER TABLE dlabs."sms_hrms_duty_roster"
  ADD COLUMN IF NOT EXISTS "color_class" VARCHAR(200),
  ADD COLUMN IF NOT EXISTS "is_overnight" BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMPTZ DEFAULT NOW();

-- Performance index for custom date-range lookups
CREATE INDEX IF NOT EXISTS "idx_duty_roster_date_emp"
  ON dlabs."sms_hrms_duty_roster" ("shift_date", "employee_id");

-- Ensure PostgREST / Supabase API schema cache picks up the new columns immediately
NOTIFY pgrst, 'reload schema';
