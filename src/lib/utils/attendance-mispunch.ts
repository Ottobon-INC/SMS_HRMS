import type {
  AttendanceRecord,
  AttendanceStatus,
  CheckInLog,
  Employee,
  LeaveRequest,
  MissedPunchRequest
} from '../../types';
import { computeWorkedHours } from '../../shared/utils/date-format';

export interface MispunchDiagnostics {
  occurrenceNumber: number; // 1-based rank in month (e.g. #1, #2, #3...)
  monthlyTotal: number;     // total mispunch days in this YYYY-MM
  isGrace: boolean;         // #1 or #2 -> Grace (₹0 deduction)
  isOverGrace: boolean;     // #3+ -> Half-day penalty unless overridden
  causeTitle: string;       // Short clear reason title
  causeDetail: string;      // Exact explanation of WHY it triggered
  timingComparison: string; // Shift start/end vs actual punch-in/out comparison
}

export interface ResolvedDayAttendance {
  status: AttendanceStatus | 'blank';
  isMispunch: boolean;
  isHalfDayPenalty: boolean;
  isFullDayWorked: boolean;
  isAdminOverride: boolean;
  sessionsCount: number;
  dayRecords: AttendanceRecord[];
  dayLogs: CheckInLog[];
  rec: AttendanceRecord | undefined;
  log: CheckInLog | undefined;
  leaveReq: LeaveRequest | undefined;
  missedRequests: MissedPunchRequest[];
  combinedNote: string;
  punchInTime: string | null;
  punchOutTime: string | null;
  totalHours: number | null;
  mispunchDiagnostics: MispunchDiagnostics | null;
}

export function hasMispunchMarker(note?: string | null): boolean {
  if (!note) return false;
  const lower = note.toLowerCase();
  return (
    lower.includes('[missed punch') ||
    lower.includes('missed punch-in') ||
    lower.includes('missed punch-out') ||
    lower.includes('auto punch-out') ||
    lower.includes('auto-closed by system (missed punch)') ||
    lower.includes('missed #')
  );
}

export function isHalfDayPenaltyNote(note?: string | null): boolean {
  if (!note) return false;
  const lower = note.toLowerCase();
  return (
    lower.includes('half-day deduction') ||
    lower.includes('half-day penalty') ||
    lower.includes('auto-closed by system (missed punch)')
  );
}

function getMonthRangeBounds(monthStr: string): { start: string; end: string } {
  const [yStr, mStr] = monthStr.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    start: `${monthStr}-01`,
    end: `${monthStr}-${String(lastDay).padStart(2, '0')}`
  };
}

export { getMonthRangeBounds };

export function pickAuthoritativeRecord(recs: AttendanceRecord[]): AttendanceRecord | undefined {
  if (!recs || recs.length === 0) return undefined;
  return (
    recs.find(r => Boolean(r.isAdminOverride)) ||
    recs.find(r => {
      const h = computeWorkedHours(r.checkInTime, r.checkOutTime);
      return h !== null && h >= 7.8;
    }) ||
    recs.find(r => (r.status || '').toLowerCase() === 'mispunch') ||
    recs.find(r => (r.status || '').toLowerCase() === 'present' && Boolean(r.checkInTime)) ||
    recs.find(r => Boolean(r.checkInTime && r.checkOutTime)) ||
    recs.find(r => Boolean(r.checkInTime)) ||
    recs[recs.length - 1]
  );
}

/**
 * Returns sorted list of unique YYYY-MM-DD dates in `monthStr` where `emp` had a valid mispunch event.
 */
