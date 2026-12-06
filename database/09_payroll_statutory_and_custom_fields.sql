-- ====================================================================
-- 09. PAYROLL STATUTORY FIELDS (PAN, PF UAN, ESI NO) & CUSTOM FIELDS
-- Schema: dlabs
-- Run this single query in your Supabase SQL Editor
-- ====================================================================

CREATE SCHEMA IF NOT EXISTS dlabs;

-- 1. Extend Employees table with Bank Details, PAN, PF UAN, ESI No, and Custom Payroll Fields
ALTER TABLE dlabs."sms_hrms_employees"
  ADD COLUMN IF NOT EXISTS "bank_details" JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "pan_no" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "pf_uan" VARCHAR(30),
  ADD COLUMN IF NOT EXISTS "esi_no" VARCHAR(30),
  ADD COLUMN IF NOT EXISTS "custom_payroll_fields" JSONB DEFAULT '[]'::jsonb;

-- 2. Extend Payroll table with Manual Edit Flag, Statutory Snapshot, and Month Custom Fields
ALTER TABLE dlabs."sms_hrms_payroll"
  ADD COLUMN IF NOT EXISTS "working_days" NUMERIC(5, 2) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS "days_present" NUMERIC(5, 2) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS "leaves_taken" NUMERIC(5, 2) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS "is_manually_edited" BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "statutory_snapshot" JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "custom_fields" JSONB DEFAULT '[]'::jsonb;

-- 3. Ensure PostgREST / Supabase API schema cache picks up the new columns immediately
NOTIFY pgrst, 'reload schema';
