import type { BankDetails, CustomPayrollField } from './employee.types';

export interface Allowance {
  nameKey: string; // translation key or plain/custom label
  amount: number;
}

export interface Deduction {
  nameKey: string; // translation key or plain/custom label
  amount: number;
}

export interface AdvanceSlipDetail {
  advanceId: string;
  advanceType: 'salary' | 'medical';
  totalAmount: number;
  repaymentMonths: number;
  installmentNumber: number;
  monthlyCut: number;
  totalPaidAfterThisMonth: number;
  remainingBalanceAfterThisMonth: number;
  basicPayBeforeCut?: number;
  basicPayAfterCut?: number;
  takenDate?: string;
  emiStartMonth?: string;
}

export interface OvertimeSlipDetail {
  overtimeId: string;
  workDate: string;
  reasonCategory: string;
  reasonDetails?: string;
  approvedHours: number;
  hourlyRate: number;
  otMultiplier: number;
  amount: number;
}

export interface StatutorySnapshot {
  panNo?: string;
  pfUan?: string;
  esiNo?: string;
  bankDetails?: BankDetails;
  customFields?: CustomPayrollField[];
  advanceDetails?: AdvanceSlipDetail[];
  overtimeDetails?: OvertimeSlipDetail[];
  totalOvertimeHours?: number;
  totalOvertimePay?: number;
}

export interface Payslip {
  id: string;
  month: string; // YYYY-MM (e.g. 2026-06)
  basicPay: number;
  allowances: Allowance[];
  deductions: Deduction[];
  advanceMoneyTaken?: boolean;
  advanceMoneyAmount?: number;
  workingDays?: number;
  daysPresent?: number;
  leavesTaken?: number;
  paidLeaves?: number;
  lopDays?: number;
  absentDays?: number;
  halfDays?: number;
  isManuallyEdited?: boolean;
  customFields?: CustomPayrollField[];
  statutorySnapshot?: StatutorySnapshot;
}

export interface InvoiceItem {
  id: string;
  description: string;
  quantity: number;
  rate: number;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  issueDate: string;
  dueDate: string;
  senderName: string;
  senderDetails: string;
  clientName: string;
  clientDetails: string;
  items: InvoiceItem[];
  taxPercent: number;
}
