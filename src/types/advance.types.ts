import { RepaymentTimeline } from './common.types';

export type AdvanceStatus = 'pending' | 'approved' | 'rejected' | 'deducted';
export type AdvanceType = 'salary' | 'medical';

export interface AdvanceRequest {
  id: string;
  advanceType?: AdvanceType;
  amount: number;
  reason: string;
  status: AdvanceStatus;
  submittedAt: string; // ISO date string
  approvedAt?: string;
  deductedInMonth?: string; // YYYY-MM
  repaymentMonths?: RepaymentTimeline; // 1 | 2 | 3 | 4 | 5
  monthlyInstallment?: number; // amount / repaymentMonths
  installmentsRemaining?: number; // countdown: starts at repaymentMonths, decrements each payroll
  paidAmount?: number; // cumulative amount paid/deducted so far
  remainingAmount?: number; // amount - paidAmount
  adminNote?: string;
  addedBy?: string; // admin ID if added directly by admin
  lastDeductedMonth?: string; // YYYY-MM to prevent duplicate deduction in same month
  takenDate?: string; // YYYY-MM-DD when money was given/taken
  emiStartMonth?: string; // YYYY-MM month when EMI deductions begin
}
