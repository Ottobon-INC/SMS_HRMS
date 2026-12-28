import { supabase } from '../supabase-client';
import { DB_TABLES } from '../../core/database.tables';
import { Employee, Payslip, AdvanceSlipDetail } from '../../types';
import { decrementInstallment } from './advance-service';
import { fetchPayrollConfig, PayrollConfig } from './payroll-config-service';
import { computeAttendanceStats } from '../utils/attendance-stats';
import { buildAdvanceSlipDetail, resolveAdvancesForPayroll } from '../utils/advance-calculator';
import { calculateApprovedMonthlyOvertime } from '../../shared/utils/date-format';

export function getTieredAllowances(basicSalary: number, config: PayrollConfig) {
  const tiers = config.payroll_tiers || [];

  // Find the first tier where basicSalary falls within [minSalary, maxSalary]
  const matchedTier = tiers.find(t => basicSalary >= t.minSalary && basicSalary <= t.maxSalary);

  if (matchedTier) {
    return {
      hra: matchedTier.hra,
      ma: matchedTier.ma,
      ca: matchedTier.ca,
    };
  }

  // Fallback to Tier 1 logic if no tier matches, or if tiers are empty
  return {
    hra: 2000,
    ma: 1500,
    ca: 1000,
  };
}

export async function savePayslipToSupabase(empId: string, payslip: Payslip): Promise<void> {
  let totalDeductions = payslip.deductions.reduce((sum, d) => sum + d.amount, 0);

  // Only add advanceMoneyAmount to totalDeductions if it's NOT already in the deductions array.
  // This preserves backwards compatibility with older payslips.
  const hasAdvanceInDeductions = payslip.deductions.some(d => d.nameKey.startsWith('advanceInstallment'));
  if (payslip.advanceMoneyTaken && payslip.advanceMoneyAmount && !hasAdvanceInDeductions) {
    totalDeductions += payslip.advanceMoneyAmount;
  }

  const netPay = Math.max(0, payslip.basicPay +
    payslip.allowances.reduce((sum, a) => sum + a.amount, 0) -
    totalDeductions);

  if (typeof window !== 'undefined') {
    const token = localStorage.getItem('hrms_auth_token');
    if (token) {
      try {
        const res = await fetch('/api/hrms/payroll/payslip', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ empId, payslip })
        });
        if (res.ok) {
          return;
        }
        const errJson = await res.json().catch(() => ({}));
        if (res.status === 401 || res.status === 403) {
          throw new Error(errJson.error || 'Unauthorized');
        }
        if (res.status === 500 && errJson.details) {
          throw new Error(errJson.error || errJson.details);
        }
      } catch (apiErr: any) {
        if (apiErr?.message && !String(apiErr.message).includes('Failed to fetch')) {
          throw apiErr;
        }
      }
    }
  }

  const { data: existing } = await supabase
    .from(DB_TABLES.PAYROLL)
    .select('id')
    .eq('employee_id', empId)
    .eq('month', payslip.month)
    .maybeSingle();

  const payload = {
    employee_id: empId,
    month: payslip.month,
    basic_pay: payslip.basicPay,
    allowances: payslip.allowances,
    deductions: payslip.deductions,
    net_pay: netPay,
    advance_money_taken: payslip.advanceMoneyTaken || false,
    advance_money_amount: payslip.advanceMoneyAmount || 0,
    working_days: payslip.workingDays ?? null,
    days_present: payslip.daysPresent ?? null,
    leaves_taken: payslip.leavesTaken ?? null,
    is_manually_edited: Boolean(payslip.isManuallyEdited),
    statutory_snapshot: payslip.statutorySnapshot || {},
    custom_fields: Array.isArray(payslip.customFields) ? payslip.customFields : []
  };

  if (existing) {
    const { error } = await supabase
      .from(DB_TABLES.PAYROLL)
      .update(payload)
      .eq('id', existing.id);
    if (error) throw error;
  } else {
    const { error } = await supabase
      .from(DB_TABLES.PAYROLL)
      .insert([payload]);
    if (error) throw error;
  }
}

/**
 * Deletes a generated payslip (by empId + month or payslipId) and automatically
 * rolls back any Advance EMI installments that were deducted in that payslip.
 */
