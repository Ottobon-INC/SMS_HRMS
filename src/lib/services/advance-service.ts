import { supabase } from '../supabase-client';
import { DB_TABLES } from '../../core/database.tables';
import { AdvanceType, RepaymentTimeline } from '../../types';
import { calculateMonthlyEmi, clampRepaymentMonths } from '../utils/advance-calculator';
import { getIstDateStr, getIstMonthStr } from '../utils';

export interface AdminCreateAdvanceInput {
  empId: string;
  amount: number;
  repaymentMonths: RepaymentTimeline;
  advanceType: AdvanceType;
  paidAmount?: number;
  reason?: string;
  adminNote?: string;
  addedBy?: string;
  takenDate?: string;
  emiStartMonth?: string;
}

export interface UpdateAdvancePaymentInput {
  amount?: number;
  paidAmount?: number;
  repaymentMonths?: RepaymentTimeline;
  adminNote?: string;
  markCleared?: boolean;
  takenDate?: string;
  emiStartMonth?: string;
}

async function callAdvanceApi(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: any): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const token = localStorage.getItem('hrms_auth_token');
  if (!token) return false;

  try {
    const res = await fetch(path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    if (res.ok) return true;
    if (res.status === 404) return false;
    const errJson = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403 || res.status === 400) {
      throw new Error(errJson.error || 'Advance request failed');
    }
    if (res.status === 500 && errJson.error) {
      throw new Error(errJson.details ? `${errJson.error} (${errJson.details})` : errJson.error);
    }
  } catch (apiErr: any) {
    if (apiErr?.message && !String(apiErr.message).includes('Failed to fetch')) {
      throw apiErr;
    }
  }
  return false;
}

function buildScheduleFields(amount: number, repaymentMonths: number, paidAmount = 0) {
  const cleanAmount = Math.max(0, Number(amount) || 0);
  const months = clampRepaymentMonths(repaymentMonths);
  const monthlyInstallment = calculateMonthlyEmi(cleanAmount, months);
  const cleanPaid = Math.min(cleanAmount, Math.max(0, Number(paidAmount) || 0));
  const remainingAmount = Math.max(0, cleanAmount - cleanPaid);
  const installmentsRemaining =
    remainingAmount <= 0 ? 0 : Math.max(1, Math.min(months, Math.ceil(remainingAmount / Math.max(1, monthlyInstallment))));

  return {
    amount: cleanAmount,
    repayment_months: months,
    monthly_installment: monthlyInstallment,
    paid_amount: cleanPaid,
    remaining_amount: remainingAmount,
    installments_remaining: installmentsRemaining,
    status: remainingAmount <= 0 ? 'deducted' : 'approved'
  };
}

export async function submitAdvanceRequest(
  empId: string,
  amount: number,
  reason: string,
  repaymentMonths: RepaymentTimeline = 1,
  type: AdvanceType = 'salary'
): Promise<void> {
  const handledByApi = await callAdvanceApi('/api/hrms/advances/submit', 'POST', {
    empId,
    amount,
    reason,
    repaymentMonths,
    advanceType: type
  });
  if (handledByApi) return;

  const months = clampRepaymentMonths(repaymentMonths);
  const monthlyInstallment = calculateMonthlyEmi(amount, months);
  const todayIst = getIstDateStr();
  const fullPayload = {
    employee_id: empId,
    amount,
    reason,
    status: 'pending',
    repayment_months: months,
    monthly_installment: monthlyInstallment,
    installments_remaining: months,
    paid_amount: 0,
    remaining_amount: amount,
    taken_date: todayIst,
    emi_start_month: todayIst.slice(0, 7),
    advance_type: type
  };

  let { error } = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).insert([fullPayload]);
  if (error) {
    const { taken_date, emi_start_month, paid_amount, remaining_amount, ...legacyPayload } = fullPayload;
    const retry = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).insert([legacyPayload]);
    error = retry.error;
  }

  if (error) throw error;
}

