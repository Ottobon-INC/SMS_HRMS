import React, { useState, useEffect } from 'react';
import { Calendar, UserCheck, AlertCircle, ArrowLeft, Users, Check, Moon, HelpCircle, MapPin, Clock, FileWarning, CheckCircle, XCircle, Trash2, ShieldCheck, Save, List, LayoutGrid } from 'lucide-react';
import { Language, Employee, AttendanceStatus, MissedPunchRequest } from '../types';
import { translations } from '../translations';
import {
  generateMonthOptions,
  formatMonth,
  getIstDateStr,
  getIstMonthStr,
  getPreviousIstDateStr,
  getSessionElapsedSeconds,
} from '../lib/utils';
import LocationPinTimeline from './LocationPinTimeline';
import { resolveDayAttendance, resolveEffectiveShiftForDay } from '../lib/utils/attendance-mispunch';
import { computeWorkedHours } from '../shared/utils/date-format';

interface AdminAttendanceProps {
  language: Language;
  employees: Employee[];
  onUpdateAttendance: (empId: string, date: string, status: AttendanceStatus, checkIn?: string, checkOut?: string) => void | Promise<void>;
  onAdminOverrideAttendance?: (input: {
    empId: string;
    date: string;
    status: AttendanceStatus;
    checkInTime?: string | null;
    checkOutTime?: string | null;
    punchNote?: string | null;
    sessionId?: string;
    consolidateSessions?: boolean;
    isAdminOverride?: boolean;
  }) => Promise<void>;
  onDeleteAttendanceRecord?: (params: { recordId?: string; empId?: string; date?: string }) => Promise<void>;
  onForceCloseSession?: (empId: string, date: string, time?: string) => void;
}

