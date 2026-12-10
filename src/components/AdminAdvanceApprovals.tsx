import React, { useState, useMemo } from 'react';
import {
  IndianRupee,
  CheckCircle2,
  XCircle,
  Clock,
  History,
  Plus,
  Search,
  Edit3,
  AlertTriangle,
  Wallet,
  TrendingDown,
  X,
  Trash2,
  CalendarDays
} from 'lucide-react';
import { Language, Employee, AdvanceRequest, AdvanceType, RepaymentTimeline } from '../types';
import {
  ADMIN_REPAYMENT_OPTIONS,
  calculateMonthlyEmi,
  computeBasicSalaryImpact,
  formatEmiScheduleRange,
  formatShortDate,
  formatYYYYMM,
  getAdvanceBalanceSnapshot,
  getDefaultEmiStartMonth,
  getEffectiveEmiStartMonth,
  getEffectiveTakenDate
} from '../lib/utils/advance-calculator';
import { getIstDateStr } from '../lib/utils';

interface AdminAdvanceApprovalsProps {
  language: Language;
  employees: Employee[];
  adminId?: string;
  onApprove: (requestId: string, repaymentMonths?: RepaymentTimeline, adminNote?: string, emiStartMonth?: string) => Promise<void> | void;
  onReject: (requestId: string, adminNote?: string) => Promise<void> | void;
  onCreateAdvance?: (input: {
    empId: string;
    amount: number;
    repaymentMonths: RepaymentTimeline;
    advanceType: AdvanceType;
    paidAmount?: number;
    reason?: string;
    adminNote?: string;
    addedBy?: string;
    takenDate?: string;
    emiStartMonth?: string;
  }) => Promise<void>;
  onUpdatePayment?: (requestId: string, updates: {
    amount?: number;
    paidAmount?: number;
    repaymentMonths?: RepaymentTimeline;
    adminNote?: string;
    markCleared?: boolean;
    takenDate?: string;
    emiStartMonth?: string;
  }) => Promise<void>;
  onDeleteAdvance?: (requestId: string) => Promise<void>;
}

interface FlatAdvanceRow {
  req: AdvanceRequest;
  emp: Employee;
  empName: string;
  empId: string;
}

