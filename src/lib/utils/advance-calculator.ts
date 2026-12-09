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
 * - Never retroactively deducts an advance approved/submitted in a later month.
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

  // Prevent deducting a future-month advance on a historical month payslip
  const originMonth = (adv.approvedAt || adv.submittedAt || '').slice(0, 7);
  if (month && originMonth && /^\d{4}-\d{2}$/.test(originMonth) && month < originMonth) {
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
    basicPayAfterCut: Math.max(0, basicPay - deductedNow)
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
        basicPayBeforeCut: basicPay,
        basicPayAfterCut: Math.max(0, basicPay - cut)
      });
    } else {
      advanceDetails.push(buildAdvanceSlipDetail(adv, basicPay, cut));
      if (!existingSlip && adv.lastDeductedMonth !== month) {
        deductionsToDecrement.push({ id: adv.id, amount: cut });
      } else if (existingSlip && adv.status === 'approved' && adv.lastDeductedMonth !== month && adv.deductedInMonth !== month) {
        // Newly approved advance added to an existing un-edited slip via bulk/regenerate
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
