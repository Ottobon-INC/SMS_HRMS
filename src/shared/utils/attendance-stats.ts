import { AttendanceRecord, LeaveRequest, MissedPunchRequest } from '../../types';
import { parseLocalDate } from './date-format';

export function calculateMissedPunchPenaltyHalfDays(missedPunchCount: number): number {
  if (missedPunchCount < 3) return 0;
  return missedPunchCount - 2;
}

function isMispunchHalfDayNote(note?: string | null): boolean {
  if (!note) return false;
  const lower = note.toLowerCase();
  return (
    lower.includes('missed #') ||
    lower.includes('missed punch') ||
    lower.includes('half-day deduction') ||
    lower.includes('half-day penalty')
  );
}

export function computeAttendanceStats(
  month: string,
  attendanceRecords: AttendanceRecord[],
  leaveRequests: LeaveRequest[],
  joiningDate?: string,
  missedPunchRequests?: MissedPunchRequest[]
) {
  // month is YYYY-MM
  const [yearStr, monthStr] = month.split('-');
  const year = parseInt(yearStr, 10);
  const m = parseInt(monthStr, 10) - 1;

  // 7-day working week, so workingDays = days in month
  const workingDays = new Date(year, m + 1, 0).getDate();

  let daysPresent = 0;
  let rawPaidLeaveDays = 0;
  let rawLopDays = 0;
  let specialPaidLeaves = 0; // Statutory paid leaves: Maternity (up to 90d) / Paternity (up to 15d)
  let absentDays = 0;
  let halfDays = 0;
  let mispunchHalfDayAlreadyAccounted = 0;

  const processedDays = new Set<string>();

  // Determine tenure: Does employee have >= 1 year of service in this payroll month?
  let hasOneYearTenure = false;
  const join = parseLocalDate(joiningDate);
  if (join) {
    const oneYearAfter = new Date(join);
    oneYearAfter.setFullYear(oneYearAfter.getFullYear() + 1);
    const monthEnd = new Date(year, m + 1, 0);
    hasOneYearTenure = oneYearAfter <= monthEnd;
  }

  // Monthly regular paid quota: 2 days (1 CL + 1 SL) if >= 1 year tenure, else 0 days
  const monthlyPaidQuota = hasOneYearTenure ? 2 : 0;

  // Map approved leave requests by date (with malformed date & infinite loop protection)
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

  // Step 1: Count attendance records within the month
  (attendanceRecords || []).forEach(record => {
    if (record.date && record.date.startsWith(month)) {
      processedDays.add(record.date);
      const st = (record.status || '').toLowerCase();
      if (st === 'present' || st === 'mispunch') {
        daysPresent += 1;
      } else if (st === 'half-day') {
        daysPresent += 0.5;
        halfDays += 1;
        const leave = approvedLeaveDates.get(record.date);
        if (leave) {
          if (leave.type === 'lop' || leave.type === 'maternity_unpaid') {
            rawLopDays += 0.5;
          } else if (leave.type === 'maternity' || leave.type === 'paternity') {
            specialPaidLeaves += 0.5;
          } else if ((leave.type === 'casual' || leave.type === 'sick' || leave.type === 'monthly') && hasOneYearTenure) {
            rawPaidLeaveDays += 0.5;
          } else {
            rawLopDays += 0.5;
          }
        } else {
          rawLopDays += 0.5;
          if (isMispunchHalfDayNote(record.punchNote)) {
            mispunchHalfDayAlreadyAccounted += 1;
          }
        }
      } else if (st === 'leave') {
        const leave = approvedLeaveDates.get(record.date);
        if (leave) {
          if (leave.type === 'lop' || leave.type === 'maternity_unpaid') {
            rawLopDays += 1;
          } else if (leave.type === 'maternity' || leave.type === 'paternity' || leave.type === 'weekoff') {
            specialPaidLeaves += 1;
          } else if ((leave.type === 'casual' || leave.type === 'sick' || leave.type === 'monthly') && hasOneYearTenure) {
            rawPaidLeaveDays += 1;
          } else {
            rawLopDays += 1;
          }
        } else {
          rawLopDays += 1;
        }
      } else if (st === 'absent') {
        absentDays += 1;
      } else if (st === 'weekoff') {
        specialPaidLeaves += 1;
      }
    }
  });

  // Step 2: Add approved leave requests not already in attendanceRecords
  approvedLeaveDates.forEach((req, dStr) => {
    if (!processedDays.has(dStr)) {
      if (req.type === 'lop' || req.type === 'maternity_unpaid') {
        rawLopDays += 1;
      } else if (req.type === 'maternity' || req.type === 'paternity' || req.type === 'weekoff') {
        specialPaidLeaves += 1;
      } else if ((req.type === 'casual' || req.type === 'sick' || req.type === 'monthly') && hasOneYearTenure) {
        rawPaidLeaveDays += 1;
      } else {
        rawLopDays += 1;
      }
      processedDays.add(dStr);
    }
  });

  // Step 3: Enforce Paid Leave Quota
  const allowedPaid = Math.min(rawPaidLeaveDays, monthlyPaidQuota);
  const excessToLop = Math.max(0, rawPaidLeaveDays - allowedPaid);

  const paidLeaves = allowedPaid + specialPaidLeaves;
  const lopDays = rawLopDays + excessToLop;

  if (daysPresent < 0) daysPresent = 0;
  const leavesTaken = paidLeaves + lopDays;
  const hasData = processedDays.size > 0 || approvedLeaveDates.size > 0;

  // Step 4: Calculate Missed Punch Penalty Cuts without double-billing already stamped mispunch half-days
  const approvedMissedPunchCount = (missedPunchRequests || []).filter(
    m => (m.status || '').toLowerCase() === 'approved' && m.missedDate && m.missedDate.startsWith(month)
  ).length;
  const rawPenaltyHalfDays = calculateMissedPunchPenaltyHalfDays(approvedMissedPunchCount);
  const missedPunchPenaltyHalfDays = Math.max(0, rawPenaltyHalfDays - mispunchHalfDayAlreadyAccounted);

  return {
    workingDays,
    daysPresent,
    leavesTaken,
    paidLeaves,
    lopDays,
    absentDays,
    halfDays,
    hasData,
    missedPunchCount: approvedMissedPunchCount,
    missedPunchPenaltyHalfDays
  };
}
