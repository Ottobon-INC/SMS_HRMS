import { supabase } from '../supabase-client';
import { DB_TABLES } from '../../core/database.tables';
import { MissedPunchRequest, MissedPunchStatus } from '../../types';
import { getIstDateStr } from '../utils';
import { calculateMissedPunchPenaltyHalfDays, isMispunchPenaltyOccurrence } from '../utils/attendance-mispunch';

export { calculateMissedPunchPenaltyHalfDays };

/** Employee submits a missed punch request */
export async function submitMissedPunchRequest(
  empId: string,
  missedDate: string,
  punchType: 'in' | 'out',
  reason?: string,
  options?: { deferCheckInToCaller?: boolean }
): Promise<void> {
  // Prevent duplicate: if a pending request already exists for that date and type, skip
  const { data: existing } = await supabase
    .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
    .select('id')
    .eq('employee_id', empId)
    .eq('missed_date', missedDate)
    .eq('punch_type', punchType)
    .eq('status', 'pending')
    .maybeSingle();

  if (existing) return; // Already requested, don't duplicate

  const { error } = await supabase
    .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
    .insert([{
      employee_id: empId,
      missed_date: missedDate,
      punch_type: punchType,
      reason: reason || null,
      status: 'pending'
    }]);

  if (error) throw error;

  // If applying for Missed Punch-In on today's date (and caller won't handle check-in), ensure an active session starts once
  const todayStr = getIstDateStr();
  if (punchType === 'in' && missedDate === todayStr && !options?.deferCheckInToCaller) {
    try {
      const { data: existingRows } = await supabase
        .from(DB_TABLES.ATTENDANCE)
        .select('id, check_in_time')
        .eq('employee_id', empId)
        .eq('date', todayStr)
        .order('session_number', { ascending: false })
        .limit(1);

      const latestAtt = existingRows?.[0];
      const now = new Date();
      const currentTime = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });

      if (!latestAtt) {
        await supabase
          .from(DB_TABLES.ATTENDANCE)
          .insert([{
            employee_id: empId,
            date: todayStr,
            status: 'Present',
            check_in_time: currentTime,
            check_out_time: null,
            punch_note: `[Missed Punch-In: ${reason || 'Late arrival'}]`,
            session_number: 1
          }]);
      } else if (!latestAtt.check_in_time) {
        await supabase
          .from(DB_TABLES.ATTENDANCE)
          .update({
            status: 'Present',
            check_in_time: currentTime,
            check_out_time: null,
            punch_note: `[Missed Punch-In: ${reason || 'Late arrival'}]`
          })
          .eq('id', latestAtt.id);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('hrms:attendance-updated'));
      }
    } catch (e) {
      console.warn('Could not auto-start attendance session on missed punch submit:', e);
    }
  }
}

/** Admin fetches all pending (or all) missed punch requests */
export async function fetchMissedPunchRequests(
  statusFilter?: MissedPunchStatus
): Promise<MissedPunchRequest[]> {
  let query = supabase
    .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
    .select(`
      id,
      employee_id,
      missed_date,
      punch_type,
      reason,
      status,
      admin_note,
      resolved_at,
      resolved_by,
      created_at
    `)
    .order('created_at', { ascending: false });

  if (statusFilter) {
    query = query.eq('status', statusFilter);
  }

  const { data, error } = await query;
  if (error) throw error;
  if (!data) return [];

  return data.map((r: any) => ({
    id: r.id,
    employeeId: r.employee_id,
    employeeName: r.employee_id, // We will map the real name in the UI
    missedDate: r.missed_date,
    punchType: (r.punch_type || 'out') as 'in' | 'out',
    reason: r.reason,
    status: r.status as MissedPunchStatus,
    adminNote: r.admin_note,
    resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_by,
    createdAt: r.created_at
  }));
}

/** Employee fetches their own missed punch requests */
export async function fetchEmployeeMissedPunches(
  empId: string
): Promise<MissedPunchRequest[]> {
  const { data, error } = await supabase
    .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
    .select(`
      id,
      employee_id,
      missed_date,
      punch_type,
      reason,
      status,
      admin_note,
      resolved_at,
      resolved_by,
      created_at
    `)
    .eq('employee_id', empId)
    .order('created_at', { ascending: false });

  if (error) throw error;
  if (!data) return [];

  return data.map((r: any) => ({
    id: r.id,
    employeeId: r.employee_id,
    employeeName: r.employee_id,
    missedDate: r.missed_date,
    punchType: (r.punch_type || 'out') as 'in' | 'out',
    reason: r.reason,
    status: r.status as MissedPunchStatus,
    adminNote: r.admin_note,
    resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_by,
    createdAt: r.created_at
  }));
}

