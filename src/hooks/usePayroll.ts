import { Employee, Payslip, AdvanceRequest, StatutorySnapshot, AdvanceSlipDetail, MissedPunchRequest, DutyRosterShift, OvertimeRequest } from '../types';
import * as payrollService from '../lib/services/payroll-service';
import { decrementInstallment } from '../lib/services/advance-service';
import { fetchPayrollConfig } from '../lib/services/payroll-config-service';
import { computeAttendanceStats } from '../lib/utils/attendance-stats';
import { buildAdvanceSlipDetail, resolveAdvancesForPayroll } from '../lib/utils/advance-calculator';
import { calculateApprovedMonthlyOvertime } from '../shared/utils/date-format';
import { AttendanceRecord, LeaveRequest } from '../types';

export function usePayroll(isLocalMode: boolean, loadData: () => Promise<void>) {
  const runBulkPayroll = async (employees: Employee[], month: string) => {
    if (isLocalMode) {
      alert("Payroll generation requires an online database connection.");
      return;
    }
    await payrollService.runBulkPayrollForMonth(employees, month);
    await loadData();
  };

  const updatePayslip = async (empId: string, payslip: Payslip) => {
    if (isLocalMode) {
      alert("Payslip updates require an online database connection.");
      return;
    }
    await payrollService.savePayslipToSupabase(empId, payslip);
    await loadData();
  };

  const deletePayslip = async (empId: string, month: string, payslipId?: string) => {
    if (isLocalMode) {
      alert("Payslip deletion requires an online database connection.");
      return;
    }
    await payrollService.deletePayslipFromSupabase({ empId, month, payslipId });
    await loadData();
  };

  /**
   * Generates a single payslip for a specific employee and month.
   * Uses installment-based advance deduction.
   * approvedAdvances now includes repaymentMonths, monthlyInstallment, installmentsRemaining.
   */
  const generateSinglePayslip = async (
    empId: string,
    month: string,
    basicPay: number,
    hasExisting: boolean,
    approvedAdvances: AdvanceRequest[],
    attendanceRecords: AttendanceRecord[],
    leaveRequests: LeaveRequest[],
    joiningDate?: string,
    missedPunchRequests?: MissedPunchRequest[],
    statutorySnapshot?: StatutorySnapshot,
    existingPayslip?: Payslip,
    shifts?: DutyRosterShift[],
    overtimeRequests?: OvertimeRequest[]
  ) => {
    if (isLocalMode) {
      alert("Payslip updates require an online database connection.");
      return;
    }

    if (hasExisting) {
      const confirmOverride = window.confirm(
        "A payslip already exists for this month. Generating a new one will overwrite any custom edits. Do you want to proceed?"
      );
      if (!confirmOverride) return;
    }

    // Fetch dynamic config from DB (or use defaults on failure)
    const config = await fetchPayrollConfig();

    const tier = payrollService.getTieredAllowances(basicPay, config);
    const hraAmt = tier.hra;
    const medAmt = tier.ma;
    const convAmt = tier.ca;
    const pfAmt = Math.round(basicPay * (config.pf_percent / 100));
    const profTax = config.professional_tax;

    const resolvedAdv = resolveAdvancesForPayroll(approvedAdvances, month, basicPay, existingPayslip);
    const advanceInstallmentTotal = resolvedAdv.totalCut;
    const deductedAdvances = resolvedAdv.deductionsToDecrement;
    const advanceDetails: AdvanceSlipDetail[] = resolvedAdv.advanceDetails;

    const deductionsArr: { nameKey: string; amount: number }[] = [
      { nameKey: 'providentFund', amount: pfAmt },
      { nameKey: 'professionalTax', amount: profTax },
      ...resolvedAdv.deductionItems
    ];

    const stats = computeAttendanceStats(month, attendanceRecords, leaveRequests, joiningDate, missedPunchRequests, shifts);
    const dailyPay = stats.workingDays > 0 ? (basicPay / stats.workingDays) : 0;

    // Loss of Pay (LOP) deduction: 1 day salary cut per approved LOP day
    if (stats.lopDays > 0) {
      deductionsArr.push({
        nameKey: 'lossOfPay',
        amount: Math.round(stats.lopDays * 1 * dailyPay)
      });
    }

    // Absent Penalty deduction: 2 days salary cut per unapproved absent day
    if (stats.absentDays > 0) {
      deductionsArr.push({
        nameKey: 'absentPenalty',
        amount: Math.round(stats.absentDays * 2 * dailyPay)
      });
    }

    // Missed Punch Penalty deduction: 0.5 day cut per penalty occurrence (#3, #6+)
    if ((stats.missedPunchPenaltyHalfDays || 0) > 0) {
      deductionsArr.push({
        nameKey: 'missedPunchPenalty',
        amount: Math.round(stats.missedPunchPenaltyHalfDays * 0.5 * dailyPay)
      });
    }

    // Explicit Non-Mispunch Half-Day Cut: 0.5 day cut per half-day
    if ((stats.halfDayPenaltyDays || 0) > 0) {
      deductionsArr.push({
        nameKey: 'halfDayPenalty',
        amount: Math.round(stats.halfDayPenaltyDays * 0.5 * dailyPay)
      });
    }

    const otSummary = calculateApprovedMonthlyOvertime(
      overtimeRequests || [],
      basicPay,
      month,
      config.overtime_multiplier,
      config.overtime_effective_month,
      { attendanceRecords, leaveRequests, shifts }
    );

    const allowancesArr: { nameKey: string; amount: number }[] = [
      { nameKey: 'hra', amount: hraAmt },
      { nameKey: 'medicalAllow', amount: medAmt },
      { nameKey: 'conveyanceAllow', amount: convAmt },
    ];
    if (otSummary.totalPay > 0) {
      allowancesArr.push({ nameKey: 'overtimePay', amount: otSummary.totalPay });
    }

    const payslip: Payslip = {
      id: `PS-${empId}-${month}`,
      month,
      basicPay,
      allowances: allowancesArr,
      deductions: deductionsArr,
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
      customFields: [],
      statutorySnapshot: {
        ...(statutorySnapshot || {}),
        advanceDetails,
        overtimeDetails: otSummary.details,
        totalOvertimeHours: otSummary.totalHours,
        totalOvertimePay: otSummary.totalPay,
      }
    };

    await payrollService.savePayslipToSupabase(empId, payslip);

    // Decrement installments counter & update paid/remaining balance for undeducted advances
    for (const item of deductedAdvances) {
      await decrementInstallment(item.id, month, item.amount);
    }

    await loadData();
  };

  return {
    runBulkPayroll,
    updatePayslip,
    deletePayslip,
    generateSinglePayslip
  };
}
