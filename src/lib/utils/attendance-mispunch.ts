import type {
  AttendanceRecord,
  AttendanceStatus,
  CheckInLog,
  Employee,
  LeaveRequest,
  MissedPunchRequest
} from '../../types';

export interface ResolvedDayAttendance {
  status: AttendanceStatus | 'blank';
  isMispunch: boolean;
  isHalfDayPenalty: boolean;
  isFullDayWorked: boolean;
  rec: AttendanceRecord | undefined;
  log: CheckInLog | undefined;
  leaveReq: LeaveRequest | undefined;
  missedRequests: MissedPunchRequest[];
  combinedNote: string;
  punchInTime: string | null;
  punchOutTime: string | null;
  totalHours: number | null;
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
    // Count auto-expired 24-hr cycle items as mispunch events, unless auto-rejected due to Leave/Absent
    if (st === 'rejected' && (adminNoteLower.includes('auto-resolved') || adminNoteLower.includes('auto-expired'))) {
      return true;
    }
    return false;
  });

  const rosterShift = (emp.shifts || []).find(s => s.shiftDate === dayStr);
  const isRosterOff = Boolean(
    rosterShift && (rosterShift.shiftLabel === 'Off' || rosterShift.shiftLabel?.toLowerCase().includes('off'))
  );

  // Pick richest record & log if multiple sessions exist on same date
  const rec =
    recs.find(r => (r.status || '').toLowerCase() === 'mispunch') ||
    recs.find(r => Boolean(r.checkInTime && r.checkOutTime)) ||
    recs.find(r => Boolean(r.checkInTime)) ||
    recs[recs.length - 1];

  const log =
    logs.find(l => Boolean(l.checkInTime && l.checkOutTime)) ||
    logs.find(l => Boolean(l.checkInTime)) ||
    logs[logs.length - 1];

  const punchInTime = log?.checkInTime || rec?.checkInTime || null;
  const punchOutTime = log?.checkOutTime || rec?.checkOutTime || null;

  let totalHours = log?.totalHours ?? null;
  if (totalHours === null && punchInTime && punchOutTime) {
    const [ih, im] = punchInTime.split(':').map(Number);
    const [oh, om] = punchOutTime.split(':').map(Number);
    const diff = (oh + om / 60) - (ih + im / 60);
    totalHours = diff >= 0 ? Math.round(diff * 100) / 100 : Math.round((diff + 24) * 100) / 100;
  }

  const noteSet = new Set<string>();
  recs.forEach(r => {
    if (r.punchNote?.trim()) noteSet.add(r.punchNote.trim());
  });
  logs.forEach(l => {
    if (l.punchNote?.trim()) noteSet.add(l.punchNote.trim());
  });
  const combinedNote = Array.from(noteSet).join(' | ');
  const lowerNote = combinedNote.toLowerCase();

  const recStatus = ((rec?.status || '') as string).toLowerCase() as AttendanceStatus | '';
  const isWeekoff =
    leaveReq?.type === 'weekoff' ||
    isRosterOff ||
    recStatus === 'weekoff';
  const isLeave =
    !isWeekoff &&
    (Boolean(leaveReq) || recStatus === 'leave');
  const isAbsentExplicit = !isLeave && !isWeekoff && recStatus === 'absent';

  const noteMispunch =
    recs.some(r => hasMispunchMarker(r.punchNote) && Boolean(r.checkInTime || (r.status || '').toLowerCase() === 'mispunch')) ||
    logs.some(l => hasMispunchMarker(l.punchNote));

  const isMispunch =
    !isLeave &&
    !isWeekoff &&
    !isAbsentExplicit &&
    (recStatus === 'mispunch' || validMissedOnDay.length > 0 || noteMispunch);

  const isHalfDayPenaltyNote = lowerNote.includes('half-day deduction') || lowerNote.includes('half-day penalty');
  const isFullDayWorked = Boolean(
    punchInTime && punchOutTime && totalHours !== null && totalHours >= 7.8 && !leaveReq && !isHalfDayPenaltyNote
  );
  const isHalfDayPenalty =
    !isLeave &&
    !isWeekoff &&
    !isAbsentExplicit &&
    (recs.some(r => (r.status || '').toLowerCase() === 'half-day') || isHalfDayPenaltyNote) &&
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
    rec,
    log,
    leaveReq,
    missedRequests: validMissedOnDay,
    combinedNote,
    punchInTime,
    punchOutTime,
    totalHours
  };
}