export default function AdminAttendance({
  language,
  employees,
  onUpdateAttendance,
  onAdminOverrideAttendance,
  onDeleteAttendanceRecord,
  onForceCloseSession
}: AdminAttendanceProps) {
  const t = translations[language];

  // Filters
  const monthOptions = generateMonthOptions(2018, 1);
  const [selectedMonth, setSelectedMonth] = useState(monthOptions[0] || '2026-07');
  const [editTarget, setEditTarget] = useState<{ empId: string, date: string, status: AttendanceStatus | 'blank' } | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [viewMode, setViewMode] = useState<'matrix' | 'list'>('matrix');
  const [listEmpId, setListEmpId] = useState<string>('ALL');

  // Full unrestricted Admin Modal Edit state
  const [draftStatus, setDraftStatus] = useState<AttendanceStatus>('present');
  const [draftCheckIn, setDraftCheckIn] = useState('');
  const [draftCheckOut, setDraftCheckOut] = useState('');
  const [draftPunchNote, setDraftPunchNote] = useState('');
  const [consolidateSessions, setConsolidateSessions] = useState(true);
  const [isSavingModal, setIsSavingModal] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const openDayModal = (emp: Employee, dayStr: string, status: AttendanceStatus | 'blank') => {
    const resolved = resolveDayAttendance(emp, dayStr, todayStr);
    const effective = resolved.status === 'blank' ? 'present' : resolved.status;
    setDraftStatus(effective);
    setDraftCheckIn(resolved.punchInTime ? resolved.punchInTime.slice(0, 8) : '');
    setDraftCheckOut(resolved.punchOutTime ? resolved.punchOutTime.slice(0, 8) : '');
    setDraftPunchNote(resolved.rec?.punchNote || resolved.combinedNote || '');
    setConsolidateSessions(true);
    setModalError(null);
    setEditTarget({ empId: emp.id, date: dayStr, status });
  };

  const todayStr = getIstDateStr();

  // Live timer for tracking hours today
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000); // update every minute
    return () => clearInterval(timer);
  }, []);

  const calculateLiveHours = (emp: Employee) => {
    const yesterdayStr = getPreviousIstDateStr(todayStr);
    const activeLogs = (emp.checkInLogs || []).filter(l => {
      if (!l.checkInTime) return false;
      if (l.date === todayStr) return true;
      if (l.date === yesterdayStr && !l.checkOutTime) {
        return getSessionElapsedSeconds(l.date, l.checkInTime, now) / 3600 <= 18;
      }
      return false;
    });
    if (activeLogs.length === 0) return null;

    let totalSecs = 0;
    let isCurrentlyActive = false;

    activeLogs.forEach(log => {
      if (log.checkInTime) {
        if (log.checkOutTime) {
          const hrs = computeWorkedHours(log.checkInTime, log.checkOutTime) || 0;
          totalSecs += Math.round(hrs * 3600);
        } else {
          isCurrentlyActive = true;
          totalSecs += getSessionElapsedSeconds(log.date, log.checkInTime, now);
        }
      }
    });

    if (totalSecs <= 0) return null;

    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);

    return {
      text: `${h}h ${m}m`,
      isActive: isCurrentlyActive
    };
  };

  // Calculate statistics for today across the active team (excluding inactive employees)
  const activeEmployees = employees.filter(e => e.role !== 'admin' && e.status !== 'inactive');
  const totalEmployees = activeEmployees.length;
  const inactiveCount = employees.filter(e => e.role !== 'admin' && e.status === 'inactive').length;

  const todayResolved = activeEmployees.map(e => ({
    emp: e,
    resolved: resolveDayAttendance(e, todayStr, todayStr)
  }));

  const mispunchToday = todayResolved.filter(({ resolved }) => resolved.isMispunch).length;

  // User rule: An employee with a mispunch counts in BOTH Present Today AND Mispunches Today
  const presentToday = todayResolved.filter(({ emp, resolved }) =>
    emp.isCheckedIn ||
    resolved.status === 'present' ||
    resolved.status === 'half-day' ||
    resolved.status === 'mispunch' ||
    resolved.isMispunch
  ).length;

  const leaveToday = todayResolved.filter(({ resolved }) => resolved.status === 'leave').length;
  const weekoffToday = todayResolved.filter(({ resolved }) => resolved.status === 'weekoff').length;
  const holidayToday = todayResolved.filter(({ resolved }) => resolved.status === 'holiday').length;
  const absentToday = Math.max(0, totalEmployees - presentToday - leaveToday - weekoffToday - holidayToday);

  // Filter employees for the selected month:
  // Active employees are always shown.
  // Inactive employees are hidden from current & upcoming months unless 'showInactive' is checked.
  // In past months, inactive employees are shown only if they actually worked / have attendance records in that month.
  const currentMonthStr = getIstMonthStr();
  const displayedEmployees = employees.filter(emp => {
    if (emp.role === 'admin') return false;
    if (emp.status !== 'inactive') return true;
    if (showInactive) return true;
    // Current or future month: hide inactive employees
    if (selectedMonth >= currentMonthStr) return false;
    // Past month: only show if they actually have attendance records recorded in this month
    return (emp.attendanceRecords || []).some(r => r.date.startsWith(selectedMonth));
  });

  // Generate days in the selected month
  const [yearStr, monthStr] = selectedMonth.split('-');
  const year = Number(yearStr);
  const monthIdx = Number(monthStr) - 1; // 0-indexed
  const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();

  const daysArray = Array.from({ length: daysInMonth }, (_, i) => i + 1);

  const formatDayNum = (dayNum: number) => {
    return `${selectedMonth}-${dayNum < 10 ? '0' + dayNum : dayNum}`;
  };

  // Precompute monthly resolved cells and per-employee totals (Present includes Mispunch days; Mispunch also tracked separately)
  const matrixRows = displayedEmployees.map(emp => {
    let presentCount = 0;
    let mispunchCount = 0;
    let halfDayCount = 0;
    let halfDayGraceCount = 0;
    let leaveCount = 0;
    let absentCount = 0;

    const cells = daysArray.map(dayNum => {
      const dayStr = formatDayNum(dayNum);
      const resolved = resolveDayAttendance(emp, dayStr, todayStr);
      if (resolved.isMispunch && resolved.isHalfDayPenalty) {
        mispunchCount += 1;
        halfDayCount += 1;
        presentCount += 0.5;
      } else if (resolved.isMispunch) {
        mispunchCount += 1;
        presentCount += 1;
      } else if (resolved.status === 'present') {
        presentCount += 1;
      } else if (resolved.status === 'half-day') {
        if (resolved.isHalfDayPenalty) {
          halfDayCount += 1;
          presentCount += 0.5;
        } else {
          // 2-Cycle Early Exit Grace (#1, #2, #4, #5): visually amber H on Matrix, ₹0 cut (full 1.0 Present)
          halfDayGraceCount += 1;
          presentCount += 1;
        }
      } else if (resolved.status === 'leave') {
        leaveCount += 1;
      } else if (resolved.status === 'absent') {
        absentCount += 1;
      }
      return { dayNum, dayStr, resolved };
    });

    return {
      emp,
      cells,
      presentCount,
      mispunchCount,
      halfDayCount,
      halfDayGraceCount,
      leaveCount,
      absentCount
    };
  });

  const monthlyMispunchTotal = matrixRows
    .filter(row => row.emp.status !== 'inactive')
    .reduce((sum, row) => sum + row.mispunchCount, 0);

  const statusColors: Record<AttendanceStatus, string> = {
    present: 'bg-emerald-500 text-white',
    absent: 'bg-rose-500 text-white',
    'half-day': 'bg-amber-500 text-white',
    leave: 'bg-blue-500 text-white',
    holiday: 'bg-slate-100 text-slate-400',
    mispunch: 'bg-purple-500 text-white',
    weekoff: 'bg-slate-200 text-slate-500'
  };

  const localizedText = {
    en: {
      title: "Company-Wide Attendance Grid",
      subtitle: "Track staff availability and monthly participation rates across all departments.",
      statsHeader: "Today's Status Board",
      matrixHeader: "Attendance Matrix",
      activeTeam: "Active Team",
      presentToday: "Present Today",
      onLeaveToday: "On Leave Today",
      absentToday: "Absent/No Show",
      employeeCol: "Employee Name",
      legendTitle: "Color Legend",
      legendPresent: "Present",
      legendAbsent: "Absent",
      legendHalf: "Half Day",
      legendLeave: "Approved Leave",
      legendHoliday: "Weekend/Holiday",
    },
    te: {
      title: "కంపెనీ హాజరు నివేదిక",
      subtitle: "ఉద్యోగుల రోజువారీ హాజరు మరియు నెలవారీ హాజరు గ్రిడ్ సమాచారం ఇక్కడ చూడండి.",
      statsHeader: "ఈరోజు హాజరు సారాంశం",
      matrixHeader: "హాజరు గ్రిడ్ వివరాలు",
      activeTeam: "కంపెనీ సిబ్బంది",
      presentToday: "ఈరోజు వచ్చినవారు",
      onLeaveToday: "సెలవులో ఉన్నవారు",
      absentToday: "హాజరుకాని వారు",
      employeeCol: "ఉద్యోగి పేరు",
      legendTitle: "రంగుల వివరణ (Legend)",
      legendPresent: "హాజరయ్యారు",
      legendAbsent: "రాలేదు (Absent)",
      legendHalf: "హాఫ్ డే (Half Day)",
      legendLeave: "సెలవు (Approved Leave)",
      legendHoliday: "వీకెండ్ / సెలవుదినం",
    }
  }[language];

  return (
    <div id="admin-attendance-container" className="space-y-6 animate-fadeIn">

      {/* 1. Header */}
      <div className="bg-white rounded-[32px] p-6 border border-slate-100 shadow-sm flex flex-col md:flex-row items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-display text-slate-800">
            {localizedText.title}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {localizedText.subtitle}
          </p>
        </div>

        {/* Month Picker Selector */}
        <div className="flex items-center gap-2">
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">
            {t.monthSelector || "Select Month"}:
          </label>
          <select
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            className="border border-slate-200 bg-slate-50 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/10 cursor-pointer"
          >
            {monthOptions.map(month => (
              <option key={month} value={month}>
                {formatMonth(month, language)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* 2. Today's Dashboard Counters */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 sm:gap-5">
        {/* Total Staff */}
        <div className="bg-white rounded-[24px] p-5 border border-slate-100 shadow-sm">
          <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">{localizedText.activeTeam}</span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-2xl font-black font-mono text-slate-800">{totalEmployees.toString().padStart(2, '0')}</span>
            <span className="text-xs text-slate-400">{language === 'te' ? 'సిబ్బంది' : 'members'}</span>
          </div>
        </div>

        {/* Present Today (includes Mispunch check-ins) */}
        <div className="bg-emerald-50/50 border border-emerald-100 rounded-[24px] p-5 shadow-sm">
          <span className="text-[9px] font-bold text-emerald-600 uppercase tracking-wider block">{localizedText.presentToday}</span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-2xl font-black font-mono text-emerald-800">{(presentToday).toString().padStart(2, '0')}</span>
            <span className="text-xs text-emerald-500">/ {totalEmployees}</span>
          </div>
        </div>

        {/* Mispunches Today + Selected Month Total */}
        <div className="bg-purple-50/60 border border-purple-200 rounded-[24px] p-5 shadow-sm">
          <span className="text-[9px] font-bold text-purple-600 uppercase tracking-wider block">
            {language === 'te' ? 'మిస్‌పంచ్‌లు' : 'Mispunches'}
          </span>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-2xl font-black font-mono text-purple-800">{mispunchToday.toString().padStart(2, '0')}</span>
            <span className="text-xs text-purple-500">/ {totalEmployees} {language === 'te' ? 'ఈరోజు' : 'today'}</span>
          </div>
          <p className="text-[10px] font-semibold text-purple-600 mt-1">
            {monthlyMispunchTotal} {language === 'te' ? `${selectedMonth} లో మొత్తం` : `total in ${selectedMonth}`}
          </p>
        </div>

        {/* Leave Today */}
        <div className="bg-blue-50/50 border border-blue-100 rounded-[24px] p-5 shadow-sm">
          <span className="text-[9px] font-bold text-blue-600 uppercase tracking-wider block">{localizedText.onLeaveToday}</span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-2xl font-black font-mono text-blue-800">{leaveToday.toString().padStart(2, '0')}</span>
            <span className="text-xs text-blue-500">{language === 'te' ? 'సెలవు' : 'leaves'}</span>
          </div>
        </div>

        {/* Absent Today */}
        <div className="bg-rose-50/50 border border-rose-100 rounded-[24px] p-5 shadow-sm">
          <span className="text-[9px] font-bold text-rose-600 uppercase tracking-wider block">{localizedText.absentToday}</span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-2xl font-black font-mono text-rose-800">{absentToday.toString().padStart(2, '0')}</span>
            <span className="text-xs text-rose-500">{language === 'te' ? 'రాలేదు' : 'absent'}</span>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-[32px] p-6 sm:p-8 border border-slate-100 shadow-sm space-y-6">
        {/* 3. The Grand Matrix Roster / Detailed Attendance List */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-base font-bold text-slate-800">
              {viewMode === 'matrix'
                ? `${localizedText.matrixHeader} (${selectedMonth})`
                : `${language === 'te' ? 'రోజువారీ హాజరు జాబితా' : 'Attendance Daily List'} (${selectedMonth})`}
            </h3>
            <div className="flex bg-slate-100 p-1 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => setViewMode('matrix')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                  viewMode === 'matrix' ? 'bg-white text-teal-700 shadow-xs' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Matrix</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                  viewMode === 'list' ? 'bg-white text-teal-700 shadow-xs' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>Attendance List</span>
              </button>
            </div>
            {viewMode === 'list' && (
              <select
                value={listEmpId}
                onChange={(e) => setListEmpId(e.target.value)}
                className="border border-slate-200 bg-slate-50 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-700 focus:outline-none cursor-pointer"
              >
                <option value="ALL">All Staff ({displayedEmployees.length})</option>
                {displayedEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.name} ({emp.id})
                  </option>
                ))}
              </select>
            )}
          </div>
          {inactiveCount > 0 && (
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-100 transition-colors w-fit">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => setShowInactive(e.target.checked)}
                className="w-4 h-4 text-teal-600 rounded cursor-pointer"
              />
              <span>{language === 'te' ? `ఇన్యాక్టివ్ ఉద్యోగులను చూపించు (${inactiveCount})` : `Show Deactivated Staff (${inactiveCount})`}</span>
            </label>
          )}
        </div>

        {viewMode === 'matrix' ? (
        /* Scrollable table container */
        <div className="overflow-x-auto border border-slate-100 rounded-2xl">
          <table className="w-full text-left border-collapse table-fixed min-w-[800px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100">
                <th className="p-4 text-[10px] font-black uppercase tracking-wider text-slate-400 w-48">{localizedText.employeeCol}</th>
                {daysArray.map(dayNum => (
                  <th key={dayNum} className="p-1 text-[10px] font-bold font-mono text-center text-slate-400 w-7">
                    {dayNum.toString().padStart(2, '0')}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {matrixRows.length === 0 ? (
                <tr>
                  <td colSpan={daysArray.length + 1} className="p-8 text-center text-xs text-slate-400">
                    No active staff attendance records for this month.
                  </td>
                </tr>
              ) : (
                matrixRows.map(({ emp, cells, presentCount, mispunchCount, halfDayCount, halfDayGraceCount, absentCount }) => (
                  <tr key={emp.id} className="hover:bg-slate-50/50">
                    <td className="p-4 truncate">
                      <p className="text-xs font-bold text-slate-800 leading-none flex items-center gap-1.5">
                        <span className="truncate">{emp.name}</span>
                        {emp.status === 'inactive' && (
                          <span className="text-[8px] bg-slate-100 text-slate-500 border border-slate-200 font-bold px-1.5 py-0.5 rounded shrink-0">
                            Inactive
                          </span>
                        )}
                        {calculateLiveHours(emp) && (
                          <span className={`inline-flex items-center gap-1 text-[9px] px-1.5 py-0.5 rounded-full border shrink-0 ${calculateLiveHours(emp)?.isActive ? 'bg-teal-50 text-teal-600 border-teal-100 animate-pulse' : 'bg-slate-50 text-slate-500 border-slate-200'}`}>
                            <Clock className="w-2.5 h-2.5" />
                            {calculateLiveHours(emp)?.text}
                          </span>
                        )}
                      </p>
                      <span className="text-[9px] text-slate-400 font-medium font-mono mt-1 block">{emp.id}</span>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        <span
                          className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200"
                          title="Present days this month (includes mispunch days)"
                        >
                          P:{Number.isInteger(presentCount) ? presentCount : presentCount.toFixed(1)}
                        </span>
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${mispunchCount > 0 ? 'bg-purple-100 text-purple-800 border-purple-300' : 'bg-slate-50 text-slate-400 border-slate-200'}`}
                          title={`Mispunches in ${selectedMonth}`}
                        >
                          M:{mispunchCount}
                        </span>
                        {(halfDayCount > 0 || halfDayGraceCount > 0) && (
                          <span
                            className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200"
                            title={`Half-Day / Early Exit in ${selectedMonth}: ${halfDayCount} Pay Cut (0.5d)${halfDayGraceCount > 0 ? ` + ${halfDayGraceCount} Grace (₹0)` : ''}`}
                          >
                            H:{halfDayCount + halfDayGraceCount}{halfDayGraceCount > 0 ? ` (${halfDayCount} cut)` : ''}
                          </span>
                        )}
                        {absentCount > 0 && (
                          <span
                            className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200"
                            title={`Absents in ${selectedMonth}: ${absentCount} × 2d Pay Cut`}
                          >
                            A:{absentCount}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => { setListEmpId(emp.id); setViewMode('list'); }}
                          className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-100 hover:bg-teal-50 text-slate-600 hover:text-teal-700 border border-slate-200 cursor-pointer"
                          title="View chronological attendance list for this employee"
                        >
                          List
                        </button>
                      </div>
                    </td>

                    {cells.map(({ dayNum, dayStr, resolved }) => {
                      const status = resolved.status;
                      const eeDiag = resolved.earlyExitDiagnostics;
                      const isEarlyExitGraceCell = Boolean(status === 'half-day' && eeDiag?.isGrace && !resolved.isHalfDayPenalty);
                      const penaltyRing = resolved.isMispunch && resolved.isHalfDayPenalty
                        ? 'ring-2 ring-amber-400'
                        : isEarlyExitGraceCell
                          ? 'ring-2 ring-emerald-400'
                          : '';
                      const tooltip = resolved.isMispunch
                        ? `${emp.name}: ${dayStr} - MISPUNCH #${resolved.mispunchDiagnostics?.occurrenceNumber || ''}${resolved.isHalfDayPenalty ? ' (0.5d Pay Cut)' : ' (Grace — ₹0 Cut)'}`
                        : isEarlyExitGraceCell && eeDiag
                          ? `${emp.name}: ${dayStr} - HALF-DAY (Early Exit #${eeDiag.occurrenceNumber} of ${eeDiag.monthlyTotal} — Grace ₹0 Cut)`
                          : status === 'half-day' && eeDiag
                            ? `${emp.name}: ${dayStr} - HALF-DAY (Early Exit #${eeDiag.occurrenceNumber} of ${eeDiag.monthlyTotal} — 0.5d Pay Cut)`
                            : status === 'half-day'
                              ? `${emp.name}: ${dayStr} - HALF-DAY (0.5d Pay Cut)`
                              : status === 'absent'
                                ? `${emp.name}: ${dayStr} - ABSENT (2d Pay Cut)`
                                : `${emp.name}: ${dayStr} - ${status.toUpperCase()}`;

                      // Render grid square
                      return (
                        <td key={dayNum} className="p-1 text-center" onClick={() => openDayModal(emp, dayStr, status)}>
                          <div
                            className={`w-5 h-5 mx-auto rounded-sm flex items-center justify-center text-[8px] font-bold font-sans cursor-pointer hover:ring-2 hover:ring-teal-400 ${penaltyRing} ${status === 'present' ? 'bg-emerald-500 text-white' :
                              status === 'absent' ? 'bg-rose-500 text-white' :
                                status === 'leave' ? 'bg-blue-500 text-white' :
                                  status === 'half-day' ? 'bg-amber-500 text-white' :
                                    status === 'mispunch' ? 'bg-purple-500 text-white' :
                                      status === 'weekoff' ? 'bg-slate-200 text-slate-700 font-black' :
                                        'bg-slate-50 text-transparent'
                              }`}
                            title={tooltip}
                          >
                            {status === 'present' ? 'P' :
                              status === 'absent' ? 'A' :
                                status === 'leave' ? 'L' :
                                  status === 'half-day' ? 'H' :
                                    status === 'mispunch' ? 'M' :
                                      status === 'weekoff' ? 'WO' : '-'}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        ) : (
        /* Chronological Detailed Attendance List */
        <div className="overflow-x-auto border border-slate-100 rounded-2xl">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100 text-[10px] font-black uppercase tracking-wider text-slate-500">
                <th className="p-3">Date</th>
                <th className="p-3">Employee</th>
                <th className="p-3">Shift / Window</th>
                <th className="p-3">Punch In</th>
                <th className="p-3">Punch Out</th>
                <th className="p-3">Hours</th>
                <th className="p-3">Details / Policy Note</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(() => {
                const targetRows = matrixRows.filter((r) => listEmpId === 'ALL' || r.emp.id === listEmpId);
                const flatEntries = targetRows.flatMap(({ emp, cells }) =>
                  cells
                    .filter((c) => c.resolved.status !== 'blank' || c.dayStr <= todayStr)
                    .map((c) => ({ emp, ...c }))
                );
                if (flatEntries.length === 0) {
                  return (
                    <tr>
                      <td colSpan={8} className="p-8 text-center text-slate-400">
                        No attendance entries found for {selectedMonth}.
                      </td>
                    </tr>
                  );
                }
                return flatEntries.map(({ emp, dayStr, resolved }) => {
                  const assignedShift = (emp.shifts || []).find((s) => s.shiftDate === dayStr);
                  const shiftText = assignedShift
                    ? `${assignedShift.shiftLabel} (${assignedShift.shiftStart.slice(0, 5)}–${assignedShift.shiftEnd.slice(0, 5)}${assignedShift.isOvernight ? ' +1' : ''})`
                    : (resolved.mispunchDiagnostics?.shiftLabelDisplay || resolveEffectiveShiftForDay(assignedShift, resolved.punchInTime).shiftLabel);
                  const worked = resolved.totalHours ?? computeWorkedHours(resolved.punchInTime, resolved.punchOutTime);
                  const st = resolved.status;
                  const badgeStyle = st === 'present'
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                    : st === 'absent'
                      ? 'bg-rose-100 text-rose-800 border-rose-200'
                      : st === 'leave'
                        ? 'bg-blue-100 text-blue-800 border-blue-200'
                        : st === 'half-day'
                          ? 'bg-amber-100 text-amber-800 border-amber-200'
                          : st === 'mispunch'
                            ? 'bg-purple-100 text-purple-800 border-purple-200'
                            : 'bg-slate-100 text-slate-700 border-slate-200';
                  const eeDiag = resolved.earlyExitDiagnostics;
                  const isEarlyExitGrace = Boolean(st === 'half-day' && eeDiag?.isGrace && !resolved.isHalfDayPenalty);
                  const detailNote = resolved.mispunchDiagnostics
                    ? `#${resolved.mispunchDiagnostics.occurrenceNumber} of ${resolved.mispunchDiagnostics.monthlyTotal} (${resolved.mispunchDiagnostics.isOverGrace ? '0.5d Pay Cut' : 'Grace — ₹0 Cut'}): ${resolved.mispunchDiagnostics.causeTitle}`
                    : resolved.leaveReq
                      ? `Leave: ${resolved.leaveReq.type.toUpperCase()} (${resolved.leaveReq.reason || 'Approved'})`
                      : isEarlyExitGrace && eeDiag
                        ? `Early Exit #${eeDiag.occurrenceNumber} of ${eeDiag.monthlyTotal} Grace (₹0 Cut): worked ${worked !== null ? worked.toFixed(2) : 0}h / ${eeDiag.requiredHours}h${eeDiag.reason ? ` — "${eeDiag.reason}"` : ''}`
                        : st === 'half-day' && eeDiag
                          ? `Early Exit #${eeDiag.occurrenceNumber} of ${eeDiag.monthlyTotal}: worked ${worked !== null ? worked.toFixed(2) : 0}h / ${eeDiag.requiredHours}h (0.5d Pay Cut)${eeDiag.reason ? ` — "${eeDiag.reason}"` : ''}`
                          : st === 'half-day'
                            ? (resolved.combinedNote || `Incomplete Shift: worked ${worked !== null ? worked.toFixed(2) : 0}h / ${resolved.requiredHours}h (0.5d Pay Cut)`)
                            : resolved.combinedNote || (st === 'absent' ? 'No punch or approved leave (2d Pay Cut)' : 'Regular');

                  const statusLabel = resolved.isMispunch
                    ? `Mispunch #${resolved.mispunchDiagnostics?.occurrenceNumber || ''}${resolved.isHalfDayPenalty ? ' (0.5d Cut)' : ' (Grace ₹0)'}`
                    : isEarlyExitGrace && eeDiag
                      ? `HALF-DAY #${eeDiag.occurrenceNumber} (Grace ₹0)`
                      : st === 'half-day' && eeDiag
                        ? `HALF-DAY #${eeDiag.occurrenceNumber} (0.5d Cut)`
                        : st === 'half-day'
                          ? 'HALF-DAY (0.5d Cut)'
                          : st === 'absent'
                            ? 'ABSENT (2d Cut)'
                            : st.toUpperCase();

                  return (
                    <tr
                      key={`${emp.id}-${dayStr}`}
                      onClick={() => openDayModal(emp, dayStr, st)}
                      className="hover:bg-teal-50/40 cursor-pointer transition-colors"
                    >
                      <td className="p-3 font-mono font-bold text-slate-700 whitespace-nowrap">{dayStr}</td>
                      <td className="p-3 whitespace-nowrap">
                        <span className="font-bold text-slate-800 block">{emp.name}</span>
                        <span className="text-[10px] text-slate-400 font-mono">{emp.id}</span>
                      </td>
                      <td className="p-3 text-slate-600 whitespace-nowrap">{shiftText}</td>
                      <td className="p-3 font-mono text-slate-700 whitespace-nowrap">{resolved.punchInTime || '—'}</td>
                      <td className="p-3 font-mono text-slate-700 whitespace-nowrap">{resolved.punchOutTime || '—'}</td>
                      <td className="p-3 font-mono text-slate-600 whitespace-nowrap">{worked !== null ? `${worked.toFixed(1)}h` : '—'}</td>
                      <td className="p-3 text-slate-600 max-w-[280px]">
                        <span className="line-clamp-2">{detailNote}</span>
                      </td>
                      <td className="p-3 whitespace-nowrap">
                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${badgeStyle} ${resolved.isMispunch && resolved.isHalfDayPenalty ? 'ring-1 ring-amber-400' : ''}`}>
                          {statusLabel}
                        </span>
                      </td>
                    </tr>
                  );
                });
              })()}
            </tbody>
          </table>
        </div>
        )}

        {/* Color Legend */}
        <div className="pt-4 border-t border-slate-50">
          <p className="text-[10px] font-black uppercase text-slate-400 mb-3">{localizedText.legendTitle}</p>
          <div className="flex flex-wrap gap-4 text-xs font-bold text-slate-600">
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-emerald-500 rounded-xs flex items-center justify-center text-[8px] text-white font-black">P</div>
              <span>{localizedText.legendPresent}</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-rose-500 rounded-xs flex items-center justify-center text-[8px] text-white font-black">A</div>
              <span>{localizedText.legendAbsent}</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-amber-500 rounded-xs flex items-center justify-center text-[8px] text-white font-black">H</div>
              <span>{localizedText.legendHalf}</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-blue-500 rounded-xs flex items-center justify-center text-[8px] text-white font-black">L</div>
              <span>{localizedText.legendLeave}</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-purple-500 rounded-xs flex items-center justify-center text-[8px] text-white font-black">M</div>
              <span>Mispunch</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-slate-200 rounded-xs flex items-center justify-center text-[8px] text-slate-700 font-black">WO</div>
              <span>Weekoff (WO)</span>
            </div>
          </div>
        </div>
      </div>

      {/* Detailed Day Inspection & Edit Modal */}
      {editTarget && (() => {
        const emp = employees.find(e => e.id === editTarget.empId);
        if (!emp) return null;

        const resolvedDay = resolveDayAttendance(emp, editTarget.date, todayStr);
        const log = resolvedDay.log;
        const rec = resolvedDay.rec;
        const leaveReq = resolvedDay.leaveReq;

        // Shift info lookup
        const assignedShift = (emp.shifts || []).find(s => s.shiftDate === editTarget.date);
        const shiftDisplay = assignedShift
          ? `${assignedShift.shiftLabel || 'Shift'}: ${assignedShift.shiftStart} - ${assignedShift.shiftEnd}${assignedShift.isOvernight ? ' (+1 Day)' : ''}`
          : (resolvedDay.mispunchDiagnostics?.shiftLabelDisplay || resolveEffectiveShiftForDay(assignedShift, resolvedDay.punchInTime).shiftLabel);

        const punchInTime = resolvedDay.punchInTime;
        const punchOutTime = resolvedDay.punchOutTime;
        const totalHours = resolvedDay.totalHours;

        const isFullDayWorked = resolvedDay.isFullDayWorked;
        const isMispunchDay = resolvedDay.isMispunch;
        const empMonthlyMispunches =
          matrixRows.find(r => r.emp.id === emp.id)?.mispunchCount ?? 0;

        const currentEffectiveStatus = isMispunchDay
          ? 'mispunch'
          : isFullDayWorked
            ? 'present'
            : ((editTarget.status || '').toLowerCase() as AttendanceStatus);
        const isOpenSession = punchInTime && !punchOutTime;
        const isAbsent = currentEffectiveStatus === 'absent';
        const isLeave = currentEffectiveStatus === 'leave' || !!leaveReq;
        const isWeekoff = currentEffectiveStatus === 'weekoff' || leaveReq?.type === 'weekoff';

        return (
          <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn" onClick={() => setEditTarget(null)}>
            <div className="bg-white rounded-[32px] w-full max-w-lg p-6 sm:p-7 shadow-2xl animate-scaleUp max-h-[90vh] overflow-y-auto space-y-5" onClick={e => e.stopPropagation()}>

              {/* Modal Header: Full Employee Profile */}
              <div className="flex items-start justify-between pb-4 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 bg-teal-50 text-teal-700 rounded-2xl flex items-center justify-center font-black text-base shrink-0">
                    {emp.name.split(' ').map(n => n[0]).join('')}
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
                      <span>{emp.name}</span>
                      <span className="text-[10px] text-slate-400 font-mono">({emp.id})</span>
                    </h3>
                    <p className="text-xs text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                      <span className="font-medium">{emp.designation}</span>
                      {emp.phone && <span className="text-slate-400">• 📞 {emp.phone}</span>}
                    </p>
                  </div>
                </div>
                <button onClick={() => setEditTarget(null)} className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer">
                  <XCircle className="w-5 h-5" />
                </button>
              </div>

              {/* Day & Shift Context Banner */}
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-2xl border border-slate-100 text-xs">
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Selected Date</span>
                  <p className="font-bold text-slate-700 mt-0.5 flex items-center gap-1.5">
                    <span>{editTarget.date}</span>
                    {resolvedDay.isAdminOverride && (
                      <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 border border-teal-200 inline-flex items-center gap-1">
                        <ShieldCheck className="w-2.5 h-2.5" /> Admin Override
                      </span>
                    )}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Assigned Shift</span>
                  <p className="font-bold text-teal-700 mt-0.5">{shiftDisplay}</p>
                </div>
              </div>

              {/* Status Rationale & Policy Clarity Banner */}
              {(() => {
                const note = resolvedDay.combinedNote;
                const lowerNote = note.toLowerCase();

                // 0. Mispunch Day (always surfaces clear WHY cause, #X of Y occurrence rank, and Grace vs Half-Day rule)
                if (isMispunchDay) {
                  const diag = resolvedDay.mispunchDiagnostics;
                  const occNum = diag?.occurrenceNumber ?? 1;
                  const totalMo = diag?.monthlyTotal ?? empMonthlyMispunches;
                  return (
                    <div className={`border rounded-2xl p-4 text-xs space-y-2.5 shadow-xs ${
                      resolvedDay.isHalfDayPenalty
                        ? 'bg-amber-50/90 border-amber-300 text-amber-950'
                        : 'bg-purple-50 border-purple-200 text-purple-950'
                    }`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-bold text-sm">
                          <FileWarning className={`w-4 h-4 shrink-0 ${resolvedDay.isHalfDayPenalty ? 'text-amber-600' : 'text-purple-600'}`} />
                          <span>
                            Mispunch #{occNum} of {totalMo} — {resolvedDay.isHalfDayPenalty ? 'Half-Day Penalty (0.5d Cut)' : 'Grace Applied (Counted as Present)'}
                          </span>
                        </div>
                        <span className={`text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 ${
                          resolvedDay.isHalfDayPenalty ? 'bg-amber-200 text-amber-900' : 'bg-purple-200 text-purple-800'
                        }`}>
                          #{occNum} in {selectedMonth}
                        </span>
                      </div>

                      {diag && (
                        <div className={`p-3 rounded-xl border space-y-1.5 ${
                          resolvedDay.isHalfDayPenalty
                            ? 'bg-white/80 border-amber-200'
                            : 'bg-white/80 border-purple-200'
                        }`}>
                          <p className="text-[11px] font-extrabold text-slate-800">
                            Why Mispunch Happened: <span className={resolvedDay.isHalfDayPenalty ? 'text-amber-800' : 'text-purple-800'}>{diag.causeTitle}</span>
                          </p>
                          <p className="text-[11px] text-slate-700 leading-relaxed">
                            {diag.causeDetail}
                          </p>
                          <p className="text-[10px] font-mono text-slate-500 pt-1 border-t border-slate-100">
                            {diag.timingComparison}
                          </p>
                        </div>
                      )}

                      <p className="text-[11px] leading-relaxed font-medium">
                        <strong>2-Cycle Mispunch Policy:</strong> Cycle 1 (#1 &amp; #2) = <strong>Grace</strong>, #3 = <strong>0.5-Day Cut</strong>; Cycle 2 (#4 &amp; #5) = <strong>Grace</strong>; from <strong>#6 onwards</strong> every occurrence incurs a <strong>0.5-Day (Half-Day) deduction</strong>.
                        {resolvedDay.isHalfDayPenalty
                          ? ` This was occurrence #${occNum}, so 0.5-Day Present + 0.5-Day Cut applies.`
                          : ` This was occurrence #${occNum} (Grace applied), so full Present (₹0 cut) is retained.`}
                      </p>

                      {resolvedDay.missedRequests.length > 0 && (
                        <div className="space-y-1">
                          {resolvedDay.missedRequests.map(req => (
                            <div key={req.id} className="text-[10px] bg-white/70 px-2.5 py-1.5 rounded-lg border border-purple-200 text-slate-800 space-y-0.5">
                              <div>
                                <strong>{req.punchType === 'in' ? 'Missed Punch-In Request' : 'Missed Punch-Out Request'}</strong> • Status: <strong className="uppercase">{req.status}</strong>
                                {req.resolvedBy ? ` (by ${req.resolvedBy})` : ''}
                              </div>
                              {req.reason && <div>Employee Reason: "{req.reason}"</div>}
                              {req.adminNote && <div className="text-slate-500">System/Admin Note: {req.adminNote}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                      {note && (
                        <p className="text-[10px] font-mono bg-white/60 px-2.5 py-1.5 rounded-lg border border-purple-200/80 text-slate-700">
                          System Log: {note}
                        </p>
                      )}
                    </div>
                  );
                }

                // 1. Full Required Shift Completed -> GUARANTEED PRESENT (Zero deduction)
                if (isFullDayWorked) {
                  const reqHrs = resolvedDay.requiredHours || 8;
                  return (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 text-xs text-emerald-900 space-y-1.5 shadow-xs">
                      <div className="flex items-center gap-1.5 font-bold text-sm text-emerald-800">
                        <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>Present — Full {reqHrs}-Hour Shift Completed</span>
                      </div>
                      <p className="text-emerald-800 text-[11px] leading-relaxed">
                        Employee completed the mandatory {reqHrs}-hour shift ({punchInTime} to {punchOutTime}{punchInTime && punchOutTime && punchOutTime < punchInTime ? ' (+1 Day)' : ''}, Total: <strong>{totalHours} hrs</strong>). Standard shift requirement fulfilled with <strong>Zero Salary Deduction (Present)</strong>.
                      </p>
                    </div>
                  );
                }

                if (isAbsent) {
                  return (
                    <div className="bg-rose-50 border border-rose-200/80 rounded-2xl p-4 text-xs text-rose-800 space-y-1">
                      <div className="flex items-center gap-1.5 font-bold text-sm">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                        <span>Unapproved Absence (Absent)</span>
                      </div>
                      <p className="text-rose-700 text-[11px] leading-relaxed">
                        Employee did not punch in, did not submit a mispunch, and had no approved leave for this date. Under company policy, this incurs a <strong>2-Day Salary Deduction</strong>.
                      </p>
                    </div>
                  );
                }

                if (isLeave) {
                  return (
                    <div className="bg-blue-50 border border-blue-200/80 rounded-2xl p-4 text-xs text-blue-800 space-y-1">
                      <div className="flex items-center gap-1.5 font-bold">
                        <CheckCircle className="w-4 h-4 text-blue-600 shrink-0" />
                        <span>Approved Leave: {leaveReq?.type?.toUpperCase() || 'LEAVE'}</span>
                      </div>
                      {leaveReq?.reason && <p className="text-blue-700 text-[11px] italic">"{leaveReq.reason}"</p>}
                    </div>
                  );
                }

                if (isWeekoff) {
                  return (
                    <div className="bg-slate-100 border border-slate-200 rounded-2xl p-4 text-xs text-slate-700">
                      <p className="font-bold text-slate-800 flex items-center gap-1.5">
                        <CheckCircle className="w-3.5 h-3.5 text-teal-600" /> Scheduled Week Off (Paid)
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">Approved duty roster rest day — Zero salary deduction.</p>
                    </div>
                  );
                }

                if (currentEffectiveStatus === 'half-day') {
                  const eeDiag = resolvedDay.earlyExitDiagnostics;
                  const earlyExitMatch = note.match(/\[Early Exit #(\d+):\s*(.*?)\]/i);
                  const missedMatch = note.match(/Missed #(\d+)/i);
                  const isAutoMissed = lowerNote.includes('auto-closed by system (missed punch)') || lowerNote.includes('missed #');
                  const reqHrs = resolvedDay.requiredHours || 8;
                  const isWorkShortfall = totalHours !== null && totalHours < reqHrs - 0.2;

                  // 1. Early Departure (Grace #1/#2/#4/#5 shows amber H + Grace ₹0 Cut badge; Cut #3/#6+/<4h/DB Half-day shows 0.5d Pay Cut badge)
                  if (eeDiag || earlyExitMatch) {
                    const occNum = eeDiag?.occurrenceNumber ?? (earlyExitMatch ? earlyExitMatch[1] : '?');
                    const totalMo = eeDiag?.monthlyTotal ?? occNum;
                    const occReason = eeDiag?.reason || earlyExitMatch?.[2] || '';
                    const isGraceEarly = Boolean(eeDiag?.isGrace && !resolvedDay.isHalfDayPenalty);
                    const cutCauseText = eeDiag?.isExplicitHalfDay
                      ? 'Marked as Half-Day in attendance log'
                      : eeDiag?.isUnderHalfShift
                        ? 'Worked under 4.0 hrs (hard Half-Day floor)'
                        : isGraceEarly
                          ? `Early Exit #${occNum} of ${totalMo} falls in 2-Cycle Grace (#1, #2, #4, #5)`
                          : `Early Exit #${occNum} of ${totalMo} exceeded 2-Cycle Grace (#3 / #6+)`;
                    return (
                      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900 space-y-2 shadow-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-bold text-sm text-amber-800">
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                            <span>
                              Half-Day ({isGraceEarly ? `Early Exit #${occNum} of ${totalMo} — Grace` : `Early Exit #${occNum} of ${totalMo}`})
                            </span>
                          </div>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 ${
                            isGraceEarly ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-amber-200 text-amber-900'
                          }`}>
                            {isGraceEarly ? 'Grace — ₹0 Cut' : '0.5d Pay Cut'}
                          </span>
                        </div>
                        <div className="text-amber-800 text-[11px] leading-relaxed space-y-1">
                          <p>
                            Employee punched out at <strong>{punchOutTime || 'early'}</strong> before completing {reqHrs} hours of work (logged: <strong>{totalHours ?? 0} hrs</strong> — {cutCauseText}).
                          </p>
                          <p>
                            <strong>2-Cycle Early Exit Policy:</strong> Cycle 1 (#1 &amp; #2) = <strong>Grace (₹0)</strong>, #3 = <strong>0.5d Cut</strong>; Cycle 2 (#4 &amp; #5) = <strong>Grace (₹0)</strong>; from <strong>#6 onwards</strong> or <strong>&lt; 4.0 hrs</strong>, Half-Day (0.5d cut) applies. Visually marked <strong>H</strong> on the matrix for clarity.
                          </p>
                          {(occReason || note) && (
                            <div className="bg-amber-100/70 p-2 rounded-xl text-[11px] font-mono mt-1 text-amber-900">
                              <strong>Recorded Reason / Note:</strong> {occReason ? `"${occReason}"` : note}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  }

                  // 2. Missed Punch Penalty (3rd / 6th+ Missed Punch in Month)
                  if (missedMatch || isAutoMissed) {
                    const missedNum = missedMatch ? missedMatch[1] : '3+';
                    return (
                      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900 space-y-2 shadow-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-bold text-sm text-amber-800">
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                            <span>Half-Day Penalty: Missed Punch #{missedNum}</span>
                          </div>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-200 text-amber-900 shrink-0">
                            0.5d Pay Cut
                          </span>
                        </div>
                        <div className="text-amber-800 text-[11px] leading-relaxed space-y-1">
                          <p>
                            <strong>2-Cycle Missed Punch Policy:</strong> #1 &amp; #2 Grace (₹0), #3 = <strong>0.5d Cut</strong>; #4 &amp; #5 Grace (₹0); #6+ = <strong>0.5d Cut</strong>.
                          </p>
                          <div className="bg-amber-100/70 p-2 rounded-xl text-[11px] font-mono mt-1 text-amber-900">
                            <strong>Recorded System Note:</strong> {note}
                          </div>
                        </div>
                      </div>
                    );
                  }

                  // 3. Incomplete Working Shift (< required hours without Grace/Override)
                  if (isWorkShortfall) {
                    const shortfallHours = (reqHrs - (totalHours || 0)).toFixed(2);
                    return (
                      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900 space-y-2 shadow-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-bold text-sm text-amber-800">
                            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                            <span>Half-Day Applied: Incomplete Shift ({totalHours} hrs worked)</span>
                          </div>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-200 text-amber-900 shrink-0">
                            0.5d Pay Cut
                          </span>
                        </div>
                        <p className="text-amber-800 text-[11px] leading-relaxed">
                          Required shift duration is {reqHrs} hours. Employee logged <strong>{totalHours} hrs</strong> (shortfall of <strong>{shortfallHours} hrs</strong>) without Early Exit grace/override approval, so Half-Day (0.5d cut) applies.
                          {note && <span className="block mt-1 font-mono text-[10px] text-amber-700 bg-amber-100/60 p-1.5 rounded">Note: {note}</span>}
                        </p>
                      </div>
                    );
                  }

                  // 4. Admin Manual Override or General Half-Day Note
                  return (
                    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900 space-y-1.5 shadow-xs">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-bold text-sm text-amber-800">
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                          <span>Half-Day Status</span>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-200 text-amber-900 shrink-0">
                          0.5d Pay Cut
                        </span>
                      </div>
                      <p className="text-amber-800 text-[11px] leading-relaxed">
                        Attendance status is recorded as Half-Day (0.5 Day Salary Deduction).
                        {note && <span className="block mt-1 font-mono text-[10px] text-amber-700 bg-amber-100/60 p-1.5 rounded">Recorded Note: {note}</span>}
                      </p>
                    </div>
                  );
                }

                // If Status is Present but worked less than required shift hours
                const reqHrs = resolvedDay.requiredHours || 8;
                if (currentEffectiveStatus === 'present' && totalHours !== null && totalHours < reqHrs - 0.2 && editTarget.date !== todayStr) {
                  const eeDiag = resolvedDay.earlyExitDiagnostics;
                  const earlyExitMatch = note.match(/\[Early Exit #(\d+):\s*(.*?)\]/i);
                  const isGrace = Boolean(eeDiag?.isGrace) || lowerNote.includes('grace') || lowerNote.includes('auto punch-out') || Boolean(earlyExitMatch);
                  const occNum = eeDiag?.occurrenceNumber ?? (earlyExitMatch ? earlyExitMatch[1] : undefined);
                  const totalMo = eeDiag?.monthlyTotal;
                  return (
                    <div className="bg-teal-50 border border-teal-200 rounded-2xl p-3.5 text-xs text-teal-900 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-bold text-teal-800">
                          <CheckCircle className="w-4 h-4 text-teal-600 shrink-0" />
                          <span>
                            {occNum
                              ? `Present — Early Exit #${occNum}${totalMo ? ` of ${totalMo}` : ''} (Grace Period)`
                              : `Present (Work Duration: ${totalHours} hrs — Under ${reqHrs} Hours)`}
                          </span>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-800 shrink-0">
                          {isGrace ? 'Grace — ₹0 Cut' : '₹0 Cut (Override)'}
                        </span>
                      </div>
                      <p className="text-teal-700 text-[11px] leading-relaxed">
                        {eeDiag?.isGrace || earlyExitMatch ? (
                          <>
                            <strong>2-Cycle Early Exit Grace:</strong> Employee worked <strong>{totalHours} hrs</strong> (required: {reqHrs} hrs, shortfall: {(reqHrs - totalHours).toFixed(2)} hrs){eeDiag?.reason || earlyExitMatch?.[2] ? ` — reason: "${eeDiag?.reason || earlyExitMatch?.[2]}"` : ''}. Retained as <strong>Present (₹0 pay cut)</strong> under Cycle Grace (#1, #2, #4, #5).
                          </>
                        ) : isGrace ? (
                          <>
                            <strong>Grace Period Applied:</strong> Employee logged {totalHours} hrs (shortfall: {(reqHrs - totalHours).toFixed(2)} hrs). Retained as <strong>Present (₹0 pay cut)</strong> under company grace policy ({note}).
                          </>
                        ) : (
                          <>
                            Employee worked <strong>{totalHours} hrs</strong> (required shift is {reqHrs} hrs; shortfall: <strong>{(reqHrs - totalHours).toFixed(2)} hrs</strong>). No Early Exit reason or automatic penalty was recorded — review and mark <strong>Half</strong> below if a 0.5-day cut applies.
                            {note && <span className="block mt-0.5 font-mono text-[10px] text-teal-600">Note: {note}</span>}
                          </>
                        )}
                      </p>
                    </div>
                  );
                }

                return null;
              })()}

              {/* Punch Activity Cards (Rendered when not absent, leave, or weekoff) */}
              {!isAbsent && !isLeave && !isWeekoff && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* PUNCH IN */}
                    <div className="p-3.5 bg-emerald-50/50 rounded-2xl border border-emerald-100 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider flex items-center gap-1">
                          <MapPin className="w-3 h-3 text-emerald-600" /> Punch-In
                        </span>
                        <span className="text-xs font-mono font-black text-emerald-700">
                          {punchInTime || '--:--'}
                        </span>
                      </div>
                      {log?.photoUrl && (
                        <img src={log.photoUrl} alt="Punch In Proof" className="w-full aspect-video object-cover rounded-xl bg-black/10 shadow-xs" />
                      )}
                      {log?.checkInLocation && (
                        <p className="text-[10px] text-slate-600 leading-tight">📍 {log.checkInLocation}</p>
                      )}
                      {log?.punchNote && (
                        <p className="text-[10px] text-amber-800 bg-amber-50 p-1.5 rounded border border-amber-100 italic">
                          Note: {log.punchNote}
                        </p>
                      )}
                    </div>

                    {/* PUNCH OUT */}
                    <div className={`p-3.5 rounded-2xl border space-y-2 ${punchOutTime ? 'bg-amber-50/50 border-amber-100' : (editTarget.date === todayStr ? 'bg-emerald-50/50 border-emerald-100' : 'bg-slate-50 border-slate-100')}`}>
                      <div className="flex items-center justify-between">
                        <span className={`text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 ${punchOutTime ? 'text-amber-800' : (editTarget.date === todayStr ? 'text-emerald-800' : 'text-slate-600')}`}>
                          <MapPin className="w-3 h-3" /> Punch-Out
                        </span>
                        <span className={`text-xs font-mono font-black ${punchOutTime ? 'text-amber-700' : (editTarget.date === todayStr ? 'text-emerald-700 flex items-center gap-1.5' : 'text-slate-500')}`}>
                          {punchOutTime ? punchOutTime : (editTarget.date === todayStr ? (
                            <>
                              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                              <span>On Duty (Working)</span>
                            </>
                          ) : (
                            'Not Punched'
                          ))}
                        </span>
                      </div>
                      {log?.checkOutPhotoUrl && (
                        <img src={log.checkOutPhotoUrl} alt="Punch Out Proof" className="w-full aspect-video object-cover rounded-xl bg-black/10 shadow-xs" />
                      )}
                      {log?.checkOutLocation && (
                        <p className="text-[10px] text-slate-600 leading-tight">📍 {log.checkOutLocation}</p>
                      )}
                    </div>
                  </div>

                  {/* Hours summary */}
                  <div className="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-100 text-xs">
                    <span className="text-slate-500 font-medium flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-teal-600" /> Total Working Duration:
                    </span>
                    <span className="font-bold text-slate-800 font-mono">
                      {totalHours !== null ? `${totalHours} hrs` : (editTarget.date === todayStr && emp.isCheckedIn ? calculateLiveHours(emp)?.text || 'In Progress' : (punchInTime ? 'Session Incomplete' : '0 hrs'))}
                    </span>
                  </div>

                  {(() => {
                    const hasForgotNote = (resolvedDay.combinedNote || '').toLowerCase().includes('forgot to punch out');
                    const dayOt = (emp.overtimeRequests || []).find(o => o.workDate === editTarget.date);
                    return (
                      <>
                        {hasForgotNote && (
                          <div className="p-3 bg-teal-50/70 border border-teal-200 rounded-xl text-xs text-teal-900 font-medium">
                            <strong>Late Checkout — Forgot to Punch Out:</strong> Employee checked out past shift buffer as <strong>Present (₹0 Overtime, No Verification Required)</strong>.
                          </div>
                        )}
                        {dayOt && (
                          <div className="p-3 bg-indigo-50/70 border border-indigo-200 rounded-xl text-xs space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-indigo-900">
                                Overtime Claim: {dayOt.claimedOtHours.toFixed(2)} hrs ({dayOt.reasonCategory})
                              </span>
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                dayOt.status === 'approved'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : dayOt.status === 'rejected'
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-amber-100 text-amber-800'
                              }`}>
                                {dayOt.status}{dayOt.status === 'approved' && dayOt.approvedOtHours !== undefined ? ` (${dayOt.approvedOtHours.toFixed(2)}h)` : ''}
                              </span>
                            </div>
                            {dayOt.reasonDetails && <p className="text-[11px] text-indigo-800">{dayOt.reasonDetails}</p>}
                            {dayOt.adminNote && (
                              <p className="text-[10px] font-mono text-indigo-700">Admin Note: {dayOt.adminNote}</p>
                            )}
                            {dayOt.status === 'approved' && (isAbsent || isLeave || isWeekoff) && (
                              <p className="text-[10px] font-bold text-rose-700 pt-0.5">
                                Note: Automatically excluded from Payroll payout because day status is {currentEffectiveStatus.toUpperCase()}.
                              </p>
                            )}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}

              {/* Multi-Session Logs on this Date (if > 1 row exists in DB) */}
              {resolvedDay.dayRecords.length > 1 && (
                <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-amber-900">
                      Multiple Sessions Found ({resolvedDay.dayRecords.length} rows)
                    </span>
                    <label className="flex items-center gap-1.5 text-[10px] font-bold text-amber-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={consolidateSessions}
                        onChange={e => setConsolidateSessions(e.target.checked)}
                        className="rounded text-teal-600"
                      />
                      Consolidate to 1 row on Save
                    </label>
                  </div>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {resolvedDay.dayRecords.map((sess, idx) => {
                      const isOrphanOut = !sess.checkInTime && Boolean(sess.checkOutTime);
                      const isOpenNow = Boolean(sess.checkInTime && !sess.checkOutTime);
                      return (
                      <div key={sess.id || idx} className={`flex items-center justify-between bg-white px-2.5 py-1.5 rounded-xl border text-[11px] ${isOrphanOut ? 'border-rose-200 bg-rose-50/40' : 'border-amber-100'}`}>
                        <div>
                          <span className="font-bold text-slate-700">#{sess.sessionNumber ?? idx + 1}</span>
                          <span className="ml-2 uppercase font-bold text-teal-700">{sess.status}</span>
                          <span className="ml-2 font-mono text-slate-500">
                            {sess.checkInTime || '--:--'} → {sess.checkOutTime || '--:--'}
                          </span>
                          {isOrphanOut && (
                            <span className="ml-2 text-[9px] font-bold text-rose-600 bg-rose-100 px-1.5 py-0.5 rounded">
                              Orphan Out-Only Row
                            </span>
                          )}
                          {isOpenNow && (
                            <span className="ml-2 text-[9px] font-bold text-teal-700 bg-teal-50 px-1.5 py-0.5 rounded">
                              Open Session
                            </span>
                          )}
                        </div>
                        {onDeleteAttendanceRecord && sess.id && (
                          <button
                            type="button"
                            disabled={isSavingModal}
                            onClick={async () => {
                              try {
                                setIsSavingModal(true);
                                await onDeleteAttendanceRecord({ recordId: sess.id });
                                setEditTarget(null);
                              } catch (err: any) {
                                setModalError(err?.message || 'Failed to delete session.');
                              } finally {
                                setIsSavingModal(false);
                              }
                            }}
                            className="p-1 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer"
                            title="Delete this session row"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Unrestricted Admin Log Editor (Status, Times, Note, Delete) */}
              <div className="pt-3 border-t border-slate-100 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">
                    Unrestricted Admin Log Editor
                  </span>
                  {resolvedDay.isAdminOverride && onAdminOverrideAttendance && (
                    <button
                      type="button"
                      disabled={isSavingModal}
                      onClick={async () => {
                        try {
                          setIsSavingModal(true);
                          await onAdminOverrideAttendance({
                            empId: editTarget.empId,
                            date: editTarget.date,
                            status: draftStatus,
                            checkInTime: draftCheckIn || null,
                            checkOutTime: draftCheckOut || null,
                            punchNote: draftPunchNote,
                            isAdminOverride: false
                          });
                          setEditTarget(null);
                        } catch (err: any) {
                          setModalError(err?.message || 'Failed to release override.');
                        } finally {
                          setIsSavingModal(false);
                        }
                      }}
                      className="text-[10px] font-bold text-slate-500 hover:text-teal-700 underline cursor-pointer"
                    >
                      Release Override Lock
                    </button>
                  )}
                </div>

                {/* Status Selector Pills */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(['present', 'absent', 'half-day', 'leave', 'weekoff', 'mispunch', 'holiday'] as AttendanceStatus[]).map(statusOption => (
                    <button
                      key={statusOption}
                      type="button"
                      onClick={() => setDraftStatus(statusOption)}
                      className={`py-2 px-2.5 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer border whitespace-nowrap ${
                        draftStatus === statusOption
                          ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {statusOption === 'half-day' ? 'Half' : statusOption === 'weekoff' ? 'WO' : statusOption}
                    </button>
                  ))}
                </div>

                {/* Editable Punch-In & Punch-Out Times */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Punch-In Time</label>
                      {draftCheckIn && (
                        <button type="button" onClick={() => setDraftCheckIn('')} className="text-[10px] text-rose-500 font-bold cursor-pointer">
                          Clear
                        </button>
                      )}
                    </div>
                    <input
                      type="time"
                      step="1"
                      value={draftCheckIn}
                      onChange={e => setDraftCheckIn(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Punch-Out Time</label>
                      {draftCheckOut && (
                        <button type="button" onClick={() => setDraftCheckOut('')} className="text-[10px] text-rose-500 font-bold cursor-pointer">
                          Clear
                        </button>
                      )}
                    </div>
                    <input
                      type="time"
                      step="1"
                      value={draftCheckOut}
                      onChange={e => setDraftCheckOut(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                </div>

                {/* Editable Admin / Punch Note */}
                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                    Admin Note / Remarks
                  </label>
                  <input
                    type="text"
                    value={draftPunchNote}
                    onChange={e => setDraftPunchNote(e.target.value)}
                    placeholder="Add reason or note for attendance log..."
                    className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>

                {modalError && (
                  <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                    {modalError}
                  </p>
                )}
              </div>

              {/* Modal Footer: Delete Day, Cancel, Save Changes */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                {onDeleteAttendanceRecord && (resolvedDay.dayRecords.length > 0 || resolvedDay.dayLogs.length > 0) ? (
                  <button
                    type="button"
                    disabled={isSavingModal}
                    onClick={async () => {
                      if (!window.confirm(`Delete all attendance log rows for ${emp.name} on ${editTarget.date}?`)) return;
                      try {
                        setIsSavingModal(true);
                        await onDeleteAttendanceRecord({ empId: editTarget.empId, date: editTarget.date });
                        setEditTarget(null);
                      } catch (err: any) {
                        setModalError(err?.message || 'Failed to delete day attendance log.');
                      } finally {
                        setIsSavingModal(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Day Log</span>
                  </button>
                ) : <div />}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isSavingModal}
                    onClick={() => setEditTarget(null)}
                    className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 rounded-xl text-xs font-bold uppercase transition-colors text-slate-700 cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={isSavingModal}
                    onClick={async () => {
                      try {
                        setIsSavingModal(true);
                        setModalError(null);
                        if (onAdminOverrideAttendance) {
                          await onAdminOverrideAttendance({
                            empId: editTarget.empId,
                            date: editTarget.date,
                            status: draftStatus,
                            checkInTime: draftCheckIn.trim() || null,
                            checkOutTime: draftCheckOut.trim() || null,
                            punchNote: draftPunchNote.trim() || null,
                            consolidateSessions,
                            isAdminOverride: true
                          });
                        } else {
                          await onUpdateAttendance(
                            editTarget.empId,
                            editTarget.date,
                            draftStatus,
                            draftCheckIn.trim() || undefined,
                            draftCheckOut.trim() || undefined
                          );
                        }
                        setEditTarget(null);
                      } catch (err: any) {
                        setModalError(err?.message || 'Failed to save attendance log changes.');
                      } finally {
                        setIsSavingModal(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold uppercase transition-colors shadow-sm cursor-pointer disabled:opacity-40"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{isSavingModal ? 'Saving...' : 'Save Changes'}</span>
                  </button>
                </div>
              </div>

            </div>
          </div>
        );
      })()}

    </div>
  );
}