export function getMonthlyMispunchDates(emp: Employee, monthStr: string): string[] {
  const dateSet = new Set<string>();

  // Helper: check if a date is Leave, Weekoff, or Absent (or overridden to non-mispunch by Admin)
  const isExcludedDate = (dStr: string): boolean => {
    const leave = (emp.leaveRequests || []).find(
      r => (r.status || '').toLowerCase() === 'approved' && r.fromDate <= dStr && r.toDate >= dStr
    );
    if (leave) return true;
    const rosterShift = (emp.shifts || []).find(s => s.shiftDate === dStr);
    if (rosterShift && (rosterShift.shiftLabel === 'Off' || rosterShift.shiftLabel?.toLowerCase().includes('off'))) {
      return true;
    }
    const recs = (emp.attendanceRecords || []).filter(r => r.date === dStr);
    const auth = pickAuthoritativeRecord(recs);
    const st = (auth?.status || '').toLowerCase();
    if (auth?.isAdminOverride) {
      return st !== 'mispunch';
    }
    if (st === 'leave' || st === 'weekoff' || st === 'absent') return true;
    return false;
  };

  (emp.missedPunchRequests || []).forEach(m => {
    if (!m.missedDate || !m.missedDate.startsWith(monthStr)) return;
    const st = (m.status || '').toLowerCase();
    const adminNoteLower = (m.adminNote || '').toLowerCase();
    const isValid =
      st === 'pending' ||
      st === 'approved' ||
      (st === 'rejected' && (adminNoteLower.includes('auto-resolved') || adminNoteLower.includes('auto-expired')));
    if (isValid && !isExcludedDate(m.missedDate)) {
      dateSet.add(m.missedDate);
    }
  });

  (emp.attendanceRecords || []).forEach(r => {
    if (!r.date || !r.date.startsWith(monthStr)) return;
    if (isExcludedDate(r.date)) return;
    const st = (r.status || '').toLowerCase();
    const hasMarker = hasMispunchMarker(r.punchNote) && Boolean(r.checkInTime || st === 'mispunch' || st === 'half-day');
    if (st === 'mispunch' || hasMarker) {
      dateSet.add(r.date);
    }
  });

  (emp.checkInLogs || []).forEach(l => {
    if (!l.date || !l.date.startsWith(monthStr)) return;
    if (isExcludedDate(l.date)) return;
    if (hasMispunchMarker(l.punchNote)) {
      dateSet.add(l.date);
    }
  });

  return Array.from(dateSet).sort();
}

function toMins(hhmm?: string | null): number | null {
  if (!hhmm) return null;
  const parts = hhmm.split(':').map(Number);
  if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return null;
  return parts[0] * 60 + parts[1];
}