export async function deletePayslipFromSupabase(params: {
  empId?: string;
  month?: string;
  payslipId?: string;
}): Promise<void> {
  try {
    let query = supabase.from(DB_TABLES.PAYROLL).select('*');
    if (params.payslipId && /^[0-9a-f-]{36}$/i.test(params.payslipId)) {
      query = query.eq('id', params.payslipId);
    } else if (params.empId && params.month) {
      query = query.eq('employee_id', params.empId).eq('month', params.month);
    } else {
      throw new Error('empId and month are required to delete payslip');
    }

    const { data: existingSlip, error: fetchErr } = await query.maybeSingle();
    if (fetchErr) throw fetchErr;
    if (!existingSlip) return;

    const slipMonth = existingSlip.month;
    const advDetails = existingSlip?.statutory_snapshot?.advanceDetails;
    if (Array.isArray(advDetails) && advDetails.length > 0) {
      for (const det of advDetails) {
        if (!det?.advanceId || !det?.monthlyCut) continue;
        const { data: adv } = await supabase
          .from(DB_TABLES.ADVANCE_REQUESTS)
          .select('*')
          .eq('id', det.advanceId)
          .maybeSingle();
        if (!adv) continue;

        const cut = Math.max(0, Number(det.monthlyCut) || 0);
        const totalAmt = Math.max(0, Number(adv.amount) || 0);
        const totalMonths = Math.max(1, Number(adv.repayment_months) || 1);
        const newPaid = Math.max(0, Number(adv.paid_amount ?? 0) - cut);
        const newRem = Math.min(totalAmt, Math.max(0, totalAmt - newPaid));
        const newRemInst = newRem <= 0 ? 0 : Math.min(totalMonths, Number(adv.installments_remaining ?? 0) + 1);
        const newStatus = newRem <= 0 ? 'deducted' : 'approved';

        const rbPayload = {
          paid_amount: newPaid,
          remaining_amount: newRem,
          installments_remaining: newRemInst,
          status: newStatus,
          ...(adv.last_deducted_month === slipMonth ? { last_deducted_month: null } : {}),
          ...(adv.deducted_in_month === slipMonth && newRem > 0 ? { deducted_in_month: null } : {})
        };

        const rb = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).update(rbPayload).eq('id', adv.id);
        if (rb.error) {
          const { paid_amount, remaining_amount, last_deducted_month, ...legacyRb } = rbPayload;
          await supabase.from(DB_TABLES.ADVANCE_REQUESTS).update(legacyRb).eq('id', adv.id);
        }
      }
    }

    const { error: delErr } = await supabase
      .from(DB_TABLES.PAYROLL)
      .delete()
      .eq('id', existingSlip.id);
    if (delErr) throw delErr;
    return;
  } catch (directErr: any) {
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('hrms_auth_token');
      if (token) {
        const res = await fetch('/api/hrms/payroll/payslip', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify(params)
        }).catch(() => null);
        if (res && res.ok) return;
        const errJson = res ? await res.json().catch(() => ({})) : {};
        if (errJson?.error) {
          throw new Error(errJson.error);
        }
      }
    }
    throw directErr;
  }
}

