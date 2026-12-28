import { translations } from '../../core/translations';
import { AttendanceRecord, CheckInLog, DutyRosterShift, Language, LeaveRequest, OvertimeRequest, OvertimeSlipDetail } from '../../types';

/**
 * Returns local calendar YYYY-MM-DD in Asia/Kolkata timezone (avoids 00:00-05:29 AM UTC drift).
 */
export function getIstDateStr(date: Date = new Date()): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/**
 * Returns HH:MM:SS in Asia/Kolkata timezone (24-hour).
 */
export function getIstTimeStr(date: Date = new Date()): string {
  return date.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
}

/**
 * Returns YYYY-MM month string in Asia/Kolkata timezone.
 */
export function getIstMonthStr(date: Date = new Date()): string {
  return getIstDateStr(date).slice(0, 7);
}

/**
 * Returns YYYY-MM-DD for the calendar day immediately preceding dateStr.
 */
export function getPreviousIstDateStr(dateStr: string): string {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, (d || 1) - 1)).toISOString().slice(0, 10);
}

/**
 * Returns YYYY-MM-DD for the calendar day immediately following dateStr.
 */
export function getNextIstDateStr(dateStr: string): string {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1)).toISOString().slice(0, 10);
}

/**
 * Week Off must be applied strictly BEFORE the Week Off date (fromDate > todayIst).
 */
export function isValidAdvanceWeekOffDate(fromDate: string, todayIst: string = getIstDateStr()): boolean {
  return Boolean(fromDate) && fromDate > todayIst;
}

/**
 * Parses a YYYY-MM-DD date and HH:MM[:SS] time as fixed IST (+05:30) epoch milliseconds.
 */
