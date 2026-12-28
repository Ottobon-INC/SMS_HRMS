import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle,
  Clock,
  XCircle,
  RefreshCcw,
  MapPin,
  Camera,
  IndianRupee,
  ShieldAlert,
  Search,
  Filter,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Employee, Language, OvertimeRequest } from '../types';
import { fetchOvertimeRequests, decideOvertimeRequest } from '../lib/services/overtime-service';
import { fetchPayrollConfig, PayrollConfig } from '../lib/services/payroll-config-service';
import { resolveDayAttendance } from '../lib/utils/attendance-mispunch';
import {
  calculateHourlyOtRate,
  calculateOvertimePayAmount,
  DEFAULT_OVERTIME_EFFECTIVE_MONTH,
  formatMonth,
  getCalendarDaysInMonth,
  getIstDateStr,
  getIstMonthStr,
} from '../shared/utils/date-format';

function shiftMonthStr(monthStr: string, deltaMonths: number): string {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(Date.UTC(y || 2026, (m || 1) - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

interface AdminOvertimeApprovalsProps {
  language: Language;
  employees: Employee[];
  adminId: string;
  onRefreshData?: () => Promise<void> | void;
}

export default function AdminOvertimeApprovals({
  language,
  employees,
  adminId,
  onRefreshData,
}: AdminOvertimeApprovalsProps) {
  const [requests, setRequests] = useState<OvertimeRequest[]>([]);
  const [config, setConfig] = useState<PayrollConfig | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [monthFilter, setMonthFilter] = useState<string>('ALL');
  const [employeeFilter, setEmployeeFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [fromDateFilter, setFromDateFilter] = useState<string>('');
  const [toDateFilter, setToDateFilter] = useState<string>('');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'highest_hours' | 'highest_pay'>('newest');
  const [pageSize, setPageSize] = useState<number>(10);
  const [pendingPage, setPendingPage] = useState<number>(1);
  const [historyPage, setHistoryPage] = useState<number>(1);
  const [approvedHoursMap, setApprovedHoursMap] = useState<Record<string, string>>({});
  const [adminNoteMap, setAdminNoteMap] = useState<Record<string, string>>({});
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [previewPhoto, setPreviewPhoto] = useState<{ title: string; url: string } | null>(null);

  const empMap = useMemo(() => new Map(employees.map(e => [e.id, e])), [employees]);
  const staffOptions = useMemo(
    () =>
      [...employees]
        .filter(e => e.role !== 'admin')
        .sort((a, b) => (a.name || '').localeCompare(b.name || '')),
    [employees]
  );

  const loadAll = async () => {
    setIsLoading(true);
    try {
      const [reqs, cfg] = await Promise.all([
        fetchOvertimeRequests(),
        fetchPayrollConfig(),
      ]);
      setRequests(reqs);
      setConfig(cfg);
      setApprovedHoursMap(prev => {
        const next = { ...prev };
        reqs.forEach(r => {
          if (next[r.id] === undefined) {
            next[r.id] = (r.approvedOtHours ?? r.claimedOtHours ?? 0).toFixed(2);
          }
        });
        return next;
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const otMultiplier = config?.overtime_multiplier ?? 1.0;
  const otGraceMinutes = config?.overtime_grace_minutes ?? 30;
  const otEffectiveMonth = config?.overtime_effective_month || DEFAULT_OVERTIME_EFFECTIVE_MONTH;

  // Reset pagination whenever any filter changes
  useEffect(() => {
    setPendingPage(1);
    setHistoryPage(1);
  }, [statusFilter, monthFilter, employeeFilter, searchQuery, fromDateFilter, toDateFilter, sortBy, pageSize]);

  const availableMonths = useMemo(() => {
    const monthSet = new Set<string>();
    const currentMo = getIstMonthStr();
    // Always include sensible range around current + effective start month even before any OT is submitted
    for (let i = -3; i <= 3; i++) {
      monthSet.add(shiftMonthStr(currentMo, i));
    }
    if (/^\d{4}-\d{2}$/.test(otEffectiveMonth)) {
      monthSet.add(otEffectiveMonth);
      monthSet.add(shiftMonthStr(otEffectiveMonth, 1));
    }
    requests.forEach(r => {
      if (r.workDate && r.workDate.length >= 7) {
        monthSet.add(r.workDate.slice(0, 7));
      }
    });
    return Array.from(monthSet).sort().reverse();
  }, [requests, otEffectiveMonth]);

  // Base non-status filtering (used for status button counters & KPI strip too)
  const baseFilteredRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return requests.filter(r => {
      if (monthFilter !== 'ALL' && !r.workDate.startsWith(monthFilter)) return false;
      if (employeeFilter !== 'ALL' && r.employeeId !== employeeFilter) return false;
      if (fromDateFilter && r.workDate < fromDateFilter) return false;
      if (toDateFilter && r.workDate > toDateFilter) return false;
      if (q) {
        const emp = empMap.get(r.employeeId);
        const haystack = [
          emp?.name,
          r.employeeName,
          r.employeeId,
          emp?.designation,
          r.reasonCategory,
          r.reasonDetails,
          r.adminNote,
          r.workDate,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [requests, monthFilter, employeeFilter, fromDateFilter, toDateFilter, searchQuery, empMap]);

  const statusCounts = useMemo(() => {
    return {
      all: baseFilteredRequests.length,
      pending: baseFilteredRequests.filter(r => r.status === 'pending').length,
      approved: baseFilteredRequests.filter(r => r.status === 'approved').length,
      rejected: baseFilteredRequests.filter(r => r.status === 'rejected').length,
    };
  }, [baseFilteredRequests]);

  const filteredRequests = useMemo(() => {
    const list = baseFilteredRequests.filter(r => statusFilter === 'all' || r.status === statusFilter);
    const getSortPay = (r: OvertimeRequest) => {
      if (r.otAmount && r.otAmount > 0) return r.otAmount;
      const emp = empMap.get(r.employeeId);
      const hrs = r.status === 'approved' ? (r.approvedOtHours ?? r.claimedOtHours) : r.claimedOtHours;
      return calculateOvertimePayAmount(hrs, emp?.basicSalary || 0, r.workDate.slice(0, 7), otMultiplier);
    };
    return [...list].sort((a, b) => {
      if (sortBy === 'oldest') {
        return a.workDate.localeCompare(b.workDate) || (a.createdAt || '').localeCompare(b.createdAt || '');
      }
      if (sortBy === 'highest_hours') {
        const ha = a.approvedOtHours ?? a.claimedOtHours;
        const hb = b.approvedOtHours ?? b.claimedOtHours;
        return hb - ha || b.workDate.localeCompare(a.workDate);
      }
      if (sortBy === 'highest_pay') {
        return getSortPay(b) - getSortPay(a) || b.workDate.localeCompare(a.workDate);
      }
      return b.workDate.localeCompare(a.workDate) || (b.createdAt || '').localeCompare(a.createdAt || '');
    });
  }, [baseFilteredRequests, statusFilter, sortBy, empMap, otMultiplier]);

  const pendingList = filteredRequests.filter(r => r.status === 'pending');
  const historyList = filteredRequests.filter(r => r.status !== 'pending');

  const pendingTotalPages = Math.max(1, Math.ceil(pendingList.length / pageSize));
  const safePendingPage = Math.min(pendingPage, pendingTotalPages);
  const paginatedPending = pendingList.slice((safePendingPage - 1) * pageSize, safePendingPage * pageSize);

  const historyTotalPages = Math.max(1, Math.ceil(historyList.length / pageSize));
  const safeHistoryPage = Math.min(historyPage, historyTotalPages);
  const paginatedHistory = historyList.slice((safeHistoryPage - 1) * pageSize, safeHistoryPage * pageSize);

  const hasActiveFilters = Boolean(
    statusFilter !== 'all' ||
      monthFilter !== 'ALL' ||
      employeeFilter !== 'ALL' ||
      searchQuery.trim() ||
      fromDateFilter ||
      toDateFilter ||
      sortBy !== 'newest'
  );

  const resetAllFilters = () => {
    setStatusFilter('all');
    setMonthFilter('ALL');
    setEmployeeFilter('ALL');
    setSearchQuery('');
    setFromDateFilter('');
    setToDateFilter('');
    setSortBy('newest');
  };

  const summary = useMemo(() => {
    let pendingCount = 0;
    let approvedHours = 0;
    let approvedPay = 0;
    baseFilteredRequests.forEach(r => {
      if (r.status === 'pending') pendingCount += 1;
      if (r.status === 'approved') {
        const hrs = r.approvedOtHours ?? r.claimedOtHours ?? 0;
        approvedHours += hrs;
        if (r.otAmount && r.otAmount > 0) {
          approvedPay += r.otAmount;
        } else {
          const emp = empMap.get(r.employeeId);
          approvedPay += calculateOvertimePayAmount(
            hrs,
            emp?.basicSalary || 0,
            r.workDate.slice(0, 7),
            otMultiplier
          );
        }
      }
    });
    return {
      pendingCount,
      approvedHours: parseFloat(approvedHours.toFixed(2)),
      approvedPay: Math.round(approvedPay),
    };
  }, [baseFilteredRequests, empMap, otMultiplier]);

  const handleDecision = async (req: OvertimeRequest, decision: 'approved' | 'rejected') => {
    const emp = empMap.get(req.employeeId);
    const basicSalary = emp?.basicSalary || 0;
    const rawHours = parseFloat(approvedHoursMap[req.id] ?? String(req.claimedOtHours));
    const parsedHours = Number.isFinite(rawHours) ? Math.max(0, Math.min(24, rawHours)) : req.claimedOtHours;

    setDecidingId(req.id);
    try {
      await decideOvertimeRequest(req.id, decision, adminId, {
        basicSalary,
        workDate: req.workDate,
        approvedHours: decision === 'approved' ? parsedHours : 0,
        otMultiplier,
        adminNote: (adminNoteMap[req.id] || '').trim() || undefined,
      });
      await loadAll();
      if (onRefreshData) {
        await onRefreshData();
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to save overtime decision');
    } finally {
      setDecidingId(null);
    }
  };

  return (
    <div id="admin-overtime-approvals" className="space-y-6 animate-fadeIn">
      {/* Header */}
      <div className="bg-white rounded-[32px] p-6 sm:p-8 border border-slate-100 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-display text-slate-800 flex items-center gap-2">
            <Clock className="w-6 h-6 text-indigo-600" />
            {language === 'te' ? 'ఓవర్‌టైమ్ (OT) ఆమోదాలు' : 'Overtime Approvals & Verification'}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {language === 'te'
              ? 'ఉద్యోగుల అదనపు పని సమయం, ఫోటోలు మరియు వివరాలను తనిఖీ చేసి జీతంలో కలపడానికి ఆమోదించండి.'
              : 'Verify overtime check-outs past the shift buffer; approved hours automatically reflect on employee payslips.'}
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="px-4 py-2 bg-slate-50 text-slate-600 hover:bg-slate-100 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
        >
          <RefreshCcw className="w-3.5 h-3.5" />
          <span>{language === 'te' ? 'రిఫ్రెష్' : 'Refresh'}</span>
        </button>
      </div>

      {/* Policy & Formula Banner */}
      <div className="bg-indigo-50/70 border border-indigo-200/80 rounded-2xl p-5 text-xs text-indigo-950 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="font-bold flex items-center gap-2 text-indigo-900">
            <ShieldAlert className="w-4 h-4 text-indigo-600" />
            <span>Active Overtime Rule (Effective from {otEffectiveMonth}):</span>
          </div>
          <p className="text-indigo-800 leading-relaxed">
            Employees get a <strong>{otGraceMinutes}-min smooth buffer</strong> after completing their base shift (e.g. 8h → 8h 30m).
            Check-outs past buffer calculate OT from <strong>Base Shift (8h)</strong>. Hourly Rate ={' '}
            <span className="font-mono font-bold">Basic Salary ÷ Days in Month (28–31) ÷ 8 × {otMultiplier.toFixed(1)}x</span>.
            <span className="block text-[11px] text-indigo-700 mt-0.5">
              “Forgot to Punch Out” check-outs settle directly with ₹0 OT and never enter this verification queue.
            </span>
          </p>
        </div>
      </div>

      {/* KPI Cards + Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4">
          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700">Pending Verification</span>
          <p className="text-2xl font-black font-mono text-amber-900 mt-1">{summary.pendingCount}</p>
        </div>
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-4">
          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">Approved OT Hours</span>
          <p className="text-2xl font-black font-mono text-emerald-900 mt-1">{summary.approvedHours.toFixed(2)} hrs</p>
        </div>
        <div className="bg-indigo-50/70 border border-indigo-200 rounded-2xl p-4">
          <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 flex items-center gap-1">
            <IndianRupee className="w-3 h-3" /> Approved OT Payout
          </span>
          <p className="text-2xl font-black font-mono text-indigo-900 mt-1">₹{summary.approvedPay.toLocaleString('en-IN')}</p>
        </div>
      </div>

      {/* Extended Admin Filter Bar */}
      <div className="bg-white rounded-2xl p-4 sm:p-5 border border-slate-100 shadow-xs space-y-3.5">
        {/* Top Row: Status Pills with Counts + Search + Reset */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {(['all', 'pending', 'approved', 'rejected'] as const).map(st => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold uppercase cursor-pointer transition-colors flex items-center gap-1.5 ${
                  statusFilter === st
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <span>{st}</span>
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono ${
                  statusFilter === st ? 'bg-white/20 text-white' : 'bg-white text-slate-700'
                }`}>
                  {statusCounts[st]}
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-1 lg:max-w-md items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search employee name, ID, reason, notes..."
                className="w-full pl-8 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs font-bold cursor-pointer"
                  aria-label="Clear search"
                >
                  ×
                </button>
              )}
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                title="Reset all filters"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        {/* Bottom Row: Employee, Month, Custom Date Range, Sort & Page Size */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 pt-2 border-t border-slate-100 items-end">
          <div className="lg:col-span-3">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1 flex items-center gap-1">
              <Filter className="w-3 h-3" /> Employee
            </label>
            <select
              value={employeeFilter}
              onChange={(e) => setEmployeeFilter(e.target.value)}
              className="w-full border border-slate-200 bg-slate-50 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 cursor-pointer"
            >
              <option value="ALL">All Employees ({staffOptions.length})</option>
              {staffOptions.map(emp => (
                <option key={emp.id} value={emp.id}>
                  {emp.name} ({emp.id})
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Month</label>
            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="w-full border border-slate-200 bg-slate-50 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 cursor-pointer"
            >
              <option value="ALL">All Months</option>
              {availableMonths.map(m => (
                <option key={m} value={m}>
                  {formatMonth(m, language) || m}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">From Date</label>
            <input
              type="date"
              value={fromDateFilter}
              onChange={(e) => setFromDateFilter(e.target.value)}
              className="w-full border border-slate-200 bg-slate-50 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-700"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">To Date</label>
            <input
              type="date"
              value={toDateFilter}
              onChange={(e) => setToDateFilter(e.target.value)}
              className="w-full border border-slate-200 bg-slate-50 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-700"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Sort By</label>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="w-full border border-slate-200 bg-slate-50 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 cursor-pointer"
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="highest_hours">Highest OT Hours</option>
              <option value="highest_pay">Highest Payout</option>
            </select>
          </div>

          <div className="lg:col-span-1">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Per Page</label>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value) || 10)}
              className="w-full border border-slate-200 bg-slate-50 rounded-xl px-2.5 py-2 text-xs font-bold text-slate-700 cursor-pointer"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
            </select>
          </div>
        </div>
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="bg-white rounded-[32px] p-10 text-center text-xs font-bold text-slate-400 uppercase tracking-widest animate-pulse border border-slate-100">
          Loading overtime records...
        </div>
      ) : filteredRequests.length === 0 ? (
        <div className="bg-white rounded-[32px] p-12 text-center text-slate-500 border border-slate-100 shadow-sm">
          <CheckCircle className="w-10 h-10 mx-auto text-emerald-400 mb-3" />
          <p className="font-bold text-slate-700">No overtime claims found for the selected filter.</p>
          <p className="text-xs text-slate-400 mt-1">
            Claims submitted past the shift buffer (from {otEffectiveMonth} onwards) will appear here with full check-in/out proof.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Pending Queue */}
          {pendingList.length > 0 && (
            <div className="bg-white rounded-[32px] p-6 sm:p-8 border border-slate-100 shadow-sm space-y-4">
              <h3 className="text-sm font-black uppercase tracking-wider text-amber-700 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                Pending Review ({pendingList.length})
              </h3>
              <div className="space-y-4">
                {paginatedPending.map(req => {
                  const emp = empMap.get(req.employeeId);
                  const basicSalary = emp?.basicSalary || 0;
                  const monthStr = req.workDate.slice(0, 7);
                  const daysInMo = getCalendarDaysInMonth(monthStr);
                  const hourlyRate = calculateHourlyOtRate(basicSalary, monthStr, otMultiplier);
                  const editedHoursNum = parseFloat(approvedHoursMap[req.id] ?? String(req.claimedOtHours));
                  const safeHours = Number.isFinite(editedHoursNum) ? Math.max(0, editedHoursNum) : req.claimedOtHours;
                  const previewPay = calculateOvertimePayAmount(safeHours, basicSalary, monthStr, otMultiplier);
                  const resolvedDay = emp ? resolveDayAttendance(emp, req.workDate, getIstDateStr()) : null;
                  const isMispunchDay = Boolean(resolvedDay?.isMispunch);
                  const isExcludedDay = Boolean(
                    resolvedDay && ['absent', 'leave', 'weekoff'].includes(String(resolvedDay.status))
                  );
                  const isOvernightCheckout = Boolean(
                    req.checkInTime && req.checkOutTime && req.checkOutTime.slice(0, 5) < req.checkInTime.slice(0, 5)
                  );
                  const outLocLower = String(req.checkOutLocation || '').toLowerCase();
                  const isOutLocationSuspicious = Boolean(
                    req.checkOutLocation &&
                    (outLocLower.includes('unavailable') ||
                      outLocLower.includes('unknown') ||
                      outLocLower.includes('camp') ||
                      outLocLower.includes('field'))
                  );

                  return (
                    <div key={req.id} className="border border-amber-200 bg-amber-50/20 rounded-2xl p-5 space-y-4">
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-base font-bold text-slate-800">{emp?.name || req.employeeName}</span>
                            <span className="text-xs font-mono bg-slate-100 text-slate-600 px-2 py-0.5 rounded-lg">{req.employeeId}</span>
                            {emp?.designation && <span className="text-xs text-slate-500">• {emp.designation}</span>}
                            {isOvernightCheckout && (
                              <span className="text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded-full">
                                Overnight Checkout (+1 Day)
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 mt-0.5">
                            Date: <strong className="font-mono text-slate-700">{req.workDate}</strong>
                            {req.shiftLabel ? <> • Shift: <strong>{req.shiftLabel}</strong></> : null} • Base: <strong>{req.scheduledHours}h</strong> • Worked: <strong className="text-indigo-700">{req.totalWorkedHours.toFixed(2)} hrs</strong> • Claimed OT: <strong className="text-indigo-700">{req.claimedOtHours.toFixed(2)} hrs</strong>
                          </p>
                        </div>
                        <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-100 text-indigo-800 border border-indigo-200 self-start">
                          {req.reasonCategory}
                        </span>
                      </div>

                      {/* Mispunch / Excluded Status Warnings */}
                      {(isMispunchDay || isExcludedDay) && (
                        <div className={`rounded-xl p-3 border text-xs flex items-start gap-2 font-semibold ${
                          isExcludedDay
                            ? 'bg-rose-50 border-rose-200 text-rose-800'
                            : 'bg-purple-50 border-purple-200 text-purple-900'
                        }`}>
                          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>
                            {isExcludedDay
                              ? `Attendance status on ${req.workDate} is ${String(resolvedDay?.status).toUpperCase()} — Overtime pay will remain ₹0 unless attendance is Present.`
                              : `⚠️ Mispunch Day #${resolvedDay?.mispunchDiagnostics?.occurrenceNumber || ''}${resolvedDay?.isHalfDayPenalty ? ' (0.5d Cut)' : ' (Grace)'}: Employee used Missed Punch-In / Mispunch on ${req.workDate}. Please verify extra hours carefully before approving OT.`}
                          </span>
                        </div>
                      )}

                      {/* Proof Grid */}
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                        <div className="bg-white rounded-xl p-3 border border-slate-200/70 space-y-1.5">
                          <div className="flex justify-between font-bold text-emerald-700">
                            <span>Punch-In:</span>
                            <span className="font-mono">{req.checkInTime || '--:--'}</span>
                          </div>
                          {req.checkInLocation && (
                            <p className="text-[11px] text-slate-600 flex items-start gap-1">
                              <MapPin className="w-3 h-3 shrink-0 mt-0.5 text-emerald-600" />
                              <span>{req.checkInLocation}</span>
                            </p>
                          )}
                          {req.checkInPhotoUrl && (
                            <button
                              type="button"
                              onClick={() => setPreviewPhoto({ title: `${req.employeeName} — Punch-In (${req.workDate})`, url: req.checkInPhotoUrl! })}
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-teal-700 hover:underline cursor-pointer"
                            >
                              <Camera className="w-3 h-3" /> View In Selfie
                            </button>
                          )}
                        </div>

                        <div className={`bg-white rounded-xl p-3 border space-y-1.5 ${
                          isOutLocationSuspicious ? 'border-rose-300 bg-rose-50/40' : 'border-slate-200/70'
                        }`}>
                          <div className="flex justify-between font-bold text-amber-700">
                            <span>Punch-Out:</span>
                            <span className="font-mono">{req.checkOutTime || '--:--'}</span>
                          </div>
                          {req.checkOutLocation && (
                            <p className={`text-[11px] flex items-start gap-1 ${
                              isOutLocationSuspicious ? 'text-rose-700 font-bold' : 'text-slate-600'
                            }`}>
                              <MapPin className={`w-3 h-3 shrink-0 mt-0.5 ${isOutLocationSuspicious ? 'text-rose-600' : 'text-amber-600'}`} />
                              <span>
                                {req.checkOutLocation}
                                {isOutLocationSuspicious ? ' (Outside Office / Unverified GPS)' : ''}
                              </span>
                            </p>
                          )}
                          {req.checkOutPhotoUrl && (
                            <button
                              type="button"
                              onClick={() => setPreviewPhoto({ title: `${req.employeeName} — Punch-Out (${req.workDate})`, url: req.checkOutPhotoUrl! })}
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-700 hover:underline cursor-pointer"
                            >
                              <Camera className="w-3 h-3" /> View Out Selfie
                            </button>
                          )}
                        </div>

                        <div className="bg-white rounded-xl p-3 border border-slate-200/70 space-y-1">
                          <span className="text-[10px] font-bold uppercase text-slate-400 block">Pay Rate Calculation</span>
                          <p className="font-mono text-[11px] text-slate-700">
                            ₹{basicSalary.toLocaleString('en-IN')} ÷ {daysInMo}d ÷ 8h = <strong>₹{hourlyRate.toFixed(2)}/hr</strong>
                          </p>
                          <p className="text-xs font-black text-emerald-700 pt-1">
                            Approved Payout Preview: ₹{previewPay.toLocaleString('en-IN')}
                          </p>
                        </div>
                      </div>

                      {/* Employee Description */}
                      <div className="bg-white rounded-xl p-3 border border-slate-200/70 text-xs">
                        <span className="text-[10px] font-bold uppercase text-slate-400 block mb-1">Employee Overtime Work Description</span>
                        <p className="text-slate-700 font-medium">{req.reasonDetails || '—'}</p>
                      </div>

                      {/* Admin Decision Controls */}
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end pt-1">
                        <div className="sm:col-span-3">
                          <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Approve Hours</label>
                          <input
                            type="number"
                            step="0.25"
                            min="0"
                            max="24"
                            value={approvedHoursMap[req.id] ?? String(req.claimedOtHours)}
                            onChange={(e) => setApprovedHoursMap(prev => ({ ...prev, [req.id]: e.target.value }))}
                            className="w-full border border-slate-200 bg-white rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-800"
                          />
                        </div>
                        <div className="sm:col-span-5">
                          <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Admin Verification Note (Optional)</label>
                          <input
                            type="text"
                            value={adminNoteMap[req.id] || ''}
                            onChange={(e) => setAdminNoteMap(prev => ({ ...prev, [req.id]: e.target.value }))}
                            placeholder="e.g. Verified lab shift handover"
                            className="w-full border border-slate-200 bg-white rounded-xl px-3 py-2 text-xs text-slate-700"
                          />
                        </div>
                        <div className="sm:col-span-4 flex gap-2">
                          <button
                            type="button"
                            disabled={decidingId === req.id}
                            onClick={() => handleDecision(req, 'approved')}
                            className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer flex items-center justify-center gap-1"
                          >
                            <CheckCircle className="w-3.5 h-3.5" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            disabled={decidingId === req.id}
                            onClick={() => handleDecision(req, 'rejected')}
                            className="flex-1 py-2.5 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer flex items-center justify-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Reject</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {pendingList.length > pageSize && (
                <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <span className="text-slate-500 font-medium">
                    Showing <strong>{(safePendingPage - 1) * pageSize + 1}</strong>–
                    <strong>{Math.min(safePendingPage * pageSize, pendingList.length)}</strong> of{' '}
                    <strong>{pendingList.length}</strong> pending claims
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePendingPage <= 1}
                      onClick={() => setPendingPage(p => Math.max(1, p - 1))}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-bold disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> Prev
                    </button>
                    <span className="px-2.5 py-1 font-mono font-bold text-slate-700">
                      Page {safePendingPage} / {pendingTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePendingPage >= pendingTotalPages}
                      onClick={() => setPendingPage(p => Math.min(pendingTotalPages, p + 1))}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-bold disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      Next <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Decision History */}
          {historyList.length > 0 && (
            <div className="bg-white rounded-[32px] p-6 sm:p-8 border border-slate-100 shadow-sm space-y-4">
              <h3 className="text-sm font-black uppercase tracking-wider text-slate-500">
                Verification History ({historyList.length})
              </h3>
              <div className="overflow-x-auto border border-slate-100 rounded-2xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-100 text-[10px] font-black uppercase tracking-wider text-slate-500">
                      <th className="p-3">Date</th>
                      <th className="p-3">Employee</th>
                      <th className="p-3">In / Out</th>
                      <th className="p-3">Worked / Claimed</th>
                      <th className="p-3">Approved Hrs</th>
                      <th className="p-3">OT Amount</th>
                      <th className="p-3">Reason / Admin Note</th>
                      <th className="p-3">Status</th>
                      <th className="p-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginatedHistory.map(req => {
                      const emp = empMap.get(req.employeeId);
                      const monthStr = req.workDate.slice(0, 7);
                      const hrs = req.approvedOtHours ?? 0;
                      const amt = req.status === 'approved'
                        ? (req.otAmount && req.otAmount > 0
                            ? req.otAmount
                            : calculateOvertimePayAmount(hrs, emp?.basicSalary || 0, monthStr, otMultiplier))
                        : 0;
                      return (
                        <tr key={req.id} className="hover:bg-slate-50/70">
                          <td className="p-3 font-mono font-bold text-slate-700 whitespace-nowrap">{req.workDate}</td>
                          <td className="p-3 whitespace-nowrap">
                            <span className="font-bold text-slate-800 block">{emp?.name || req.employeeName}</span>
                            <span className="text-[10px] text-slate-400 font-mono">{req.employeeId}</span>
                          </td>
                          <td className="p-3 font-mono text-slate-600 whitespace-nowrap">
                            {req.checkInTime || '--'} → {req.checkOutTime || '--'}
                          </td>
                          <td className="p-3 font-mono text-slate-600 whitespace-nowrap">
                            {req.totalWorkedHours.toFixed(2)}h / {req.claimedOtHours.toFixed(2)}h
                          </td>
                          <td className="p-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                            {req.status === 'approved' ? `${hrs.toFixed(2)}h` : '0.00h'}
                          </td>
                          <td className="p-3 font-mono font-bold text-emerald-700 whitespace-nowrap">
                            {req.status === 'approved' ? `₹${amt.toLocaleString('en-IN')}` : '₹0'}
                          </td>
                          <td className="p-3 text-slate-600 max-w-[260px]">
                            <span className="font-semibold block">{req.reasonCategory}</span>
                            {req.reasonDetails && <span className="text-[11px] text-slate-500 block truncate">{req.reasonDetails}</span>}
                            {req.adminNote && (
                              <span className="text-[10px] text-indigo-700 font-mono block">Note: {req.adminNote}</span>
                            )}
                          </td>
                          <td className="p-3 whitespace-nowrap">
                            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                              req.status === 'approved'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border-rose-200'
                            }`}>
                              {req.status}
                            </span>
                          </td>
                          <td className="p-3 whitespace-nowrap text-right">
                            {req.status === 'approved' ? (
                              <button
                                type="button"
                                disabled={decidingId === req.id}
                                onClick={() => {
                                  if (!window.confirm(`Revoke approved Overtime for ${emp?.name || req.employeeId} on ${req.workDate}?`)) return;
                                  handleDecision({ ...req }, 'rejected');
                                }}
                                className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[10px] font-bold uppercase cursor-pointer"
                              >
                                Revoke
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={decidingId === req.id}
                                onClick={() => {
                                  if (!window.confirm(`Re-approve ${req.claimedOtHours.toFixed(2)}h Overtime for ${emp?.name || req.employeeId} on ${req.workDate}?`)) return;
                                  setApprovedHoursMap(prev => ({ ...prev, [req.id]: req.claimedOtHours.toFixed(2) }));
                                  handleDecision(req, 'approved');
                                }}
                                className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg text-[10px] font-bold uppercase cursor-pointer"
                              >
                                Re-Approve
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {historyList.length > pageSize && (
                <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <span className="text-slate-500 font-medium">
                    Showing <strong>{(safeHistoryPage - 1) * pageSize + 1}</strong>–
                    <strong>{Math.min(safeHistoryPage * pageSize, historyList.length)}</strong> of{' '}
                    <strong>{historyList.length}</strong> records
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safeHistoryPage <= 1}
                      onClick={() => setHistoryPage(p => Math.max(1, p - 1))}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-bold disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" /> Prev
                    </button>
                    {Array.from({ length: historyTotalPages }, (_, idx) => idx + 1)
                      .filter(p => p === 1 || p === historyTotalPages || Math.abs(p - safeHistoryPage) <= 1)
                      .map((p, i, arr) => (
                        <React.Fragment key={p}>
                          {i > 0 && arr[i - 1] !== p - 1 && (
                            <span className="px-1 text-slate-400">…</span>
                          )}
                          <button
                            type="button"
                            onClick={() => setHistoryPage(p)}
                            className={`min-w-[28px] h-7 rounded-lg text-xs font-bold cursor-pointer ${
                              p === safeHistoryPage
                                ? 'bg-indigo-600 text-white'
                                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {p}
                          </button>
                        </React.Fragment>
                      ))}
                    <button
                      type="button"
                      disabled={safeHistoryPage >= historyTotalPages}
                      onClick={() => setHistoryPage(p => Math.min(historyTotalPages, p + 1))}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-bold disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      Next <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Photo Preview Modal */}
      {previewPhoto && (
        <div
          className="fixed inset-0 bg-slate-900/80 backdrop-blur-sm flex items-center justify-center p-4 z-50"
          onClick={() => setPreviewPhoto(null)}
        >
          <div className="bg-white rounded-3xl p-4 max-w-md w-full space-y-3" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center">
              <h4 className="text-xs font-bold text-slate-800">{previewPhoto.title}</h4>
              <button type="button" onClick={() => setPreviewPhoto(null)} className="text-xs font-bold text-slate-500 px-2 py-1">Close</button>
            </div>
            <img src={previewPhoto.url} alt={previewPhoto.title} className="w-full rounded-2xl object-cover" />
          </div>
        </div>
      )}
    </div>
  );
}
