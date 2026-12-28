-- Migration 15: Overtime (OT) & Late Checkout Verification System
-- Stores verified overtime claims separately while preserving all attendance records.
-- Effective starting next month ('2027-01-01' onwards) so current-month (2026-12) payroll stays untouched.

CREATE TABLE IF NOT EXISTS dlabs.sms_hrms_overtime_requests (
  "id" UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  "employee_id" VARCHAR(255) NOT NULL REFERENCES dlabs.sms_hrms_employees("id") ON DELETE CASCADE,
  "attendance_id" UUID REFERENCES dlabs.sms_hrms_attendance("id") ON DELETE SET NULL,
  "work_date" DATE NOT NULL,
  "shift_label" VARCHAR(150),
  "scheduled_hours" NUMERIC(5,2) NOT NULL DEFAULT 8.00,
  "check_in_time" TIME WITHOUT TIME ZONE,
  "check_out_time" TIME WITHOUT TIME ZONE,
  "total_worked_hours" NUMERIC(6,2) NOT NULL,
  "claimed_ot_hours" NUMERIC(6,2) NOT NULL,
  "approved_ot_hours" NUMERIC(6,2),
  "hourly_rate_snapshot" NUMERIC(10,2) DEFAULT 0,
  "ot_multiplier" NUMERIC(4,2) NOT NULL DEFAULT 1.00,
  "ot_amount" NUMERIC(10,2) DEFAULT 0,
  "reason_category" VARCHAR(100) NOT NULL,
  "reason_details" TEXT,
  "check_in_location" TEXT,
  "check_out_location" TEXT,
  "check_in_photo_url" TEXT,
  "check_out_photo_url" TEXT,
  "status" VARCHAR(30) NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'approved', 'rejected')),
  "admin_note" TEXT,
  "resolved_by" VARCHAR(255),
  "resolved_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT unique_overtime_employee_work_date UNIQUE ("employee_id", "work_date")
);

CREATE INDEX IF NOT EXISTS idx_sms_hrms_overtime_status_date
  ON dlabs.sms_hrms_overtime_requests ("status", "work_date" DESC);

ALTER TABLE dlabs.sms_hrms_overtime_requests DISABLE ROW LEVEL SECURITY;

-- Add configurable Overtime settings into payroll_config (non-destructive if already exists)
INSERT INTO dlabs.sms_hrms_payroll_config ("config_key", "config_value", "label")
VALUES
  ('overtime_multiplier', 1.0, 'Overtime Hourly Pay Multiplier (1.0 = Basic / Days / 8)'),
  ('overtime_grace_minutes', 30, 'Buffer Minutes After Shift Before Overtime Modal Opens'),
  ('overtime_effective_month', 1, '2027-01')
ON CONFLICT ("config_key") DO NOTHING;