export function getIstEpochMs(dateStr?: string | null, timeStr?: string | null): number | null {
  if (!dateStr || !timeStr) return null;
  const parts = String(timeStr).trim().split(':');
  if (parts.length < 2) return null;
  const hh = parts[0].padStart(2, '0');
  const mm = parts[1].padStart(2, '0');
  const ss = (parts[2] || '00').slice(0, 2).padStart(2, '0');
  const ms = Date.parse(`${dateStr}T${hh}:${mm}:${ss}+05:30`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Returns elapsed seconds from a session's IST (date, checkInTime) to `now` across midnight boundaries.
 */
export function getSessionElapsedSeconds(
  sessionDate?: string | null,
  checkInTime?: string | null,
  now: Date = new Date()
): number {
  const startMs = getIstEpochMs(sessionDate, checkInTime);
  if (startMs === null) return 0;
  return Math.max(0, Math.floor((now.getTime() - startMs) / 1000));
}

/**
 * Parses a YYYY-MM-DD string as local midnight (never UTC midnight).
 */
export function parseLocalDate(dateStr?: string | null): Date | null {
  if (!dateStr) return null;
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return null;
  const [y, m, d] = parts;
  const dt = new Date(y, m - 1, d);
  return isNaN(dt.getTime()) ? null : dt;
}

/**
 * Computes worked hours between two HH:MM[:SS] strings on a single valid row.
 * Wraps across midnight (+24h) when checkOutTime < checkInTime (night/afternoon shifts).
 */
export function computeWorkedHours(
  checkInTime?: string | null,
  checkOutTime?: string | null
): number | null {
  if (!checkInTime || !checkOutTime) return null;
  const inParts = String(checkInTime).split(':').map(Number);
  const outParts = String(checkOutTime).split(':').map(Number);
  if (inParts.length < 2 || outParts.length < 2 || inParts.some(isNaN) || outParts.some(isNaN)) {
    return null;
  }
  const inSecs = inParts[0] * 3600 + inParts[1] * 60 + (inParts[2] || 0);
  const outSecs = outParts[0] * 3600 + outParts[1] * 60 + (outParts[2] || 0);
  const diffSecs = outSecs >= inSecs ? outSecs - inSecs : (outSecs + 86400) - inSecs;
  return parseFloat((diffSecs / 3600).toFixed(2));
}

/**
 * Returns required minimum hours for a shift: respects shorter Roster templates (e.g. 13:00-20:00 = 7h),
 * otherwise enforces standard 8.0 hours (including Unassigned 8h slots and 8h+ Night shifts).
 */
export function getRequiredShiftHours(
  shift?: Pick<DutyRosterShift, 'shiftStart' | 'shiftEnd' | 'shiftLabel'> | null
): number {
  if (!shift || !shift.shiftStart || !shift.shiftEnd || shift.shiftLabel === 'Off') {
    return 8;
  }
  const scheduled = computeWorkedHours(shift.shiftStart, shift.shiftEnd);
  if (scheduled !== null && scheduled >= 4 && scheduled < 8) {
    return scheduled;
  }
  return 8;
}

export interface EarlyExitPolicyResult {
  isEarly: boolean;
  priorMonthlyExits: number;
  occurrenceNumber: number;
  isPenaltyHalfDay: boolean;
  isGrace: boolean;
  isUnderHalfShift: boolean;
  requiredHours: number;
}

/**
 * Evaluates Early Exit under the company 2-Cycle Policy across all shifts:
 * - Shortfall trigger: workedHrs < (requiredHours - 0.2)
 * - Cycle 1: #1 & #2 Grace -> #3 Half-Day Cut
 * - Cycle 2: #4 & #5 Grace -> #6+ Half-Day Cut
 * - Hard floor: workedHrs < 4.0 hrs always triggers Half-Day
 */
export function evaluateEarlyExitPolicy(
  attendanceRecords: AttendanceRecord[],
  monthStr: string,
  workedHrs: number,
  requiredHours: number = 8,
  targetDate?: string,
  shifts?: DutyRosterShift[]
): EarlyExitPolicyResult {
  const isEarly = workedHrs < requiredHours - 0.2;
  const shiftMap = new Map<string, DutyRosterShift>();
  (shifts || []).forEach(s => {
    if (s.shiftDate && s.shiftDate.startsWith(monthStr)) shiftMap.set(s.shiftDate, s);
  });

  const excludedDates = new Set<string>();
  const earlyDates = new Set<string>();
  const recsByDate = new Map<string, AttendanceRecord[]>();
  (attendanceRecords || []).forEach(r => {
    if (!r.date || !r.date.startsWith(monthStr)) return;
    if (targetDate && r.date >= targetDate) return;
    const arr = recsByDate.get(r.date) || [];
    arr.push(r);
    recsByDate.set(r.date, arr);
  });

  recsByDate.forEach((dayRecs, dStr) => {
    const hasLeaveOrOff = dayRecs.some(r => {
      const st = (r.status || '').toLowerCase();
      return st === 'leave' || st === 'weekoff' || st === 'absent' || st === 'mispunch' || st === 'holiday';
    });
    const hasMisMarker = dayRecs.some(r => {
      const n = (r.punchNote || '').toLowerCase();
      return n.includes('missed') || n.includes('auto punch-out') || n.includes('auto-closed');
    });
    if (hasLeaveOrOff || hasMisMarker) {
      excludedDates.add(dStr);
      return;
    }
    const hasEarlyTag = dayRecs.some(r => (r.punchNote || '').toLowerCase().includes('early exit'));
    const completed = dayRecs.filter(r => Boolean(r.checkInTime && r.checkOutTime));
    const hasOpen = dayRecs.some(r => Boolean(r.checkInTime && !r.checkOutTime));
    const reqHrs = getRequiredShiftHours(shiftMap.get(dStr));
    if (hasEarlyTag) {
      earlyDates.add(dStr);
    } else if (!hasOpen && completed.length > 0) {
      const sumHrs = completed.reduce((acc, r) => acc + (computeWorkedHours(r.checkInTime, r.checkOutTime) || 0), 0);
      if (sumHrs < reqHrs - 0.2) {
        earlyDates.add(dStr);
      }
    }
  });

  const priorMonthlyExits = Array.from(earlyDates).filter(d => !excludedDates.has(d)).length;
  const occurrenceNumber = priorMonthlyExits + 1;
  const isUnderHalfShift = workedHrs < 4.0;
  const isCyclePenalty = occurrenceNumber === 3 || occurrenceNumber >= 6;
  const isPenaltyHalfDay = isEarly && (isCyclePenalty || isUnderHalfShift);
  return {
    isEarly,
    priorMonthlyExits,
    occurrenceNumber,
    isPenaltyHalfDay,
    isGrace: isEarly && !isPenaltyHalfDay,
    isUnderHalfShift,
    requiredHours
  };
}

export const DEFAULT_OVERTIME_EFFECTIVE_MONTH = '2027-01';

/**
 * Overtime & Late Checkout verification only applies starting from the configured effective month
 * (default '2027-01' — next month so current month 2026-12 payroll remains untouched).
 */
export function isOvertimeEffectiveForMonthOrDate(
  dateOrMonth?: string | null,
  effectiveFromMonth: string = DEFAULT_OVERTIME_EFFECTIVE_MONTH
): boolean {
  if (!dateOrMonth) return false;
  const targetMonth = String(dateOrMonth).slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(targetMonth)) return false;
  return targetMonth >= (effectiveFromMonth || DEFAULT_OVERTIME_EFFECTIVE_MONTH);
}

/**
 * Returns shift base hours and buffer cutoff (`baseHours + bufferMinutes/60`) before Overtime modal triggers.
 * Standard/unassigned shift = 8.0h base -> 8.5h (8h 30m) smooth checkout buffer.
 */
export function getOvertimeEligibilityConfig(
  shift?: Pick<DutyRosterShift, 'shiftStart' | 'shiftEnd' | 'shiftLabel'> | null,
  bufferMinutes: number = 30
): { baseHours: number; triggerAfterHours: number } {
  let baseHours = 8;
  if (shift && shift.shiftStart && shift.shiftEnd && shift.shiftLabel !== 'Off') {
    const scheduled = computeWorkedHours(shift.shiftStart, shift.shiftEnd);
    if (scheduled !== null && scheduled >= 4) {
      baseHours = scheduled;
    }
  }
  const triggerAfterHours = parseFloat((baseHours + bufferMinutes / 60).toFixed(2));
  return { baseHours, triggerAfterHours };
}

/**
 * Once worked hours exceed (baseHours + 30m buffer), overtime starts counting from `baseHours`
 * (e.g., 10.00 hrs worked on an 8h shift = 2.00 hrs paid OT). Within the 30m buffer, returns 0.
 */
export function computeClaimedOvertimeHours(
  totalWorkedHours: number,
  baseHours: number = 8,
  triggerAfterHours: number = 8.5
): number {
  if (!Number.isFinite(totalWorkedHours) || totalWorkedHours <= triggerAfterHours) return 0;
  return parseFloat(Math.max(0, totalWorkedHours - baseHours).toFixed(2));
}

/**
 * Monthly Basic Salary / Calendar Days in Month (28/29/30/31) / 8 hours.
 */
export function calculateHourlyOtRate(
  basicSalary: number,
  monthStr: string,
  multiplier: number = 1
): number {
  if (!basicSalary || basicSalary <= 0 || !/^\d{4}-\d{2}/.test(monthStr)) return 0;
  const [y, m] = monthStr.slice(0, 7).split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  if (!daysInMonth || daysInMonth <= 0) return 0;
  return (basicSalary / daysInMonth / 8) * (multiplier > 0 ? multiplier : 1);
}

/**
 * Computes exact OT payout in Rupees using Monthly Basic / DaysInMonth / 8.
 */
export function getCalendarDaysInMonth(monthStr: string): number {
  if (!/^\d{4}-\d{2}/.test(monthStr)) return 30;
  const [y, m] = monthStr.slice(0, 7).split('-').map(Number);
  return new Date(y, m, 0).getDate() || 30;
}

export function calculateOvertimePayAmount(
  approvedHours: number,
  basicSalary: number,
  monthStr: string,
  multiplier: number = 1
): number {
  if (!approvedHours || approvedHours <= 0) return 0;
  const hourly = calculateHourlyOtRate(basicSalary, monthStr, multiplier);
  return Math.round(approvedHours * hourly);
}

/**
 * Determines whether an unclosed previous-day check-in is an abandoned non-overnight shift
 * (e.g. Morning 09:00 shift that was never closed and is now past next-day 05:00 IST / 16h elapsed)
 * vs an active Night/Afternoon shift legitimately crossing midnight.
 */
export function isNonOvernightSessionExpiredNextDay(
  sessionDate?: string | null,
  checkInTime?: string | null,
  shift?: Pick<DutyRosterShift, 'shiftStart' | 'shiftEnd' | 'shiftLabel' | 'isOvernight'> | null,
  now: Date = new Date()
): boolean {
  if (!sessionDate || !checkInTime) return false;
  const todayIst = getIstDateStr(now);
  if (sessionDate >= todayIst) return false;

  const elapsedHours = getSessionElapsedSeconds(sessionDate, checkInTime, now) / 3600;
  const scheduled = shift?.shiftStart && shift?.shiftEnd ? computeWorkedHours(shift.shiftStart, shift.shiftEnd) : null;
  const isOvernightShift = Boolean(
    shift?.isOvernight ||
    (shift?.shiftStart && shift.shiftStart.slice(0, 5) >= '13:00') ||
    (!shift?.shiftStart && checkInTime.slice(0, 5) >= '13:00')
  );

  if (isOvernightShift) {
    const expireAfterHours = scheduled !== null ? Math.min(20, Math.max(14, scheduled + 6)) : 16;
    return elapsedHours >= expireAfterHours;
  }

  const nowIstTime = getIstTimeStr(now);
  // Morning/day shift checked in yesterday -> if it's already past 05:00 IST today OR >= 16h elapsed, it's abandoned
  return nowIstTime >= '05:00:00' || elapsedHours >= 16;
}

export interface LiveCheckoutContext {
  todayStr: string;
  yesterdayStr: string;
  todayLogs: CheckInLog[];
  openOvernightLog: CheckInLog | undefined;
  latestCheckIn: CheckInLog | undefined;
  isOvernightCheckout: boolean;
  activeShiftForDuty: DutyRosterShift | null;
  hasCheckedOutToday: boolean;
  todayWorkedSecs: number;
  requiredShiftHours: number;
  activeWorkedHrs: number;
  earlyExitEval: ReturnType<typeof evaluateEarlyExitPolicy>;
  otConfig: { baseHours: number; triggerAfterHours: number };
  checkoutWorkDate: string;
  isOvertimeCheckoutRequired: boolean;
  isAbandonedNextDayNonOvernight: boolean;
}

/**
 * Pure helper evaluated both on render/ticker and inside click handlers so idle tabs
 * never compute stale worked hours (prevents false Early Exit or missed Overtime modals).
 */
export function computeLiveCheckoutContext(params: {
  logs: CheckInLog[];
  attendanceRecords: AttendanceRecord[];
  shifts?: DutyRosterShift[];
  todayShift: DutyRosterShift | null;
  yesterdayShift: DutyRosterShift | null;
  overtimeEffectiveMonth?: string;
  overtimeGraceMinutes?: number;
  isCheckedIn: boolean;
  now?: Date;
}): LiveCheckoutContext {
  const now = params.now || new Date();
  const todayStr = getIstDateStr(now);
  const yesterdayStr = getPreviousIstDateStr(todayStr);
  const currentMonthStr = todayStr.slice(0, 7);
  const logs = params.logs || [];
  const todayLogs = logs.filter(l => l.date === todayStr);

  const openOvernightLog = logs.find(l => {
    if (!l.checkInTime || l.checkOutTime !== null) return false;
    if (l.date === todayStr) return true;
    if (l.date === yesterdayStr) {
      const elapsedHrs = getSessionElapsedSeconds(l.date, l.checkInTime, now) / 3600;
      return elapsedHrs >= 0 && elapsedHrs <= 18;
    }
    return false;
  });

  const latestCheckIn = openOvernightLog || todayLogs[todayLogs.length - 1];
  const isOvernightCheckout = Boolean(openOvernightLog && openOvernightLog.date === yesterdayStr);
  const activeShiftForDuty = isOvernightCheckout ? (params.yesterdayShift || params.todayShift) : params.todayShift;
  const hasCheckedOutToday = !params.isCheckedIn && !!(todayLogs[todayLogs.length - 1] && todayLogs[todayLogs.length - 1].checkOutTime !== null);

  const todayWorkedSecs = logs
    .filter(l => l.date === todayStr && l.checkOutTime !== null)
    .reduce((acc, log) => acc + Math.round((computeWorkedHours(log.checkInTime, log.checkOutTime) || 0) * 3600), 0);

  const requiredShiftHours = getRequiredShiftHours(activeShiftForDuty);
  const activeWorkedHrs = openOvernightLog?.checkInTime
    ? parseFloat(
        ((getSessionElapsedSeconds(openOvernightLog.date, openOvernightLog.checkInTime, now) + (!isOvernightCheckout ? todayWorkedSecs : 0)) / 3600).toFixed(2)
      )
    : 0;

  const checkoutWorkDate = openOvernightLog?.date || todayStr;
  const earlyExitEval = evaluateEarlyExitPolicy(
    params.attendanceRecords || [],
    currentMonthStr,
    activeWorkedHrs,
    requiredShiftHours,
    checkoutWorkDate,
    params.shifts
  );

  const otConfig = getOvertimeEligibilityConfig(activeShiftForDuty, params.overtimeGraceMinutes ?? 30);
  const isAbandonedNextDayNonOvernight = Boolean(
    params.isCheckedIn &&
    openOvernightLog?.date === yesterdayStr &&
    openOvernightLog?.checkInTime &&
    isNonOvernightSessionExpiredNextDay(openOvernightLog.date, openOvernightLog.checkInTime, activeShiftForDuty, now)
  );

  const isOvertimeCheckoutRequired = Boolean(
    params.isCheckedIn &&
    latestCheckIn?.checkInTime &&
    !earlyExitEval.isEarly &&
    !isAbandonedNextDayNonOvernight &&
    isOvertimeEffectiveForMonthOrDate(checkoutWorkDate, params.overtimeEffectiveMonth) &&
    activeWorkedHrs > otConfig.triggerAfterHours
  );

  return {
    todayStr,
    yesterdayStr,
    todayLogs,
    openOvernightLog,
    latestCheckIn,
    isOvernightCheckout,
    activeShiftForDuty,
    hasCheckedOutToday,
    todayWorkedSecs,
    requiredShiftHours,
    activeWorkedHrs,
    earlyExitEval,
    otConfig,
    checkoutWorkDate,
    isOvertimeCheckoutRequired,
    isAbandonedNextDayNonOvernight,
  };
}

/**
 * Returns dates in `monthStr` where Overtime must NOT be paid because Admin/system marked the day
 * Absent, Leave, or Week Off.
 */
export function getOvertimeExcludedDates(
  monthStr: string,
  attendanceRecords: AttendanceRecord[] = [],
  leaveRequests: LeaveRequest[] = [],
  shifts: DutyRosterShift[] = []
): Set<string> {
  const excluded = new Set<string>();
  if (!monthStr) return excluded;

  (leaveRequests || []).forEach(req => {
    if ((req.status || '').toLowerCase() !== 'approved') return;
    const cur = parseLocalDate(req.fromDate);
    const end = parseLocalDate(req.toDate);
    if (!cur || !end || cur > end) return;
    let guard = 0;
    while (cur <= end && guard < 400) {
      const dStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
      if (dStr.startsWith(monthStr)) excluded.add(dStr);
      cur.setDate(cur.getDate() + 1);
      guard++;
    }
  });

  (shifts || []).forEach(s => {
    if (s.shiftDate && s.shiftDate.startsWith(monthStr) && (s.shiftLabel === 'Off' || s.shiftLabel?.toLowerCase().includes('off'))) {
      excluded.add(s.shiftDate);
    }
  });

  const recsByDate = new Map<string, AttendanceRecord[]>();
  (attendanceRecords || []).forEach(r => {
    if (!r.date || !r.date.startsWith(monthStr)) return;
    const arr = recsByDate.get(r.date) || [];
    arr.push(r);
    recsByDate.set(r.date, arr);
  });

  recsByDate.forEach((recs, dStr) => {
    const auth = recs.find(r => Boolean(r.isAdminOverride)) || recs[0];
    const st = String(auth?.status || '').toLowerCase();
    if (auth?.isAdminOverride) {
      if (st === 'absent' || st === 'leave' || st === 'weekoff') {
        excluded.add(dStr);
      } else {
        excluded.delete(dStr);
      }
      return;
    }
    if (st === 'absent' || st === 'leave' || st === 'weekoff') {
      excluded.add(dStr);
    }
  });

  return excluded;
}

export interface ApprovedOvertimeSummary {
  totalHours: number;
  totalPay: number;
  details: OvertimeSlipDetail[];
}

export function calculateApprovedMonthlyOvertime(
  overtimeRequests: OvertimeRequest[] = [],
  basicSalary: number,
  monthStr: string,
  otMultiplier: number = 1.0,
  effectiveFromMonth: string = DEFAULT_OVERTIME_EFFECTIVE_MONTH,
  attendanceContext?: {
    attendanceRecords?: AttendanceRecord[];
    leaveRequests?: LeaveRequest[];
    shifts?: DutyRosterShift[];
  }
): ApprovedOvertimeSummary {
  if (!monthStr || !isOvertimeEffectiveForMonthOrDate(monthStr, effectiveFromMonth)) {
    return { totalHours: 0, totalPay: 0, details: [] };
  }

  const excludedDates = attendanceContext
    ? getOvertimeExcludedDates(
        monthStr,
        attendanceContext.attendanceRecords,
        attendanceContext.leaveRequests,
        attendanceContext.shifts
      )
    : new Set<string>();

  const approved = (overtimeRequests || [])
    .filter(r => r.status === 'approved' && r.workDate && r.workDate.startsWith(monthStr) && !excludedDates.has(r.workDate))
    .sort((a, b) => a.workDate.localeCompare(b.workDate));

  if (approved.length === 0) {
    return { totalHours: 0, totalPay: 0, details: [] };
  }

  const mult = otMultiplier > 0 ? otMultiplier : 1;
  const hourlyRate = calculateHourlyOtRate(basicSalary, monthStr, mult);
  let totalHours = 0;
  let totalPay = 0;

  const details: OvertimeSlipDetail[] = approved.map(r => {
    const approvedHours = parseFloat(Number(r.approvedOtHours ?? r.claimedOtHours ?? 0).toFixed(2));
    const amount = basicSalary > 0
      ? calculateOvertimePayAmount(approvedHours, basicSalary, monthStr, mult)
      : Math.round(r.otAmount || 0);
    totalHours += approvedHours;
    totalPay += amount;
    return {
      overtimeId: r.id,
      workDate: r.workDate,
      reasonCategory: r.reasonCategory || 'Overtime',
      reasonDetails: r.reasonDetails,
      approvedHours,
      hourlyRate: parseFloat(hourlyRate.toFixed(2)),
      otMultiplier: mult,
      amount,
    };
  });

  return {
    totalHours: parseFloat(totalHours.toFixed(2)),
    totalPay: Math.round(totalPay),
    details,
  };
}

export function generateMonthOptions(startYear: number, startMonth: number): string[] {
  const options: string[] = [];
  const [currentYear, currentMonth] = getIstMonthStr().split('-').map(Number);

  for (let year = currentYear; year >= startYear; year--) {
    const endMonth = year === currentYear ? currentMonth : 12;
    const beginMonth = year === startYear ? startMonth : 1;

    for (let month = endMonth; month >= beginMonth; month--) {
      const monthStr = month < 10 ? `0${month}` : `${month}`;
      options.push(`${year}-${monthStr}`);
    }
  }

  return options;
}

export function formatMonth(monthString: string, language: Language): string {
  if (!monthString) return '';
  const parts = monthString.split('-');
  if (parts.length !== 2) return monthString;

  const year = parts[0];
  const monthNum = parseInt(parts[1], 10);

  const monthKeys = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december'
  ];

  const monthKey = monthKeys[monthNum - 1];
  const translatedMonth = translations[language][monthKey] || monthKey;

  return `${translatedMonth} ${year}`;
}