/** Admin approves request → auto-closes or confirms the attendance session */
export async function approveMissedPunchRequest(
  requestId: string,
  empId: string,
  missedDate: string,
  punchType: 'in' | 'out',
  adminId: string,
  options?: {
    correctionTime?: string;     // optional manual override
    checkInTime?: string;        // optional manual override
    adminNote?: string;
    createdAt?: string;          // request creation timestamp (for exact applied time)
    scheduledShift?: {
      shiftStart?: string;
      shiftEnd?: string;
      shiftLabel?: string;
    };
  }
): Promise<void> {
  // 1. Resolve scheduled shift (from options or Duty Roster lookup)
  let hasExplicitRoster = Boolean(options?.scheduledShift?.shiftStart);
  let shiftStart = options?.scheduledShift?.shiftStart || '09:00';
  let shiftEnd = options?.scheduledShift?.shiftEnd || '17:00';
  let shiftLabel = options?.scheduledShift?.shiftLabel || 'Open Window (06:00–10:30)';

  if (!options?.scheduledShift) {
    try {
      const { data: rosterShift } = await supabase
        .from(DB_TABLES.DUTY_ROSTER)
        .select('shift_start, shift_end, shift_label')
        .eq('employee_id', empId)
        .eq('shift_date', missedDate)
        .maybeSingle();

      if (rosterShift) {
        hasExplicitRoster = true;
        if (rosterShift.shift_start) shiftStart = rosterShift.shift_start.slice(0, 5);
        if (rosterShift.shift_end) shiftEnd = rosterShift.shift_end.slice(0, 5);
        if (rosterShift.shift_label) shiftLabel = rosterShift.shift_label;
      }
    } catch (e) {
      console.warn('Could not fetch duty roster for missed punch approval:', e);
    }
  }

  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const isToday = missedDate === todayStr;

  // 1b. Count unique mispunch dates in this month up to missedDate to enforce 1-2 Grace / 3+ Half-Day Penalty rule
  const monthStr = missedDate.slice(0, 7);
  const [my, mm] = monthStr.split('-').map(Number);
  const monthEnd = `${monthStr}-${String(new Date(my, mm, 0).getDate()).padStart(2, '0')}`;
  let occurrenceRank = 1;
  try {
    const [{ data: monthAtt }, { data: monthMissed }] = await Promise.all([
      supabase
        .from(DB_TABLES.ATTENDANCE)
        .select('date, status, punch_note, check_in_time')
        .eq('employee_id', empId)
        .gte('date', `${monthStr}-01`)
        .lte('date', monthEnd),
      supabase
        .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
        .select('missed_date, status, admin_note')
        .eq('employee_id', empId)
        .gte('missed_date', `${monthStr}-01`)
        .lte('missed_date', monthEnd)
    ]);
    const priorDates = new Set<string>();
    (monthAtt || []).forEach((r: any) => {
      if (!r.date || r.date >= missedDate) return;
      const st = String(r.status || '').toLowerCase();
      if (st === 'leave' || st === 'weekoff' || st === 'absent') return;
      const noteLower = String(r.punch_note || '').toLowerCase();
      if (
        st === 'mispunch' ||
        ((noteLower.includes('auto punch-out') || noteLower.includes('auto-closed') || noteLower.includes('[missed punch') || noteLower.includes('missed #')) && (r.check_in_time || st === 'half-day'))
      ) {
        priorDates.add(r.date);
      }
    });
    (monthMissed || []).forEach((m: any) => {
      if (!m.missed_date || m.missed_date >= missedDate) return;
      const st = String(m.status || '').toLowerCase();
      const adm = String(m.admin_note || '').toLowerCase();
      if (st === 'approved' || st === 'pending' || (st === 'rejected' && (adm.includes('auto-resolved') || adm.includes('auto-expired')))) {
        priorDates.add(m.missed_date);
      }
    });
    occurrenceRank = priorDates.size + 1;
  } catch (e) {
    console.warn('Could not compute monthly mispunch occurrence rank:', e);
  }
  const isOverGracePenalty = isMispunchPenaltyOccurrence(occurrenceRank);
  const approvedDbStatus = isOverGracePenalty ? 'Half-day' : 'Present';
  const policyTag = isOverGracePenalty
    ? `Missed #${occurrenceRank} (Half-Day Penalty)`
    : `Missed #${occurrenceRank} (Grace)`;

  // 2. Determine exact applied timestamp from request's created_at (or current IST time when approving)
  const currentIstTime = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
  let appliedTimeStr: string;
  if (options?.checkInTime) {
    appliedTimeStr = options.checkInTime.length === 5 ? `${options.checkInTime}:00` : options.checkInTime;
  } else if (options?.createdAt) {
    const d = new Date(options.createdAt);
    appliedTimeStr = d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
  } else {
    try {
      const { data: reqData } = await supabase
        .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
        .select('created_at')
        .eq('id', requestId)
        .maybeSingle();
      if (reqData?.created_at) {
        const d = new Date(reqData.created_at);
        appliedTimeStr = d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
      } else {
        appliedTimeStr = currentIstTime;
      }
    } catch {
      appliedTimeStr = currentIstTime;
    }
  }
  if (appliedTimeStr.length === 5) appliedTimeStr = `${appliedTimeStr}:00`;

  if (punchType === 'out') {
    const { data: dayRows, error: fetchErr } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .select('id, check_in_time, check_out_time, session_number')
      .eq('employee_id', empId)
      .eq('date', missedDate)
      .order('session_number', { ascending: true });

    if (fetchErr) throw fetchErr;

    const allRows = dayRows || [];
    const anyCheckIn = allRows.find(r => r.check_in_time)?.check_in_time || null;
    const validOpenSessions = allRows.filter(r => Boolean(r.check_in_time) && r.check_out_time === null);
    const validClosedSessions = allRows.filter(r => Boolean(r.check_in_time) && r.check_out_time !== null);
    const orphanOutIds = allRows.filter(r => !r.check_in_time && Boolean(r.check_out_time)).map(r => r.id);
    const sessionsToUpdate = validOpenSessions.length > 0
      ? [validOpenSessions[validOpenSessions.length - 1]]
      : validClosedSessions.length > 0
        ? [validClosedSessions[validClosedSessions.length - 1]]
        : allRows.slice(-1);

    const resolveOutTime = (): string => {
      if (options?.correctionTime) {
        return options.correctionTime.length === 5 ? `${options.correctionTime}:00` : options.correctionTime;
      }
      // Use actual request / resolution IST timestamp (never fake general 18:00 or checkIn + 8h)
      return appliedTimeStr || currentIstTime;
    };

    const sessionOutTime = resolveOutTime();

    if (sessionsToUpdate.length > 0) {
      for (const session of sessionsToUpdate) {
        const effectiveIn = session.check_in_time || anyCheckIn;
        const updatePayload: any = {
          status: approvedDbStatus,
          check_out_time: sessionOutTime,
          punch_note: options?.adminNote || `Closed by Admin — Missed Punch-Out Approved at ${sessionOutTime} (${shiftLabel}) | ${policyTag}`
        };
        if (!session.check_in_time && effectiveIn) {
          updatePayload.check_in_time = effectiveIn;
        }
        const { error: updateErr } = await supabase
          .from(DB_TABLES.ATTENDANCE)
          .update(updatePayload)
          .eq('id', session.id);
        if (updateErr) throw updateErr;
      }
      if (orphanOutIds.length > 0 && validOpenSessions.length + validClosedSessions.length > 0) {
        const removableIds = orphanOutIds.filter(id => !sessionsToUpdate.some(s => s.id === id));
        if (removableIds.length > 0) {
          await supabase.from(DB_TABLES.ATTENDANCE).delete().in('id', removableIds);
        }
      }
    } else {
      const { error: insertErr } = await supabase
        .from(DB_TABLES.ATTENDANCE)
        .insert([{
          employee_id: empId,
          date: missedDate,
          status: approvedDbStatus,
          check_in_time: anyCheckIn,
          check_out_time: sessionOutTime,
          punch_note: options?.adminNote || `Closed by Admin — Missed Punch-Out Approved at ${sessionOutTime} (${shiftLabel}) | ${policyTag}`,
          session_number: 1
        }]);
      if (insertErr) throw insertErr;
    }
  } else if (punchType === 'in') {
    // Punch-In: Confirm attendance session preserving actual check-in/out times
    const { data: existingSessions, error: fetchErr } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .select('id, check_in_time, check_out_time')
      .eq('employee_id', empId)
      .eq('date', missedDate)
      .order('session_number', { ascending: true })
      .limit(1);

    if (fetchErr) throw fetchErr;

    const pastResolutionOut = options?.correctionTime
      ? (options.correctionTime.length === 5 ? `${options.correctionTime}:00` : options.correctionTime)
      : currentIstTime;

    if (existingSessions && existingSessions.length > 0) {
      const activeSession = existingSessions[0];
      const updatePayload: any = {
        status: approvedDbStatus,
        punch_note: options?.adminNote || `Missed Punch-In Approved by Admin (${shiftLabel}) | ${policyTag}`
      };
      if (!activeSession.check_in_time) {
        updatePayload.check_in_time = appliedTimeStr;
      }
      // If today, leave check_out_time null so live duty timer runs; if past date and unclosed, stamp resolution time
      if (!isToday && !activeSession.check_out_time) {
        updatePayload.check_out_time = pastResolutionOut;
      }

      const { error: updateErr } = await supabase
        .from(DB_TABLES.ATTENDANCE)
        .update(updatePayload)
        .eq('id', activeSession.id);
      if (updateErr) throw updateErr;
    } else {
      const { error: insertErr } = await supabase
        .from(DB_TABLES.ATTENDANCE)
        .insert([{
          employee_id: empId,
          date: missedDate,
          status: approvedDbStatus,
          check_in_time: appliedTimeStr,
          check_out_time: isToday ? null : pastResolutionOut,
          punch_note: options?.adminNote || `Missed Punch-In Approved by Admin (${shiftLabel}) | ${policyTag}`,
          session_number: 1
        }]);
      if (insertErr) throw insertErr;
    }
  }

  // 3. Update request status in database
  const { error } = await supabase
    .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
    .update({
      status: 'approved',
      admin_note: options?.adminNote || 'Approved by Admin',
      resolved_at: new Date().toISOString(),
      resolved_by: adminId
    })
    .eq('id', requestId);

  if (error) throw error;
}

