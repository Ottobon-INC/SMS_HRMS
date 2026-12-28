import type {
  AttendanceRecord,
  AttendanceStatus,
  CheckInLog,
  Employee,
  LeaveRequest,
  MissedPunchRequest
} from '../../types';
import {
  computeWorkedHours,
  evaluateEarlyExitPolicy,
  getIstDateStr,
  getIstEpochMs,
  getRequiredShiftHours,
} from '../../shared/utils/date-format';

export interface MispunchDiagnostics {
  occurrenceNumber: number; // 1-based rank in month (#1, #2, #3...)
  monthlyTotal: number;     // total mispunch days in this YYYY-MM
  isGrace: boolean;         // #1, #2, #4, #5 -> Grace (₹0 deduction)
  isOverGrace: boolean;     // #3 and #6+ -> 0.5-Day Half-Day deduction
  causeTitle: string;       // Short clear reason title
  causeDetail: string;      // Exact explanation of WHY it triggered
  timingComparison: string; // Shift start/end vs actual punch-in/out comparison
  shiftLabelDisplay: string; // Human-readable shift or snapped unassigned slot label
}

/**
 * 2-Cycle Monthly Mispunch Policy:
 * - Cycle 1: #1 Grace, #2 Grace, #3 Half-Day Cut (0.5d)
 * - Cycle 2: #4 Grace, #5 Grace, #6 onwards Half-Day Cut (0.5d per occurrence)
 */
export function isMispunchPenaltyOccurrence(occurrenceNumber: number): boolean {
  return occurrenceNumber === 3 || occurrenceNumber >= 6;
}

export function calculateMissedPunchPenaltyHalfDays(missedPunchCount: number): number {
  if (missedPunchCount < 3) return 0;
  if (missedPunchCount <= 5) return 1; // Only #3 cuts 0.5d; #4 & #5 are Cycle 2 grace
  return 1 + (missedPunchCount - 5); // #6+ cut 0.5d each
}

