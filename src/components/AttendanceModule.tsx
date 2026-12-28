import React, { useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, CheckCircle, AlertTriangle, XCircle, Moon, FileWarning, List, LayoutGrid, Clock } from 'lucide-react';
import { Language, AttendanceRecord, AttendanceStatus, LeaveRequest, MissedPunchRequest, DutyRosterShift, OvertimeRequest, Employee } from '../types';
import { translations } from '../translations';
import { getIstDateStr } from '../lib/utils';
import { resolveDayAttendance, resolveEffectiveShiftForDay } from '../lib/utils/attendance-mispunch';
import { computeAttendanceStats } from '../lib/utils/attendance-stats';
import { computeWorkedHours } from '../shared/utils/date-format';

interface AttendanceModuleProps {
  language: Language;
  attendanceRecords: AttendanceRecord[];
  leaveRequests?: LeaveRequest[];
  missedPunchRequests?: MissedPunchRequest[];
  shifts?: DutyRosterShift[];
  overtimeRequests?: OvertimeRequest[];
  joiningDate?: string;
  employeeId?: string;
  employeeName?: string;
}

export default function AttendanceModule({
  language,
  attendanceRecords,
  leaveRequests = [],
  missedPunchRequests = [],
  shifts = [],
  overtimeRequests = [],
  joiningDate,
  employeeId,
  employeeName
}: AttendanceModuleProps) {
  const t = translations[language];

  // We use standard Date object to manage the currently displayed month
  const [currentDate, setCurrentDate] = useState(new Date());
  const [viewMode, setViewMode] = useState<'calendar' | 'list'>('calendar');

  const teluguMonths = [
    "జనవరి", "ఫిబ్రవరి", "మార్చి", "ఏప్రిల్", "మే", "జూన్", 
    "జూలై", "ఆగస్టు", "సెప్టెంబర్", "అక్టోబర్", "నవంబర్", "డిసెంబర్"
  ];

  const currentYear = currentDate.getFullYear();
  const currentMonth = currentDate.getMonth();

  const monthNameEN = currentDate.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const monthNameTE = `${teluguMonths[currentMonth]} ${currentYear}`;

  // Go previous / next infinitely
  const handlePrevMonth = () => {
    setCurrentDate(prev => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
  };

  const handleNextMonth = () => {
    setCurrentDate(prev => new Date(prev.getFullYear(), prev.getMonth() + 1, 1));
  };

  const monthPrefix = `${currentYear}-${(currentMonth + 1) < 10 ? '0' + (currentMonth + 1) : (currentMonth + 1)}`;
  const todayIstStr = getIstDateStr();
  const totalDaysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const firstDayOfWeek = new Date(currentYear, currentMonth, 1).getDay();

  // Build synthetic Employee context so Employee Directory, My Attendance, Team Attendance & Payroll use the EXACT same resolver
  const syntheticEmp = useMemo<Employee>(() => ({
    id: employeeId || 'EMP',
    name: employeeName || 'Employee',
    email: '',
    designation: '',
    joiningDate: joiningDate || '',
    basicSalary: 0,
    role: 'employee',
    isCheckedIn: false,
    leaveBalance: { sick: { allowed: 1, taken: 0 }, casual: { allowed: 1, taken: 0 }, lop: { taken: 0 } },
    leaveRequests,
    attendanceRecords,
    checkInLogs: [],
    payslips: [],
    missedPunchRequests,
    shifts
  }), [employeeId, employeeName, joiningDate, leaveRequests, attendanceRecords, missedPunchRequests, shifts]);

  const monthStats = useMemo(() => (
    computeAttendanceStats(monthPrefix, attendanceRecords, leaveRequests, joiningDate, missedPunchRequests, shifts, todayIstStr)
  ), [monthPrefix, attendanceRecords, leaveRequests, joiningDate, missedPunchRequests, shifts, todayIstStr]);

  const dayRows = useMemo(() => {
    return Array.from({ length: totalDaysInMonth }, (_, i) => {
      const dayNum = i + 1;
      const dateStr = `${monthPrefix}-${dayNum < 10 ? '0' + dayNum : dayNum}`;
      const resolved = resolveDayAttendance(syntheticEmp, dateStr, todayIstStr);
      const assignedShift = (shifts || []).find(s => s.shiftDate === dateStr);
      const workedHrs = resolved.totalHours ?? computeWorkedHours(resolved.punchInTime, resolved.punchOutTime);
      return { dayNum, dateStr, resolved, assignedShift, workedHrs };
    });
  }, [totalDaysInMonth, monthPrefix, syntheticEmp, todayIstStr, shifts]);

  const calendarGridCells: (number | null)[] = [];
  for (let i = 0; i < firstDayOfWeek; i++) {
    calendarGridCells.push(null);
  }
  for (let d = 1; d <= totalDaysInMonth; d++) {
    calendarGridCells.push(d);
  }

  const daysOfWeekLabels = language === 'te'
    ? ["ఆది", "సోమ", "మంగళ", "బుధ", "గురు", "శుక్ర", "శని"]
    : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  const getStatusStyles = (status: AttendanceStatus | 'blank') => {
    switch (status) {
      case 'present':
        return {
          bg: 'bg-emerald-50 text-emerald-700 border-emerald-100 hover:bg-emerald-100',
          badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
          dot: 'bg-emerald-500',
          label: t.statusPresent
        };
      case 'absent':
        return {
          bg: 'bg-rose-50 text-rose-700 border-rose-100 hover:bg-rose-100',
          badge: 'bg-rose-100 text-rose-800 border-rose-200',
          dot: 'bg-rose-500',
          label: t.statusAbsent
        };
      case 'half-day':
        return {
          bg: 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100',
          badge: 'bg-amber-100 text-amber-800 border-amber-200',
          dot: 'bg-amber-500',
          label: t.statusHalfDay
        };
      case 'leave':
        return {
          bg: 'bg-indigo-50 text-indigo-700 border-indigo-100 hover:bg-indigo-100',
          badge: 'bg-blue-100 text-blue-800 border-blue-200',
          dot: 'bg-indigo-500',
          label: t.statusLeave
        };
      case 'mispunch':
        return {
          bg: 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100',
          badge: 'bg-purple-100 text-purple-800 border-purple-200',
          dot: 'bg-purple-500',
          label: language === 'te' ? 'మిస్‌పంచ్ (Mispunch)' : 'Mispunch'
        };
      case 'weekoff':
      case 'holiday':
        return {
          bg: 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200/70',
          badge: 'bg-slate-100 text-slate-700 border-slate-200',
          dot: 'bg-slate-400',
          label: status === 'weekoff' ? 'Week Off (WO)' : t.statusHoliday
        };
      default:
        return {
          bg: 'bg-white text-slate-400 border-slate-100',
          badge: 'bg-slate-50 text-slate-400 border-slate-200',
          dot: 'hidden',
          label: '—'
        };
    }
  };

  return (
    <div id="attendance-module" className="space-y-6">
      {/* Month Switcher & Statistics Summary */}
      <div id="attendance-summary-card" className="bg-white rounded-[32px] p-6 sm:p-8 shadow-sm border border-slate-100">
        {/* Month Selector Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-5 mb-5">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 bg-teal-600 rounded-full shrink-0" />
            <h2 className="text-xl font-bold font-display text-slate-800">
              {language === 'te' ? monthNameTE : monthNameEN}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* View Mode Toggle: Calendar vs Detailed Daily List */}
            <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => setViewMode('calendar')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  viewMode === 'calendar' ? 'bg-white text-teal-700 shadow-xs' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>{language === 'te' ? 'క్యాలెండర్' : 'Calendar'}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  viewMode === 'list' ? 'bg-white text-teal-700 shadow-xs' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>{language === 'te' ? 'రోజువారీ జాబితా' : 'Attendance List'}</span>
              </button>
            </div>

            <button
              id="prev-month-btn"
              onClick={handlePrevMonth}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-slate-300 active:scale-95 transition-all cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              {t.prevMonth.split('|')[0].trim()}
            </button>
            <button
              id="next-month-btn"
              onClick={handleNextMonth}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border border-slate-200 text-slate-600 hover:bg-slate-50 hover:border-slate-300 active:scale-95 transition-all cursor-pointer"
            >
              {t.nextMonth.split('|')[0].trim()}
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 5 Unified Summary Cards (Synced 100% with Team Attendance & Payroll) */}
        <div id="stats-dashboard-grid" className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-emerald-50/40 border border-emerald-100 rounded-2xl p-4 flex items-center gap-3">
            <div className="bg-emerald-100 text-emerald-700 p-2.5 rounded-xl">
              <CheckCircle className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">{t.summaryPresent}</span>
              <span className="text-2xl font-black font-mono text-emerald-800">{monthStats.daysPresent}</span>
              <span className="text-[9px] text-emerald-600 block font-semibold">Includes grace mispunches</span>
            </div>
          </div>

          <div className="bg-purple-50/50 border border-purple-100 rounded-2xl p-4 flex items-center gap-3">
            <div className="bg-purple-100 text-purple-700 p-2.5 rounded-xl">
              <FileWarning className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">
                {language === 'te' ? 'మిస్‌పంచ్‌లు' : 'Mispunches'}
              </span>
              <span className="text-2xl font-black font-mono text-purple-800">{monthStats.missedPunchCount}</span>
              <span className="text-[9px] text-purple-600 block font-semibold">
                {monthStats.missedPunchPenaltyHalfDays > 0
                  ? `${monthStats.missedPunchPenaltyHalfDays} penalty cut(s)`
                  : '2-cycle grace active'}
              </span>
            </div>
          </div>

          <div className="bg-rose-50/40 border border-rose-100 rounded-2xl p-4 flex items-center gap-3">
            <div className="bg-rose-100 text-rose-700 p-2.5 rounded-xl">
              <XCircle className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">{t.summaryAbsent}</span>
              <span className="text-2xl font-black font-mono text-rose-800">{monthStats.absentDays}</span>
              <span className="text-[9px] text-rose-600 block font-semibold">2x/day salary deduction</span>
            </div>
          </div>

          <div className="bg-amber-50/40 border border-amber-100 rounded-2xl p-4 flex items-center gap-3">
            <div className="bg-amber-100 text-amber-700 p-2.5 rounded-xl">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">{t.summaryHalf}</span>
              <span className="text-2xl font-black font-mono text-amber-800">{monthStats.halfDays}</span>
              <span className="text-[9px] text-amber-600 block font-semibold">0.5d cut (#3, #6+ / half)</span>
            </div>
          </div>

          <div className="bg-indigo-50/40 border border-indigo-100 rounded-2xl p-4 flex items-center gap-3">
            <div className="bg-indigo-100 text-indigo-700 p-2.5 rounded-xl">
              <Moon className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">{t.summaryLeave}</span>
              <span className="text-2xl font-black font-mono text-indigo-800">{monthStats.leavesTaken}</span>
              <span className="text-[9px] text-indigo-600 block font-semibold">
                Paid: {monthStats.paidLeaves} • LOP: {monthStats.lopDays}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Calendar Grid OR Detailed Attendance List */}
      <div id="attendance-calendar-grid" className="bg-white rounded-[32px] p-6 sm:p-8 shadow-sm border border-slate-100">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-5 pb-2">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 bg-teal-600 rounded-full shrink-0" />
            <h3 className="text-lg font-bold font-display text-slate-800">
              {viewMode === 'list'
                ? (language === 'te' ? `హాజరు వివరణ జాబితా - ${monthNameTE}` : `Attendance Daily List - ${monthNameEN}`)
                : `${t.attendTitle} - ${language === 'te' ? monthNameTE : monthNameEN}`}
            </h3>
          </div>
          <span className="text-[10px] font-semibold text-slate-400">
            Policy: 1–2 Grace • 3rd Half-Day • 4–5 Grace • 6th+ Half-Day
          </span>
        </div>

        {/* Legend */}
        <div className="flex flex-wrap items-center gap-4 mb-6 pb-4 border-b border-slate-50 text-xs text-slate-500 font-medium">
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-emerald-500" />
            <span>{t.statusPresent}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-rose-500" />
            <span>{t.statusAbsent}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-amber-500" />
            <span>{t.statusHalfDay}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-indigo-500" />
            <span>{t.statusLeave}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-purple-500" />
            <span>Mispunch (Grace / Amber Ring = 0.5d Cut)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-slate-400" />
            <span>Week Off / Holiday</span>
          </div>
        </div>

        {viewMode === 'calendar' ? (
          <div className="grid grid-cols-7 gap-2 md:gap-3">
            {daysOfWeekLabels.map((dayLabel, idx) => (
              <div key={idx} className="text-center text-xs font-semibold text-slate-400 uppercase py-2">
                {dayLabel}
              </div>
            ))}

            {calendarGridCells.map((cellValue, idx) => {
              if (cellValue === null) {
                return <div key={`empty-${idx}`} className="aspect-square bg-slate-50/30 rounded-xl" />;
              }

              const row = dayRows[cellValue - 1];
              const resolved = row?.resolved;
              const activeStatus = resolved?.status || 'blank';
              const isMispunchPenalty = Boolean(resolved?.isMispunch && resolved?.isHalfDayPenalty);
              const styleProps = getStatusStyles(activeStatus);
              const penaltyBorder = isMispunchPenalty ? 'ring-2 ring-amber-400' : '';
              const dayOt = (overtimeRequests || []).find(o => o.workDate === row?.dateStr);

              const tooltipNote = resolved?.mispunchDiagnostics
                ? `#${resolved.mispunchDiagnostics.occurrenceNumber} ${resolved.mispunchDiagnostics.isOverGrace ? '(0.5d Cut)' : '(Grace)'}: ${resolved.mispunchDiagnostics.causeTitle}`
                : resolved?.leaveReq
                  ? `${resolved.leaveReq.type.toUpperCase()} Leave (${resolved.leaveReq.status})`
                  : resolved?.combinedNote || '';

              return (
                <div
                  key={`day-${cellValue}`}
                  className={`relative group aspect-square flex flex-col justify-between p-2 rounded-xl border transition-all duration-200 cursor-pointer ${styleProps.bg} ${penaltyBorder}`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-xs font-bold leading-none">
                      {cellValue}
                    </span>
                    {dayOt && (
                      <span className={`text-[8px] font-black px-1 rounded ${
                        dayOt.status === 'approved'
                          ? 'bg-emerald-600 text-white'
                          : dayOt.status === 'rejected'
                            ? 'bg-rose-200 text-rose-800'
                            : 'bg-indigo-600 text-white'
                      }`}>
                        OT
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-1">
                    {resolved?.isMispunch && (
                      <span className="text-[9px] font-black font-mono">
                        #{resolved.mispunchDiagnostics?.occurrenceNumber || ''}
                      </span>
                    )}
                    <span className={`w-1.5 h-1.5 rounded-full ${styleProps.dot} ml-auto`} />
                  </div>

                  {activeStatus !== 'blank' && (
                    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 hidden group-hover:flex flex-col items-center bg-slate-800 text-white text-[10px] py-2 px-3 rounded-lg shadow-xl whitespace-nowrap z-50 pointer-events-none">
                      {resolved?.rec?.photoUrl && (
                        <img src={resolved.rec.photoUrl} alt="Check In" className="w-14 h-14 rounded object-cover mb-1.5 border border-slate-600" />
                      )}
                      <p className="font-bold">
                        {styleProps.label}
                        {resolved?.punchInTime ? ` (${resolved.punchInTime}${resolved.punchOutTime ? ` → ${resolved.punchOutTime}` : ''})` : ''}
                      </p>
                      {dayOt && (
                        <p className="text-indigo-300 font-bold mt-0.5">
                          OT: +{(dayOt.approvedOtHours ?? dayOt.claimedOtHours).toFixed(2)}h ({dayOt.status})
                        </p>
                      )}
                      {tooltipNote && <p className="opacity-85 mt-0.5 max-w-[260px] truncate">{tooltipNote}</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          /* Detailed Chronological Attendance List Table */
          <div className="overflow-x-auto border border-slate-100 rounded-2xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-100 text-[10px] font-black uppercase tracking-wider text-slate-500">
                  <th className="p-3">Date</th>
                  <th className="p-3">Shift / Window</th>
                  <th className="p-3">Punch In</th>
                  <th className="p-3">Punch Out</th>
                  <th className="p-3">Hours</th>
                  <th className="p-3">Details / Reason</th>
                  <th className="p-3">Final Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dayRows.map(({ dateStr, resolved, assignedShift, workedHrs }) => {
                  if (resolved.status === 'blank' && dateStr > todayIstStr) return null;
                  const styleProps = getStatusStyles(resolved.status);
                  const shiftText = assignedShift
                    ? `${assignedShift.shiftLabel} (${assignedShift.shiftStart.slice(0, 5)}–${assignedShift.shiftEnd.slice(0, 5)}${assignedShift.isOvernight ? ' +1' : ''})`
                    : (resolved.mispunchDiagnostics?.shiftLabelDisplay || resolveEffectiveShiftForDay(assignedShift, resolved.punchInTime).shiftLabel);
                  const eeDiag = resolved.earlyExitDiagnostics;
                  const isEarlyExitGrace = Boolean(resolved.status === 'half-day' && eeDiag?.isGrace && !resolved.isHalfDayPenalty);
                  const detailText = resolved.mispunchDiagnostics
                    ? `#${resolved.mispunchDiagnostics.occurrenceNumber} of ${resolved.mispunchDiagnostics.monthlyTotal} (${resolved.mispunchDiagnostics.isOverGrace ? '0.5d Cut' : 'Grace — ₹0 Cut'}): ${resolved.mispunchDiagnostics.causeTitle}`
                    : resolved.leaveReq
                      ? `Leave: ${resolved.leaveReq.type.toUpperCase()} (${resolved.leaveReq.reason || 'Approved'})`
                      : isEarlyExitGrace && eeDiag
                        ? `Early Exit #${eeDiag.occurrenceNumber} of ${eeDiag.monthlyTotal} Grace (₹0 Cut): ${workedHrs !== null ? workedHrs.toFixed(2) : 0}h / ${eeDiag.requiredHours}h`
                        : resolved.status === 'half-day' && eeDiag
                          ? `Early Exit #${eeDiag.occurrenceNumber} of ${eeDiag.monthlyTotal}: ${workedHrs !== null ? workedHrs.toFixed(2) : 0}h / ${eeDiag.requiredHours}h (0.5d Cut)`
                          : resolved.status === 'half-day'
                            ? (resolved.combinedNote || `Incomplete Shift: ${workedHrs !== null ? workedHrs.toFixed(2) : 0}h / ${resolved.requiredHours}h (0.5d Cut)`)
                            : resolved.combinedNote || (resolved.status === 'absent' ? 'No punch or approved leave (2d Cut)' : 'Regular shift');

                  const dayOt = (overtimeRequests || []).find(o => o.workDate === dateStr);
                  return (
                    <tr key={dateStr} className="hover:bg-slate-50/70">
                      <td className="p-3 font-mono font-bold text-slate-700 whitespace-nowrap">{dateStr}</td>
                      <td className="p-3 text-slate-600 whitespace-nowrap">{shiftText}</td>
                      <td className="p-3 font-mono text-slate-700 whitespace-nowrap">{resolved.punchInTime || '—'}</td>
                      <td className="p-3 font-mono text-slate-700 whitespace-nowrap">
                        {resolved.punchOutTime || '—'}
                      </td>
                      <td className="p-3 font-mono text-slate-600 whitespace-nowrap">
                        {workedHrs !== null ? `${workedHrs.toFixed(1)}h` : '—'}
                      </td>
                      <td className="p-3 text-slate-600 max-w-[300px]">
                        <span className="line-clamp-2">{detailText}</span>
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${styleProps.badge} ${resolved.isMispunch && resolved.isHalfDayPenalty ? 'ring-1 ring-amber-400' : isEarlyExitGrace ? 'ring-1 ring-emerald-400' : ''}`}>
                            {resolved.isMispunch
                              ? `Mispunch #${resolved.mispunchDiagnostics?.occurrenceNumber || ''}${resolved.isHalfDayPenalty ? ' (0.5d Cut)' : ' (Grace ₹0)'}`
                              : isEarlyExitGrace && eeDiag
                                ? `Half-Day #${eeDiag.occurrenceNumber} (Grace ₹0)`
                                : resolved.status === 'half-day' && eeDiag
                                  ? `Half-Day #${eeDiag.occurrenceNumber} (0.5d Cut)`
                                  : resolved.status === 'half-day'
                                    ? 'Half-Day (0.5d Cut)'
                                    : styleProps.label}
                          </span>
                          {dayOt && (
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              dayOt.status === 'approved'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : dayOt.status === 'rejected'
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            }`}>
                              OT +{(dayOt.approvedOtHours ?? dayOt.claimedOtHours).toFixed(2)}h ({dayOt.status})
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
