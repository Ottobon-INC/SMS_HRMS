import React, { useEffect, useState } from 'react';
import { Check, Edit2, Save, X, Printer, Plus, Trash2, RefreshCcw } from 'lucide-react';
import { Language, Payslip, Allowance, Deduction, BankDetails, AttendanceRecord, LeaveRequest, CustomPayrollField, StatutorySnapshot, OvertimeRequest } from '../types';
import { translations } from '../translations';
import { numberToWords, formatMonth } from '../lib/utils';
import { computeAttendanceStats } from '../lib/utils/attendance-stats';
import { formatShortDate, formatYYYYMM } from '../lib/utils/advance-calculator';
import { fetchPayrollConfig, PayrollConfig, defaultPayrollConfig } from '../lib/services/payroll-config-service';
import { calculateApprovedMonthlyOvertime, isOvertimeEffectiveForMonthOrDate } from '../shared/utils/date-format';
import SmsLogo from './SmsLogo';

const STANDARD_ALLOWANCE_KEYS = ['hra', 'medicalAllow', 'conveyanceAllow', 'specialAllow', 'overtimePay'];
const STANDARD_DEDUCTION_KEYS = [
  'providentFund',
  'professionalTax',
  'esiContribution',
  'incomeTax',
  'lossOfPay',
  'absentPenalty',
  'missedPunchPenalty',
  'halfDayPenalty',
  'advanceInstallment',
  'advanceInstallment_salary',
  'advanceInstallment_medical'
];

interface PayrollModuleProps {
  language: Language;
  payslips: Payslip[];
  employeeName?: string;
  employeeId?: string;
  employeeEmail?: string;
  employeeDesignation?: string;
  employeeJoiningDate?: string;
  employeeExperience?: number;
  employeeBankDetails?: BankDetails;
  employeePanNo?: string;
  employeePfUan?: string;
  employeeEsiNo?: string;
  employeeCustomFields?: CustomPayrollField[];
  onUpdatePayslip?: (updatedSlip: Payslip) => void | Promise<void>;
  onDeletePayslip?: (slip: Payslip) => void | Promise<void>;
  onUpdateBankDetails?: (details: BankDetails) => void | Promise<void>;
  onUpdatePayrollProfile?: (updates: {
    bankDetails: BankDetails;
    panNo: string;
    pfUan: string;
    esiNo: string;
    customPayrollFields: CustomPayrollField[];
  }) => void | Promise<void>;
  attendanceRecords?: AttendanceRecord[];
  leaveRequests?: LeaveRequest[];
  missedPunchRequests?: import('../types').MissedPunchRequest[];
  shifts?: import('../types').DutyRosterShift[];
  overtimeRequests?: OvertimeRequest[];
}