export async function createAdminAdvance(input: AdminCreateAdvanceInput): Promise<void> {
  const handledByApi = await callAdvanceApi('/api/hrms/advances/admin-create', 'POST', input);
  if (handledByApi) return;

  const schedule = buildScheduleFields(input.amount, input.repaymentMonths, input.paidAmount ?? 0);
  const nowIso = new Date().toISOString();
  const currentMonth = getIstMonthStr();
  const takenDate = input.takenDate || getIstDateStr();
  const emiStartMonth = input.emiStartMonth || takenDate.slice(0, 7);

  const rowPayload = {
    employee_id: input.empId,
    amount: schedule.amount,
    reason: input.reason?.trim() || (input.advanceType === 'medical' ? 'Medical Advance (Admin Entry)' : 'Salary Advance (Admin Entry)'),
    advance_type: input.advanceType,
    status: schedule.status,
    repayment_months: schedule.repayment_months,
    monthly_installment: schedule.monthly_installment,
    installments_remaining: schedule.installments_remaining,
    paid_amount: schedule.paid_amount,
    remaining_amount: schedule.remaining_amount,
    admin_note: input.adminNote?.trim() || null,
    added_by: input.addedBy || 'ADMIN',
    approved_at: nowIso,
    taken_date: takenDate,
    emi_start_month: emiStartMonth,
    ...(schedule.status === 'deducted' ? { deducted_in_month: currentMonth } : {})
  };

  let { error } = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).insert([rowPayload]);
  if (error) {
    const { taken_date, emi_start_month, ...legacyRow } = rowPayload;
    const retry = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).insert([legacyRow]);
    error = retry.error;
  }

  if (error) throw error;
}

export async function approveAdvance(
  requestId: string,
  repaymentMonths?: RepaymentTimeline,
  adminNote?: string,
  emiStartMonth?: string
): Promise<void> {
  const handledByApi = await callAdvanceApi(`/api/hrms/advances/${requestId}/decision`, 'PATCH', {
    action: 'approve',
    repaymentMonths,
    adminNote,
    emiStartMonth
  });
  if (handledByApi) return;

  const { data: existing, error: fetchErr } = await supabase
    .from(DB_TABLES.ADVANCE_REQUESTS)
    .select('*')
    .eq('id', requestId)
    .single();
  if (fetchErr) throw fetchErr;

  const targetMonths = repaymentMonths ?? existing?.repayment_months ?? 1;
  const schedule = buildScheduleFields(existing.amount, targetMonths, existing.paid_amount ?? 0);
  const takenDate = existing.taken_date || (existing.submitted_at ? new Date(existing.submitted_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : getIstDateStr());
  const cleanStart = emiStartMonth || existing.emi_start_month || takenDate.slice(0, 7);

  const updPayload = {
    status: schedule.status,
    repayment_months: schedule.repayment_months,
    monthly_installment: schedule.monthly_installment,
    installments_remaining: schedule.installments_remaining,
    paid_amount: schedule.paid_amount,
    remaining_amount: schedule.remaining_amount,
    approved_at: new Date().toISOString(),
    taken_date: takenDate,
    emi_start_month: cleanStart,
    ...(adminNote !== undefined ? { admin_note: adminNote.trim() || null } : {})
  };

  let { error } = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).update(updPayload).eq('id', requestId);
  if (error) {
    const { taken_date, emi_start_month, ...legacyUpd } = updPayload;
    const retry = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).update(legacyUpd).eq('id', requestId);
    error = retry.error;
  }

  if (error) throw error;
}

export async function rejectAdvance(requestId: string, adminNote?: string): Promise<void> {
  const handledByApi = await callAdvanceApi(`/api/hrms/advances/${requestId}/decision`, 'PATCH', {
    action: 'reject',
    adminNote
  });
  if (handledByApi) return;

  const { error } = await supabase
    .from(DB_TABLES.ADVANCE_REQUESTS)
    .update({
      status: 'rejected',
      paid_amount: 0,
      remaining_amount: 0,
      installments_remaining: 0,
      ...(adminNote !== undefined ? { admin_note: adminNote.trim() || null } : {})
    })
    .eq('id', requestId);

  if (error) throw error;
}

export async function updateAdvancePayment(requestId: string, updates: UpdateAdvancePaymentInput): Promise<void> {
  const handledByApi = await callAdvanceApi(`/api/hrms/advances/${requestId}/payment`, 'PATCH', updates);
  if (handledByApi) return;

  const { data: existing, error: fetchErr } = await supabase
    .from(DB_TABLES.ADVANCE_REQUESTS)
    .select('*')
    .eq('id', requestId)
    .single();
  if (fetchErr) throw fetchErr;

  const targetAmount = updates.amount !== undefined && updates.amount > 0 ? updates.amount : Number(existing.amount);
  const targetMonths = updates.repaymentMonths ?? existing?.repayment_months ?? 1;
  const targetPaid = updates.markCleared
    ? targetAmount
    : updates.paidAmount !== undefined
      ? updates.paidAmount
      : Number(existing.paid_amount ?? 0);

  const schedule = buildScheduleFields(targetAmount, targetMonths, targetPaid);

  const updPayload = {
    amount: schedule.amount,
    repayment_months: schedule.repayment_months,
    monthly_installment: schedule.monthly_installment,
    installments_remaining: schedule.installments_remaining,
    paid_amount: schedule.paid_amount,
    remaining_amount: schedule.remaining_amount,
    status: schedule.status,
    ...(updates.takenDate ? { taken_date: updates.takenDate } : {}),
    ...(updates.emiStartMonth ? { emi_start_month: updates.emiStartMonth } : {}),
    ...(schedule.status === 'deducted' ? { deducted_in_month: getIstMonthStr() } : { deducted_in_month: null }),
    ...(updates.adminNote !== undefined ? { admin_note: updates.adminNote.trim() || null } : {})
  };

  let { error } = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).update(updPayload).eq('id', requestId);
  if (error) {
    const { taken_date, emi_start_month, ...legacyUpd } = updPayload;
    const retry = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).update(legacyUpd).eq('id', requestId);
    error = retry.error;
  }

  if (error) throw error;
}

