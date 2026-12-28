import { AttendanceRecord, DutyRosterShift, LeaveRequest, MissedPunchRequest } from '../../types';
import { computeWorkedHours, getIstDateStr, getIstEpochMs, getRequiredShiftHours, parseLocalDate } from './date-format';
import {
  calculateMissedPunchPenaltyHalfDays,
  hasMispunchMarker,
  isHalfDayPenaltyNote,
  isMispunchPenaltyOccurrence,
  pickAuthoritativeRecord,
} from '../../lib/utils/attendance-mispunch';

export { calculateMissedPunchPenaltyHalfDays, isMispunchPenaltyOccurrence };

export function computeAttendanceStats(
  month: string,
  attendanceRecords: AttendanceRecord[],
  leaveRequests: LeaveRequest[],
  joiningDate?: string,
  missedPunchRequests?: MissedPunchRequest[],
  shifts?: DutyRosterShift[],
  todayStrOverride?: string
) {
  const [yearStr, monthStr] = month.split('-');
  const year = parseInt(yearStr, 10);
  const m = parseInt(monthStr, 10) - 1;
  const workingDays = new Date(year, m + 1, 0).getDate();
  const todayIstStr = todayStrOverride || getIstDateStr();

  let daysPresent = 0;
  let rawPaidLeaveDays = 0;
  let rawLopDays = 0;
  let specialPaidLeaves = 0; // Maternity (With Pay), Paternity, Week Off, Holiday
  let absentDays = 0;
  let halfDays = 0;
  let mispunchPenaltyHalfDays = 0;
  let nonMispunchHalfDays = 0;
  let mispunchSequenceInMonth = 0;
  let earlyExitSequenceInMonth = 0;

  // Tenure check: >= 1 year by end of target month grants 2 paid leaves (1 CL + 1 SL)
  let hasOneYearTenure = false;
  const join = parseLocalDate(joiningDate);
  if (join) {
    const oneYearAfter = new Date(join);
    oneYearAfter.setFullYear(oneYearAfter.getFullYear() + 1);
    const monthEnd = new Date(year, m + 1, 0);
    hasOneYearTenure = oneYearAfter <= monthEnd;
  }
  const monthlyPaidQuota = hasOneYearTenure ? 2 : 0;

  // Index records for this month grouped strictly by date (max 1 day credit per calendar date)
  const recordsByDate = new Map<string, AttendanceRecord[]>();
  (attendanceRecords || []).forEach(r => {
    if (r.date && r.date.startsWith(month)) {
      const arr = recordsByDate.get(r.date) || [];
      arr.push(r);
      recordsByDate.set(r.date, arr);
    }
  });

  // Index approved leaves by date (bounded iteration)
  const approvedLeaveDates = new Map<string, LeaveRequest>();
  (leaveRequests || []).forEach(req => {
    if ((req.status || '').toLowerCase() === 'approved') {
      const cur = parseLocalDate(req.fromDate);
      const end = parseLocalDate(req.toDate);
      if (!cur || !end || cur > end) return;
      let guard = 0;
      while (cur <= end && guard < 400) {
        const y = cur.getFullYear();
        const mon = String(cur.getMonth() + 1).padStart(2, '0');
        const d = String(cur.getDate()).padStart(2, '0');
        const dStr = `${y}-${mon}-${d}`;
        if (dStr.startsWith(month)) {
          approvedLeaveDates.set(dStr, req);
        }
        cur.setDate(cur.getDate() + 1);
        guard++;
      }
    }
  });

  // Index Duty Roster Week Offs & shifts by date
  const rosterOffDates = new Set<string>();
  const rosterShiftsByDate = new Map<string, DutyRosterShift>();
  (shifts || []).forEach(s => {
    if (s.shiftDate && s.shiftDate.startsWith(month)) {
      if (s.shiftLabel === 'Off' || s.shiftLabel?.toLowerCase().includes('off')) {
        rosterOffDates.add(s.shiftDate);
      } else {
        rosterShiftsByDate.set(s.shiftDate, s);
      }
    }
  });

  // Index missed punch requests by date
  const missedByDate = new Map<string, MissedPunchRequest[]>();
  (missedPunchRequests || []).forEach(req => {
    if (req.missedDate && req.missedDate.startsWith(month)) {
      const arr = missedByDate.get(req.missedDate) || [];
      arr.push(req);
      missedByDate.set(req.missedDate, arr);
    }
  });

  const hasData =
    recordsByDate.size > 0 ||
    approvedLeaveDates.size > 0 ||
    rosterOffDates.size > 0 ||
    missedByDate.size > 0;

  // Helper: classify a leave day
  const applyLeaveFraction = (leaveType: string, fraction: number) => {
    const t = (leaveType || '').toLowerCase();
    if (t === 'lop' || t === 'maternity_unpaid') {
      rawLopDays += fraction;
    } else if (t === 'maternity' || t === 'paternity' || t === 'weekoff') {
      specialPaidLeaves += fraction;
    } else if ((t === 'casual' || t === 'sick' || t === 'monthly') && hasOneYearTenure) {
      rawPaidLeaveDays += fraction;
    } else {
      rawLopDays += fraction;
    }
  };

  // Evaluate every calendar day 01..workingDays once and only once
  for (let dayNum = 1; dayNum <= workingDays; dayNum++) {
    const dayStr = `${month}-${dayNum < 10 ? '0' + dayNum : dayNum}`;
    const isPastDay = dayStr < todayIstStr;
    const isEmployed = !joiningDate || dayStr >= joiningDate;

    const dayRecs = recordsByDate.get(dayStr) || [];
    const rec = pickAuthoritativeRecord(dayRecs);
    const leave = approvedLeaveDates.get(dayStr);
    const isRosterOff = rosterOffDates.has(dayStr);
    const dayMissed = missedByDate.get(dayStr) || [];

    const combinedNote = dayRecs.map(r => r.punchNote || '').filter(Boolean).join(' | ');
    const recStatus = ((rec?.status || '') as string).toLowerCase();

    // 1. Admin Override takes absolute precedence over automated rules
    if (rec && rec.isAdminOverride) {
      if (recStatus === 'present' || recStatus === 'mispunch') {
        if (recStatus === 'mispunch') mispunchSequenceInMonth += 1;
        daysPresent += 1;
      } else if (recStatus === 'half-day') {
        daysPresent += 0.5;
        halfDays += 1;
        if (leave) {
          applyLeaveFraction(leave.type, 0.5);
        } else if (isHalfDayPenaltyNote(combinedNote) || hasMispunchMarker(combinedNote)) {
          mispunchSequenceInMonth += 1;
          mispunchPenaltyHalfDays += 1;
        } else {
          nonMispunchHalfDays += 1;
        }
      } else if (recStatus === 'leave') {
        if (leave) {
          applyLeaveFraction(leave.type, 1);
        } else {
          rawLopDays += 1;
        }
      } else if (recStatus === 'absent') {
        absentDays += 1;
      } else if (recStatus === 'weekoff' || recStatus === 'holiday') {
        specialPaidLeaves += 1;
      }
      continue;
    }

    // 2. Approved Leave Request takes full-day precedence on non-overridden days (matches Matrix 'L')
    if (leave) {
      if (leave.type === 'weekoff') {
        specialPaidLeaves += 1;
      } else {
        applyLeaveFraction(leave.type, 1);
      }
      continue;
    }

    // 3. Duty Roster Week Off -> Paid Rest Day
    if (isRosterOff || recStatus === 'weekoff' || recStatus === 'holiday') {
      specialPaidLeaves += 1;
      continue;
    }

    // 4. Explicit attendance record or missed punch request exists for this date
    const validDayMissed = dayMissed.filter(req => {
      const st = (req.status || '').toLowerCase();
      const adm = (req.adminNote || '').toLowerCase();
      return st === 'approved' || st === 'pending' || (st === 'rejected' && (adm.includes('auto-resolved') || adm.includes('auto-expired')));
    });
    const completedDayRecs = dayRecs.filter(r => Boolean(r.checkInTime && r.checkOutTime));
    const openDayRec = dayRecs.find(r => Boolean(r.checkInTime && !r.checkOutTime));
    const isPastUnclosed = Boolean(
      isPastDay &&
      completedDayRecs.length === 0 &&
      openDayRec?.checkInTime &&
      (() => {
        const startMs = getIstEpochMs(dayStr, openDayRec.checkInTime);
        return startMs === null || (Date.now() - startMs) / 3600000 >= 18;
      })()
    );

    const hasMispunchEventOnDay =
      recStatus === 'mispunch' ||
      validDayMissed.length > 0 ||
      isPastUnclosed ||
      (hasMispunchMarker(combinedNote) && Boolean(rec?.checkInTime || recStatus === 'half-day' || recStatus === 'mispunch'));

    if (rec || validDayMissed.length > 0) {
      if (recStatus === 'absent') {
        absentDays += 1;
      } else if (recStatus === 'leave') {
        // Attendance marked 'leave' without an approved leave request -> Unpaid Leave (LOP)
        rawLopDays += 1;
      } else if (hasMispunchEventOnDay) {
        mispunchSequenceInMonth += 1;
        // 2-Cycle Policy: #1 & #2 Grace -> #3 Half-Day Cut -> #4 & #5 Grace -> #6+ Half-Day Cut
        const isPenaltyDay = isMispunchPenaltyOccurrence(mispunchSequenceInMonth);

        if (isPenaltyDay) {
          daysPresent += 0.5;
          halfDays += 1;
          mispunchPenaltyHalfDays += 1;
        } else {
          // Grace mispunch (#1, #2, #4, #5) -> full Present (₹0 deduction)
          daysPresent += 1;
        }
      } else if (rec) {
        const workedHrs = completedDayRecs.length > 0
          ? completedDayRecs.reduce((sum, r) => sum + (computeWorkedHours(r.checkInTime, r.checkOutTime) || 0), 0)
          : computeWorkedHours(rec.checkInTime, rec.checkOutTime);
        const requiredHrs = getRequiredShiftHours(rosterShiftsByDate.get(dayStr));
        const isFullShift = workedHrs !== null && workedHrs >= requiredHrs - 0.2;
        const isShortCompletedShift = !openDayRec && workedHrs !== null && workedHrs < requiredHrs - 0.2;

        if (isShortCompletedShift) {
          earlyExitSequenceInMonth += 1;
          const isExplicitHalf = recStatus === 'half-day';
          const isCut = isExplicitHalf || (workedHrs as number) < 4.0 || isMispunchPenaltyOccurrence(earlyExitSequenceInMonth);
          if (isCut) {
            daysPresent += 0.5;
            halfDays += 1;
            nonMispunchHalfDays += 1;
          } else {
            daysPresent += 1;
          }
        } else if (recStatus === 'half-day' && !isFullShift) {
          daysPresent += 0.5;
          halfDays += 1;
          nonMispunchHalfDays += 1;
        } else {
          daysPresent += 1;
        }
      }
      continue;
    }

    // 5. Missing/Blank past working day within an active month -> Absent (matches Matrix 'A')
    if (hasData && isPastDay && isEmployed) {
      absentDays += 1;
    }
  }

  // Enforce Paid Leave Quota (excess converts cleanly to LOP)
  const allowedPaid = Math.min(rawPaidLeaveDays, monthlyPaidQuota);
  const excessToLop = Math.max(0, rawPaidLeaveDays - allowedPaid);

  const paidLeaves = allowedPaid + specialPaidLeaves;
  // LOP strictly represents unpaid / excess leaves (never mixed with Mispunch/Half-day cuts)
  const lopDays = rawLopDays + excessToLop;

  if (daysPresent < 0) daysPresent = 0;
  const leavesTaken = paidLeaves + lopDays;

  const approvedMissedUniqueDates = new Set(
    (missedPunchRequests || [])
      .filter(req => (req.status || '').toLowerCase() === 'approved' && req.missedDate && req.missedDate.startsWith(month))
      .map(req => req.missedDate)
  ).size;

  // Mispunch half-day cuts strictly follow the 2-cycle policy without double-billing same-day requests
  const totalMissedPenaltyHalfDays = Math.max(
    mispunchPenaltyHalfDays,
    calculateMissedPunchPenaltyHalfDays(approvedMissedUniqueDates)
  );

  return {
    workingDays,
    daysPresent,
    leavesTaken,
    paidLeaves,
    lopDays,
    absentDays,
    halfDays,
    hasData,
    missedPunchCount: mispunchSequenceInMonth,
    missedPunchPenaltyHalfDays: totalMissedPenaltyHalfDays,
    halfDayPenaltyDays: nonMispunchHalfDays
  };
}