export default function AdminAdvanceApprovals({
  language,
  employees,
  adminId,
  onApprove,
  onReject,
  onCreateAdvance,
  onUpdatePayment,
  onDeleteAdvance
}: AdminAdvanceApprovalsProps) {
  const todayIst = getIstDateStr();
  const [activeTab, setActiveTab] = useState<'pending' | 'history'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'approved' | 'deducted' | 'rejected'>('all');
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Per-pending-card optional month override, EMI start month + note state
  const [pendingMonthsOverride, setPendingMonthsOverride] = useState<Record<string, RepaymentTimeline>>({});
  const [pendingStartMonth, setPendingStartMonth] = useState<Record<string, string>>({});
  const [pendingNotes, setPendingNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  // Admin "Add Employee Advance" modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newEmpId, setNewEmpId] = useState('');
  const [newType, setNewType] = useState<AdvanceType>('salary');
  const [newAmount, setNewAmount] = useState('');
  const [newMonths, setNewMonths] = useState<RepaymentTimeline>(1);
  const [newPaidAmount, setNewPaidAmount] = useState('0');
  const [newTakenDate, setNewTakenDate] = useState(todayIst);
  const [newEmiStartMonth, setNewEmiStartMonth] = useState(() => getDefaultEmiStartMonth(todayIst, true));
  const [newReason, setNewReason] = useState('');
  const [newAdminNote, setNewAdminNote] = useState('');
  const [isSavingNew, setIsSavingNew] = useState(false);

  // Admin "Edit / Record Payment / Correct Dates" modal state
  const [editRow, setEditRow] = useState<FlatAdvanceRow | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editPaidAmount, setEditPaidAmount] = useState('');
  const [editMonths, setEditMonths] = useState<RepaymentTimeline>(1);
  const [editTakenDate, setEditTakenDate] = useState('');
  const [editEmiStartMonth, setEditEmiStartMonth] = useState('');
  const [editAdminNote, setEditAdminNote] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const staffList = useMemo(
    () => employees.filter(e => e.role !== 'admin'),
    [employees]
  );

  const { pendingRequests, historyRequests, summary } = useMemo(() => {
    const pending: FlatAdvanceRow[] = [];
    const history: FlatAdvanceRow[] = [];

    let pendingAmount = 0;
    let totalTakenAll = 0;
    let totalGivenOrPaid = 0;
    let totalRemaining = 0;
    let activeCount = 0;

    employees.forEach(emp => {
      (emp.advanceRequests || []).forEach(req => {
        const snap = getAdvanceBalanceSnapshot(req);
        if (req.status === 'pending') {
          pending.push({ req, emp, empName: emp.name, empId: emp.id });
          pendingAmount += snap.amount;
        } else {
          history.push({ req, emp, empName: emp.name, empId: emp.id });
          if (req.status === 'approved' || req.status === 'deducted') {
            totalTakenAll += snap.amount;
            totalGivenOrPaid += snap.paidAmount;
            totalRemaining += snap.remainingAmount;
            if (req.status === 'approved' && snap.remainingAmount > 0) {
              activeCount += 1;
            }
          }
        }
      });
    });

    pending.sort((a, b) => new Date(b.req.submittedAt).getTime() - new Date(a.req.submittedAt).getTime());
    history.sort((a, b) => getEffectiveTakenDate(b.req).localeCompare(getEffectiveTakenDate(a.req)));

    return {
      pendingRequests: pending,
      historyRequests: history,
      summary: {
        pendingCount: pending.length,
        pendingAmount,
        totalTakenAll,
        totalGivenOrPaid,
        totalRemaining,
        activeCount
      }
    };
  }, [employees]);

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return historyRequests.filter(({ req, empName, empId }) => {
      if (statusFilter !== 'all' && req.status !== statusFilter) return false;
      if (!q) return true;
      return (
        empName.toLowerCase().includes(q) ||
        empId.toLowerCase().includes(q) ||
        (req.reason || '').toLowerCase().includes(q)
      );
    });
  }, [historyRequests, searchQuery, statusFilter]);

  const selectedAddEmp = useMemo(
    () => staffList.find(e => e.id === newEmpId),
    [staffList, newEmpId]
  );
  const newAmountNum = Math.max(0, Number(newAmount) || 0);
  const newPaidNum = Math.min(newAmountNum, Math.max(0, Number(newPaidAmount) || 0));
  const newRemainingNum = Math.max(0, newAmountNum - newPaidNum);
  const newMonthlyEmi = calculateMonthlyEmi(newAmountNum, newMonths);
  const newSalaryImpact = computeBasicSalaryImpact(selectedAddEmp?.basicSalary, newAmountNum, newMonths);

  const showToast = (type: 'success' | 'error', text: string) => {
    setFeedbackBanner({ type, text });
    setTimeout(() => setFeedbackBanner(null), 4500);
  };

  const handlePendingAction = async (req: AdvanceRequest, action: 'approve' | 'reject') => {
    try {
      setBusyId(req.id);
      const overrideMonths = pendingMonthsOverride[req.id];
      const chosenStart = pendingStartMonth[req.id] || getEffectiveEmiStartMonth(req);
      const note = pendingNotes[req.id];
      if (action === 'approve') {
        await onApprove(req.id, overrideMonths, note, chosenStart);
        showToast('success', language === 'te' ? 'అడ్వాన్స్ ఆమోదించబడింది!' : `Advance approved (EMI starts ${formatYYYYMM(chosenStart)}).`);
      } else {
        await onReject(req.id, note);
        showToast('success', language === 'te' ? 'అడ్వాన్స్ తిరస్కరించబడింది.' : 'Advance request rejected.');
      }
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to update advance status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRow = async (row: FlatAdvanceRow) => {
    if (!onDeleteAdvance) return;
    const snap = getAdvanceBalanceSnapshot(row.req);
    const msg = snap.paidAmount > 0
      ? `Delete ₹${snap.amount.toLocaleString('en-IN')} advance for ${row.empName}?\n\nNotice: ₹${snap.paidAmount.toLocaleString('en-IN')} has already been recorded as paid. If this was deducted via a payslip, delete or regenerate that month's payslip too.`
      : `Delete the mistaken ₹${snap.amount.toLocaleString('en-IN')} advance entry for ${row.empName}? This action cannot be undone.`;
    if (!window.confirm(msg)) return;

    try {
      setBusyId(row.req.id);
      await onDeleteAdvance(row.req.id);
      if (editRow?.req.id === row.req.id) setEditRow(null);
      showToast('success', `Deleted ₹${snap.amount.toLocaleString('en-IN')} advance entry for ${row.empName}.`);
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to delete advance entry.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateAdvance || !newEmpId || newAmountNum <= 0) return;
    try {
      setIsSavingNew(true);
      await onCreateAdvance({
        empId: newEmpId,
        amount: newAmountNum,
        repaymentMonths: newMonths,
        advanceType: newType,
        paidAmount: newPaidNum,
        reason: newReason.trim() || undefined,
        adminNote: newAdminNote.trim() || undefined,
        addedBy: adminId || 'ADMIN',
        takenDate: newTakenDate || todayIst,
        emiStartMonth: newEmiStartMonth || (newTakenDate || todayIst).slice(0, 7)
      });
      setShowAddModal(false);
      setNewEmpId('');
      setNewAmount('');
      setNewMonths(1);
      setNewPaidAmount('0');
      setNewTakenDate(todayIst);
      setNewEmiStartMonth(getDefaultEmiStartMonth(todayIst, true));
      setNewReason('');
      setNewAdminNote('');
      setActiveTab('history');
      showToast('success', language === 'te' ? 'ఉద్యోగి అడ్వాన్స్ రికార్డ్ చేయబడింది!' : 'Employee advance recorded in History.');
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to add employee advance.');
    } finally {
      setIsSavingNew(false);
    }
  };

  const openEditModal = (row: FlatAdvanceRow) => {
    const snap = getAdvanceBalanceSnapshot(row.req);
    setEditRow(row);
    setEditAmount(String(snap.amount));
    setEditPaidAmount(String(snap.paidAmount));
    setEditMonths(snap.repaymentMonths);
    setEditTakenDate(getEffectiveTakenDate(row.req));
    setEditEmiStartMonth(getEffectiveEmiStartMonth(row.req));
    setEditAdminNote(row.req.adminNote || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editRow || !onUpdatePayment) return;
    try {
      setIsSavingEdit(true);
      const amtVal = Math.max(1, Number(editAmount) || editRow.req.amount);
      const paidVal = Math.max(0, Math.min(amtVal, Number(editPaidAmount) || 0));
      await onUpdatePayment(editRow.req.id, {
        amount: amtVal,
        paidAmount: paidVal,
        repaymentMonths: editMonths,
        takenDate: editTakenDate || undefined,
        emiStartMonth: editEmiStartMonth || undefined,
        adminNote: editAdminNote.trim() || undefined,
        markCleared: paidVal >= amtVal
      });
      setEditRow(null);
      showToast('success', language === 'te' ? 'చెల్లింపు వివరాలు అప్‌డేట్ చేయబడ్డాయి!' : 'Advance amount, dates & EMI updated.');
    } catch (err: any) {
      showToast('error', err?.message || 'Failed to update advance payment.');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'approved':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-teal-50 text-teal-700 rounded-full text-[10px] font-bold border border-teal-100 uppercase tracking-wider">
            Active
          </span>
        );
      case 'rejected':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-50 text-rose-700 rounded-full text-[10px] font-bold border border-rose-100 uppercase tracking-wider">
            Rejected
          </span>
        );
      case 'deducted':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 text-emerald-700 rounded-full text-[10px] font-bold border border-emerald-100 uppercase tracking-wider">
            Cleared
          </span>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      {feedbackBanner && (
        <div
          className={`p-4 rounded-2xl border text-xs font-bold flex items-center justify-between ${
            feedbackBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedbackBanner.text}</span>
          <button onClick={() => setFeedbackBanner(null)} className="opacity-60 hover:opacity-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-[24px] p-5 border border-slate-100 shadow-sm">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
            {language === 'te' ? 'పెండింగ్ రిక్వెస్ట్‌లు' : 'Pending Approvals'}
          </span>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-black font-mono text-amber-600">{summary.pendingCount}</span>
            <span className="text-xs font-bold text-slate-500">₹{summary.pendingAmount.toLocaleString('en-IN')}</span>
          </div>
        </div>

        <div className="bg-white rounded-[24px] p-5 border border-slate-100 shadow-sm">
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
            {language === 'te' ? 'మొత్తం తీసుకున్న అడ్వాన్స్' : 'Total Advance Taken'}
          </span>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-black font-mono text-slate-800">₹{summary.totalTakenAll.toLocaleString('en-IN')}</span>
            <span className="text-[10px] font-bold text-teal-600">{summary.activeCount} active</span>
          </div>
        </div>

        <div className="bg-emerald-50/50 rounded-[24px] p-5 border border-emerald-100 shadow-sm">
          <span className="text-[10px] font-bold text-emerald-600 uppercase tracking-wider block">
            {language === 'te' ? 'తిరిగి చెల్లించినది (Paid)' : 'Total Given / Paid'}
          </span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-2xl font-black font-mono text-emerald-800">₹{summary.totalGivenOrPaid.toLocaleString('en-IN')}</span>
          </div>
        </div>

        <div className="bg-rose-50/50 rounded-[24px] p-5 border border-rose-100 shadow-sm">
          <span className="text-[10px] font-bold text-rose-600 uppercase tracking-wider block">
            {language === 'te' ? 'మిగిలిన బ్యాలెన్స్' : 'Total Remaining'}
          </span>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-2xl font-black font-mono text-rose-800">₹{summary.totalRemaining.toLocaleString('en-IN')}</span>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-[32px] p-6 sm:p-8 border border-slate-100 shadow-sm relative overflow-hidden">
        <div className="relative z-10">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-xl font-black text-slate-800">
                {language === 'te' ? 'అడ్వాన్స్ ఆమోదాలు & హిస్టరీ' : 'Salary Advances & History'}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {language === 'te'
                  ? 'ఉద్యోగుల అడ్వాన్స్‌లు ఆమోదించండి, తేదీ & EMI నెలలతో జోడించండి & హిస్టరీ చూడండి.'
                  : 'Review requests, add employee advances with Taken Date & EMI Start Month, and edit or delete records.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              {onCreateAdvance && (
                <button
                  type="button"
                  onClick={() => setShowAddModal(true)}
                  className="flex items-center gap-1.5 px-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider shadow-sm cursor-pointer active:scale-95 transition-all"
                >
                  <Plus className="w-4 h-4" />
                  <span>{language === 'te' ? 'అడ్వాన్స్ జోడించు' : 'Add Advance'}</span>
                </button>
              )}

              {/* Tabs */}
              <div className="flex bg-slate-100 p-1 rounded-xl shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('pending')}
                  className={`px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                    activeTab === 'pending'
                      ? 'bg-white text-slate-800 shadow-sm'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  Pending ({pendingRequests.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('history')}
                  className={`px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                    activeTab === 'history'
                      ? 'bg-white text-slate-800 shadow-sm'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  <History className="w-3.5 h-3.5" />
                  History ({historyRequests.length})
                </button>
              </div>
            </div>
          </div>

          {activeTab === 'pending' && (
            <>
              {pendingRequests.length === 0 ? (
                <div className="py-16 flex flex-col items-center justify-center text-center bg-slate-50 rounded-[24px] border border-slate-100/50 border-dashed">
                  <div className="w-16 h-16 bg-white rounded-full flex items-center justify-center shadow-sm mb-4">
                    <CheckCircle2 className="w-8 h-8 text-emerald-400" />
                  </div>
                  <p className="text-sm font-bold text-slate-600">
                    {language === 'te' ? 'అన్నీ క్లియర్' : 'All caught up!'}
                  </p>
                  <p className="text-xs text-slate-400 mt-1">
                    {language === 'te' ? 'పెండింగ్‌లో ఎలాంటి అభ్యర్థనలు లేవు.' : 'There are no pending advance requests to review.'}
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {pendingRequests.map(row => {
                    const { req, emp, empName, empId } = row;
                    const isDeactivated = emp.status === 'inactive';
                    const chosenMonths = pendingMonthsOverride[req.id] ?? (req.repaymentMonths || 1);
                    const defaultStart = getEffectiveEmiStartMonth(req);
                    const chosenStart = pendingStartMonth[req.id] ?? defaultStart;
                    const impact = computeBasicSalaryImpact(emp.basicSalary, req.amount, chosenMonths);
                    const isBusy = busyId === req.id;

                    return (
                      <div key={req.id} className="bg-white border border-slate-200 rounded-2xl p-5 hover:border-teal-200 hover:shadow-md transition-all flex flex-col">
                        <div className="flex items-start justify-between mb-3">
                          <div className="flex items-center gap-3">
                            <div className="bg-teal-50 text-teal-700 w-10 h-10 rounded-full flex items-center justify-center font-black text-sm shrink-0">
                              {empName.substring(0, 2).toUpperCase()}
                            </div>
                            <div>
                              <h4 className="text-sm font-bold text-slate-800 line-clamp-1 flex items-center gap-1.5">
                                <span>{empName}</span>
                                {isDeactivated && (
                                  <span className="text-[9px] bg-rose-100 text-rose-700 border border-rose-200 font-bold px-1.5 py-0.5 rounded">
                                    Deactivated
                                  </span>
                                )}
                              </h4>
                              <p className="text-[10px] text-slate-400 font-mono">
                                {empId} • Basic: ₹{(emp.basicSalary || 0).toLocaleString('en-IN')}
                              </p>
                            </div>
                          </div>
                          {onDeleteAdvance && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteRow(row)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                              title="Delete request"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        <div className="mb-4 flex-1 space-y-2.5">
                          <div className="flex items-baseline flex-wrap gap-1.5">
                            <IndianRupee className="w-4 h-4 text-slate-400" />
                            <span className="text-2xl font-black text-slate-800 tracking-tight">
                              {req.amount.toLocaleString('en-IN')}
                            </span>
                            <span className={`ml-1 text-[9px] font-bold px-1.5 py-0.5 rounded-full border ${req.advanceType === 'medical' ? 'text-rose-600 bg-rose-50 border-rose-100' : 'text-indigo-600 bg-indigo-50 border-indigo-100'}`}>
                              {req.advanceType === 'medical' ? 'Medical' : 'Salary'}
                            </span>
                          </div>

                          {/* Admin 1-5 Month EMI Override Selector */}
                          <div>
                            <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                              EMI Months (1–5):
                            </span>
                            <div className="grid grid-cols-5 gap-1">
                              {ADMIN_REPAYMENT_OPTIONS.map(m => (
                                <button
                                  key={m}
                                  type="button"
                                  onClick={() => setPendingMonthsOverride(prev => ({ ...prev, [req.id]: m }))}
                                  className={`py-1.5 rounded-lg text-[10px] font-bold border transition-all cursor-pointer ${
                                    chosenMonths === m
                                      ? 'bg-teal-600 text-white border-teal-600'
                                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-teal-300'
                                  }`}
                                >
                                  {m}m
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* EMI Start Month Picker */}
                          <div>
                            <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                              EMI Cut Starts From:
                            </span>
                            <input
                              type="month"
                              value={chosenStart}
                              onChange={e => setPendingStartMonth(prev => ({ ...prev, [req.id]: e.target.value }))}
                              className="w-full px-2.5 py-1.5 text-[11px] font-bold bg-slate-50 border border-slate-200 rounded-lg text-slate-700"
                            />
                          </div>

                          <div className="flex items-center justify-between text-[11px] font-bold text-teal-700 bg-teal-50 px-3 py-1.5 rounded-xl border border-teal-100">
                            <span>EMI: ₹{impact.monthlyCut.toLocaleString('en-IN')}/mo × {chosenMonths}</span>
                            <span className="text-[10px] text-slate-500">
                              Basic left: ₹{impact.basicAfterCut.toLocaleString('en-IN')}
                            </span>
                          </div>

                          {impact.exceedsBasic && (
                            <div className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded-xl flex items-center gap-1.5">
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                              <span>EMI exceeds employee Basic Salary.</span>
                            </div>
                          )}

                          <p className="text-xs text-slate-600 leading-relaxed bg-slate-50 p-2.5 rounded-xl">
                            "{req.reason}"
                          </p>

                          <input
                            type="text"
                            value={pendingNotes[req.id] || ''}
                            onChange={e => setPendingNotes(prev => ({ ...prev, [req.id]: e.target.value }))}
                            placeholder="Optional admin note..."
                            className="w-full px-3 py-1.5 text-[11px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-teal-400"
                          />
                        </div>

                        <div className="flex items-center justify-between mt-auto pt-3 border-t border-slate-100">
                          <span className="text-[10px] font-bold text-slate-400 flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {formatShortDate(req.submittedAt)}
                          </span>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handlePendingAction(req, 'reject')}
                              className="p-2 text-rose-400 hover:text-white hover:bg-rose-500 disabled:opacity-30 rounded-lg transition-colors cursor-pointer"
                              title={language === 'te' ? 'తిరస్కరించండి' : 'Reject'}
                            >
                              <XCircle className="w-5 h-5" />
                            </button>
                            <button
                              type="button"
                              disabled={isDeactivated || isBusy}
                              onClick={() => !isDeactivated && handlePendingAction(req, 'approve')}
                              className="p-2 text-emerald-500 hover:text-white hover:bg-emerald-500 disabled:opacity-30 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
                              title={isDeactivated ? 'Cannot approve advance for deactivated employee' : (language === 'te' ? 'ఆమోదించండి' : 'Approve')}
                            >
                              <CheckCircle2 className="w-5 h-5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {activeTab === 'history' && (
            <>
              {/* Filter Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div className="relative flex-1 max-w-xs">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder={language === 'te' ? 'ఉద్యోగి పేరు లేదా ID వెతకండి...' : 'Search employee name, ID, reason...'}
                    className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(['all', 'approved', 'deducted', 'rejected'] as const).map(st => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStatusFilter(st)}
                      className={`px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider cursor-pointer transition-colors ${
                        statusFilter === st
                          ? 'bg-teal-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {st === 'approved' ? 'Active' : st === 'deducted' ? 'Cleared' : st}
                    </button>
                  ))}
                </div>
              </div>

              {filteredHistory.length === 0 ? (
                <div className="py-16 flex flex-col items-center justify-center text-center bg-slate-50 rounded-[24px] border border-slate-100/50 border-dashed">
                  <div className="w-16 h-16 bg-white rounded-full flex items-center justify-center shadow-sm mb-4">
                    <History className="w-8 h-8 text-slate-400" />
                  </div>
                  <p className="text-sm font-bold text-slate-600">
                    {language === 'te' ? 'హిస్టరీ లేదు' : 'No advance history found'}
                  </p>
                  <p className="text-xs text-slate-400 mt-1">
                    {language === 'te' ? 'ఆమోదించబడిన లేదా తిరస్కరించబడిన అభ్యర్థనలు ఇక్కడ కనిపిస్తాయి.' : 'Approved, cleared, rejected, or admin-added advances will appear here.'}
                  </p>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse min-w-[820px]">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[10px] font-bold uppercase tracking-wider">
                          <th className="py-3 px-4">Employee</th>
                          <th className="py-3 px-4">Taken Date &amp; EMI Start</th>
                          <th className="py-3 px-4 text-right">Taken</th>
                          <th className="py-3 px-4 text-center">EMI Plan</th>
                          <th className="py-3 px-4 text-right text-emerald-600">Given / Paid</th>
                          <th className="py-3 px-4 text-right text-rose-600">Remaining</th>
                          <th className="py-3 px-4 text-center">Status</th>
                          {(onUpdatePayment || onDeleteAdvance) && <th className="py-3 px-4 text-center">Action</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredHistory.map(row => {
                          const { req, emp, empName, empId } = row;
                          const snap = getAdvanceBalanceSnapshot(req);
                          const isRejected = req.status === 'rejected';
                          const takenDateStr = getEffectiveTakenDate(req);
                          const emiStart = getEffectiveEmiStartMonth(req);
                          const scheduleRange = formatEmiScheduleRange(emiStart, snap.repaymentMonths);
                          const isBusy = busyId === req.id;

                          return (
                            <tr key={req.id} className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50/50 transition-colors">
                              <td className="py-3 px-4">
                                <div className="font-bold text-slate-800">{empName}</div>
                                <div className="text-[10px] text-slate-400 font-mono">
                                  {empId} • Basic ₹{(emp.basicSalary || 0).toLocaleString('en-IN')}
                                </div>
                              </td>
                              <td className="py-3 px-4">
                                <div className="font-bold text-slate-700 text-[11px]">
                                  Taken: {formatShortDate(takenDateStr)}
                                </div>
                                {!isRejected && (
                                  <div className="text-[10px] font-bold text-indigo-700">
                                    EMI: {scheduleRange}
                                  </div>
                                )}
                                <div className="text-[10px] text-slate-400 line-clamp-1 max-w-[190px]" title={req.reason}>
                                  {req.reason}
                                </div>
                                {req.addedBy && (
                                  <span className="inline-block mt-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                                    Admin Added
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right font-black text-slate-800">
                                <div>₹{snap.amount.toLocaleString('en-IN')}</div>
                                <div className={`mt-0.5 text-[8px] font-bold uppercase tracking-wider ${req.advanceType === 'medical' ? 'text-rose-500' : 'text-indigo-500'}`}>
                                  {req.advanceType === 'medical' ? 'Medical' : 'Salary'}
                                </div>
                              </td>
                              <td className="py-3 px-4 text-center">
                                <div className="inline-flex flex-col items-center">
                                  <span className="text-[10px] font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded-lg">
                                    {snap.repaymentMonths} {snap.repaymentMonths === 1 ? 'Month' : 'Months'} ({snap.installmentsPaid}/{snap.repaymentMonths})
                                  </span>
                                  {!isRejected && (
                                    <span className="text-[9px] text-teal-600 font-bold mt-0.5">
                                      ₹{snap.monthlyInstallment.toLocaleString('en-IN')}/mo
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-3 px-4 text-right font-bold text-emerald-600">
                                {isRejected ? '-' : `₹${snap.paidAmount.toLocaleString('en-IN')}`}
                              </td>
                              <td className="py-3 px-4 text-right font-bold text-rose-600">
                                {isRejected ? '-' : `₹${snap.remainingAmount.toLocaleString('en-IN')}`}
                              </td>
                              <td className="py-3 px-4 text-center">
                                {getStatusBadge(req.status)}
                              </td>
                              {(onUpdatePayment || onDeleteAdvance) && (
                                <td className="py-3 px-4 text-center">
                                  <div className="inline-flex items-center gap-1.5">
                                    {onUpdatePayment && !isRejected && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => openEditModal(row)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[10px] font-bold bg-slate-100 hover:bg-teal-600 hover:text-white text-slate-700 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
                                      >
                                        <Edit3 className="w-3 h-3" />
                                        <span>Update</span>
                                      </button>
                                    )}
                                    {onDeleteAdvance && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleDeleteRow(row)}
                                        className="p-1.5 text-rose-600 bg-rose-50 hover:bg-rose-600 hover:text-white border border-rose-200 rounded-lg transition-colors cursor-pointer disabled:opacity-40"
                                        title="Delete this advance entry"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Add Employee Advance Modal (Admin: Taken Date, EMI Start Month, 1-5 Months + Paid/Remaining) */}
      {showAddModal && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn" onClick={() => setShowAddModal(false)}>
          <div className="bg-white rounded-[28px] w-full max-w-lg p-6 sm:p-7 shadow-2xl max-h-[90vh] overflow-y-auto space-y-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center">
                  <Wallet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-800">
                    {language === 'te' ? 'ఉద్యోగి అడ్వాన్స్ జోడించండి' : 'Add Employee Advance'}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    Record advance taken date, EMI start month, 1–5 EMI months &amp; balance.
                  </p>
                </div>
              </div>
              <button onClick={() => setShowAddModal(false)} className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-4">
              {/* Employee Selector */}
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                  Select Employee
                </label>
                <select
                  required
                  value={newEmpId}
                  onChange={e => setNewEmpId(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                >
                  <option value="">-- Choose Employee --</option>
                  {staffList.map(emp => (
                    <option key={emp.id} value={emp.id}>
                      {emp.name} ({emp.id}) — Basic: ₹{(emp.basicSalary || 0).toLocaleString('en-IN')}
                      {emp.status === 'inactive' ? ' [Inactive]' : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Advance Type */}
              <div className="flex bg-slate-100 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setNewType('salary')}
                  className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${newType === 'salary' ? 'bg-white text-teal-700 shadow-sm' : 'text-slate-500'}`}
                >
                  Salary Advance
                </button>
                <button
                  type="button"
                  onClick={() => setNewType('medical')}
                  className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${newType === 'medical' ? 'bg-white text-rose-600 shadow-sm' : 'text-slate-500'}`}
                >
                  Medical Advance
                </button>
              </div>

              {/* Advance Taken Date & EMI Deduction Start Month */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                    Date Advance Taken
                  </label>
                  <input
                    type="date"
                    required
                    value={newTakenDate}
                    onChange={e => {
                      const val = e.target.value;
                      setNewTakenDate(val);
                      if (val) {
                        setNewEmiStartMonth(getDefaultEmiStartMonth(val, true));
                      }
                    }}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                      EMI Cut Starts From
                    </label>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => setNewEmiStartMonth(getDefaultEmiStartMonth(newTakenDate, false))}
                        className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-100 hover:bg-teal-50 text-slate-600 hover:text-teal-700 cursor-pointer"
                      >
                        Same Mo
                      </button>
                      <button
                        type="button"
                        onClick={() => setNewEmiStartMonth(getDefaultEmiStartMonth(newTakenDate, true))}
                        className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200 cursor-pointer"
                      >
                        Next Mo
                      </button>
                    </div>
                  </div>
                  <input
                    type="month"
                    required
                    value={newEmiStartMonth}
                    onChange={e => setNewEmiStartMonth(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-indigo-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
              </div>

              {/* Amount Taken & Already Paid */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                    Amount Taken (₹)
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={newAmount}
                    onChange={e => setNewAmount(e.target.value)}
                    placeholder="e.g. 10000"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                    Already Given / Paid (₹)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={newAmountNum || undefined}
                    value={newPaidAmount}
                    onChange={e => setNewPaidAmount(e.target.value)}
                    placeholder="0"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-emerald-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
              </div>

              {/* 1, 2, 3, 4, 5 Months Selector */}
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1.5">
                  Repayment Months (1, 2, 3, 4, 5 Months)
                </label>
                <div className="grid grid-cols-5 gap-2">
                  {ADMIN_REPAYMENT_OPTIONS.map(m => {
                    const emi = newAmountNum > 0 ? calculateMonthlyEmi(newAmountNum, m) : null;
                    const active = newMonths === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setNewMonths(m)}
                        className={`flex flex-col items-center justify-center py-2.5 px-1 rounded-xl border-2 transition-all cursor-pointer ${
                          active
                            ? 'border-teal-600 bg-teal-50 text-teal-800'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-teal-300'
                        }`}
                      >
                        <span className="text-sm font-black">{m}</span>
                        <span className="text-[9px] font-bold uppercase opacity-75">{m === 1 ? 'mo' : 'mos'}</span>
                        {emi !== null && (
                          <span className="text-[9px] font-bold text-teal-700 mt-0.5">₹{emi.toLocaleString('en-IN')}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Live Taken / Given / Remaining / EMI Schedule / Basic Pay Cut Summary */}
              {newAmountNum > 0 && (
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between text-[10px] font-bold text-teal-700 uppercase tracking-wider mb-1">
                    <span className="flex items-center gap-1.5">
                      <TrendingDown className="w-3.5 h-3.5" />
                      Schedule &amp; Balance Preview
                    </span>
                    <span className="text-indigo-700 flex items-center gap-1">
                      <CalendarDays className="w-3 h-3" />
                      {formatEmiScheduleRange(newEmiStartMonth, newMonths)}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center bg-white p-2.5 rounded-xl border border-slate-100">
                    <div>
                      <span className="text-[9px] text-slate-400 font-bold uppercase block">Taken</span>
                      <span className="font-black text-slate-800">₹{newAmountNum.toLocaleString('en-IN')}</span>
                    </div>
                    <div>
                      <span className="text-[9px] text-emerald-600 font-bold uppercase block">Given / Paid</span>
                      <span className="font-black text-emerald-700">₹{newPaidNum.toLocaleString('en-IN')}</span>
                    </div>
                    <div>
                      <span className="text-[9px] text-rose-600 font-bold uppercase block">Remaining</span>
                      <span className="font-black text-rose-700">₹{newRemainingNum.toLocaleString('en-IN')}</span>
                    </div>
                  </div>
                  <div className="flex justify-between text-[11px] pt-1">
                    <span className="text-slate-500">Monthly Salary Cut ({newMonths}m EMI):</span>
                    <span className="font-bold text-teal-700">₹{newMonthlyEmi.toLocaleString('en-IN')}/mo</span>
                  </div>
                  {selectedAddEmp && (
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-500">Basic Salary After EMI Cut:</span>
                      <span className={`font-bold ${newSalaryImpact.exceedsBasic ? 'text-rose-600' : 'text-slate-700'}`}>
                        ₹{newSalaryImpact.basicAfterCut.toLocaleString('en-IN')} (from ₹{(selectedAddEmp.basicSalary || 0).toLocaleString('en-IN')})
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                  Reason / Description
                </label>
                <input
                  type="text"
                  value={newReason}
                  onChange={e => setNewReason(e.target.value)}
                  placeholder="e.g. Taken last month / Medical support"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>

              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                  Admin Note (Optional)
                </label>
                <input
                  type="text"
                  value={newAdminNote}
                  onChange={e => setNewAdminNote(e.target.value)}
                  placeholder="e.g. Approved & handed cash on 15-Nov"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingNew || !newEmpId || newAmountNum <= 0}
                  className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer"
                >
                  {isSavingNew ? 'Saving...' : 'Save Advance'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Update Payment / Amount / Dates / EMI / Delete Modal */}
      {editRow && (() => {
        const totalTaken = Math.max(1, Number(editAmount) || editRow.req.amount);
        const paidVal = Math.max(0, Math.min(totalTaken, Number(editPaidAmount) || 0));
        const remVal = Math.max(0, totalTaken - paidVal);
        const monthlyCut = calculateMonthlyEmi(totalTaken, editMonths);

        return (
          <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn" onClick={() => setEditRow(null)}>
            <div className="bg-white rounded-[28px] w-full max-w-md p-6 shadow-2xl max-h-[90vh] overflow-y-auto space-y-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div>
                  <h3 className="text-base font-black text-slate-800">{editRow.empName}</h3>
                  <p className="text-[11px] text-slate-400 font-mono">
                    {editRow.empId} • Basic: ₹{(editRow.emp.basicSalary || 0).toLocaleString('en-IN')}
                  </p>
                </div>
                <button onClick={() => setEditRow(null)} className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveEdit} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                      Amount Taken (₹)
                    </label>
                    <input
                      type="number"
                      required
                      min={1}
                      value={editAmount}
                      onChange={e => setEditAmount(e.target.value)}
                      className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-black text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                      Date Taken
                    </label>
                    <input
                      type="date"
                      value={editTakenDate}
                      onChange={e => setEditTakenDate(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                    EMI Deduction Starts From ({formatEmiScheduleRange(editEmiStartMonth, editMonths)})
                  </label>
                  <input
                    type="month"
                    value={editEmiStartMonth}
                    onChange={e => setEditEmiStartMonth(e.target.value)}
                    className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-indigo-700"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                      Total Given / Paid Back (₹)
                    </label>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditPaidAmount(String(Math.min(totalTaken, paidVal + monthlyCut)))}
                        className="text-[10px] font-bold text-teal-600 bg-teal-50 px-2 py-0.5 rounded-md border border-teal-200 cursor-pointer"
                      >
                        +1 EMI (₹{monthlyCut.toLocaleString('en-IN')})
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditPaidAmount(String(totalTaken))}
                        className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200 cursor-pointer"
                      >
                        Full Clear
                      </button>
                    </div>
                  </div>
                  <input
                    type="number"
                    min={0}
                    max={totalTaken}
                    value={editPaidAmount}
                    onChange={e => setEditPaidAmount(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-black text-emerald-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1.5">
                    EMI Months (1–5) • ₹{monthlyCut.toLocaleString('en-IN')}/mo
                  </label>
                  <div className="grid grid-cols-5 gap-1.5">
                    {ADMIN_REPAYMENT_OPTIONS.map(m => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setEditMonths(m)}
                        className={`py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                          editMonths === m
                            ? 'bg-teal-600 text-white border-teal-600'
                            : 'bg-slate-50 text-slate-600 border-slate-200'
                        }`}
                      >
                        {m}m
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 p-3 rounded-2xl border border-slate-200 text-xs">
                  <div>
                    <span className="text-[9px] text-slate-400 font-bold uppercase block">Taken</span>
                    <span className="font-black text-slate-800">₹{totalTaken.toLocaleString('en-IN')}</span>
                  </div>
                  <div>
                    <span className="text-[9px] text-emerald-600 font-bold uppercase block">Given / Paid</span>
                    <span className="font-black text-emerald-700">₹{paidVal.toLocaleString('en-IN')}</span>
                  </div>
                  <div>
                    <span className="text-[9px] text-rose-600 font-bold uppercase block">Remaining</span>
                    <span className="font-black text-rose-700">₹{remVal.toLocaleString('en-IN')}</span>
                  </div>
                </div>

                <div>
                  <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
                    Admin Note
                  </label>
                  <input
                    type="text"
                    value={editAdminNote}
                    onChange={e => setEditAdminNote(e.target.value)}
                    placeholder="Optional payment note..."
                    className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>

                <div className="flex items-center justify-between gap-2 pt-2">
                  {onDeleteAdvance ? (
                    <button
                      type="button"
                      disabled={isSavingEdit}
                      onClick={() => handleDeleteRow(editRow)}
                      className="inline-flex items-center gap-1 px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  ) : <div />}

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setEditRow(null)}
                      className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingEdit}
                      className="px-5 py-2 bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white rounded-xl text-xs font-bold uppercase tracking-wider cursor-pointer"
                    >
                      {isSavingEdit ? 'Updating...' : 'Save Update'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