export async function deleteAdvance(requestId: string): Promise<void> {
  const { error } = await supabase
    .from(DB_TABLES.ADVANCE_REQUESTS)
    .delete()
    .eq('id', requestId);

  if (!error) return;

  const handledByApi = await callAdvanceApi(`/api/hrms/advances/${requestId}`, 'DELETE');
  if (handledByApi) return;

  throw error;
}

/**
 * Called by payroll each time an installment is deducted.
 * Prevents duplicate deduction in the same YYYY-MM month, updates paid_amount / remaining_amount,
 * decrements installments_remaining, marks status 'deducted' when cleared, and falls back gracefully pre-migration.
 */
export async function decrementInstallment(
  requestId: string,
  payrollMonth?: string,
  deductedAmount?: number
): Promise<void> {
  let row: any = null;
  const fullSelect = await supabase
    .from(DB_TABLES.ADVANCE_REQUESTS)
    .select('amount, repayment_months, monthly_installment, installments_remaining, paid_amount, remaining_amount, last_deducted_month')
    .eq('id', requestId)
    .single();

  if (fullSelect.error) {
    const legacySelect = await supabase
      .from(DB_TABLES.ADVANCE_REQUESTS)
      .select('amount, repayment_months, monthly_installment, installments_remaining')
      .eq('id', requestId)
      .single();
    if (legacySelect.error) throw legacySelect.error;
    row = legacySelect.data;
  } else {
    row = fullSelect.data;
  }

  if (payrollMonth && row?.last_deducted_month === payrollMonth) {
    return;
  }

  const totalAmount = Number(row?.amount ?? 0);
  const currentRemInst = Number(row?.installments_remaining ?? 1);
  const currentPaid =
    row?.paid_amount !== null && row?.paid_amount !== undefined
      ? Number(row.paid_amount)
      : Math.max(0, (Number(row?.repayment_months ?? 1) - currentRemInst) * Number(row?.monthly_installment ?? totalAmount));

  const cut =
    deductedAmount !== undefined
      ? Math.max(0, Number(deductedAmount))
      : Math.min(Number(row?.monthly_installment ?? totalAmount), Math.max(0, totalAmount - currentPaid));

  const newPaid = Math.min(totalAmount, currentPaid + cut);
  const newRemainingAmount = Math.max(0, totalAmount - newPaid);
  const newRemainingInst = newRemainingAmount <= 0 ? 0 : Math.max(0, currentRemInst - 1);
  const isCleared = newRemainingAmount <= 0 || newRemainingInst <= 0;
  const clearedMonth = payrollMonth || getIstMonthStr();

  const fullUpdate = {
    installments_remaining: newRemainingInst,
    paid_amount: isCleared ? totalAmount : newPaid,
    remaining_amount: isCleared ? 0 : newRemainingAmount,
    status: isCleared ? 'deducted' : 'approved',
    ...(payrollMonth ? { last_deducted_month: payrollMonth } : {}),
    ...(isCleared ? { deducted_in_month: clearedMonth } : {})
  };

  let { error } = await supabase
    .from(DB_TABLES.ADVANCE_REQUESTS)
    .update(fullUpdate)
    .eq('id', requestId);

  if (error) {
    const legacyUpdate = {
      installments_remaining: newRemainingInst,
      status: isCleared ? 'deducted' : 'approved',
      ...(isCleared ? { deducted_in_month: clearedMonth } : {})
    };
    const retry = await supabase
      .from(DB_TABLES.ADVANCE_REQUESTS)
      .update(legacyUpdate)
      .eq('id', requestId);
    error = retry.error;
  }

  if (error) throw error;
}
