-- ====================================================================
-- 11. ADVANCE EMI (1/3/5 EMPLOYEE, 1-5 ADMIN) & HISTORY TRACKING
-- Schema: dlabs
-- Run this query in your Supabase SQL Editor
-- ====================================================================

CREATE SCHEMA IF NOT EXISTS dlabs;

-- 1. Safely drop existing repayment_months CHECK constraint (if any) and allow 1, 2, 3, 4, 5 months
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'dlabs.sms_hrms_advance_requests'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%repayment_months%'
  LOOP
    EXECUTE format('ALTER TABLE dlabs."sms_hrms_advance_requests" DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE dlabs."sms_hrms_advance_requests"
  ALTER COLUMN "repayment_months" SET DEFAULT 1;

ALTER TABLE dlabs."sms_hrms_advance_requests"
  ADD CONSTRAINT "sms_hrms_advance_requests_repayment_months_check"
  CHECK ("repayment_months" IN (1, 2, 3, 4, 5));

-- 2. Add explicit payment tracking & admin audit columns
ALTER TABLE dlabs."sms_hrms_advance_requests"
  ADD COLUMN IF NOT EXISTS "paid_amount" NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS "remaining_amount" NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS "admin_note" TEXT,
  ADD COLUMN IF NOT EXISTS "added_by" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "last_deducted_month" VARCHAR(7);

-- 3. Backfill existing records so paid_amount and remaining_amount are accurate
UPDATE dlabs."sms_hrms_advance_requests"
SET
  "paid_amount" = CASE
    WHEN "status" = 'deducted' THEN COALESCE("amount", 0)
    WHEN "status" = 'rejected' THEN 0.00
    WHEN "status" = 'approved' THEN LEAST(
      COALESCE("amount", 0),
      GREATEST(
        0,
        (COALESCE("repayment_months", 1) - COALESCE("installments_remaining", COALESCE("repayment_months", 1)))
      ) * COALESCE("monthly_installment", COALESCE("amount", 0))
    )
    ELSE 0.00
  END,
  "remaining_amount" = CASE
    WHEN "status" IN ('deducted', 'rejected') THEN 0.00
    ELSE GREATEST(
      0.00,
      COALESCE("amount", 0) - CASE
        WHEN "status" = 'approved' THEN LEAST(
          COALESCE("amount", 0),
          GREATEST(
            0,
            (COALESCE("repayment_months", 1) - COALESCE("installments_remaining", COALESCE("repayment_months", 1)))
          ) * COALESCE("monthly_installment", COALESCE("amount", 0))
        )
        ELSE 0.00
      END
    )
  END
WHERE "remaining_amount" = 0.00 AND "paid_amount" = 0.00 AND COALESCE("amount", 0) > 0;

-- 4. Performance index for payroll & admin history lookups
CREATE INDEX IF NOT EXISTS "idx_advance_requests_emp_status"
  ON dlabs."sms_hrms_advance_requests" ("employee_id", "status");

-- 5. Refresh PostgREST / Supabase schema cache immediately
NOTIFY pgrst, 'reload schema';