export async function runBulkPayrollForMonth(employees: Employee[], month: string): Promise<void> {
  if (!Array.isArray(employees) || !month) {
    console.warn("runBulkPayrollForMonth called with invalid arguments", { employees, month });
    return;
  }
  // Fetch dynamic config from DB (or use defaults on failure)
  const config = await fetchPayrollConfig();

  for (const emp of employees) {
    if (emp.role === 'admin') continue;
    const basic = emp.basicSalary;

    // Use dynamic tiered allowances per policy based on basic salary
    const tier = getTieredAllowances(basic, config);
    const otSummary = calculateApprovedMonthlyOvertime(
      emp.overtimeRequests || [],
      basic,
      month,
      config.overtime_multiplier,
      config.overtime_effective_month,
      {
        attendanceRecords: emp.attendanceRecords || [],
        leaveRequests: emp.leaveRequests || [],
        shifts: emp.shifts || [],
      }
    );
    const allowances = [
      { nameKey: 'hra', amount: tier.hra },
      { nameKey: 'medicalAllow', amount: tier.ma },
      { nameKey: 'conveyanceAllow', amount: tier.ca },
      ...(otSummary.totalPay > 0 ? [{ nameKey: 'overtimePay', amount: otSummary.totalPay }] : [])
    ];

    const deductions: { nameKey: string; amount: number }[] = [
      { nameKey: 'providentFund', amount: Math.round(basic * (config.pf_percent / 100)) },
      { nameKey: 'professionalTax', amount: config.professional_tax }
    ];

    const stats = computeAttendanceStats(month, emp.attendanceRecords || [], emp.leaveRequests || [], emp.joiningDate, emp.missedPunchRequests || [], emp.shifts || []);
    const dailyPay = stats.workingDays > 0 ? (basic / stats.workingDays) : 0;

    const existingPayslip = (emp.payslips || []).find(p => p.month === month);
    if (existingPayslip?.isManuallyEdited) {
      continue; // Preserve admin manual overrides during bulk runs
    }

    const resolvedAdv = resolveAdvancesForPayroll(emp.advanceRequests || [], month, basic, existingPayslip);

    if (existingPayslip) {
      const existingLop = (existingPayslip.deductions || []).find(d => d.nameKey === 'lossOfPay')?.amount ?? 0;
      const expectedLop = stats.lopDays > 0 ? Math.round(stats.lopDays * 1 * dailyPay) : 0;
      const existingAbsent = (existingPayslip.deductions || []).find(d => d.nameKey === 'absentPenalty')?.amount ?? 0;
      const expectedAbsent = stats.absentDays > 0 ? Math.round(stats.absentDays * 2 * dailyPay) : 0;
      const existingMissed = (existingPayslip.deductions || []).find(d => d.nameKey === 'missedPunchPenalty')?.amount ?? 0;
      const expectedMissed = (stats.missedPunchPenaltyHalfDays || 0) > 0 ? Math.round(stats.missedPunchPenaltyHalfDays * 0.5 * dailyPay) : 0;
      const existingHalfDay = (existingPayslip.deductions || []).find(d => d.nameKey === 'halfDayPenalty')?.amount ?? 0;
      const expectedHalfDay = (stats.halfDayPenaltyDays || 0) > 0 ? Math.round(stats.halfDayPenaltyDays * 0.5 * dailyPay) : 0;
      const existingAdvAmount = existingPayslip.advanceMoneyTaken ? Number(existingPayslip.advanceMoneyAmount || 0) : 0;
      const existingOvertimePay = (existingPayslip.allowances || []).find(a => a.nameKey === 'overtimePay')?.amount ?? 0;

      const isOutOfSync =
        existingPayslip.workingDays !== stats.workingDays ||
        existingPayslip.daysPresent !== stats.daysPresent ||
        existingPayslip.paidLeaves !== stats.paidLeaves ||
        existingPayslip.lopDays !== stats.lopDays ||
        existingPayslip.absentDays !== stats.absentDays ||
        existingPayslip.halfDays !== stats.halfDays ||
        existingLop !== expectedLop ||
        existingAbsent !== expectedAbsent ||
        existingMissed !== expectedMissed ||
        existingHalfDay !== expectedHalfDay ||
        existingAdvAmount !== resolvedAdv.totalCut ||
        existingOvertimePay !== otSummary.totalPay;

      if (!isOutOfSync) {
        continue; // Payslip is already fully up-to-date
      }
      console.log(`Updating out-of-sync payslip for ${emp.name} (${month})`);
    }
    // Installment-based advance deduction (Amount ÷ Months, capped to remaining balance)
    const advanceInstallmentTotal = resolvedAdv.totalCut;
    const deductedAdvances = resolvedAdv.deductionsToDecrement;
    const advanceDetails: AdvanceSlipDetail[] = resolvedAdv.advanceDetails;
    deductions.push(...resolvedAdv.deductionItems);

    // Loss of Pay (LOP) deduction: 1 day salary cut per approved LOP day
    if (stats.lopDays > 0) {
      deductions.push({
        nameKey: 'lossOfPay',
        amount: Math.round(stats.lopDays * 1 * dailyPay)
      });
    }

    // Absent Penalty deduction: 2 days salary cut per unapproved absent day
    if (stats.absentDays > 0) {
      deductions.push({
        nameKey: 'absentPenalty',
        amount: Math.round(stats.absentDays * 2 * dailyPay)
      });
    }

    // Missed Punch Penalty deduction: 0.5 day cut per penalty occurrence (#3, #6+)
    if ((stats.missedPunchPenaltyHalfDays || 0) > 0) {
      deductions.push({
        nameKey: 'missedPunchPenalty',
        amount: Math.round(stats.missedPunchPenaltyHalfDays * 0.5 * dailyPay)
      });
    }

    // Explicit Non-Mispunch Half-Day Cut: 0.5 day cut per half-day
    if ((stats.halfDayPenaltyDays || 0) > 0) {
      deductions.push({
        nameKey: 'halfDayPenalty',
        amount: Math.round(stats.halfDayPenaltyDays * 0.5 * dailyPay)
      });
    }

    const payslip: Payslip = {
      id: `PS-${emp.id}-${month}`,
      month,
      basicPay: basic,
      allowances,
      deductions,
      advanceMoneyTaken: advanceInstallmentTotal > 0,
      advanceMoneyAmount: advanceInstallmentTotal,
      workingDays: stats.workingDays,
      daysPresent: stats.daysPresent,
      leavesTaken: stats.leavesTaken,
      paidLeaves: stats.paidLeaves,
      lopDays: stats.lopDays,
      absentDays: stats.absentDays,
      halfDays: stats.halfDays,
      isManuallyEdited: false,
      customFields: existingPayslip?.customFields || [],
      statutorySnapshot: {
        panNo: emp.panNo || '',
        pfUan: emp.pfUan || '',
        esiNo: emp.esiNo || '',
        bankDetails: emp.bankDetails,
        customFields: emp.customPayrollFields || [],
        advanceDetails,
        overtimeDetails: otSummary.details,
        totalOvertimeHours: otSummary.totalHours,
        totalOvertimePay: otSummary.totalPay,
      }
    };

    await savePayslipToSupabase(emp.id, payslip);

    // Decrement installments counter & update paid/remaining balance for newly deducted advances
    for (const item of deductedAdvances) {
      await decrementInstallment(item.id, month, item.amount);
    }
  }
}
