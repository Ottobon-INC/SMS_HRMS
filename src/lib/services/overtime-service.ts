import { supabase } from '../supabase-client';
import { DB_TABLES } from '../../core/database.tables';
import { OvertimeRequest, OvertimeStatus } from '../../types';
import {
  calculateHourlyOtRate,
  calculateOvertimePayAmount,
  isOvertimeEffectiveForMonthOrDate,
} from '../../shared/utils/date-format';
import { fetchPayrollConfig } from './payroll-config-service';

export interface OvertimeReasonOption {
  value: string;
  labelEn: string;
  labelTe: string;
  isForgotPunchOut?: boolean;
}

export const OVERTIME_REASON_OPTIONS: OvertimeReasonOption[] = [
  {
    value: 'forgot_punch_out',
    labelEn: 'Forgot to Punch Out (No Overtime Claim)',
    labelTe: 'పంచ్ అవుట్ చేయడం మర్చిపోయాను (ఓవర్‌టైమ్ లేదు)',
    isForgotPunchOut: true,
  },
  {
    value: 'extended_patient_load',
    labelEn: 'Extended Duty / Patient Rush / Pending Samples',
    labelTe: 'ఎక్కువ రోగుల రద్దీ / పెండింగ్ శాంపిల్స్',
  },
  {
    value: 'urgent_reporting',
    labelEn: 'Urgent Lab Reports / Emergency QC',
    labelTe: 'అత్యవసర ల్యాబ్ రిపోర్టులు / QC',
  },
  {
    value: 'shift_handover',
    labelEn: 'Replacement Delay / Shift Handover',
    labelTe: 'తదుపరి షిఫ్ట్ ఉద్యోగి ఆలస్యం / హ్యాండ్‌ఓవర్',
  },
  {
    value: 'admin_requested',
    labelEn: 'Management / Supervisor Requested Extra Work',
    labelTe: 'మేనేజ్‌మెంట్ సూచించిన అదనపు పని',
  },
  {
    value: 'other_overtime',
    labelEn: 'Other Verified Extra Work',
    labelTe: 'ఇతర అదనపు పని కారణం',
  },
];

function getAuthHeader(): Record<string, string> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('hrms_auth_token') : null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function mapDbOvertimeRow(row: any, empMap?: Map<string, any>): OvertimeRequest {
  const emp = empMap?.get(row.employee_id);
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeName: emp?.name || row.employee_name || row.employee_id,
    employeeDesignation: emp?.designation || row.employee_designation || '',
    attendanceId: row.attendance_id || undefined,
    workDate: row.work_date,
    shiftLabel: row.shift_label || undefined,
    scheduledHours: Number(row.scheduled_hours ?? 8),
    checkInTime: row.check_in_time || undefined,
    checkOutTime: row.check_out_time || undefined,
    totalWorkedHours: Number(row.total_worked_hours ?? 0),
    claimedOtHours: Number(row.claimed_ot_hours ?? 0),
    approvedOtHours: row.approved_ot_hours !== null && row.approved_ot_hours !== undefined
      ? Number(row.approved_ot_hours)
      : undefined,
    hourlyRateSnapshot: row.hourly_rate_snapshot !== null && row.hourly_rate_snapshot !== undefined
      ? Number(row.hourly_rate_snapshot)
      : undefined,
    otMultiplier: Number(row.ot_multiplier ?? 1),
    otAmount: row.ot_amount !== null && row.ot_amount !== undefined ? Number(row.ot_amount) : 0,
    reasonCategory: row.reason_category,
    reasonDetails: row.reason_details || undefined,
    checkInLocation: row.check_in_location || undefined,
    checkOutLocation: row.check_out_location || undefined,
    checkInPhotoUrl: row.check_in_photo_url || undefined,
    checkOutPhotoUrl: row.check_out_photo_url || undefined,
    status: (String(row.status || 'pending').toLowerCase()) as OvertimeStatus,
    adminNote: row.admin_note || undefined,
    resolvedBy: row.resolved_by || undefined,
    resolvedAt: row.resolved_at || undefined,
    createdAt: row.created_at,
  };
}