function buildMispunchDiagnostics(
  emp: Employee,
  dayStr: string,
  punchInTime: string | null,
  punchOutTime: string | null,
  combinedNote: string,
  missedRequests: MissedPunchRequest[],
  log: CheckInLog | undefined,
  recStatus: string
): MispunchDiagnostics {
  const monthStr = dayStr.slice(0, 7);
  const allMonthDates = getMonthlyMispunchDates(emp, monthStr);
  const idx = allMonthDates.indexOf(dayStr);
  const occurrenceNumber = idx >= 0 ? idx + 1 : 1;
  const monthlyTotal = Math.max(allMonthDates.length, occurrenceNumber);
  const isGrace = occurrenceNumber <= 2;
  const isOverGrace = occurrenceNumber >= 3;

  const assignedShift = (emp.shifts || []).find(s => s.shiftDate === dayStr);
  const shiftLabel = assignedShift?.shiftLabel || 'Standard Duty Roster';
  const shiftStart = (assignedShift?.shiftStart || '09:00').slice(0, 5);
  const shiftEnd = (assignedShift?.shiftEnd || '17:00').slice(0, 5);

  const lowerNote = combinedNote.toLowerCase();
  const inRequest = missedRequests.find(m => m.punchType === 'in');
  const outRequest = missedRequests.find(m => m.punchType === 'out');

  const inMins = toMins(punchInTime);
  const shiftStartMins = toMins(shiftStart);
  let arrivalDiffText = '';
  if (inMins !== null && shiftStartMins !== null) {
    const diff = inMins - shiftStartMins;
    if (diff > 30) {
      arrivalDiffText = `${diff} mins late (past 30-min buffer after ${shiftStart})`;
    } else if (diff > 0) {
      arrivalDiffText = `${diff} mins after ${shiftStart} shift start`;
    } else if (diff < 0) {
      arrivalDiffText = `${Math.abs(diff)} mins before ${shiftStart} shift start`;
    } else {
      arrivalDiffText = `on time for ${shiftStart}`;
    }
  }

  let causeTitle = 'Mispunch Event';
  let causeDetail = '';

  const isAutoPunchOut = lowerNote.includes('auto punch-out') || lowerNote.includes('auto-closed by system');
  const isExpiredReq = missedRequests.some(m => (m.adminNote || '').toLowerCase().includes('auto-expired'));

  if (inRequest && (outRequest || isAutoPunchOut)) {
    causeTitle = 'Missed Punch-In & Auto-Closed Punch-Out';
    causeDetail =
      `Employee missed the direct Punch-In window for ${shiftLabel} (${shiftStart}–${shiftEnd}) and applied for Missed Punch-In` +
      `${inRequest.reason ? ` ("${inRequest.reason}")` : ''}. Additionally, no manual Punch-Out was recorded before cycle close (${punchOutTime || 'auto-closed'}).`;
  } else if (isExpiredReq) {
    const req = missedRequests.find(m => (m.adminNote || '').toLowerCase().includes('auto-expired')) || missedRequests[0];
    causeTitle = req?.punchType === 'in' ? 'Missed Punch-In Request Auto-Expired (24h Passed)' : 'Missed Punch-Out Request Auto-Expired (24h Passed)';
    causeDetail =
      `Employee submitted a Missed ${req?.punchType === 'in' ? 'Punch-In' : 'Punch-Out'} request` +
      `${req?.reason ? ` ("${req.reason}")` : ''}, which was not resolved within 24 hours and automatically closed as a Half-Day deduction.`;
  } else if (isAutoPunchOut && punchInTime && !inRequest) {
    causeTitle = 'Forgot to Punch Out (System Auto-Closed Shift)';
    causeDetail =
      `Employee punched IN at ${punchInTime}${arrivalDiffText ? ` (${arrivalDiffText})` : ''}, ` +
      `but did NOT punch OUT before end of shift / 24-hour reset (no Check-Out photo or GPS). System auto-closed the session at ${punchOutTime || '18:00:00'}.`;
  } else if (inRequest) {
    const reqStatusLabel = inRequest.status.toUpperCase();
    causeTitle = `Missed Punch-In (${inRequest.status === 'approved' ? 'Admin Approved' : inRequest.status === 'pending' ? 'Pending Review' : 'Auto-Resolved'})`;
    causeDetail =
      `Direct Punch-In window closed before employee checked in${arrivalDiffText ? ` (${arrivalDiffText})` : ''}. ` +
      `Employee submitted a Missed Punch-In request${inRequest.reason ? ` — Stated Reason: "${inRequest.reason}"` : ''} (Status: ${reqStatusLabel}${inRequest.resolvedBy ? ` by ${inRequest.resolvedBy}` : ''}).`;
  } else if (outRequest) {
    causeTitle = `Missed Punch-Out (${outRequest.status === 'approved' ? 'Admin Approved' : outRequest.status === 'pending' ? 'Pending Review' : 'Auto-Resolved'})`;
    causeDetail =
      `Employee punched in${punchInTime ? ` at ${punchInTime}` : ''} but missed punching out. ` +
      `Submitted Missed Punch-Out request${outRequest.reason ? ` ("${outRequest.reason}")` : ''} — Status: ${outRequest.status.toUpperCase()}${outRequest.resolvedBy ? ` by ${outRequest.resolvedBy}` : ''}.`;
  } else if (isAutoPunchOut && !punchInTime) {
    causeTitle = 'Auto-Closed Unpunched / Missing Check-In Session';
    causeDetail =
      `System closed an incomplete record at ${punchOutTime || '18:00:00'} with no valid Punch-In timestamp (${combinedNote || 'Auto-closed'}).`;
  } else if (recStatus === 'mispunch') {
    causeTitle = 'Marked as Mispunch';
    causeDetail = combinedNote
      ? `Flagged as Mispunch with recorded note: "${combinedNote}".`
      : 'Attendance status is recorded as Mispunch (manual/system flag).';
  } else {
    causeTitle = 'System Mispunch Marker Detected';
    causeDetail = combinedNote || 'Mispunch flag detected on attendance record.';
  }

  const outVerification = !punchOutTime
    ? 'Not Punched Out'
    : isAutoPunchOut || (!log?.checkOutPhotoUrl && !log?.checkOutLocation)
      ? `${punchOutTime} (System/Admin closed — no selfie/GPS)`
      : `${punchOutTime} (Verified Punch-Out)`;

  const timingComparison =
    `Shift (${shiftLabel}): ${shiftStart}–${shiftEnd} • ` +
    `In: ${punchInTime || 'None'}${arrivalDiffText ? ` (${arrivalDiffText})` : ''} • ` +
    `Out: ${outVerification}`;

  return {
    occurrenceNumber,
    monthlyTotal,
    isGrace,
    isOverGrace,
    causeTitle,
    causeDetail,
    timingComparison
  };
}