export interface EarlyExitDiagnostics {
  occurrenceNumber: number;
  monthlyTotal: number;
  isGrace: boolean;
  isOverGrace: boolean;
  isExplicitHalfDay: boolean;
  isUnderHalfShift: boolean;
  requiredHours: number;
  reason?: string;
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
  requiredHours: number;
  hasOpenSession: boolean;
  hasOrphanOutRow: boolean;
  mispunchDiagnostics: MispunchDiagnostics | null;
  earlyExitDiagnostics: EarlyExitDiagnostics | null;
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
export function getMonthlyMispunchDates(
  emp: Employee,
  monthStr: string,
  todayStr: string = getIstDateStr()
): string[] {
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

  // Also include past unclosed check-ins (> 18h old without checkout) as mispunch events
  const nowMs = Date.now();
  const byDate = new Map<string, AttendanceRecord[]>();
  (emp.attendanceRecords || []).forEach(r => {
    if (!r.date || !r.date.startsWith(monthStr) || r.date >= todayStr) return;
    const arr = byDate.get(r.date) || [];
    arr.push(r);
    byDate.set(r.date, arr);
  });
  byDate.forEach((dayRecs, dStr) => {
    if (isExcludedDate(dStr) || dateSet.has(dStr)) return;
    const hasCompleted = dayRecs.some(r => Boolean(r.checkInTime && r.checkOutTime));
    const openRec = dayRecs.find(r => Boolean(r.checkInTime && !r.checkOutTime));
    if (!hasCompleted && openRec?.checkInTime) {
      const startMs = getIstEpochMs(dStr, openRec.checkInTime);
      const elapsedHrs = startMs !== null ? (nowMs - startMs) / 3600000 : 24;
      if (elapsedHrs >= 18) {
        dateSet.add(dStr);
      }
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

/**
 * Returns sorted list of unique YYYY-MM-DD dates in `monthStr` where `emp` had a short-hour / Early Exit day
 * (non-leave, non-weekoff, non-absent, non-mispunch, non-admin-override).
 */
export function getMonthlyEarlyExitDates(
  emp: Employee,
  monthStr: string,
  todayStr: string = getIstDateStr()
): string[] {
  const mispunchDates = new Set(getMonthlyMispunchDates(emp, monthStr, todayStr));
  const byDate = new Map<string, AttendanceRecord[]>();
  (emp.attendanceRecords || []).forEach(r => {
    if (!r.date || !r.date.startsWith(monthStr)) return;
    const arr = byDate.get(r.date) || [];
    arr.push(r);
    byDate.set(r.date, arr);
  });

  const earlyDates: string[] = [];
  byDate.forEach((recs, dStr) => {
    if (mispunchDates.has(dStr)) return;
    const leave = (emp.leaveRequests || []).find(
      r => (r.status || '').toLowerCase() === 'approved' && r.fromDate <= dStr && r.toDate >= dStr
    );
    if (leave) return;
    const rosterShift = (emp.shifts || []).find(s => s.shiftDate === dStr);
    if (rosterShift && (rosterShift.shiftLabel === 'Off' || rosterShift.shiftLabel?.toLowerCase().includes('off'))) {
      return;
    }
    const auth = pickAuthoritativeRecord(recs);
    const st = (auth?.status || '').toLowerCase();
    if (auth?.isAdminOverride || st === 'leave' || st === 'weekoff' || st === 'absent' || st === 'holiday' || st === 'mispunch') {
      return;
    }
    const completed = recs.filter(r => Boolean(r.checkInTime && r.checkOutTime));
    const hasOpen = recs.some(r => Boolean(r.checkInTime && !r.checkOutTime));
    if (hasOpen || completed.length === 0) return;

    const sumHrs = parseFloat(completed.reduce((acc, r) => acc + (computeWorkedHours(r.checkInTime, r.checkOutTime) || 0), 0).toFixed(2));
    const reqHrs = getRequiredShiftHours(rosterShift);
    if (sumHrs < reqHrs - 0.2) {
      earlyDates.push(dStr);
    }
  });

  return earlyDates.sort();
}

function toMins(hhmm?: string | null): number | null {
  if (!hhmm) return null;
  const parts = hhmm.split(':').map(Number);
  if (parts.length < 2 || isNaN(parts[0]) || isNaN(parts[1])) return null;
  return parts[0] * 60 + parts[1];
}

export function resolveEffectiveShiftForDay(
  assignedShift: { shiftLabel?: string; shiftStart?: string; shiftEnd?: string } | undefined,
  punchInTime: string | null
): { shiftLabel: string; shiftStart: string; shiftEnd: string; isUnassignedWindow: boolean } {
  if (assignedShift && assignedShift.shiftStart) {
    return {
      shiftLabel: assignedShift.shiftLabel || 'Assigned Shift',
      shiftStart: assignedShift.shiftStart.slice(0, 5),
      shiftEnd: (assignedShift.shiftEnd || '17:00').slice(0, 5),
      isUnassignedWindow: false
    };
  }

  // Unassigned Day: use the open 06:00–10:30 snapped slot, Afternoon (13:00–21:00), or Night (20:00–04:00)
  const inMins = toMins(punchInTime);
  if (inMins !== null) {
    if (inMins >= 6 * 60 && inMins <= 10 * 60 + 30) {
      const slotHour = Math.min(10, Math.max(6, Math.ceil((inMins - 30) / 60)));
      const endHour = (slotHour + 8) % 24;
      const startStr = `${String(slotHour).padStart(2, '0')}:00`;
      const endStr = `${String(endHour).padStart(2, '0')}:00`;
      return {
        shiftLabel: `Open Window Slot (${startStr}–${endStr})`,
        shiftStart: startStr,
        shiftEnd: endStr,
        isUnassignedWindow: true
      };
    }
    if (inMins >= 13 * 60 && inMins <= 13 * 60 + 30) {
      return { shiftLabel: 'Afternoon Shift (13:00–21:00)', shiftStart: '13:00', shiftEnd: '21:00', isUnassignedWindow: true };
    }
    if (inMins > 13 * 60 + 30 && inMins < 19 * 60 + 30) {
      return { shiftLabel: 'Afternoon Shift (13:00–21:00)', shiftStart: '13:00', shiftEnd: '21:00', isUnassignedWindow: true };
    }
    if (inMins >= 20 * 60 && inMins <= 20 * 60 + 30) {
      return { shiftLabel: 'Night Shift (20:00–04:00)', shiftStart: '20:00', shiftEnd: '04:00', isUnassignedWindow: true };
    }
    if (inMins > 19 * 60 + 30) {
      return { shiftLabel: 'Night Shift (20:00–04:00)', shiftStart: '20:00', shiftEnd: '04:00', isUnassignedWindow: true };
    }
  }

  return {
    shiftLabel: 'Open Window (06:00–10:30)',
    shiftStart: '09:00',
    shiftEnd: '17:00',
    isUnassignedWindow: true
  };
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
  const allMonthDates = getMonthlyMispunchDates(emp, monthStr, getIstDateStr());
  const idx = allMonthDates.indexOf(dayStr);
  const occurrenceNumber = idx >= 0 ? idx + 1 : 1;
  const monthlyTotal = Math.max(allMonthDates.length, occurrenceNumber);
  const isOverGrace = isMispunchPenaltyOccurrence(occurrenceNumber);
  const isGrace = !isOverGrace;

  const assignedShift = (emp.shifts || []).find(s => s.shiftDate === dayStr);
  const { shiftLabel, shiftStart, shiftEnd, isUnassignedWindow } = resolveEffectiveShiftForDay(assignedShift, punchInTime);

  const lowerNote = combinedNote.toLowerCase();
  const inRequest = missedRequests.find(m => m.punchType === 'in');
  const outRequest = missedRequests.find(m => m.punchType === 'out');

  const inMins = toMins(punchInTime);
  const shiftStartMins = toMins(shiftStart);
  let arrivalDiffText = '';
  if (inMins !== null && shiftStartMins !== null) {
    if (isUnassignedWindow) {
      if (inMins >= 6 * 60 && inMins <= 10 * 60 + 30) {
        const diff = inMins - shiftStartMins;
        arrivalDiffText = diff >= 0
          ? `within 06:00–10:30 open window (${shiftStart} slot)`
          : `${Math.abs(diff)} mins before ${shiftStart} slot`;
      } else if (inMins >= 13 * 60 && inMins <= 13 * 60 + 30) {
        arrivalDiffText = `on time within 13:00–13:30 Afternoon window`;
      } else if (inMins > 13 * 60 + 30 && inMins < 19 * 60 + 30) {
        arrivalDiffText = `${inMins - (13 * 60 + 30)} mins past 13:30 Afternoon cutoff`;
      } else if (inMins >= 20 * 60 && inMins <= 20 * 60 + 30) {
        arrivalDiffText = `on time within 20:00–20:30 Night window`;
      } else if (inMins > 20 * 60 + 30) {
        arrivalDiffText = `${inMins - (20 * 60 + 30)} mins past 20:30 Night cutoff`;
      } else if (inMins > 10 * 60 + 30 && inMins < 13 * 60) {
        arrivalDiffText = `${inMins - (10 * 60 + 30)} mins past 10:30 Morning cutoff`;
      } else {
        arrivalDiffText = `outside unassigned punch-in windows`;
      }
    } else {
      const rawDiff = inMins - shiftStartMins;
      const diff = Math.abs(rawDiff) > 720 ? (rawDiff > 0 ? rawDiff - 1440 : rawDiff + 1440) : rawDiff;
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
  }

  let causeTitle = 'Mispunch Event';
  let causeDetail = '';

  const isAutoPunchOut = lowerNote.includes('auto punch-out') || lowerNote.includes('auto-closed by system');
  const isExpiredReq = missedRequests.some(m => (m.adminNote || '').toLowerCase().includes('auto-expired'));

  if (inRequest && (outRequest || isAutoPunchOut)) {
    causeTitle = 'Missed Punch-In & Auto-Closed Punch-Out';
    causeDetail =
      `Employee missed the direct Punch-In window for ${shiftLabel}${inRequest.reason ? ` ("${inRequest.reason}")` : ''} and did not record a manual Punch-Out before cycle close (${punchOutTime ? `auto-closed at ${punchOutTime}` : 'auto-closed'}).`;
  } else if (isExpiredReq) {
    const req = missedRequests.find(m => (m.adminNote || '').toLowerCase().includes('auto-expired')) || missedRequests[0];
    causeTitle = req?.punchType === 'in' ? 'Missed Punch-In Request Auto-Expired (24h Passed)' : 'Missed Punch-Out Request Auto-Expired (24h Passed)';
    causeDetail =
      `Employee submitted a Missed ${req?.punchType === 'in' ? 'Punch-In' : 'Punch-Out'} request` +
      `${req?.reason ? ` ("${req.reason}")` : ''}, which was not resolved within 24 hours and auto-closed under the 2-cycle mispunch policy.`;
  } else if (isAutoPunchOut && punchInTime && !inRequest) {
    causeTitle = 'Forgot to Punch Out (Auto Punch-Out)';
    causeDetail =
      `Employee punched IN at ${punchInTime}${arrivalDiffText ? ` (${arrivalDiffText})` : ''}, ` +
      `but missed manual Punch-Out (no selfie/GPS out-punch). Auto Punch-Out recorded at ${punchOutTime || 'system close time'}.`;
  } else if (inRequest) {
    const reqStatusLabel = inRequest.status.toUpperCase();
    causeTitle = `Missed Punch-In (${inRequest.status === 'approved' ? 'Admin Approved' : inRequest.status === 'pending' ? 'Pending Review' : 'Auto-Resolved'})`;
    causeDetail =
      `Employee missed direct Punch-In${arrivalDiffText ? ` (${arrivalDiffText})` : ''} and submitted a Missed Punch-In request` +
      `${inRequest.reason ? ` — "${inRequest.reason}"` : ''} (Status: ${reqStatusLabel}${inRequest.resolvedBy ? ` by ${inRequest.resolvedBy}` : ''}).`;
  } else if (outRequest) {
    causeTitle = `Missed Punch-Out (${outRequest.status === 'approved' ? 'Admin Approved' : outRequest.status === 'pending' ? 'Pending Review' : 'Auto-Resolved'})`;
    causeDetail = punchInTime
      ? `Employee punched in at ${punchInTime} but missed punching out. Submitted Missed Punch-Out request${outRequest.reason ? ` ("${outRequest.reason}")` : ''} — Status: ${outRequest.status.toUpperCase()}${outRequest.resolvedBy ? ` by ${outRequest.resolvedBy}` : ''}.`
      : `Employee submitted Missed Punch-Out request${outRequest.reason ? ` ("${outRequest.reason}")` : ''}, but no Punch-In timestamp was recorded on this date (use Edit Entry below to set actual Punch-In / Out times).`;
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

  const inVerification = !punchInTime
    ? 'None (Missed Punch-In)'
    : inRequest && !log?.photoUrl && !log?.checkInLocation
      ? `${punchInTime} (General / Approved Time — No Selfie)`
      : `${punchInTime}${arrivalDiffText ? ` (${arrivalDiffText})` : ''}`;

  const outVerification = !punchOutTime
    ? 'Not Punched Out'
    : isAutoPunchOut
      ? `${punchOutTime} (Auto Punch-Out Timestamp)`
      : outRequest || (inRequest && !log?.checkOutPhotoUrl && !log?.checkOutLocation)
        ? `${punchOutTime} (Missed Request / Approved Timestamp)`
        : `${punchOutTime} (Verified Punch-Out)`;

  const timingComparison =
    `${shiftLabel}: ${shiftStart}–${shiftEnd} • In: ${inVerification} • Out: ${outVerification}`;

  return {
    occurrenceNumber,
    monthlyTotal,
    isGrace,
    isOverGrace,
    causeTitle,
    causeDetail,
    timingComparison,
    shiftLabelDisplay: shiftLabel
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
  const completedRows = recs.filter(r => Boolean(r.checkInTime && r.checkOutTime));
  const openRows = recs.filter(r => Boolean(r.checkInTime && !r.checkOutTime));
  const orphanOutRows = recs.filter(r => Boolean(!r.checkInTime && r.checkOutTime));
  const hasOpenSession = openRows.length > 0;
  const hasOrphanOutRow = orphanOutRows.length > 0;

  const log =
    (rec?.id && rec.checkInTime ? logs.find(l => l.id === rec.id) : undefined) ||
    logs.find(l => Boolean(l.checkInTime && l.checkOutTime)) ||
    logs.find(l => Boolean(l.checkInTime)) ||
    logs[logs.length - 1];

  // Never pair checkIn from one session row with an orphan checkout from another row
  const punchInTime =
    rec?.checkInTime ||
    completedRows[0]?.checkInTime ||
    openRows[0]?.checkInTime ||
    log?.checkInTime ||
    null;

  const punchOutTime =
    (rec?.checkInTime && rec?.checkOutTime ? rec.checkOutTime : null) ||
    completedRows[completedRows.length - 1]?.checkOutTime ||
    (!hasOpenSession && !punchInTime ? (orphanOutRows[0]?.checkOutTime || rec?.checkOutTime || null) : null);

  let totalHours: number | null = null;
  if (completedRows.length > 0) {
    const sumHrs = completedRows.reduce((acc, r) => acc + (computeWorkedHours(r.checkInTime, r.checkOutTime) || 0), 0);
    totalHours = parseFloat(sumHrs.toFixed(2));
  } else if (rec?.checkInTime && rec?.checkOutTime) {
    totalHours = computeWorkedHours(rec.checkInTime, rec.checkOutTime);
  } else if (!hasOpenSession && log?.checkInTime && log?.checkOutTime) {
    totalHours = computeWorkedHours(log.checkInTime, log.checkOutTime) ?? log.totalHours ?? null;
  }

  const requiredHours = getRequiredShiftHours(rosterShift);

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
      Boolean(punchInTime && punchOutTime && totalHours !== null && totalHours >= requiredHours - 0.2);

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
      requiredHours,
      hasOpenSession,
      hasOrphanOutRow,
      mispunchDiagnostics: diagnostics,
      earlyExitDiagnostics: null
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

  const isPastUnclosed = Boolean(
    isPastDay &&
    hasOpenSession &&
    completedRows.length === 0 &&
    punchInTime &&
    (() => {
      const startMs = getIstEpochMs(dayStr, punchInTime);
      return startMs === null || (Date.now() - startMs) / 3600000 >= 18;
    })()
  );

  const isMispunch =
    !isLeave &&
    !isWeekoff &&
    !isAbsentExplicit &&
    (recStatus === 'mispunch' || validMissedOnDay.length > 0 || noteMispunch || isPastUnclosed);

  const diagnostics = isMispunch
    ? buildMispunchDiagnostics(emp, dayStr, punchInTime, punchOutTime, combinedNote || (isPastUnclosed ? 'Auto-detected: missed punch-out on past shift' : ''), validMissedOnDay, log, recStatus)
    : null;

  const hasPenaltyMarker = isHalfDayPenaltyNote(combinedNote) ||
    validMissedOnDay.some(m => (m.adminNote || '').toLowerCase().includes('half-day'));

  const isFullDayWorked = Boolean(
    punchInTime &&
    punchOutTime &&
    !(isToday && hasOpenSession && (totalHours === null || totalHours < requiredHours - 0.2)) &&
    totalHours !== null &&
    totalHours >= requiredHours - 0.2 &&
    !leaveReq &&
    !isMispunch &&
    !hasPenaltyMarker
  );

  // Check completed short-hour shifts (< requiredHours - 0.2) under company 2-Cycle Early Exit policy
  const isCompletedShortShift = Boolean(
    !isLeave &&
    !isWeekoff &&
    !isAbsentExplicit &&
    !isMispunch &&
    !hasOpenSession &&
    totalHours !== null &&
    totalHours < requiredHours - 0.2
  );

  let earlyExitDiagnostics: EarlyExitDiagnostics | null = null;
  if (isCompletedShortShift && totalHours !== null) {
    const allEarlyDates = getMonthlyEarlyExitDates(emp, dayStr.slice(0, 7), todayStr);
    const idx = allEarlyDates.indexOf(dayStr);
    const occurrenceNumber = idx >= 0 ? idx + 1 : 1;
    const monthlyTotal = Math.max(allEarlyDates.length, occurrenceNumber);
    const isExplicitHalfDay = recStatus === 'half-day';
    const isUnderHalfShift = totalHours < 4.0;
    const isOverGrace = isExplicitHalfDay || isUnderHalfShift || isMispunchPenaltyOccurrence(occurrenceNumber);
    const earlyMatch = combinedNote.match(/\[Early Exit #?\d*:\s*(.*?)\]/i);
    earlyExitDiagnostics = {
      occurrenceNumber,
      monthlyTotal,
      isGrace: !isOverGrace,
      isOverGrace,
      isExplicitHalfDay,
      isUnderHalfShift,
      requiredHours,
      reason: earlyMatch ? earlyMatch[1]?.trim() : undefined,
    };
  }

  const isEarlyExitGrace = Boolean(earlyExitDiagnostics?.isGrace);
  const isShortShiftHalfDay = Boolean(earlyExitDiagnostics?.isOverGrace);

  // Policy (2 Cycles of 3): #1, #2 Grace -> #3 Half-Day Cut -> #4, #5 Grace -> #6+ Half-Day Cut
  const isHalfDayPenalty = isMispunch
    ? Boolean(diagnostics?.isOverGrace)
    : !isLeave &&
      !isWeekoff &&
      !isAbsentExplicit &&
      (recStatus === 'half-day' || hasPenaltyMarker || isShortShiftHalfDay) &&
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
  } else if (recStatus === 'half-day' && !isFullDayWorked) {
    // Always preserve explicit Half-day records in DB (amber H) unless full shift worked
    status = 'half-day';
  } else if (isCompletedShortShift) {
    // Show ALL Early Exit / short-hour shifts visually as amber Half-Day ('half-day' -> H) so Admin sees why,
    // while #1/#2/#4/#5 Grace keeps isHalfDayPenalty = false (full 1.0 Present credit, ₹0 pay cut)
    status = 'half-day';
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
    requiredHours,
    hasOpenSession,
    hasOrphanOutRow,
    mispunchDiagnostics: diagnostics,
    earlyExitDiagnostics
  };
}
