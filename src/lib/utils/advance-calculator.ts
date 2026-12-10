import type { AdvanceRequest, AdvanceSlipDetail, Payslip, RepaymentTimeline } from '../../types';

export const EMPLOYEE_REPAYMENT_OPTIONS: RepaymentTimeline[] = [1, 3, 5];
export const ADMIN_REPAYMENT_OPTIONS: RepaymentTimeline[] = [1, 2, 3, 4, 5];

export function clampRepaymentMonths(months?: number): RepaymentTimeline {
  const rounded = Math.round(Number(months) || 1);
  if (rounded <= 1) return 1;
  if (rounded >= 5) return 5;
  return rounded as RepaymentTimeline;
}

export function calculateMonthlyEmi(amount: number, repaymentMonths: number): number {
  const cleanAmount = Math.max(0, Number(amount) || 0);
  const cleanMonths = clampRepaymentMonths(repaymentMonths);
  if (cleanAmount <= 0) return 0;
  return Math.ceil(cleanAmount / cleanMonths);
}

/**
 * Adds delta calendar months to a YYYY-MM (or YYYY-MM-DD) string cleanly (handles Dec -> Jan year rollover).
 */
export function addMonthsToYYYYMM(dateOrMonthStr: string, delta: number): string {
  const clean = (dateOrMonthStr || '').slice(0, 7);
  const [y, m] = clean.split('-').map(Number);
  if (!y || !m) return clean;
  const dt = new Date(y, m - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

export function getDefaultEmiStartMonth(takenDateStr?: string, nextMonth = true): string {
  const base =
    takenDateStr && /^\d{4}-\d{2}/.test(takenDateStr)
      ? takenDateStr.slice(0, 7)
      : new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
  return nextMonth ? addMonthsToYYYYMM(base, 1) : base;
}

export function formatYYYYMM(monthStr?: string): string {
  if (!monthStr || !/^\d{4}-\d{2}$/.test(monthStr)) return monthStr || '-';
  const [y, m] = monthStr.split('-').map(Number);
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${names[(m - 1) % 12] || m} ${y}`;
}

export function formatShortDate(dateStr?: string): string {
  if (!dateStr) return '-';
  const clean = dateStr.includes('T')
    ? new Date(dateStr).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    : dateStr.slice(0, 10);
  const [y, m, d] = clean.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(d).padStart(2, '0')} ${names[m - 1]} ${y}`;
}

export function formatEmiScheduleRange(startMonth?: string, months = 1): string {
  if (!startMonth || !/^\d{4}-\d{2}$/.test(startMonth)) return '-';
  if (months <= 1) return formatYYYYMM(startMonth);
  const endMonth = addMonthsToYYYYMM(startMonth, months - 1);
  return `${formatYYYYMM(startMonth)} → ${formatYYYYMM(endMonth)}`;
}

export function getEffectiveTakenDate(adv: AdvanceRequest): string {
  if (adv.takenDate) return adv.takenDate.slice(0, 10);
  const raw = adv.approvedAt || adv.submittedAt;
  if (!raw) return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return raw.includes('T')
    ? new Date(raw).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    : raw.slice(0, 10);
}

export function getEffectiveEmiStartMonth(adv: AdvanceRequest): string {
  if (adv.emiStartMonth && /^\d{4}-\d{2}$/.test(adv.emiStartMonth)) {
    return adv.emiStartMonth;
  }
  return getEffectiveTakenDate(adv).slice(0, 7);
}

export interface AdvanceBalanceSnapshot {
  amount: number;
  repaymentMonths: RepaymentTimeline;
  monthlyInstallment: number;
  paidAmount: number;
  remainingAmount: number;
  installmentsPaid: number;
  installmentsRemaining: number;
}

/**
 * Resolves consistent Paid / Given and Remaining Balance figures across both
 * new (paid_amount/remaining_amount backed) and legacy advance records.
 */
export function getAdvanceBalanceSnapshot(adv: AdvanceRequest): AdvanceBalanceSnapshot {
  const amount = Math.max(0, Number(adv.amount) || 0);
  const repaymentMonths = clampRepaymentMonths(adv.repaymentMonths ?? 1);
  const monthlyInstallment =
    adv.monthlyInstallment && adv.monthlyInstallment > 0
      ? Number(adv.monthlyInstallment)
      : calculateMonthlyEmi(amount, repaymentMonths);

  if (adv.status === 'deducted') {
    return {
      amount,
      repaymentMonths,
      monthlyInstallment,
      paidAmount: amount,
      remainingAmount: 0,
      installmentsPaid: repaymentMonths,
      installmentsRemaining: 0
    };
  }

  if (adv.status === 'rejected') {
    return {
      amount,
      repaymentMonths,
      monthlyInstallment,
      paidAmount: 0,
      remainingAmount: 0,
      installmentsPaid: 0,
      installmentsRemaining: 0
    };
  }

  if (adv.status === 'pending') {
    return {
      amount,
      repaymentMonths,
      monthlyInstallment,
      paidAmount: 0,
      remainingAmount: amount,
      installmentsPaid: 0,
      installmentsRemaining: adv.installmentsRemaining ?? repaymentMonths
    };
  }

  const rawRemInst =
    adv.installmentsRemaining !== undefined && adv.installmentsRemaining !== null
      ? Math.max(0, Math.min(repaymentMonths, Number(adv.installmentsRemaining)))
      : repaymentMonths;

  let paidAmount: number;
  if (adv.paidAmount !== undefined && adv.paidAmount !== null) {
    paidAmount = Math.min(amount, Math.max(0, Number(adv.paidAmount)));
  } else {
    const paidInst = Math.max(0, repaymentMonths - rawRemInst);
    paidAmount = Math.min(amount, paidInst * monthlyInstallment);
  }

  const remainingAmount =
    adv.remainingAmount !== undefined && adv.remainingAmount !== null && adv.paidAmount === undefined
      ? Math.max(0, Math.min(amount, Number(adv.remainingAmount)))
      : Math.max(0, amount - paidAmount);

  const installmentsRemaining =
    remainingAmount <= 0
      ? 0
      : rawRemInst > 0
        ? rawRemInst
        : Math.max(1, Math.min(repaymentMonths, Math.ceil(remainingAmount / Math.max(1, monthlyInstallment))));

  const installmentsPaid = Math.max(0, repaymentMonths - installmentsRemaining);

  return {
    amount,
    repaymentMonths,
    monthlyInstallment,
    paidAmount,
    remainingAmount,
    installmentsPaid,
    installmentsRemaining
  };
}

/**
 * Calculates the exact installment amount to deduct in a payroll run:
 * - Honors emiStartMonth (or takenDate month): returns 0 if payroll month is before start month.
 * - Preserves already-recorded EMI cuts when regenerating an existing payslip (even if the run closed the final EMI).
 * - Caps final installment to remainingAmount so total deductions never overcharge.
 */
export function getNextInstallmentCut(
  adv: AdvanceRequest,
  month?: string,
  existingSlip?: Payslip
): number {
  if (existingSlip) {
    const savedDetail = existingSlip.statutorySnapshot?.advanceDetails?.find(d => d.advanceId === adv.id);
    if (savedDetail && savedDetail.monthlyCut > 0) {
      return savedDetail.monthlyCut;
    }
    if (adv.status === 'deducted' && month && adv.deductedInMonth === month) {
      return Number(adv.monthlyInstallment || adv.amount || 0);
    }
  }

  if (adv.status !== 'approved') return 0;

  // Enforce EMI Start Month (allows backdated advances taken last month to cut in this/selected month!)
  const startMonth = getEffectiveEmiStartMonth(adv);
  if (month && startMonth && /^\d{4}-\d{2}$/.test(startMonth) && month < startMonth) {
    return 0;
  }

  if (!existingSlip && month && adv.lastDeductedMonth === month) return 0;

  const snap = getAdvanceBalanceSnapshot(adv);
  if (snap.remainingAmount <= 0 || snap.installmentsRemaining <= 0) return 0;

  if (snap.installmentsRemaining === 1) {
    return snap.remainingAmount;
  }
  return Math.min(snap.monthlyInstallment, snap.remainingAmount);
}

/**
 * Builds the payslip Advance EMI breakdown record for display on salary slips.
 */
export function buildAdvanceSlipDetail(adv: AdvanceRequest, basicPay: number, deductedNow: number): AdvanceSlipDetail {
  const snap = getAdvanceBalanceSnapshot(adv);
  const totalPaidAfter = Math.min(snap.amount, snap.paidAmount + deductedNow);
  const remainingAfter = Math.max(0, snap.amount - totalPaidAfter);
  const installmentNumber = Math.min(snap.repaymentMonths, snap.installmentsPaid + 1);

  return {
    advanceId: adv.id,
    advanceType: adv.advanceType || 'salary',
    totalAmount: snap.amount,
    repaymentMonths: snap.repaymentMonths,
    installmentNumber,
    monthlyCut: deductedNow,
    totalPaidAfterThisMonth: totalPaidAfter,
    remainingBalanceAfterThisMonth: remainingAfter,
    basicPayBeforeCut: basicPay,
    basicPayAfterCut: Math.max(0, basicPay - deductedNow),
    takenDate: getEffectiveTakenDate(adv),
    emiStartMonth: getEffectiveEmiStartMonth(adv)
  };
}

export interface ResolvedPayrollAdvances {
  totalCut: number;
  deductionsToDecrement: { id: string; amount: number }[];
  advanceDetails: AdvanceSlipDetail[];
  deductionItems: { nameKey: string; amount: number }[];
}

/**
 * Shared payroll resolver used by both single-slip generation and bulk payroll runs.
 */
export function resolveAdvancesForPayroll(
  advances: AdvanceRequest[],
  month: string,
  basicPay: number,
  existingSlip?: Payslip
): ResolvedPayrollAdvances {
  let totalCut = 0;
  const deductionsToDecrement: { id: string; amount: number }[] = [];
  const advanceDetails: AdvanceSlipDetail[] = [];
  const deductionItems: { nameKey: string; amount: number }[] = [];

  for (const adv of advances || []) {
    const savedDetail = existingSlip?.statutorySnapshot?.advanceDetails?.find(d => d.advanceId === adv.id);
    const cut = getNextInstallmentCut(adv, month, existingSlip);
    if (cut <= 0) continue;

    totalCut += cut;
    deductionItems.push({
      nameKey: adv.advanceType === 'medical' ? 'advanceInstallment_medical' : 'advanceInstallment_salary',
      amount: cut
    });

    if (savedDetail) {
      advanceDetails.push({
        ...savedDetail,
        takenDate: savedDetail.takenDate || getEffectiveTakenDate(adv),
        emiStartMonth: savedDetail.emiStartMonth || getEffectiveEmiStartMonth(adv),
        basicPayBeforeCut: basicPay,
        basicPayAfterCut: Math.max(0, basicPay - cut)
      });
    } else {
      advanceDetails.push(buildAdvanceSlipDetail(adv, basicPay, cut));
      if (!existingSlip && adv.lastDeductedMonth !== month) {
        deductionsToDecrement.push({ id: adv.id, amount: cut });
      } else if (existingSlip && adv.status === 'approved' && adv.lastDeductedMonth !== month && adv.deductedInMonth !== month) {
        deductionsToDecrement.push({ id: adv.id, amount: cut });
      }
    }
  }

  return {
    totalCut,
    deductionsToDecrement,
    advanceDetails,
    deductionItems
  };
}

export interface BasicSalaryCutPreview {
  basicSalary: number;
  monthlyCut: number;
  basicAfterCut: number;
  percentOfBasic: number;
  exceedsBasic: boolean;
}

export function computeBasicSalaryImpact(
  basicSalary: number | undefined,
  amount: number,
  repaymentMonths: number
): BasicSalaryCutPreview {
  const cleanBasic = Math.max(0, Number(basicSalary) || 0);
  const monthlyCut = calculateMonthlyEmi(amount, repaymentMonths);
  const basicAfterCut = Math.max(0, cleanBasic - monthlyCut);
  const percentOfBasic = cleanBasic > 0 ? Math.round((monthlyCut / cleanBasic) * 100) : 0;
  return {
    basicSalary: cleanBasic,
    monthlyCut,
    basicAfterCut,
    percentOfBasic,
    exceedsBasic: cleanBasic > 0 && monthlyCut > cleanBasic
  };
}