export function resolveDayAttendance(
  emp: Employee,
  dayStr: string,
  todayStr: string
): ResolvedDayAttendance {
  const isPastDay = dayStr < todayStr;
  const isToday = dayStr === todayStr;
  const isEmployed = !emp.joiningDate || dayStr >= emp.joiningDate;

  const recs = (emp.attendanceRecords || []).filter(r => r.date === dayStr);
  const logs = (emp.checkInLogs || []).filter(l => l.date === dayStr);
  const leaveReq = (emp.leaveRequests || []).find(
    r => (r.status || '').toLowerCase() === 'approved' && r.fromDate <= dayStr && r.toDate >= dayStr
  );
  const allMissedOnDay = (emp.missedPunchRequests || []).filter(m => m.missedDate === dayStr);
  const validMissedOnDay = allMissedOnDay.filter(m => {
    const st = (m.status || '').toLowerCase();
    const adminNoteLower = (m.adminNote || '').toLowerCase();
    if (st === 'pending' || st === 'approved') return true;
    if (st === 'rejected' && (adminNoteLower.includes('auto-resolved') || adminNoteLower.includes('auto-expired'))) {
      return true;
    }
    return false;
  });

  const rosterShift = (emp.shifts || []).find(s => s.shiftDate === dayStr);
  const isRosterOff = Boolean(
    rosterShift && (rosterShift.shiftLabel === 'Off' || rosterShift.shiftLabel?.toLowerCase().includes('off'))
  );

  const rec = pickAuthoritativeRecord(recs);
  const log =
    (rec?.id ? logs.find(l => l.id === rec.id) : undefined) ||
    logs.find(l => Boolean(l.checkInTime && l.checkOutTime)) ||
    logs.find(l => Boolean(l.checkInTime)) ||
    logs[logs.length - 1];

  const punchInTime = rec?.checkInTime || log?.checkInTime || null;
  const punchOutTime = rec?.checkOutTime || log?.checkOutTime || null;
  const totalHours = computeWorkedHours(punchInTime, punchOutTime) ?? log?.totalHours ?? null;

  const noteSet = new Set<string>();
  recs.forEach(r => {
    if (r.punchNote?.trim()) noteSet.add(r.punchNote.trim());
  });
  logs.forEach(l => {
    if (l.punchNote?.trim()) noteSet.add(l.punchNote.trim());
  });
  const combinedNote = Array.from(noteSet).join(' | ');

  const recStatus = ((rec?.status || '') as string).toLowerCase() as AttendanceStatus | '';
  const isAdminOverride = Boolean(rec?.isAdminOverride);

  // If Admin explicitly overrode this day, honor Admin's decision without restriction
  if (isAdminOverride && recStatus) {
    const isMispunchStatus = recStatus === 'mispunch';
    const diagnostics = isMispunchStatus
      ? buildMispunchDiagnostics(emp, dayStr, punchInTime, punchOutTime, combinedNote, validMissedOnDay, log, recStatus)
      : null;
    const isHalfPenalty = recStatus === 'half-day' && isHalfDayPenaltyNote(combinedNote);
    const isFullWorked =
      recStatus === 'present' &&
      Boolean(punchInTime && punchOutTime && totalHours !== null && totalHours >= 7.8);

    return {
      status: recStatus,
      isMispunch: isMispunchStatus,
      isHalfDayPenalty: isHalfPenalty,
      isFullDayWorked: isFullWorked,
      isAdminOverride: true,
      sessionsCount: recs.length,
      dayRecords: recs,
      dayLogs: logs,
      rec,
      log,
      leaveReq,
      missedRequests: validMissedOnDay,
      combinedNote,
      punchInTime,
      punchOutTime,
      totalHours,
      mispunchDiagnostics: diagnostics
    };
  }

  const isWeekoff =
    leaveReq?.type === 'weekoff' ||
    isRosterOff ||
    recStatus === 'weekoff';
  const isLeave =
    !isWeekoff &&
    (Boolean(leaveReq) || recStatus === 'leave');
  const isAbsentExplicit = !isLeave && !isWeekoff && recStatus === 'absent';

  const noteMispunch =
    recs.some(r => hasMispunchMarker(r.punchNote) && Boolean(r.checkInTime || (r.status || '').toLowerCase() === 'mispunch' || (r.status || '').toLowerCase() === 'half-day')) ||
    logs.some(l => hasMispunchMarker(l.punchNote));

  const isMispunch =
    !isLeave &&
    !isWeekoff &&
    !isAbsentExplicit &&
    (recStatus === 'mispunch' || validMissedOnDay.length > 0 || noteMispunch);

  const diagnostics = isMispunch
    ? buildMispunchDiagnostics(emp, dayStr, punchInTime, punchOutTime, combinedNote, validMissedOnDay, log, recStatus)
    : null;

  const hasPenaltyMarker = isHalfDayPenaltyNote(combinedNote) ||
    validMissedOnDay.some(m => (m.adminNote || '').toLowerCase().includes('half-day'));

  const isFullDayWorked = Boolean(
    punchInTime &&
    punchOutTime &&
    totalHours !== null &&
    totalHours >= 7.8 &&
    !leaveReq &&
    !hasPenaltyMarker &&
    !(isMispunch && diagnostics?.isOverGrace)
  );

  // Policy: 1st & 2nd mispunches are Grace (Present), 3rd+ mispunches incur 0.5-Day Half-Day deduction!
  const isHalfDayPenalty =
    !isLeave &&
    !isWeekoff &&
    !isAbsentExplicit &&
    (
      recStatus === 'half-day' ||
      hasPenaltyMarker ||
      (isMispunch && Boolean(diagnostics?.isOverGrace))
    ) &&
    !isFullDayWorked;

  let status: AttendanceStatus | 'blank' = 'blank';
  if (isLeave) {
    status = 'leave';
  } else if (isWeekoff) {
    status = 'weekoff';
  } else if (isAbsentExplicit) {
    status = 'absent';
  } else if (isMispunch) {
    status = 'mispunch';
  } else if (rec && rec.status) {
    status = isFullDayWorked ? 'present' : (recStatus || 'present');
  } else if (log && log.checkInTime) {
    status = totalHours !== null && totalHours < 4 ? 'half-day' : 'present';
  } else if (isToday && emp.isCheckedIn) {
    status = 'present';
  } else if (isPastDay && isEmployed) {
    status = 'absent';
  }

  return {
    status,
    isMispunch,
    isHalfDayPenalty,
    isFullDayWorked,
    isAdminOverride: false,
    sessionsCount: recs.length,
    dayRecords: recs,
    dayLogs: logs,
    rec,
    log,
    leaveReq,
    missedRequests: validMissedOnDay,
    combinedNote,
    punchInTime,
    punchOutTime,
    totalHours,
    mispunchDiagnostics: diagnostics
  };
}