/** Admin rejects request (employee must explain further or live with it) */
export async function rejectMissedPunchRequest(
  requestId: string,
  adminId: string,
  adminNote?: string
): Promise<void> {
  const { error } = await supabase
    .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
    .update({
      status: 'rejected',
      admin_note: adminNote || null,
      resolved_at: new Date().toISOString(),
      resolved_by: adminId
    })
    .eq('id', requestId);

  if (error) throw error;
}

/** Count pending requests — used for admin badge */
export async function countPendingMissedPunches(): Promise<number> {
  const { count, error } = await supabase
    .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
    .select('*', { count: 'exact', head: true })
    .eq('status', 'pending');

  if (error) return 0;
  return count ?? 0;
}

// Penalty calculation (calculateMissedPunchPenaltyHalfDays) is re-exported above from attendance-mispunch.ts using the 2-cycle policy.

/** Fetch monthly approved missed punches for payroll deduction calculation */
export async function getMonthlyApprovedMissedPunches(
  empId: string,
  month: string // YYYY-MM
): Promise<MissedPunchRequest[]> {
  const [y, m] = month.split('-').map(Number);
  const monthEnd = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
  const { data, error } = await supabase
    .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
    .select('*')
    .eq('employee_id', empId)
    .eq('status', 'approved')
    .gte('missed_date', `${month}-01`)
    .lte('missed_date', monthEnd);

  if (error) {
    console.warn('Error fetching monthly missed punches:', error);
    return [];
  }
  return (data || []).map((r: any) => ({
    id: r.id,
    employeeId: r.employee_id,
    employeeName: r.employee_id,
    missedDate: r.missed_date,
    punchType: (r.punch_type || 'out') as 'in' | 'out',
    reason: r.reason,
    status: r.status as MissedPunchStatus,
    adminNote: r.admin_note,
    resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_by,
    createdAt: r.created_at
  }));
}