export default function PayrollModule({
  language,
  payslips,
  employeeName = 'Ravi Kumar',
  employeeId = 'EMP-2026-089',
  employeeEmail = 'employee@example.com',
  employeeDesignation = 'Software Engineer',
  employeeJoiningDate,
  employeeExperience,
  employeeBankDetails,
  employeePanNo = '',
  employeePfUan = '',
  employeeEsiNo = '',
  employeeCustomFields = [],
  onUpdatePayslip,
  onDeletePayslip,
  onUpdateBankDetails,
  onUpdatePayrollProfile,
  attendanceRecords = [],
  leaveRequests = [],
  missedPunchRequests = [],
  shifts = [],
  overtimeRequests = []
}: PayrollModuleProps) {
  const t = translations[language];
  const [otPolicyConfig, setOtPolicyConfig] = useState<PayrollConfig>(defaultPayrollConfig);

  useEffect(() => {
    fetchPayrollConfig().then(setOtPolicyConfig).catch(() => {});
  }, []);

  // Sort payslips reverse chronologically (latest month first, e.g. 2026-10, 2026-09...)
  const sortedPayslips = React.useMemo(() => {
    return [...payslips].sort((a, b) => (b.month || '').localeCompare(a.month || ''));
  }, [payslips]);

  // Selected payslip state - defaults to the latest month's payslip
  const [selectedSlipId, setSelectedSlipId] = useState(sortedPayslips[0]?.id || '');

  // Keep selectedSlipId synchronized when sortedPayslips change (e.g. employee switch or regeneration)
  React.useEffect(() => {
    if (sortedPayslips.length > 0) {
      const exists = sortedPayslips.some(p => p.id === selectedSlipId);
      if (!exists) {
        setSelectedSlipId(sortedPayslips[0].id);
      }
    }
  }, [sortedPayslips, selectedSlipId]);

  // Editing state
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeletingSlip, setIsDeletingSlip] = useState(false);
  const [draftBasicPay, setDraftBasicPay] = useState<number>(0);
  const [draftAllowances, setDraftAllowances] = useState<Allowance[]>([]);
  const [draftDeductions, setDraftDeductions] = useState<Deduction[]>([]);
  const [draftAdvanceTaken, setDraftAdvanceTaken] = useState<boolean>(false);
  const [draftAdvanceAmount, setDraftAdvanceAmount] = useState<number>(0);

  const [draftWorkingDays, setDraftWorkingDays] = useState<number>(0);
  const [draftDaysPresent, setDraftDaysPresent] = useState<number>(0);
  const [draftLeavesTaken, setDraftLeavesTaken] = useState<number>(0);

  const [draftBankAccountNo, setDraftBankAccountNo] = useState<string>('');
  const [draftBankName, setDraftBankName] = useState<string>('');
  const [draftBankIfsc, setDraftBankIfsc] = useState<string>('');
  const [draftBankAccountType, setDraftBankAccountType] = useState<string>('savings');
  const [draftPanNo, setDraftPanNo] = useState<string>('');
  const [draftPfUan, setDraftPfUan] = useState<string>('');
  const [draftEsiNo, setDraftEsiNo] = useState<string>('');
  const [draftCustomFields, setDraftCustomFields] = useState<CustomPayrollField[]>([]);

  const activeSlip = sortedPayslips.find(p => p.id === selectedSlipId) || sortedPayslips[0];

  if (!activeSlip) {
    return (
      <div className="bg-white rounded-2xl p-8 text-center text-slate-500 shadow-sm border border-slate-100">
        {t.noData}
      </div>
    );
  }

  // --- Resolved Bank, Statutory & Custom Fields (Employee Master + Payslip Snapshot) ---
  const snap = activeSlip.statutorySnapshot;
  const displayBankDetails: BankDetails | undefined = (
    employeeBankDetails && (employeeBankDetails.bankName || employeeBankDetails.accountNumber || employeeBankDetails.ifsc)
  ) ? employeeBankDetails : snap?.bankDetails;
  const displayPanNo = (employeePanNo || snap?.panNo || '').trim();
  const displayPfUan = (employeePfUan || snap?.pfUan || '').trim();
  const displayEsiNo = (employeeEsiNo || snap?.esiNo || '').trim();

  const mergedCustomFieldsMap = new Map<string, CustomPayrollField>();
  [...(snap?.customFields || []), ...(employeeCustomFields || []), ...(activeSlip.customFields || [])].forEach(cf => {
    if (cf && (cf.label?.trim() || cf.value?.trim())) {
      const key = (cf.label || cf.id).trim().toLowerCase();
      mergedCustomFieldsMap.set(key, { id: cf.id, label: cf.label.trim(), value: cf.value.trim() });
    }
  });
  const displayCustomFields = Array.from(mergedCustomFieldsMap.values());

  // --- Computed Stats vs Manual Overrides ---
  const stats = computeAttendanceStats(activeSlip.month, attendanceRecords, leaveRequests, employeeJoiningDate, missedPunchRequests, shifts);
  const useManualStats = Boolean(activeSlip.isManuallyEdited);

  let displayWorkingDays = useManualStats
    ? (activeSlip.workingDays ?? stats.workingDays ?? 30)
    : (stats.workingDays || activeSlip.workingDays || 30);
  let displayDaysPresent = useManualStats
    ? (activeSlip.daysPresent ?? 0)
    : (stats.hasData ? stats.daysPresent : (activeSlip.daysPresent ?? 0));
  let displayLeavesTaken = useManualStats
    ? (activeSlip.leavesTaken ?? 0)
    : (stats.hasData ? stats.leavesTaken : (activeSlip.leavesTaken ?? 0));
  let displayPaidLeaves = stats.hasData ? stats.paidLeaves : (activeSlip.paidLeaves ?? 0);
  let displayLopDays = stats.hasData ? stats.lopDays : (activeSlip.lopDays ?? 0);
  let displayAbsentDays = stats.hasData ? stats.absentDays : (activeSlip.absentDays ?? 0);
  const hasAttendanceData = stats.hasData;

  // Formatting helpers
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0
    }).format(amount);
  };

  // Math Calculations (Live/Draft vs Standard)
  const basicPayValue = isEditing ? draftBasicPay : activeSlip.basicPay;
  const otEffectiveFrom = otPolicyConfig.overtime_effective_month;
  const otSummary = calculateApprovedMonthlyOvertime(
    overtimeRequests,
    basicPayValue,
    activeSlip.month,
    otPolicyConfig.overtime_multiplier,
    otEffectiveFrom,
    { attendanceRecords, leaveRequests, shifts }
  );
  const isOtMonthActive = isOvertimeEffectiveForMonthOrDate(activeSlip.month, otEffectiveFrom);
  const snapshotOtDetails = isOtMonthActive ? (activeSlip.statutorySnapshot?.overtimeDetails || []) : [];
  const displayOtDetails = otSummary.details.length > 0 ? otSummary.details : snapshotOtDetails;
  const displayOtHours = otSummary.totalHours > 0
    ? otSummary.totalHours
    : (isOtMonthActive ? (activeSlip.statutorySnapshot?.totalOvertimeHours || 0) : 0);
  const displayOtPay = otSummary.totalPay > 0
    ? otSummary.totalPay
    : (isOtMonthActive ? (activeSlip.statutorySnapshot?.totalOvertimePay || 0) : 0);

  let allowancesList: Allowance[] = isEditing ? draftAllowances : [...activeSlip.allowances];
  if (!isEditing && !activeSlip.isManuallyEdited) {
    if (!isOtMonthActive) {
      allowancesList = allowancesList.filter(a => a.nameKey !== 'overtimePay');
    } else if (overtimeRequests.length > 0 || otSummary.totalPay > 0) {
      allowancesList = allowancesList.filter(a => a.nameKey !== 'overtimePay');
      if (otSummary.totalPay > 0) {
        allowancesList.push({ nameKey: 'overtimePay', amount: otSummary.totalPay });
      }
    }
  }
  const baseDeductionsList = isEditing ? draftDeductions : activeSlip.deductions.filter(d => d.nameKey !== 'incomeTax');

  // Daily pay rate
  const dailyPay = displayWorkingDays > 0 ? (basicPayValue / displayWorkingDays) : 0;
  const liveLopDeduction = displayLopDays > 0 ? Math.round(displayLopDays * 1 * dailyPay) : 0;
  const liveAbsentDeduction = displayAbsentDays > 0 ? Math.round(displayAbsentDays * 2 * dailyPay) : 0;
  const liveMissedPunchDeduction = (stats.missedPunchPenaltyHalfDays || 0) > 0
    ? Math.round(stats.missedPunchPenaltyHalfDays * 0.5 * dailyPay)
    : 0;
  const liveHalfDayDeduction = (stats.halfDayPenaltyDays || 0) > 0
    ? Math.round(stats.halfDayPenaltyDays * 0.5 * dailyPay)
    : 0;

  // Build active deductions list: keep LOP, Absent, Missed Punch, and Half-Day cuts cleanly separated unless manually edited
  let deductionsList: Deduction[] = [...baseDeductionsList];
  if (!isEditing && !activeSlip.isManuallyEdited && stats.hasData) {
    deductionsList = deductionsList.filter(
      d => d.nameKey !== 'lossOfPay' && d.nameKey !== 'absentPenalty' && d.nameKey !== 'missedPunchPenalty' && d.nameKey !== 'halfDayPenalty'
    );
    if (liveLopDeduction > 0) {
      deductionsList.push({ nameKey: 'lossOfPay', amount: liveLopDeduction });
    }
    if (liveAbsentDeduction > 0) {
      deductionsList.push({ nameKey: 'absentPenalty', amount: liveAbsentDeduction });
    }
    if (liveMissedPunchDeduction > 0) {
      deductionsList.push({ nameKey: 'missedPunchPenalty', amount: liveMissedPunchDeduction });
    }
    if (liveHalfDayDeduction > 0) {
      deductionsList.push({ nameKey: 'halfDayPenalty', amount: liveHalfDayDeduction });
    }
  }

  const advanceTaken = isEditing ? draftAdvanceTaken : activeSlip.advanceMoneyTaken;
  const advanceAmount = isEditing ? (draftAdvanceTaken ? draftAdvanceAmount : 0) : (activeSlip.advanceMoneyTaken ? activeSlip.advanceMoneyAmount || 0 : 0);

  const totalEarnings = basicPayValue + allowancesList.reduce((acc, a) => acc + a.amount, 0);
  const hasAdvanceInDeductions = deductionsList.some(d => d.nameKey.startsWith('advanceInstallment'));
  const totalDeductions = deductionsList.reduce((acc, d) => acc + d.amount, 0) + (hasAdvanceInDeductions ? 0 : advanceAmount);
  const netPay = Math.max(0, totalEarnings - totalDeductions);

  // Advance Eligibility
  let isEligibleForAdvance = false;
  if (employeeExperience && employeeExperience >= 1) {
    isEligibleForAdvance = true;
  } else if (employeeJoiningDate) {
    const joinDate = new Date(employeeJoiningDate);
    const oneYearAgo = new Date();
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
    isEligibleForAdvance = joinDate <= oneYearAgo;
  }

  // Handle Print Action
  const handlePrint = () => {
    window.print();
  };

  // Start Editing Draft
  const startEditing = () => {
    setDraftBasicPay(activeSlip.basicPay);
    setDraftAllowances([...activeSlip.allowances]);
    setDraftDeductions([...deductionsList]);
    setDraftAdvanceTaken(activeSlip.advanceMoneyTaken || false);
    setDraftAdvanceAmount(activeSlip.advanceMoneyAmount || 0);
    setDraftWorkingDays(displayWorkingDays || 0);
    setDraftDaysPresent(displayDaysPresent || 0);
    setDraftLeavesTaken(displayLeavesTaken || 0);
    setDraftBankAccountNo(displayBankDetails?.accountNumber || '');
    setDraftBankName(displayBankDetails?.bankName || '');
    setDraftBankIfsc(displayBankDetails?.ifsc || '');
    setDraftBankAccountType(displayBankDetails?.accountType || 'savings');
    setDraftPanNo(displayPanNo || '');
    setDraftPfUan(displayPfUan || '');
    setDraftEsiNo(displayEsiNo || '');
    setDraftCustomFields(displayCustomFields.map(cf => ({ ...cf })));
    setIsEditing(true);
  };

  // Allowance handlers
  const handleAddAllowance = () => {
    setDraftAllowances([...draftAllowances, { nameKey: 'specialAllow', amount: 0 }]);
  };

  const handleAddCustomAllowance = () => {
    setDraftAllowances([...draftAllowances, { nameKey: '', amount: 0 }]);
  };

  const handleUpdateAllowance = (index: number, field: keyof Allowance, value: any) => {
    setDraftAllowances(draftAllowances.map((item, idx) => {
      if (idx === index) {
        return { ...item, [field]: value };
      }
      return item;
    }));
  };

  const handleRemoveAllowance = (index: number) => {
    setDraftAllowances(draftAllowances.filter((_, idx) => idx !== index));
  };

  // Deduction handlers
  const handleAddDeduction = () => {
    setDraftDeductions([...draftDeductions, { nameKey: 'professionalTax', amount: 0 }]);
  };

  const handleAddCustomDeduction = () => {
    setDraftDeductions([...draftDeductions, { nameKey: '', amount: 0 }]);
  };

  const handleUpdateDeduction = (index: number, field: keyof Deduction, value: any) => {
    setDraftDeductions(draftDeductions.map((item, idx) => {
      if (idx === index) {
        return { ...item, [field]: value };
      }
      return item;
    }));
  };

  const handleRemoveDeduction = (index: number) => {
    setDraftDeductions(draftDeductions.filter((_, idx) => idx !== index));
  };

  // Custom Statutory / Slip Field handlers
  const handleAddCustomField = () => {
    setDraftCustomFields([
      ...draftCustomFields,
      { id: `cf-${Date.now()}-${Math.floor(Math.random() * 1000)}`, label: '', value: '' }
    ]);
  };

  const handleUpdateCustomField = (index: number, field: 'label' | 'value', val: string) => {
    setDraftCustomFields(draftCustomFields.map((item, idx) => (idx === index ? { ...item, [field]: val } : item)));
  };

  const handleRemoveCustomField = (index: number) => {
    setDraftCustomFields(draftCustomFields.filter((_, idx) => idx !== index));
  };

  // Save changes
  const handleSaveChanges = async () => {
    const cleanedBank: BankDetails = {
      accountNumber: draftBankAccountNo.trim(),
      bankName: draftBankName.trim(),
      ifsc: draftBankIfsc.trim().toUpperCase(),
      accountType: draftBankAccountType as 'savings' | 'current'
    };
    const cleanedPan = draftPanNo.trim().toUpperCase();
    const cleanedPfUan = draftPfUan.trim();
    const cleanedEsiNo = draftEsiNo.trim();
    const cleanedCustomFields = draftCustomFields
      .map(cf => ({ id: cf.id, label: cf.label.trim(), value: cf.value.trim() }))
      .filter(cf => cf.label.length > 0 || cf.value.length > 0);
    const cleanedAllowances = draftAllowances
      .map(a => ({ nameKey: (a.nameKey || '').trim() || 'Custom Earning', amount: Number(a.amount || 0) }));
    const cleanedDeductions = draftDeductions
      .map(d => ({ nameKey: (d.nameKey || '').trim() || 'Custom Deduction', amount: Number(d.amount || 0) }));

    const manualOtRow = cleanedAllowances.find(a => a.nameKey === 'overtimePay');
    const preservedOtPay = manualOtRow ? manualOtRow.amount : 0;
    const statutorySnapshot: StatutorySnapshot = {
      panNo: cleanedPan,
      pfUan: cleanedPfUan,
      esiNo: cleanedEsiNo,
      bankDetails: cleanedBank,
      customFields: cleanedCustomFields,
      advanceDetails: draftAdvanceTaken ? activeSlip.statutorySnapshot?.advanceDetails : [],
      overtimeDetails: preservedOtPay > 0 ? activeSlip.statutorySnapshot?.overtimeDetails : [],
      totalOvertimeHours: preservedOtPay > 0 ? (activeSlip.statutorySnapshot?.totalOvertimeHours ?? displayOtHours) : 0,
      totalOvertimePay: preservedOtPay
    };

    setIsSaving(true);
    try {
      if (onUpdatePayrollProfile) {
        await onUpdatePayrollProfile({
          bankDetails: cleanedBank,
          panNo: cleanedPan,
          pfUan: cleanedPfUan,
          esiNo: cleanedEsiNo,
          customPayrollFields: cleanedCustomFields
        });
      } else if (onUpdateBankDetails) {
        await onUpdateBankDetails(cleanedBank);
      }

      if (onUpdatePayslip) {
        await onUpdatePayslip({
          ...activeSlip,
          basicPay: draftBasicPay,
          allowances: cleanedAllowances,
          deductions: cleanedDeductions,
          advanceMoneyTaken: draftAdvanceTaken,
          advanceMoneyAmount: draftAdvanceTaken ? draftAdvanceAmount : 0,
          workingDays: draftWorkingDays,
          daysPresent: draftDaysPresent,
          leavesTaken: draftLeavesTaken,
          isManuallyEdited: true,
          customFields: cleanedCustomFields,
          statutorySnapshot
        });
      }
      setIsEditing(false);
    } catch (err: any) {
      alert(err?.message || 'Failed to save payroll changes.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div id="payroll-module-container" className="space-y-6">

      {/* Top Controller: Selector and Print/Edit Buttons */}
      <div id="payroll-top-panel" className="bg-white rounded-[32px] p-6 border border-slate-100 shadow-sm flex flex-col md:flex-row items-center justify-between gap-4 no-print">
        <div className="flex items-center gap-3 w-full md:w-auto">
          <span className="w-1.5 h-1.5 bg-teal-600 rounded-full shrink-0" />
          <div>
            <h2 className="text-xl font-bold font-display text-slate-800">
              {t.payrollTitle}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              {onUpdatePayslip
                ? (language === 'te' ? 'జీతాల వివరాలు సవరించండి మరియు పర్యవేక్షించండి' : 'Edit and inspect employee monthly payroll documents')
                : t.payrollSelect}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto justify-end">
          {/* Dropdown Selector */}
          <div className="flex items-center gap-2">
            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">
              {t.payrollSelect}:
            </label>
            <select
              id="payslip-month-select"
              value={activeSlip?.id || ''}
              disabled={isEditing}
              onChange={(e) => setSelectedSlipId(e.target.value)}
              className="border border-slate-200 bg-slate-50 rounded-xl px-4 py-2 text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-600/20 disabled:opacity-50"
            >
              {sortedPayslips.map(slip => {
                return (
                  <option key={slip.id} value={slip.id}>
                    {formatMonth(slip.month, language)}
                  </option>
                );
              })}
            </select>
          </div>

          {/* Admin Edit & Delete Triggers */}
          {onUpdatePayslip && !isEditing && (
            <button
              id="edit-payslip-btn"
              onClick={startEditing}
              className="flex items-center gap-2 bg-slate-800 hover:bg-slate-900 text-white px-4 py-2 rounded-xl text-xs font-bold transition-all active:scale-95 cursor-pointer border border-transparent"
            >
              <Edit2 className="w-3.5 h-3.5" />
              <span>{language === 'te' ? 'సవరించు' : 'Edit Payslip'}</span>
            </button>
          )}
          {onDeletePayslip && !isEditing && activeSlip && (
            <button
              id="delete-payslip-btn"
              disabled={isDeletingSlip}
              onClick={async () => {
                const confirmMsg = activeSlip.advanceMoneyTaken
                  ? `Delete payslip for ${formatMonth(activeSlip.month, language)}?\n\nAny Advance EMI (₹${(activeSlip.advanceMoneyAmount || 0).toLocaleString('en-IN')}) deducted on this slip will be rolled back to the employee's Advance balance.`
                  : `Delete payslip for ${formatMonth(activeSlip.month, language)}? This cannot be undone.`;
                if (!window.confirm(confirmMsg)) return;
                try {
                  setIsDeletingSlip(true);
                  await onDeletePayslip(activeSlip);
                } catch (err: any) {
                  alert(err?.message || 'Failed to delete payslip.');
                } finally {
                  setIsDeletingSlip(false);
                }
              }}
              className="flex items-center gap-1.5 bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-40"
              title="Delete generated payslip"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{isDeletingSlip ? 'Deleting...' : (language === 'te' ? 'తొలగించు' : 'Delete Payslip')}</span>
            </button>
          )}

          {/* Print Button */}
          {!isEditing && (
            <button id="print-payslip-btn" onClick={handlePrint} className="bg-teal-600 text-white px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2">
              <Printer className="w-4 h-4" /> {t.print}
            </button>
          )}
        </div>
      </div>

      <style>{`
        @media print {
          @page { margin: 0; }
        }
      `}</style>

      <div
        id="printable-payslip"
        className="bg-white p-5 sm:p-8 md:p-12 shadow-sm border border-slate-200 relative overflow-hidden transition-all duration-300 print:border-0 print:shadow-none print:p-12"
      >
        {/* Background Watermark zoomed in to completely hide the letterhead's top and bottom logos */}
        <div
          className="absolute inset-0 pointer-events-none z-0"
          style={{
            backgroundImage: 'url(/watermark.jpeg)',
            backgroundSize: '180% auto',
            backgroundPosition: 'center center',
            backgroundRepeat: 'no-repeat',
            WebkitPrintColorAdjust: 'exact',
            printColorAdjust: 'exact'
          }}
        ></div>

        {/* Light overlay just in case the background image is too dark, ensuring text remains readable */}
        <div className="absolute inset-0 bg-white/50 pointer-events-none print:bg-white/50 z-0"></div>

        {!isEditing ? (
          <div className="font-sans text-sm text-black relative z-10">
            {/* 1. Header */}
            <div className="flex justify-between items-center border-b-2 border-black pb-4 mb-5">
              <div className="shrink-0 pr-6">
                <SmsLogo imageClassName="h-20 sm:h-24 md:h-28 w-auto object-contain" />
              </div>
              <div className="flex-1 text-right text-xs leading-relaxed text-slate-800 font-medium">
                <p className="text-xs sm:text-sm font-semibold text-slate-900">
                  #18-1-30/9, Opp. KGH OP Gate, Aditya Complex, Visakhapatnam - 530002, A.P.
                </p>
                <p className="text-xs text-slate-700 mt-1">
                  <span>info@smslabs.in</span> &nbsp;&nbsp;|&nbsp;&nbsp; <span>www.smslabs.in</span>
                </p>
                <p className="text-xs text-slate-700">
                  Phone: <span>9059331954</span> / <span>0891-2751954</span>
                </p>
              </div>
            </div>

            {/* 2. Title */}
            <div className="text-center font-bold text-lg mb-6 uppercase tracking-wide">
              Pay slip for the month of {new Date(activeSlip.month + '-01').toLocaleString('en-US', { month: 'long', year: 'numeric' })}
            </div>

            {/* 3. Employee Info Grid (Balanced 4x4 rows with no gap) */}
            <div className="border border-black mb-6 text-xs sm:text-sm">
              <div className="grid grid-cols-2 border-b border-black">
                <div className="flex border-r border-black">
                  <div className="w-2/5 p-2 border-r border-black font-semibold">Employee Code</div>
                  <div className="w-3/5 p-2 font-medium">: {employeeId}</div>
                </div>
                <div className="flex">
                  <div className="w-1/3 p-2 border-r border-black font-bold">Company:</div>
                  <div className="w-2/3 p-2 font-bold">SMS DIAGNOSTICS</div>
                </div>
              </div>
              <div className="grid grid-cols-2 border-b border-black">
                <div className="flex border-r border-black">
                  <div className="w-2/5 p-2 border-r border-black font-semibold">Employee Name</div>
                  <div className="w-3/5 p-2 font-bold">: {employeeName}</div>
                </div>
                <div className="flex">
                  <div className="w-1/3 p-2 border-r border-black font-bold">Base Location:</div>
                  <div className="w-2/3 p-2">Visakhapatnam</div>
                </div>
              </div>
              <div className="grid grid-cols-2 border-b border-black">
                <div className="flex border-r border-black">
                  <div className="w-2/5 p-2 border-r border-black font-semibold">Designation</div>
                  <div className="w-3/5 p-2">: {employeeDesignation}</div>
                </div>
                <div className="flex">
                  <div className="w-1/3 p-2 border-r border-black font-bold">Email:</div>
                  <div className="w-2/3 p-2 font-medium break-all">{employeeEmail || 'N/A'}</div>
                </div>
              </div>
              <div className="grid grid-cols-2">
                <div className="flex border-r border-black">
                  <div className="w-2/5 p-2 border-r border-black font-semibold">Date of Joining</div>
                  <div className="w-3/5 p-2">: {employeeJoiningDate ? new Date(employeeJoiningDate).toLocaleDateString('en-GB') : 'N/A'}</div>
                </div>
                <div className="flex">
                  <div className="w-1/3 p-2 border-r border-black font-bold">Payslip #:</div>
                  <div className="w-2/3 p-2 font-mono text-xs break-all">{activeSlip.id}</div>
                </div>
              </div>
            </div>

            {/* 4. Bank & Statutory Details + Custom Fields */}
            <div className="border border-black mb-6 text-xs">
              <div className="grid grid-cols-6 border-b border-black text-center">
                <div className="p-2 border-r border-black font-bold bg-gray-100">{t.bankName || 'Bank Name'}</div>
                <div className="p-2 border-r border-black">{displayBankDetails?.bankName || '-'}</div>
                <div className="p-2 border-r border-black font-bold bg-gray-100">{t.bankAccountNo || 'Account No'}</div>
                <div className="p-2 border-r border-black font-mono">{displayBankDetails?.accountNumber || '-'}</div>
                <div className="p-2 border-r border-black font-bold bg-gray-100">{t.bankIfsc || 'IFSC Code'}</div>
                <div className="p-2 font-mono">{displayBankDetails?.ifsc || '-'}</div>
              </div>
              <div className={`grid grid-cols-6 text-center ${displayCustomFields.length > 0 ? 'border-b border-black' : ''}`}>
                <div className="p-2 border-r border-black font-bold bg-gray-100">{t.panNo || 'PAN No'}</div>
                <div className="p-2 border-r border-black font-mono uppercase">{displayPanNo || '-'}</div>
                <div className="p-2 border-r border-black font-bold bg-gray-100">{t.pfUan || 'PF UAN'}</div>
                <div className="p-2 border-r border-black font-mono">{displayPfUan || '-'}</div>
                <div className="p-2 border-r border-black font-bold bg-gray-100">{t.esiNo || 'ESI No'}</div>
                <div className="p-2 font-mono">{displayEsiNo || '-'}</div>
              </div>
              {displayCustomFields.length > 0 && (
                <div className="grid grid-cols-2 divide-x divide-black">
                  {displayCustomFields.map((cf, idx) => (
                    <div
                      key={cf.id || idx}
                      className={`flex justify-between p-2 ${idx >= 2 ? 'border-t border-black' : ''}`}
                    >
                      <span className="font-bold text-slate-800">{cf.label || 'Custom Field'}</span>
                      <span className="font-mono">{cf.value || '-'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 5. Attendance Summary */}
            <div className="grid grid-cols-10 border border-black text-center text-[10px] sm:text-xs">
              <div className="p-2 border-r border-black font-bold bg-gray-100">{t.workingDays || 'Working Days'}</div>
              <div className="p-2 border-r border-black">{displayWorkingDays ?? '-'}</div>
              <div className="p-2 border-r border-black font-bold bg-gray-100">{t.daysPresent || 'Days Present'}</div>
              <div className="p-2 border-r border-black">{displayDaysPresent}</div>
              <div className="p-2 border-r border-black font-bold bg-gray-100">{language === 'te' ? 'పెయిడ్ సెలవులు' : 'Paid Leaves'}</div>
              <div className="p-2 border-r border-black">{displayPaidLeaves}</div>
              <div className="p-2 border-r border-black font-bold bg-gray-100">{language === 'te' ? 'లాస్ ఆఫ్ పే (LOP)' : 'LOP'}</div>
              <div className="p-2 border-r border-black">{displayLopDays}</div>
              <div className="p-2 border-r border-black font-bold bg-gray-100 text-rose-600">{language === 'te' ? 'రాని రోజులు (Absent)' : 'Absent'}</div>
              <div className="p-2 text-rose-600 font-bold">{displayAbsentDays}</div>
            </div>
            {!hasAttendanceData && (
              <div className="border border-t-0 border-black px-3 py-1 mb-6 bg-amber-50 text-amber-700 text-[9px] italic text-center">
                * No attendance data recorded for this month — please enter attendance in the Team Attendance module for accurate figures.
              </div>
            )}
            {hasAttendanceData && <div className="mb-6" />}

            {/* 6. Earnings and Deductions Table */}
            <div className="border border-black mb-6">
              <div className="grid grid-cols-2 bg-gray-100 font-bold border-b border-black">
                <div className="p-2 border-r border-black text-center">Earnings</div>
                <div className="p-2 text-center">Deductions</div>
              </div>
              <div className="grid grid-cols-4 font-bold border-b border-black bg-gray-50">
                <div className="p-2 border-r border-black">Particulars</div><div className="p-2 border-r border-black text-right">Rate / Month (Rs.)</div>
                <div className="p-2 border-r border-black">Particulars</div><div className="p-2 text-right">Amount (Rs.)</div>
              </div>

              {/* Table Body (Flex columns to allow different row counts) */}
              <div className="grid grid-cols-2">

                {/* Earnings Column */}
                <div className="border-r border-black flex flex-col">
                  <div className="flex justify-between p-2"><span>Basic Salary</span><span>{activeSlip.basicPay.toLocaleString('en-IN')}</span></div>
                  {allowancesList.map((a, i) => (
                    <div key={i} className="flex justify-between p-2">
                      <span>
                        {a.nameKey === 'overtimePay'
                          ? `${t.overtimePay || 'Overtime Pay (OT)'}${displayOtHours > 0 ? ` (${displayOtHours.toFixed(2)} hrs)` : ''}`
                          : (t[a.nameKey] || a.nameKey)}
                      </span>
                      <span>{a.amount.toLocaleString('en-IN')}</span>
                    </div>
                  ))}
                  {/* Fill empty space if earnings are fewer than deductions */}
                  {Array.from({ length: Math.max(0, deductionsList.length + (activeSlip.advanceMoneyTaken && !hasAdvanceInDeductions ? 1 : 0) - allowancesList.length) }).map((_, i) => (
                    <div key={`empty-e-${i}`} className="flex justify-between p-2 text-transparent"><span>-</span><span>-</span></div>
                  ))}
                </div>

                {/* Deductions Column */}
                <div className="flex flex-col">
                  {deductionsList.map((d, i) => (
                    <div key={i} className="flex justify-between p-2">
                      <span>
                        {d.nameKey === 'advanceInstallment' || d.nameKey === 'advanceInstallment_salary'
                          ? (() => {
                            const det = activeSlip.statutorySnapshot?.advanceDetails?.find(a => a.advanceType !== 'medical' && a.monthlyCut === d.amount);
                            const baseLabel = language === 'te' ? 'జీతం అడ్వాన్స్ వాయిదా' : 'Salary Advance EMI';
                            return det ? `${baseLabel} (${det.installmentNumber}/${det.repaymentMonths})` : baseLabel;
                          })()
                          : d.nameKey === 'advanceInstallment_medical'
                            ? (() => {
                              const det = activeSlip.statutorySnapshot?.advanceDetails?.find(a => a.advanceType === 'medical' && a.monthlyCut === d.amount);
                              const baseLabel = language === 'te' ? 'మెడికల్ ఎమర్జెన్సీ వాయిదా' : 'Medical Advance EMI';
                              return det ? `${baseLabel} (${det.installmentNumber}/${det.repaymentMonths})` : baseLabel;
                            })()
                            : d.nameKey === 'lossOfPay'
                              ? (language === 'te' ? 'లాస్ ఆఫ్ పే (LOP)' : 'Loss of Pay (LOP)')
                              : d.nameKey === 'absentPenalty'
                                ? (language === 'te' ? 'హాజరుకాని కటింగ్ (Absent)' : 'Absent')
                                : d.nameKey === 'missedPunchPenalty'
                                  ? (language === 'te' ? 'మిస్డ్ పంచ్ జరిమానా' : `Missed Punch Penalty${(stats.missedPunchPenaltyHalfDays || 0) > 0 && !activeSlip.isManuallyEdited ? ` (${stats.missedPunchPenaltyHalfDays} × 0.5d)` : ''}`)
                                  : d.nameKey === 'halfDayPenalty'
                                    ? (language === 'te' ? 'హాఫ్ డే కటింగ్ (Half Day)' : `Half-Day Cut${(stats.halfDayPenaltyDays || 0) > 0 && !activeSlip.isManuallyEdited ? ` (${stats.halfDayPenaltyDays} × 0.5d)` : ''}`)
                                    : (t[d.nameKey] || d.nameKey)
                        }
                      </span>
                      <span>{d.amount.toLocaleString('en-IN')}</span>
                    </div>
                  ))}
                  {!hasAdvanceInDeductions && activeSlip.advanceMoneyTaken && (
                    <div className="flex justify-between p-2">
                      <span>{t.advInstallmentLabel || 'Advance Installment'}</span>
                      <span>{activeSlip.advanceMoneyAmount?.toLocaleString('en-IN')}</span>
                    </div>
                  )}
                  {/* Fill empty space if deductions are fewer than earnings */}
                  {Array.from({ length: Math.max(0, allowancesList.length - deductionsList.length - (activeSlip.advanceMoneyTaken && !hasAdvanceInDeductions ? 1 : 0)) }).map((_, i) => (
                    <div key={`empty-d-${i}`} className="flex justify-between p-2 text-transparent"><span>-</span><span>-</span></div>
                  ))}
                </div>

              </div>

              {/* Totals Row */}
              <div className="grid grid-cols-2 border-t border-black font-bold">
                <div className="flex justify-between p-2 border-r border-black"><span>Total Earnings</span><span>{totalEarnings.toLocaleString('en-IN')}</span></div>
                <div className="flex justify-between p-2"><span>Total Deductions</span><span>{totalDeductions.toLocaleString('en-IN')}</span></div>
              </div>

              {/* Net Salary Row */}
              <div className="border-t border-black font-bold flex justify-between p-3 bg-gray-200 text-base">
                <span>Net Salary:</span><span>Rs. {netPay.toLocaleString('en-IN')}</span>
              </div>
            </div>

            {/* 6b. Advance EMI Breakdown (Taken / Basic Cut / Paid / Remaining) */}
            {((activeSlip.statutorySnapshot?.advanceDetails?.length ?? 0) > 0 || (activeSlip.advanceMoneyTaken && (activeSlip.advanceMoneyAmount || 0) > 0)) && (
              <div className="border border-black mb-6 text-xs">
                <div className="bg-gray-100 border-b border-black px-3 py-1.5 font-bold uppercase tracking-wider flex justify-between items-center">
                  <span>{language === 'te' ? 'అడ్వాన్స్ EMI & బేసిక్ పే వివరాలు' : 'Salary Advance EMI & Basic Pay Breakdown'}</span>
                  <span>
                    Total EMI Cut: Rs. {advanceAmount.toLocaleString('en-IN')}
                  </span>
                </div>
                {(activeSlip.statutorySnapshot?.advanceDetails?.length ?? 0) > 0 ? (
                  <div className="divide-y divide-gray-300">
                    {activeSlip.statutorySnapshot!.advanceDetails!.map((adv, idx) => (
                      <div key={adv.advanceId || idx} className="p-2.5 grid grid-cols-2 sm:grid-cols-5 gap-2">
                        <div>
                          <span className="text-[10px] text-gray-500 block uppercase">Type & Taken</span>
                          <span className="font-bold block">
                            {adv.advanceType === 'medical' ? 'Medical' : 'Salary'}: Rs. {adv.totalAmount.toLocaleString('en-IN')}
                          </span>
                          {(adv.takenDate || adv.emiStartMonth) && (
                            <span className="text-[9px] text-gray-500 block">
                              {adv.takenDate ? `Taken: ${formatShortDate(adv.takenDate)}` : ''}
                              {adv.takenDate && adv.emiStartMonth ? ' • ' : ''}
                              {adv.emiStartMonth ? `Start: ${formatYYYYMM(adv.emiStartMonth)}` : ''}
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[10px] text-gray-500 block uppercase">EMI Plan</span>
                          <span className="font-bold">
                            EMI {adv.installmentNumber} / {adv.repaymentMonths} {adv.repaymentMonths === 1 ? 'Month' : 'Months'}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-gray-500 block uppercase">Cut from Basic</span>
                          <span className="font-bold">
                            Rs. {(adv.basicPayBeforeCut ?? activeSlip.basicPay).toLocaleString('en-IN')} − Rs. {adv.monthlyCut.toLocaleString('en-IN')} = Rs. {(adv.basicPayAfterCut ?? Math.max(0, activeSlip.basicPay - adv.monthlyCut)).toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-gray-500 block uppercase">Total Given / Paid</span>
                          <span className="font-bold text-emerald-700">
                            Rs. {adv.totalPaidAfterThisMonth.toLocaleString('en-IN')}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-gray-500 block uppercase">Remaining Balance</span>
                          <span className={`font-bold ${adv.remainingBalanceAfterThisMonth > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                            {adv.remainingBalanceAfterThisMonth > 0
                              ? `Rs. ${adv.remainingBalanceAfterThisMonth.toLocaleString('en-IN')}`
                              : 'Cleared (Rs. 0)'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-2.5 flex flex-wrap justify-between gap-2">
                    <span>
                      Basic Salary: <strong>Rs. {activeSlip.basicPay.toLocaleString('en-IN')}</strong>
                    </span>
                    <span>
                      Advance EMI Cut: <strong>- Rs. {(activeSlip.advanceMoneyAmount || 0).toLocaleString('en-IN')}</strong>
                    </span>
                    <span>
                      Basic After Advance Cut: <strong>Rs. {Math.max(0, activeSlip.basicPay - (activeSlip.advanceMoneyAmount || 0)).toLocaleString('en-IN')}</strong>
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* 6c. Overtime Earnings Breakdown */}
            {isOtMonthActive && (displayOtDetails.length > 0 || displayOtPay > 0) && (
              <div className="border border-black mb-6 text-xs">
                <div className="bg-gray-100 border-b border-black px-3 py-1.5 font-bold uppercase tracking-wider flex justify-between items-center">
                  <span>{language === 'te' ? 'ఓవర్‌టైమ్ (OT) వేతన వివరాలు' : 'Overtime (OT) Earnings Breakdown'}</span>
                  <span>
                    {displayOtHours.toFixed(2)} hrs = Rs. {displayOtPay.toLocaleString('en-IN')}
                  </span>
                </div>
                {displayOtDetails.length > 0 ? (
                  <div className="divide-y divide-gray-300">
                    {displayOtDetails.map((ot, idx) => (
                      <div key={ot.overtimeId || idx} className="p-2 grid grid-cols-2 sm:grid-cols-5 gap-2">
                        <div>
                          <span className="text-[10px] text-gray-500 block uppercase">Date</span>
                          <span className="font-mono font-bold">{ot.workDate}</span>
                        </div>
                        <div className="sm:col-span-2">
                          <span className="text-[10px] text-gray-500 block uppercase">Reason & Notes</span>
                          <span className="font-semibold block">{ot.reasonCategory}</span>
                          {ot.reasonDetails && <span className="text-[10px] text-gray-600 block">{ot.reasonDetails}</span>}
                        </div>
                        <div>
                          <span className="text-[10px] text-gray-500 block uppercase">Approved / Rate</span>
                          <span className="font-mono font-bold">
                            {ot.approvedHours.toFixed(2)}h × Rs. {ot.hourlyRate.toFixed(2)}/h
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-[10px] text-gray-500 block uppercase">OT Pay</span>
                          <span className="font-bold text-emerald-700">Rs. {ot.amount.toLocaleString('en-IN')}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-2.5 flex justify-between">
                    <span>Approved Overtime Hours: <strong>{displayOtHours.toFixed(2)} hrs</strong></span>
                    <span>Total Overtime Pay: <strong>Rs. {displayOtPay.toLocaleString('en-IN')}</strong></span>
                  </div>
                )}
              </div>
            )}

            {/* 7. In Words */}
            <div className="text-sm mb-12">
              <span className="font-normal">In words: {numberToWords(netPay)}</span>
            </div>

            {/* 8. Footer */}
            <div className="flex justify-between items-end mt-12">
              <div className="text-xs italic text-gray-500">
                This is a computer-generated payslip and does not require a signature.<br />
                Generated on: {new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, ' ')}
              </div>
            </div>
          </div>
        ) : (
          /* ----- EDIT MODE VIEW ----- */
          <div className="relative z-10">
            {/* Attendance & Bank / Statutory Details Editors */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8 py-4 border-b border-slate-100">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-blue-700 border-l-3 border-blue-500 pl-2.5 uppercase">{t.attendanceSummary || 'Attendance'}</h3>
                  {hasAttendanceData && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftWorkingDays(stats.workingDays);
                        setDraftDaysPresent(stats.daysPresent);
                        setDraftLeavesTaken(stats.leavesTaken);
                      }}
                      className="flex items-center gap-1 text-[10px] font-bold text-blue-600 hover:text-blue-800 bg-blue-50 px-2 py-1 rounded-lg cursor-pointer"
                      title="Sync from live attendance records"
                    >
                      <RefreshCcw className="w-3 h-3" />
                      <span>{language === 'te' ? 'హాజరు సింక్' : 'Sync Attendance'}</span>
                    </button>
                  )}
                </div>
                <div className="flex justify-between items-center text-sm border-b pb-2">
                  <span>{t.workingDays || 'Working Days'}</span>
                  <input type="number" value={draftWorkingDays} onChange={(e) => setDraftWorkingDays(Number(e.target.value))} className="w-24 text-right border rounded px-2 py-1 font-mono text-xs" />
                </div>
                <div className="flex justify-between items-center text-sm border-b pb-2">
                  <span>{t.daysPresent || 'Days Present'}</span>
                  <input type="number" step="0.5" value={draftDaysPresent} onChange={(e) => setDraftDaysPresent(Number(e.target.value))} className="w-24 text-right border rounded px-2 py-1 font-mono text-xs" />
                </div>
                <div className="flex justify-between items-center text-sm border-b pb-2">
                  <span>{t.leavesTaken || 'Leaves Taken'}</span>
                  <input type="number" step="0.5" value={draftLeavesTaken} onChange={(e) => setDraftLeavesTaken(Number(e.target.value))} className="w-24 text-right border rounded px-2 py-1 font-mono text-xs" />
                </div>
              </div>

              {(onUpdatePayrollProfile || onUpdateBankDetails) && (
                <div className="space-y-4">
                  <h3 className="text-sm font-bold text-indigo-700 border-l-3 border-indigo-500 pl-2.5 uppercase">
                    {t.bankDetails || 'Bank Details'} & {t.statutoryDetails || 'Statutory Info'}
                  </h3>
                  <div className="flex justify-between items-center text-sm border-b pb-2">
                    <span>{t.bankName || 'Bank Name'}</span>
                    <input type="text" value={draftBankName} onChange={(e) => setDraftBankName(e.target.value)} placeholder="e.g. HDFC Bank" className="w-44 text-right border rounded px-2 py-1 text-xs" />
                  </div>
                  <div className="flex justify-between items-center text-sm border-b pb-2">
                    <span>{t.bankAccountNo || 'Account No'}</span>
                    <input type="text" value={draftBankAccountNo} onChange={(e) => setDraftBankAccountNo(e.target.value)} placeholder="Account number" className="w-44 text-right border rounded px-2 py-1 font-mono text-xs" />
                  </div>
                  <div className="flex justify-between items-center text-sm border-b pb-2">
                    <span>{t.bankIfsc || 'IFSC'}</span>
                    <input type="text" value={draftBankIfsc} onChange={(e) => setDraftBankIfsc(e.target.value.toUpperCase())} placeholder="e.g. HDFC0001234" className="w-44 text-right border rounded px-2 py-1 font-mono text-xs uppercase" />
                  </div>
                  <div className="flex justify-between items-center text-sm border-b pb-2">
                    <span>{t.esiNo || 'ESI No'}</span>
                    <input type="text" value={draftEsiNo} onChange={(e) => setDraftEsiNo(e.target.value)} placeholder="e.g. 1234567890" className="w-44 text-right border rounded px-2 py-1 font-mono text-xs" />
                  </div>
                  <div className="flex justify-between items-center text-sm border-b pb-2">
                    <span>{t.pfUan || 'PF UAN'}</span>
                    <input type="text" value={draftPfUan} onChange={(e) => setDraftPfUan(e.target.value)} placeholder="e.g. 100123456789" className="w-44 text-right border rounded px-2 py-1 font-mono text-xs" />
                  </div>
                  <div className="flex justify-between items-center text-sm border-b pb-2">
                    <span>{t.panNo || 'PAN No'}</span>
                    <input type="text" maxLength={20} value={draftPanNo} onChange={(e) => setDraftPanNo(e.target.value.toUpperCase())} placeholder="e.g. ABCDE1234F" className="w-44 text-right border rounded px-2 py-1 font-mono text-xs uppercase" />
                  </div>

                  {/* Dynamic Admin Custom Fields */}
                  <div className="pt-2 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                        {t.customFieldsLabel || 'Custom Fields'}
                      </span>
                      <button
                        type="button"
                        onClick={handleAddCustomField}
                        className="flex items-center gap-1 text-xs font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t.addCustomField || '+ Custom'}</span>
                      </button>
                    </div>

                    {draftCustomFields.map((cf, index) => (
                      <div key={cf.id || index} className="flex items-center gap-2">
                        <input
                          type="text"
                          value={cf.label}
                          onChange={(e) => handleUpdateCustomField(index, 'label', e.target.value)}
                          placeholder={language === 'te' ? 'ఫీల్డ్ పేరు (ఉదా: ఆధార్)' : 'Field Name (e.g. Aadhaar)'}
                          className="flex-1 min-w-0 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-700"
                        />
                        <input
                          type="text"
                          value={cf.value}
                          onChange={(e) => handleUpdateCustomField(index, 'value', e.target.value)}
                          placeholder={language === 'te' ? 'విలువ' : 'Value'}
                          className="flex-1 min-w-0 border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-700"
                        />
                        <button
                          type="button"
                          onClick={() => handleRemoveCustomField(index)}
                          className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer"
                          title="Remove field"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8 py-8 border-b border-slate-100">
              <div className="space-y-4">
                <h3 className="text-sm font-bold text-teal-700 border-l-3 border-teal-500 pl-2.5 uppercase">Earnings</h3>
                <div className="flex justify-between items-center text-sm border-b pb-2">
                  <span>Basic</span>
                  <input type="number" value={draftBasicPay} onChange={(e) => setDraftBasicPay(Number(e.target.value))} className="w-24 text-right border rounded px-2 py-1 font-mono text-xs" />
                </div>
                {allowancesList.map((item, index) => {
                  const isStandard = STANDARD_ALLOWANCE_KEYS.includes(item.nameKey);
                  return (
                    <div key={index} className="flex flex-wrap sm:flex-nowrap justify-between items-center gap-2">
                      <select
                        value={isStandard ? item.nameKey : '__custom__'}
                        onChange={(e) => {
                          const val = e.target.value;
                          handleUpdateAllowance(index, 'nameKey', val === '__custom__' ? '' : val);
                        }}
                        className="border rounded px-2 py-1 text-xs"
                      >
                        <option value="hra">HRA</option>
                        <option value="medicalAllow">Medical</option>
                        <option value="conveyanceAllow">Conveyance</option>
                        <option value="specialAllow">Special</option>
                        <option value="__custom__">Custom</option>
                      </select>
                      {!isStandard && (
                        <input
                          type="text"
                          value={item.nameKey}
                          onChange={(e) => handleUpdateAllowance(index, 'nameKey', e.target.value)}
                          placeholder="Custom name..."
                          className="flex-1 min-w-[100px] border rounded px-2 py-1 text-xs"
                        />
                      )}
                      <input type="number" value={item.amount} onChange={(e) => handleUpdateAllowance(index, 'amount', Number(e.target.value))} className="w-24 text-right border rounded px-2 py-1 font-mono text-xs" />
                      <button type="button" onClick={() => handleRemoveAllowance(index)} className="cursor-pointer"><Trash2 className="w-4 h-4 text-rose-500" /></button>
                    </div>
                  );
                })}
                <div className="flex items-center gap-4">
                  <button type="button" onClick={handleAddAllowance} className="text-xs text-teal-600 font-bold cursor-pointer">+ Add Allowance</button>
                  <button type="button" onClick={handleAddCustomAllowance} className="text-xs text-indigo-600 font-bold cursor-pointer">+ Custom Earning</button>
                </div>
              </div>

              <div className="space-y-4">
                <h3 className="text-sm font-bold text-rose-700 border-l-3 border-rose-500 pl-2.5 uppercase">Deductions</h3>
                {deductionsList.map((item, index) => {
                  const isStandard = STANDARD_DEDUCTION_KEYS.includes(item.nameKey);
                  return (
                    <div key={index} className="flex flex-wrap sm:flex-nowrap justify-between items-center gap-2">
                      <select
                        value={isStandard ? item.nameKey : '__custom__'}
                        onChange={(e) => {
                          const val = e.target.value;
                          handleUpdateDeduction(index, 'nameKey', val === '__custom__' ? '' : val);
                        }}
                        className="border rounded px-2 py-1 text-xs"
                      >
                        <option value="providentFund">PF</option>
                        <option value="professionalTax">PT</option>
                        <option value="esiContribution">ESI</option>
                        <option value="incomeTax">TDS</option>
                        <option value="lossOfPay">LOP</option>
                        <option value="absentPenalty">Absent</option>
                        <option value="missedPunchPenalty">Missed Punch</option>
                        <option value="halfDayPenalty">Half-Day Cut</option>
                        <option value="advanceInstallment_salary">Salary Advance</option>
                        <option value="advanceInstallment_medical">Medical Advance</option>
                        <option value="__custom__">Custom</option>
                      </select>
                      {!isStandard && (
                        <input
                          type="text"
                          value={item.nameKey}
                          onChange={(e) => handleUpdateDeduction(index, 'nameKey', e.target.value)}
                          placeholder="Custom name..."
                          className="flex-1 min-w-[100px] border rounded px-2 py-1 text-xs"
                        />
                      )}
                      <input type="number" value={item.amount} onChange={(e) => handleUpdateDeduction(index, 'amount', Number(e.target.value))} className="w-24 text-right border rounded px-2 py-1 font-mono text-xs" />
                      <button type="button" onClick={() => handleRemoveDeduction(index)} className="cursor-pointer"><Trash2 className="w-4 h-4 text-rose-500" /></button>
                    </div>
                  );
                })}
                <div className="flex items-center gap-4">
                  <button type="button" onClick={handleAddDeduction} className="text-xs text-rose-600 font-bold cursor-pointer">+ Add Deduction</button>
                  <button type="button" onClick={handleAddCustomDeduction} className="text-xs text-indigo-600 font-bold cursor-pointer">+ Custom Deduction</button>
                </div>
              </div>
            </div>

            <div className="mt-8 flex justify-end gap-3">
              <button type="button" disabled={isSaving} onClick={() => setIsEditing(false)} className="bg-slate-100 hover:bg-slate-200 px-5 py-2.5 rounded-xl font-bold text-xs cursor-pointer disabled:opacity-50">Cancel</button>
              <button type="button" disabled={isSaving} onClick={handleSaveChanges} className="bg-teal-600 hover:bg-teal-700 text-white px-5 py-2.5 rounded-xl font-bold text-xs cursor-pointer disabled:opacity-50">
                {isSaving ? (language === 'te' ? 'సేవ్ అవుతోంది...' : 'Saving...') : 'Save Changes'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