export interface SubmitOvertimeInput {
  employeeId: string;
  workDate: string;
  shiftLabel?: string;
  scheduledHours: number;
  totalWorkedHours: number;
  claimedOtHours: number;
  basicSalary?: number;
  reasonCategory: string;
  reasonDetails: string;
  checkInTime?: string;
  checkOutTime?: string;
  checkInLocation?: string;
  checkOutLocation?: string;
  checkInPhotoUrl?: string;
  checkOutPhotoUrl?: string;
  attendanceId?: string;
}

/** Submits a verified overtime claim right after manual checkout (never called on Forgot to Punch Out). */
export async function submitOvertimeRequest(input: SubmitOvertimeInput): Promise<void> {
  if (!input.reasonCategory || input.reasonCategory === 'forgot_punch_out') return;

  const config = await fetchPayrollConfig().catch(() => ({
    overtime_multiplier: 1.0,
    overtime_effective_month: '2027-01',
  }));
  const effectiveMonth = config.overtime_effective_month || '2027-01';
  if (!isOvertimeEffectiveForMonthOrDate(input.workDate, effectiveMonth)) {
    return;
  }

  const multiplier = Number(config.overtime_multiplier ?? 1) || 1;
  const monthStr = input.workDate.slice(0, 7);
  const salaryBase = input.basicSalary || 0;
  const hourlyRate = parseFloat(calculateHourlyOtRate(salaryBase, monthStr, 1).toFixed(2));
  const estAmount = calculateOvertimePayAmount(input.claimedOtHours, salaryBase, monthStr, multiplier);

  // Pull ALL sessions for (employeeId, workDate) ordered chronologically so split shifts merge earliest check-in & latest check-out
  let firstAttRow: any = null;
  let latestAttRow: any = null;
  const { data: attRows } = await supabase
    .from(DB_TABLES.ATTENDANCE)
    .select('id, session_number, check_in_time, check_out_time, check_in_location, check_out_location, check_in_photo_url, check_out_photo_url')
    .eq('employee_id', input.employeeId)
    .eq('date', input.workDate)
    .order('session_number', { ascending: true });

  if (attRows && attRows.length > 0) {
    firstAttRow = attRows.find((r: any) => Boolean(r.check_in_time)) || attRows[0];
    latestAttRow = [...attRows].reverse().find((r: any) => Boolean(r.check_out_time)) || attRows[attRows.length - 1];
  }
  const sessionSuffix = attRows && attRows.length > 1 ? ` (${attRows.length} Sessions)` : '';

  const payload = {
    employee_id: input.employeeId,
    attendance_id: input.attendanceId || latestAttRow?.id || firstAttRow?.id || null,
    work_date: input.workDate,
    shift_label: input.shiftLabel ? `${input.shiftLabel}${sessionSuffix}` : (sessionSuffix ? `Combined${sessionSuffix}` : null),
    scheduled_hours: input.scheduledHours,
    check_in_time: firstAttRow?.check_in_time || input.checkInTime || null,
    check_out_time: input.checkOutTime || latestAttRow?.check_out_time || null,
    total_worked_hours: input.totalWorkedHours,
    claimed_ot_hours: input.claimedOtHours,
    approved_ot_hours: null,
    hourly_rate_snapshot: hourlyRate,
    ot_multiplier: multiplier,
    ot_amount: estAmount,
    reason_category: input.reasonCategory,
    reason_details: input.reasonDetails?.trim() || null,
    check_in_location: firstAttRow?.check_in_location || input.checkInLocation || null,
    check_out_location: input.checkOutLocation || latestAttRow?.check_out_location || null,
    check_in_photo_url: firstAttRow?.check_in_photo_url || input.checkInPhotoUrl || null,
    check_out_photo_url: input.checkOutPhotoUrl || latestAttRow?.check_out_photo_url || null,
    status: 'pending',
    updated_at: new Date().toISOString(),
  };

  // Prefer authenticated REST endpoint so server validates effective month, finalized rows, and basic salary
  const token = typeof window !== 'undefined' ? localStorage.getItem('hrms_auth_token') : null;
  if (token) {
    const res = await fetch('/api/hrms/overtime', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    }).catch(() => null);
    if (res && res.ok) return;
    if (res && (res.status === 400 || res.status === 403 || res.status === 409)) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || 'Overtime submission rejected.');
    }
  }

  // Direct Supabase fallback: prevent overwriting already-decided (approved/rejected) claims
  const { data: existingRow } = await supabase
    .from(DB_TABLES.OVERTIME_REQUESTS)
    .select('id, status')
    .eq('employee_id', input.employeeId)
    .eq('work_date', input.workDate)
    .maybeSingle();

  if (existingRow && existingRow.status !== 'pending') {
    throw new Error(`Overtime for ${input.workDate} was already ${existingRow.status} and cannot be overwritten.`);
  }

  const { error } = await supabase
    .from(DB_TABLES.OVERTIME_REQUESTS)
    .upsert([payload], { onConflict: 'employee_id,work_date' });

  if (!error) return;
  throw error;
}

export async function fetchOvertimeRequests(statusFilter?: OvertimeStatus): Promise<OvertimeRequest[]> {
  const PAGE_SIZE = 1000;
  const allRows: any[] = [];
  let directFailed = false;

  for (let from = 0; from <= 50000; from += PAGE_SIZE) {
    let q = supabase
      .from(DB_TABLES.OVERTIME_REQUESTS)
      .select('*')
      .order('work_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);
    if (statusFilter) {
      q = q.eq('status', statusFilter);
    }
    const { data, error } = await q;
    if (error) {
      directFailed = true;
      break;
    }
    if (data && data.length > 0) {
      allRows.push(...data);
    }
    if (!data || data.length < PAGE_SIZE) {
      break;
    }
  }

  if (!directFailed) {
    return allRows.map(row => mapDbOvertimeRow(row));
  }

  const res = await fetch(`/api/hrms/overtime${statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : ''}`, {
    headers: getAuthHeader(),
  }).catch(() => null);
  if (res && res.ok) {
    const json = await res.json().catch(() => ({}));
    return (json.overtimeRequests || []).map((row: any) => mapDbOvertimeRow(row));
  }
  return [];
}

export async function decideOvertimeRequest(
  requestId: string,
  decision: 'approved' | 'rejected',
  adminId: string,
  options: {
    basicSalary: number;
    workDate: string;
    approvedHours?: number;
    otMultiplier?: number;
    adminNote?: string;
  }
): Promise<void> {
  const multiplier = Number(options.otMultiplier ?? 1) || 1;
  const approvedHours = decision === 'approved' ? Math.max(0, Number(options.approvedHours ?? 0)) : 0;
  const monthStr = options.workDate.slice(0, 7);
  const hourlyRate = parseFloat(calculateHourlyOtRate(options.basicSalary, monthStr, 1).toFixed(2));
  const otAmount = decision === 'approved'
    ? calculateOvertimePayAmount(approvedHours, options.basicSalary, monthStr, multiplier)
    : 0;

  const updatePayload = {
    status: decision,
    approved_ot_hours: approvedHours,
    hourly_rate_snapshot: hourlyRate,
    ot_multiplier: multiplier,
    ot_amount: otAmount,
    admin_note: options.adminNote?.trim() || null,
    resolved_by: adminId,
    resolved_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const token = typeof window !== 'undefined' ? localStorage.getItem('hrms_auth_token') : null;
  if (token) {
    const res = await fetch(`/api/hrms/overtime/${encodeURIComponent(requestId)}/decision`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(updatePayload),
    }).catch(() => null);
    if (res && res.ok) return;
    if (res && (res.status === 400 || res.status === 401 || res.status === 403)) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || 'Failed to save overtime decision.');
    }
  }

  const { error } = await supabase
    .from(DB_TABLES.OVERTIME_REQUESTS)
    .update(updatePayload)
    .eq('id', requestId);

  if (error) throw error;
}
