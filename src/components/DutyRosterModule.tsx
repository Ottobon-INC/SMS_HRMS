import React, { useState, useEffect, useMemo } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Send,
  Clock,
  Plus,
  Settings,
  Edit3,
  Trash2,
  X,
  Check,
  AlertTriangle,
  Moon,
  CalendarRange,
  Search,
  Users
} from 'lucide-react';
import { Employee, Language, DutyRosterShift, ShiftTemplate } from '../types';
import {
  fetchRosterRange,
  upsertShiftEntry,
  bulkAssignRoster,
  bulkClearRoster,
  publishRosterRange,
  deleteShiftForCell,
  fetchShiftTemplates,
  saveShiftTemplate,
  deleteShiftTemplate,
  propagateShiftTimingChanges,
  addDaysToDateStr,
  enumerateDatesBetween
} from '../lib/services/roster-service';
import { SHIFT_COLOR_PALETTES, PREDEFINED_SHIFTS } from '../lib/constants/shifts';

interface DutyRosterModuleProps {
  language: Language;
  employees: Employee[];
}

function formatTimeWindowHint(startHHMM: string): string {
  const [h, m] = (startHHMM || '09:00').split(':').map(Number);
  const base = (isNaN(h) ? 9 : h) * 60 + (isNaN(m) ? 0 : m);
  const fmt = (mins: number) => {
    const norm = ((mins % 1440) + 1440) % 1440;
    const hh = Math.floor(norm / 60);
    const mm = norm % 60;
    const ap = hh >= 12 ? 'PM' : 'AM';
    const dh = hh % 12 || 12;
    return `${String(dh).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${ap}`;
  };
  return `${fmt(Math.max(0, base - 30))} – ${fmt(base + 30)}`;
}

function calcShiftDurationHours(startHHMM: string, endHHMM: string, label?: string): number {
  if (label === 'Off') return 0;
  const [sh, sm] = (startHHMM || '09:00').split(':').map(Number);
  const [eh, em] = (endHHMM || '17:00').split(':').map(Number);
  let diff = (eh * 60 + em) - (sh * 60 + sm);
  if (diff <= 0) diff += 1440; // overnight
  return Math.round((diff / 60) * 100) / 100;
}

const WEEKDAY_PILLS = [
  { day: 1, short: 'Mon' },
  { day: 2, short: 'Tue' },
  { day: 3, short: 'Wed' },
  { day: 4, short: 'Thu' },
  { day: 5, short: 'Fri' },
  { day: 6, short: 'Sat' },
  { day: 0, short: 'Sun' }
];

export default function DutyRosterModule({ language, employees }: DutyRosterModuleProps) {
  const todayStr = new Date().toLocaleDateString('en-CA');

  // View mode: Weekly vs Custom Date Range
  const [viewMode, setViewMode] = useState<'week' | 'range'>('week');

  // Safe week start calculation (Monday)
  const [currentWeekStart, setCurrentWeekStart] = useState<Date>(() => {
    const d = new Date();
    const day = d.getDay() || 7;
    if (day !== 1) d.setDate(d.getDate() - (day - 1));
    d.setHours(0, 0, 0, 0);
    return d;
  });

  // Custom date range view state
  const [viewFromDate, setViewFromDate] = useState<string>(todayStr);
  const [viewToDate, setViewToDate] = useState<string>(() => addDaysToDateStr(todayStr, 13));

  const [roster, setRoster] = useState<DutyRosterShift[]>([]);
  const [shiftTemplates, setShiftTemplates] = useState<ShiftTemplate[]>(PREDEFINED_SHIFTS);
  const [isLoading, setIsLoading] = useState(true);
  const [isPublishing, setIsPublishing] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [includeAdmins, setIncludeAdmins] = useState(false);

  // Single-Cell (+ Optional Multi-Day Range) Modal State
  const [editingCell, setEditingCell] = useState<{ empId: string; date: string } | null>(null);
  const [cellRangeEnabled, setCellRangeEnabled] = useState(false);
  const [cellRangeEndDate, setCellRangeEndDate] = useState('');
  const [cellSkipLeaves, setCellSkipLeaves] = useState(true);

  // Bulk Date Range Modal State
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkSelectedEmpIds, setBulkSelectedEmpIds] = useState<string[]>([]);
  const [bulkEmpSearch, setBulkEmpSearch] = useState('');
  const [bulkFromDate, setBulkFromDate] = useState<string>(todayStr);
  const [bulkToDate, setBulkToDate] = useState<string>(() => addDaysToDateStr(todayStr, 6));
  const [bulkDaysOfWeek, setBulkDaysOfWeek] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [bulkTab, setBulkTab] = useState<'templates' | 'custom' | 'clear'>('templates');
  const [bulkMode, setBulkMode] = useState<'overwrite' | 'fill_empty'>('overwrite');
  const [bulkSkipLeaves, setBulkSkipLeaves] = useState(true);
  const [bulkSelectedTemplate, setBulkSelectedTemplate] = useState<ShiftTemplate | null>(null);
  const [bulkCustomLabel, setBulkCustomLabel] = useState('Custom Duty');
  const [bulkCustomStart, setBulkCustomStart] = useState('09:00');
  const [bulkCustomEnd, setBulkCustomEnd] = useState('17:00');
  const [bulkCustomColor, setBulkCustomColor] = useState(SHIFT_COLOR_PALETTES[1].class);
  const [bulkCustomNote, setBulkCustomNote] = useState('');
  const [isBulkSubmitting, setIsBulkSubmitting] = useState(false);

  // Shift Management State
  const [showShiftManager, setShowShiftManager] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<ShiftTemplate | null>(null);
  const [isAddingShift, setIsAddingShift] = useState(false);
  const [shiftFormLabel, setShiftFormLabel] = useState('');
  const [shiftFormStart, setShiftFormStart] = useState('08:00');
  const [shiftFormEnd, setShiftFormEnd] = useState('16:00');
  const [shiftFormColor, setShiftFormColor] = useState(SHIFT_COLOR_PALETTES[0].class);
  const [propagateToRoster, setPropagateToRoster] = useState(true);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Custom Shift for Cell Modal
  const [assignmentTab, setAssignmentTab] = useState<'templates' | 'custom'>('templates');
  const [customShiftLabel, setCustomShiftLabel] = useState('Custom Duty');
  const [customShiftStart, setCustomShiftStart] = useState('09:00');
  const [customShiftEnd, setCustomShiftEnd] = useState('17:00');
  const [customShiftColor, setCustomShiftColor] = useState(SHIFT_COLOR_PALETTES[1].class);
  const [customShiftNote, setCustomShiftNote] = useState('');

  // Active grid date list
  const displayDates: Date[] = useMemo(() => {
    if (viewMode === 'week') {
      const dates: Date[] = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(currentWeekStart);
        d.setDate(d.getDate() + i);
        dates.push(d);
      }
      return dates;
    }

    if (!viewFromDate || !viewToDate || viewFromDate > viewToDate) {
      return [];
    }
    const items = enumerateDatesBetween(viewFromDate, viewToDate).slice(0, 62);
    return items.map(({ dateStr }) => {
      const [y, m, d] = dateStr.split('-').map(Number);
      return new Date(y, m - 1, d);
    });
  }, [viewMode, currentWeekStart, viewFromDate, viewToDate]);

  const activeFromStr = displayDates[0]?.toLocaleDateString('en-CA') || todayStr;
  const activeToStr = displayDates[displayDates.length - 1]?.toLocaleDateString('en-CA') || activeFromStr;

  const showToast = (msg: string, ms = 3500) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), ms);
  };

  useEffect(() => {
    loadVisibleRoster();
  }, [activeFromStr, activeToStr]);

  useEffect(() => {
    loadTemplates();
    const handleShiftsUpdated = () => loadTemplates();
    const handleRosterUpdated = () => loadVisibleRoster();

    window.addEventListener('hrms:shifts-updated', handleShiftsUpdated);
    window.addEventListener('hrms:roster-updated', handleRosterUpdated);
    return () => {
      window.removeEventListener('hrms:shifts-updated', handleShiftsUpdated);
      window.removeEventListener('hrms:roster-updated', handleRosterUpdated);
    };
  }, [activeFromStr, activeToStr]);

  const loadTemplates = async () => {
    const templates = await fetchShiftTemplates();
    setShiftTemplates(templates);
  };

  const loadVisibleRoster = async () => {
    if (!activeFromStr || !activeToStr || activeFromStr > activeToStr) {
      setRoster([]);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    const data = await fetchRosterRange(activeFromStr, activeToStr);
    setRoster(data);
    setIsLoading(false);
  };

  const handlePrevWeek = () => {
    const newDate = new Date(currentWeekStart);
    newDate.setDate(newDate.getDate() - 7);
    setCurrentWeekStart(newDate);
  };

  const handleNextWeek = () => {
    const newDate = new Date(currentWeekStart);
    newDate.setDate(newDate.getDate() + 7);
    setCurrentWeekStart(newDate);
  };

  const applyRangePreset = (days: 'week' | '15days' | 'month') => {
    setViewMode('range');
    if (days === 'week') {
      setViewFromDate(todayStr);
      setViewToDate(addDaysToDateStr(todayStr, 6));
    } else if (days === '15days') {
      setViewFromDate(todayStr);
      setViewToDate(addDaysToDateStr(todayStr, 14));
    } else {
      const d = new Date();
      const first = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      const last = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
      setViewFromDate(first);
      setViewToDate(last);
    }
  };

  const getShiftForCell = (empId: string, dateStr: string) => {
    return roster.find(s => s.employeeId === empId && s.shiftDate === dateStr);
  };

  const getApprovedLeaveForCell = (emp: Employee | undefined, dateStr: string) => {
    if (!emp) return undefined;
    return (emp.leaveRequests || []).find(
      lr => (lr.status || '').toLowerCase() === 'approved' && lr.fromDate <= dateStr && lr.toDate >= dateStr
    );
  };

  /**
   * Company Rule: Week Off Quota Check (Warn & Allow)
   * Women: 3 Paid Week Offs / month, Men: 2 Paid Week Offs / month.
   */
  const checkWeekOffQuotaWarnings = (targetEmpIds: string[], targetDates: string[]): string[] => {
    const warnings: string[] = [];
    for (const empId of targetEmpIds) {
      const emp = employees.find(e => e.id === empId);
      if (!emp) continue;
      const allowed = emp.gender === 'female' ? 3 : 2;

      // Group candidate dates by YYYY-MM
      const datesByMonth = new Map<string, string[]>();
      targetDates.forEach(d => {
        const m = d.slice(0, 7);
        const list = datesByMonth.get(m) || [];
        list.push(d);
        datesByMonth.set(m, list);
      });

      for (const [monthStr, newOffDates] of datesByMonth.entries()) {
        const usedOffDates = new Set<string>();
        // From employee master shifts & current grid roster
        [...(emp.shifts || []), ...roster]
          .filter(s => s.employeeId === empId && s.shiftDate.startsWith(monthStr) && s.shiftLabel === 'Off')
          .forEach(s => usedOffDates.add(s.shiftDate));
        // From approved weekoff leave requests
        (emp.leaveRequests || [])
          .filter(lr => (lr.status || '').toLowerCase() === 'approved' && lr.type === 'weekoff')
          .forEach(lr => {
            enumerateDatesBetween(lr.fromDate, lr.toDate).forEach(({ dateStr }) => {
              if (dateStr.startsWith(monthStr)) usedOffDates.add(dateStr);
            });
          });

        const newSet = new Set(usedOffDates);
        newOffDates.forEach(d => newSet.add(d));

        if (newSet.size > allowed) {
          warnings.push(
            `${emp.name} (${monthStr}): ${newSet.size} Off days exceeds monthly paid limit of ${allowed} (${emp.gender === 'female' ? 'Female: 3/mo' : 'Male: 2/mo'})`
          );
        }
      }
    }
    return warnings;
  };

  const openCellModal = (empId: string, dateStr: string) => {
    setEditingCell({ empId, date: dateStr });
    setCellRangeEnabled(false);
    setCellRangeEndDate(dateStr);
    setCellSkipLeaves(true);
    const existing = getShiftForCell(empId, dateStr);
    if (existing && !shiftTemplates.some(t => t.label === existing.shiftLabel)) {
      setAssignmentTab('custom');
      setCustomShiftLabel(existing.shiftLabel || 'Custom Duty');
      setCustomShiftStart(existing.shiftStart || '09:00');
      setCustomShiftEnd(existing.shiftEnd || '17:00');
      setCustomShiftColor(existing.colorClass || SHIFT_COLOR_PALETTES[1].class);
      setCustomShiftNote(existing.notes || '');
    } else {
      setAssignmentTab('templates');
      setCustomShiftNote('');
    }
  };

  // Assign a company template shift (1-day OR multi-day range from cell modal)
  const handleSelectShift = async (empId: string, dateStr: string, tmpl: ShiftTemplate) => {
    const targetEmp = employees.find(e => e.id === empId);
    if (targetEmp?.status === 'inactive') {
      alert('Cannot assign shifts to a deactivated employee.');
      setEditingCell(null);
      return;
    }

    const useRange = cellRangeEnabled && cellRangeEndDate && cellRangeEndDate > dateStr;
    const targetDates = useRange
      ? enumerateDatesBetween(dateStr, cellRangeEndDate).map(d => d.dateStr)
      : [dateStr];

    if (targetEmp?.joiningDate && targetDates.some(d => d < targetEmp.joiningDate)) {
      if (!useRange) {
        alert(`Cannot assign shift before employee joining date (${targetEmp.joiningDate}).`);
        return;
      }
    }

    if (tmpl.label === 'Off') {
      const warnings = checkWeekOffQuotaWarnings([empId], targetDates);
      if (warnings.length > 0) {
        const ok = window.confirm(
          `⚠️ Weekly Off Quota Warning:\n\n${warnings.join('\n')}\n\nDo you still want to assign Off?`
        );
        if (!ok) return;
      }
    }

    try {
      const isOvernight = tmpl.end <= tmpl.start && tmpl.label !== 'Off';
      if (useRange) {
        const result = await bulkAssignRoster({
          employeeIds: [empId],
          fromDate: dateStr,
          toDate: cellRangeEndDate,
          shift: {
            shiftStart: tmpl.start,
            shiftEnd: tmpl.end,
            shiftLabel: tmpl.label,
            colorClass: tmpl.colorClass,
            isPublished: true,
            isOvernight
          },
          mode: 'overwrite',
          skipApprovedLeaves: cellSkipLeaves
        });
        await loadVisibleRoster();
        showToast(
          `Assigned ${tmpl.label} for ${result.assignedCount} day(s)${result.skippedCount > 0 ? ` (${result.skippedCount} skipped)` : ''}`
        );
      } else {
        const approvedLeave = getApprovedLeaveForCell(targetEmp, dateStr);
        if (approvedLeave && tmpl.label !== 'Off') {
          const ok = window.confirm(
            `⚠️ ${targetEmp?.name} has an Approved Leave (${approvedLeave.type.toUpperCase()}) on ${dateStr}. Assign ${tmpl.label} anyway?`
          );
          if (!ok) return;
        }
        const shiftData = {
          employeeId: empId,
          shiftDate: dateStr,
          shiftStart: tmpl.start,
          shiftEnd: tmpl.end,
          shiftLabel: tmpl.label,
          colorClass: tmpl.colorClass,
          isPublished: true,
          isOvernight
        };
        await upsertShiftEntry(shiftData);
        setRoster(prev => {
          const filtered = prev.filter(s => !(s.employeeId === empId && s.shiftDate === dateStr));
          return [...filtered, { ...shiftData, id: 'temp-' + Date.now() }];
        });
        showToast(`Shift assigned: ${tmpl.label} (${tmpl.start} - ${tmpl.end})`);
      }
    } catch (err: any) {
      console.error(err);
      alert(err?.message || 'Failed to save shift assignment');
    } finally {
      setEditingCell(null);
    }
  };

  // Assign custom shift (1-day OR multi-day range from cell modal)
  const handleAssignCustomShift = async () => {
    if (!editingCell) return;
    const targetEmp = employees.find(e => e.id === editingCell.empId);
    if (targetEmp?.status === 'inactive') {
      alert('Cannot assign shifts to a deactivated employee.');
      setEditingCell(null);
      return;
    }

    const useRange = cellRangeEnabled && cellRangeEndDate && cellRangeEndDate > editingCell.date;
    const label = customShiftLabel.trim() || 'Custom Shift';
    const isOvernight = customShiftEnd <= customShiftStart && label !== 'Off';

    try {
      if (useRange) {
        const result = await bulkAssignRoster({
          employeeIds: [editingCell.empId],
          fromDate: editingCell.date,
          toDate: cellRangeEndDate,
          shift: {
            shiftStart: customShiftStart,
            shiftEnd: customShiftEnd,
            shiftLabel: label,
            notes: customShiftNote,
            colorClass: customShiftColor,
            isPublished: true,
            isOvernight
          },
          mode: 'overwrite',
          skipApprovedLeaves: cellSkipLeaves
        });
        await loadVisibleRoster();
        showToast(`Custom shift assigned for ${result.assignedCount} day(s)`);
      } else {
        const approvedLeave = getApprovedLeaveForCell(targetEmp, editingCell.date);
        if (approvedLeave && label !== 'Off') {
          const ok = window.confirm(
            `⚠️ ${targetEmp?.name} has an Approved Leave (${approvedLeave.type.toUpperCase()}) on ${editingCell.date}. Assign custom shift anyway?`
          );
          if (!ok) return;
        }
        const shiftData = {
          employeeId: editingCell.empId,
          shiftDate: editingCell.date,
          shiftStart: customShiftStart,
          shiftEnd: customShiftEnd,
          shiftLabel: label,
          notes: customShiftNote,
          colorClass: customShiftColor,
          isPublished: true,
          isOvernight
        };
        await upsertShiftEntry(shiftData);
        setRoster(prev => {
          const filtered = prev.filter(s => !(s.employeeId === editingCell.empId && s.shiftDate === editingCell.date));
          return [...filtered, { ...shiftData, id: 'temp-' + Date.now() }];
        });
        showToast(`Custom shift assigned: ${label} (${customShiftStart} - ${customShiftEnd})`);
      }
    } catch (err: any) {
      console.error(err);
      alert(err?.message || 'Failed to save custom shift');
    } finally {
      setEditingCell(null);
    }
  };

  // Clear shift from single cell or date range
  const handleClearShift = async (empId: string, dateStr: string) => {
    const useRange = cellRangeEnabled && cellRangeEndDate && cellRangeEndDate > dateStr;
    try {
      if (useRange) {
        const cleared = await bulkClearRoster([empId], dateStr, cellRangeEndDate);
        await loadVisibleRoster();
        showToast(`Cleared ${cleared} shift(s). Reverted to Standard Hours (09:00 - 17:00).`);
      } else {
        await deleteShiftForCell(empId, dateStr);
        setRoster(prev => prev.filter(s => !(s.employeeId === empId && s.shiftDate === dateStr)));
        showToast('Shift removed. Employee reverted to standard working hours (09:00 - 17:00).');
      }
    } catch (err) {
      console.error(err);
      alert('Failed to remove shift');
    } finally {
      setEditingCell(null);
    }
  };

  // Bulk Assign Modal Submission
  const openBulkAssignModal = () => {
    const staffOnly = employees.filter(e => e.status !== 'inactive' && e.role !== 'admin').map(e => e.id);
    setBulkSelectedEmpIds(staffOnly);
    setBulkFromDate(activeFromStr);
    setBulkToDate(activeToStr);
    setBulkDaysOfWeek([0, 1, 2, 3, 4, 5, 6]);
    setBulkSelectedTemplate(shiftTemplates[0] || null);
    setBulkTab('templates');
    setShowBulkModal(true);
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (bulkSelectedEmpIds.length === 0) {
      alert('Please select at least one employee.');
      return;
    }
    if (!bulkFromDate || !bulkToDate || bulkFromDate > bulkToDate) {
      alert('Please choose a valid From Date and To Date.');
      return;
    }

    const enumerated = enumerateDatesBetween(bulkFromDate, bulkToDate);
    if (enumerated.length > 92) {
      alert('Bulk assignment range cannot exceed 92 days at once.');
      return;
    }

    setIsBulkSubmitting(true);
    try {
      if (bulkTab === 'clear') {
        const cleared = await bulkClearRoster(bulkSelectedEmpIds, bulkFromDate, bulkToDate, bulkDaysOfWeek);
        await loadVisibleRoster();
        setShowBulkModal(false);
        showToast(`Cleared ${cleared} shift assignment(s) between ${bulkFromDate} and ${bulkToDate}.`);
        return;
      }

      const chosenShift =
        bulkTab === 'templates'
          ? bulkSelectedTemplate
          : {
              label: bulkCustomLabel.trim() || 'Custom Shift',
              start: bulkCustomStart,
              end: bulkCustomEnd,
              colorClass: bulkCustomColor
            };

      if (!chosenShift) {
        alert('Please select a shift template.');
        return;
      }

      if (chosenShift.label === 'Off') {
        const allowedSet = new Set(bulkDaysOfWeek);
        const matchingDates = enumerated.filter(d => allowedSet.has(d.dayOfWeek)).map(d => d.dateStr);
        const warnings = checkWeekOffQuotaWarnings(bulkSelectedEmpIds, matchingDates);
        if (warnings.length > 0) {
          const ok = window.confirm(
            `⚠️ Weekly Off Quota Exceeded:\n\n${warnings.slice(0, 6).join('\n')}${warnings.length > 6 ? `\n...and ${warnings.length - 6} more` : ''}\n\nCompany limit is 3/month (Women) and 2/month (Men). Proceed anyway?`
          );
          if (!ok) return;
        }
      }

      const result = await bulkAssignRoster({
        employeeIds: bulkSelectedEmpIds,
        fromDate: bulkFromDate,
        toDate: bulkToDate,
        daysOfWeek: bulkDaysOfWeek,
        shift: {
          shiftStart: chosenShift.start,
          shiftEnd: chosenShift.end,
          shiftLabel: chosenShift.label,
          notes: bulkTab === 'custom' ? bulkCustomNote : undefined,
          colorClass: chosenShift.colorClass,
          isPublished: true
        },
        mode: bulkMode,
        skipApprovedLeaves: bulkSkipLeaves
      });

      await loadVisibleRoster();
      setShowBulkModal(false);
      showToast(
        `Assigned ${chosenShift.label} (${result.assignedCount} shift cells saved${result.skippedCount > 0 ? `, ${result.skippedCount} skipped` : ''}).`
      );
    } catch (err: any) {
      alert(err?.message || 'Failed to execute bulk roster assignment');
    } finally {
      setIsBulkSubmitting(false);
    }
  };

  // Save or Update Shift Template
  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shiftFormLabel.trim()) return;
    try {
      const isOvernight = shiftFormEnd <= shiftFormStart && shiftFormLabel !== 'Off';
      const templateToSave: ShiftTemplate = {
        id: editingTemplate?.id,
        label: shiftFormLabel.trim(),
        start: shiftFormStart,
        end: shiftFormEnd,
        colorClass: shiftFormColor,
        isOvernight
      };

      await saveShiftTemplate(templateToSave);

      if (editingTemplate && propagateToRoster) {
        const updatedCount = await propagateShiftTimingChanges(editingTemplate.label, shiftFormStart, shiftFormEnd);
        showToast(
          updatedCount > 0
            ? `Shift updated & synced to ${updatedCount} upcoming employee roster assignments!`
            : 'Shift timing updated successfully!',
          4000
        );
      } else {
        showToast(`Shift "${shiftFormLabel}" saved successfully!`);
      }

      await loadTemplates();
      setIsAddingShift(false);
      setEditingTemplate(null);
    } catch (err: any) {
      alert('Failed to save shift template: ' + (err?.message || err));
    }
  };

  const handleOpenEditTemplate = (tmpl: ShiftTemplate) => {
    setEditingTemplate(tmpl);
    setShiftFormLabel(tmpl.label);
    setShiftFormStart(tmpl.start);
    setShiftFormEnd(tmpl.end);
    setShiftFormColor(tmpl.colorClass);
    setIsAddingShift(true);
  };

  const handleOpenNewTemplate = () => {
    setEditingTemplate(null);
    setShiftFormLabel('');
    setShiftFormStart('08:00');
    setShiftFormEnd('16:00');
    setShiftFormColor(SHIFT_COLOR_PALETTES[0].class);
    setIsAddingShift(true);
  };

  const handleDeleteTemplate = async (label: string) => {
    if (label === 'Off') {
      alert('The "Off" shift is a core system default and cannot be removed.');
      return;
    }
    if (!confirm(`Are you sure you want to remove the "${label}" shift template? (Historical roster records will not be damaged)`)) {
      return;
    }
    try {
      await deleteShiftTemplate(label);
      await loadTemplates();
      showToast(`Shift "${label}" deactivated.`);
    } catch (err: any) {
      alert('Failed to delete shift: ' + (err?.message || err));
    }
  };

  // Publish visible range
  const handlePublish = async () => {
    if (roster.length === 0) return;
    setIsPublishing(true);
    try {
      await publishRosterRange(activeFromStr, activeToStr);
      showToast(
        language === 'te'
          ? 'ఈ తేదీల రోస్టర్ ప్రచురించబడింది!'
          : `Roster (${activeFromStr} to ${activeToStr}) published to employees!`
      );
      loadVisibleRoster();
    } catch (err) {
      console.error(err);
      alert('Failed to publish roster');
    } finally {
      setIsPublishing(false);
    }
  };

  const isPastRange = displayDates.length > 0 && displayDates[displayDates.length - 1] < new Date(new Date().setHours(0, 0, 0, 0));
  const displayedEmployees = employees.filter(e => {
    if (!includeAdmins && e.role === 'admin') return false;
    const visibleByStatus = e.status !== 'inactive' || (isPastRange && roster.some(s => s.employeeId === e.id));
    if (!visibleByStatus) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        e.name.toLowerCase().includes(q) ||
        e.id.toLowerCase().includes(q) ||
        (e.designation || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const bulkFilteredEmployees = employees.filter(e => {
    if (e.status === 'inactive') return false;
    if (!includeAdmins && e.role === 'admin') return false;
    if (bulkEmpSearch.trim()) {
      const q = bulkEmpSearch.toLowerCase();
      return e.name.toLowerCase().includes(q) || e.id.toLowerCase().includes(q);
    }
    return true;
  });

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Toast Alert */}
      {toastMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center justify-between text-emerald-800 text-xs font-semibold animate-fadeIn">
          <div className="flex items-center gap-2">
            <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{toastMsg}</span>
          </div>
          <button onClick={() => setToastMsg(null)} className="text-emerald-600 hover:text-emerald-800 text-xs font-bold cursor-pointer">✕</button>
        </div>
      )}

      {/* Header Panel */}
      <div className="bg-white rounded-[32px] p-6 border border-slate-100 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold font-display text-slate-800 flex items-center gap-2">
              <Calendar className="w-6 h-6 text-teal-600" />
              {language === 'te' ? 'డ్యూటీ రోస్టర్' : 'Duty Roster'}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              {language === 'te'
                ? 'రోజువారీ లేదా కస్టమ్ తేదీల వారీగా షిఫ్ట్ సమయాలను సెట్ చేయండి (30 నిమిషాల పంచ్-ఇన్ బఫర్)'
                : 'Schedule shifts day-by-day or by custom date range (strict 30-min punch-in buffer enforced)'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Assign Custom Date Range (Bulk) Button */}
            <button
              onClick={openBulkAssignModal}
              className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-md shadow-indigo-600/15 cursor-pointer transition-all"
            >
              <CalendarRange className="w-4 h-4" />
              <span>{language === 'te' ? 'తేదీల శ్రేణి షిఫ్ట్ (From - To)' : 'Assign Date Range'}</span>
            </button>

            {/* Manage Shift Timings Button */}
            <button
              onClick={() => setShowShiftManager(true)}
              className="flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 px-4 py-2.5 rounded-xl text-xs font-bold shadow-sm transition-all cursor-pointer"
            >
              <Settings className="w-4 h-4 text-teal-600" />
              <span>{language === 'te' ? 'షిఫ్ట్ సమయాల నిర్వహణ' : 'Manage Shifts & Timings'}</span>
            </button>

            {/* Publish Roster Button */}
            <button
              onClick={handlePublish}
              disabled={isPublishing || roster.length === 0}
              className="flex items-center gap-2 bg-teal-600 hover:bg-teal-700 text-white px-5 py-2.5 rounded-xl text-xs font-bold shadow-md shadow-teal-600/15 cursor-pointer transition-all disabled:opacity-50"
              title="Publish all shifts in visible date range"
            >
              {isPublishing ? <Clock className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>{language === 'te' ? 'ప్రచురించండి' : 'Publish Roster'}</span>
            </button>
          </div>
        </div>

        {/* Navigation & Filter Bar: Week vs Custom Date Range */}
        <div className="pt-4 border-t border-slate-100 flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* View Mode Toggle */}
            <div className="flex bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setViewMode('week')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  viewMode === 'week' ? 'bg-white text-teal-800 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {language === 'te' ? 'వారం' : 'Weekly'}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('range')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  viewMode === 'range' ? 'bg-white text-teal-800 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {language === 'te' ? 'కస్టమ్ తేదీలు' : 'Custom Range'}
              </button>
            </div>

            {viewMode === 'week' ? (
              <div className="flex items-center gap-2 bg-slate-50 p-1 rounded-xl border border-slate-200">
                <button onClick={handlePrevWeek} className="p-1.5 text-slate-400 hover:text-slate-800 transition-colors cursor-pointer" title="Previous Week">
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="px-3 py-1 text-xs font-bold text-slate-700 min-w-[130px] text-center">
                  {currentWeekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                  {' - '}
                  {(displayDates[displayDates.length - 1] || currentWeekStart).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                </div>
                <button onClick={handleNextWeek} className="p-1.5 text-slate-400 hover:text-slate-800 transition-colors cursor-pointer" title="Next Week">
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
                <span className="text-[10px] font-bold text-slate-400 uppercase">From</span>
                <input
                  type="date"
                  value={viewFromDate}
                  onChange={e => setViewFromDate(e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono font-bold text-slate-700"
                />
                <span className="text-[10px] font-bold text-slate-400 uppercase">To</span>
                <input
                  type="date"
                  value={viewToDate}
                  min={viewFromDate}
                  onChange={e => setViewToDate(e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono font-bold text-slate-700"
                />
                <div className="flex items-center gap-1 pl-1">
                  <button type="button" onClick={() => applyRangePreset('15days')} className="px-2 py-1 text-[10px] font-bold bg-white border border-slate-200 hover:border-teal-400 rounded-md cursor-pointer">15D</button>
                  <button type="button" onClick={() => applyRangePreset('month')} className="px-2 py-1 text-[10px] font-bold bg-white border border-slate-200 hover:border-teal-400 rounded-md cursor-pointer">Month</button>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 sm:flex-none min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder={language === 'te' ? 'ఉద్యోగిని వెతకండి...' : 'Search employee...'}
                className="w-full pl-8 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-teal-600"
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 bg-slate-50 px-3 py-2 rounded-xl border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={includeAdmins}
                onChange={e => setIncludeAdmins(e.target.checked)}
                className="w-3.5 h-3.5 text-teal-600 rounded cursor-pointer"
              />
              <span>{language === 'te' ? 'అడ్మిన్‌లను చూపించు' : 'Show Admins'}</span>
            </label>
          </div>
        </div>
      </div>

      {/* Roster Grid */}
      <div className="bg-white rounded-[32px] border border-slate-100 shadow-sm overflow-hidden">
        {displayDates.length === 0 ? (
          <div className="p-12 text-center text-rose-500 text-xs font-bold">
            Invalid date range selected. Please ensure &quot;From Date&quot; is before or equal to &quot;To Date&quot;.
          </div>
        ) : isLoading ? (
          <div className="p-12 text-center text-slate-400">Loading duty roster...</div>
        ) : (
          <div className="overflow-auto max-h-[65vh] pb-32">
            <table className="w-full text-left border-collapse relative">
              <thead className="sticky top-0 z-40 bg-white shadow-sm">
                <tr className="bg-slate-50/70 border-b border-slate-100">
                  <th className="p-4 text-[10px] font-black uppercase tracking-wider text-slate-400 min-w-[200px] border-r border-slate-100 sticky left-0 z-10 bg-slate-50/95 backdrop-blur-sm">
                    {language === 'te' ? 'ఉద్యోగి' : 'Employee'} ({displayedEmployees.length})
                  </th>
                  {displayDates.map(d => {
                    const dStr = d.toLocaleDateString('en-CA');
                    const isTodayCol = dStr === todayStr;
                    return (
                      <th key={dStr} className={`p-3 text-center min-w-[130px] border-r border-slate-100 last:border-r-0 ${isTodayCol ? 'bg-teal-50/50' : ''}`}>
                        <div className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                          {d.toLocaleDateString('en-GB', { weekday: 'short' })}
                        </div>
                        <div className={`text-xs font-bold mt-0.5 ${isTodayCol ? 'text-teal-700' : 'text-slate-700'}`}>
                          {d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedEmployees.map(emp => (
                  <tr key={emp.id} className="hover:bg-slate-50/30 transition-colors group">
                    <td className="p-4 border-r border-slate-100 sticky left-0 z-10 bg-white group-hover:bg-slate-50/95 transition-colors">
                      <div className="flex items-center gap-3">
                        <div className="bg-teal-50 text-teal-700 w-8 h-8 rounded-lg flex items-center justify-center font-black text-[10px] shrink-0">
                          {emp.name.split(' ').map(n => n[0]).join('')}
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-bold text-slate-800 truncate">{emp.name}</p>
                          <p className="text-[9px] text-slate-400 truncate">{emp.designation}</p>
                        </div>
                      </div>
                    </td>

                    {displayDates.map(d => {
                      const dateStr = d.toLocaleDateString('en-CA');
                      const shift = getShiftForCell(emp.id, dateStr);
                      const approvedLeave = getApprovedLeaveForCell(emp, dateStr);
                      const isEditing = editingCell?.empId === emp.id && editingCell?.date === dateStr;

                      const template = shift ? shiftTemplates.find(t => t.label === shift.shiftLabel) : null;
                      const colorClass =
                        shift?.colorClass ||
                        template?.colorClass ||
                        (shift?.shiftLabel === 'Off'
                          ? 'bg-slate-100 text-slate-700 border-slate-200'
                          : 'bg-teal-50 text-teal-800 border-teal-200');

                      return (
                        <td key={dateStr} className="p-2 border-r border-slate-100 last:border-r-0 relative text-center h-16 align-middle">
                          <div
                            onClick={() => openCellModal(emp.id, dateStr)}
                            className={`w-full h-full flex flex-col items-center justify-center rounded-xl border transition-all cursor-pointer p-1.5
                              ${shift
                                ? `border-solid ${colorClass} hover:ring-2 hover:ring-teal-500/20 shadow-xs`
                                : approvedLeave
                                  ? 'border-solid bg-blue-50 text-blue-700 border-blue-200'
                                  : 'border-dashed border-slate-200 hover:border-teal-400 hover:bg-teal-50/30'
                              } ${isEditing ? 'ring-2 ring-teal-500' : ''}`}
                            title={
                              shift
                                ? `${shift.shiftLabel} (${shift.shiftStart} - ${shift.shiftEnd}) - Click to edit`
                                : approvedLeave
                                  ? `Approved Leave (${approvedLeave.type.toUpperCase()})`
                                  : 'Regular Hours (09:00 - 17:00) - Click to assign shift'
                            }
                          >
                            {shift ? (
                              <>
                                <span className="text-[10px] font-bold truncate w-full">{shift.shiftLabel}</span>
                                {shift.shiftLabel !== 'Off' && (
                                  <span className="text-[9px] font-mono opacity-80 mt-0.5">
                                    {shift.shiftStart} - {shift.shiftEnd}
                                    {shift.isOvernight && <span className="ml-1 text-[8px] font-bold text-indigo-600">(+1)</span>}
                                  </span>
                                )}
                              </>
                            ) : approvedLeave ? (
                              <span className="text-[10px] font-bold uppercase">{approvedLeave.type}</span>
                            ) : (
                              <span className="text-slate-300 group-hover:text-teal-400 transition-colors">
                                <Plus className="w-3.5 h-3.5" />
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ========================================================================= */}
      {/* MODAL 1: SHIFT TEMPLATES & TIMINGS MANAGER (ADMIN CONFIG) */}
      {/* ========================================================================= */}
      {showShiftManager && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 overflow-y-auto animate-fadeIn"
          onClick={(e) => { if (e.target === e.currentTarget) setShowShiftManager(false); }}
        >
          <div className="bg-white rounded-[28px] sm:rounded-[32px] w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl animate-scaleUp my-auto overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between shrink-0 bg-white">
              <div>
                <h3 className="text-base sm:text-lg font-bold text-slate-800 flex items-center gap-2">
                  <Settings className="w-5 h-5 text-teal-600" />
                  {language === 'te' ? 'కంపెనీ షిఫ్ట్ సమయాల నిర్వహణ' : 'Shift Templates & Working Hours'}
                </h3>
                <p className="text-[11px] text-slate-400">
                  {language === 'te'
                    ? 'ఉద్యోగుల కోసం షిఫ్ట్ సమయాలను సవరించండి లేదా కొత్త షిఫ్ట్‌లను జోడించండి'
                    : 'Edit existing shift timings, add new shifts, and customize badges'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowShiftManager(false)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-all cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-6">
              {isAddingShift ? (
                <form onSubmit={handleSaveTemplate} className="bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-4 animate-fadeIn">
                  <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                    <h4 className="text-xs font-bold text-slate-800">
                      {editingTemplate ? `Edit Timing: ${editingTemplate.label}` : 'Create New Company Shift'}
                    </h4>
                    <button
                      type="button"
                      onClick={() => { setIsAddingShift(false); setEditingTemplate(null); }}
                      className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Shift Name / Label</label>
                      <input
                        type="text"
                        required
                        disabled={editingTemplate?.label === 'Off'}
                        value={shiftFormLabel}
                        onChange={(e) => setShiftFormLabel(e.target.value)}
                        placeholder="e.g. Early Shift"
                        className="w-full px-3 py-2 text-xs font-semibold bg-white rounded-xl border border-slate-200 focus:outline-teal-600 disabled:opacity-50"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Shift Start Time</label>
                      <input
                        type="time"
                        required
                        value={shiftFormStart}
                        onChange={(e) => setShiftFormStart(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono font-bold bg-white rounded-xl border border-slate-200 focus:outline-teal-600"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Shift End Time</label>
                      <input
                        type="time"
                        required
                        value={shiftFormEnd}
                        onChange={(e) => setShiftFormEnd(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono font-bold bg-white rounded-xl border border-slate-200 focus:outline-teal-600"
                      />
                    </div>
                  </div>

                  {shiftFormEnd <= shiftFormStart && shiftFormLabel !== 'Off' && (
                    <div className="flex items-center gap-2 text-xs font-bold text-indigo-700 bg-indigo-50 p-2.5 rounded-xl border border-indigo-200/60">
                      <Moon className="w-4 h-4 text-indigo-600 shrink-0" />
                      <span>Overnight Shift: Crosses midnight into the next morning (+1 Day).</span>
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-2">Shift Badge Color</label>
                    <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
                      {SHIFT_COLOR_PALETTES.map((palette) => (
                        <button
                          key={palette.name}
                          type="button"
                          onClick={() => setShiftFormColor(palette.class)}
                          className={`h-9 rounded-xl border transition-all flex items-center justify-center cursor-pointer ${palette.class} ${
                            shiftFormColor === palette.class ? 'ring-2 ring-teal-600 scale-105 shadow-sm' : 'hover:scale-95'
                          }`}
                          title={palette.name}
                        >
                          {shiftFormColor === palette.class && <Check className="w-4 h-4" />}
                        </button>
                      ))}
                    </div>
                  </div>

                  {editingTemplate && (
                    <div className="pt-2 border-t border-slate-200">
                      <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700">
                        <input
                          type="checkbox"
                          checked={propagateToRoster}
                          onChange={(e) => setPropagateToRoster(e.target.checked)}
                          className="w-4 h-4 text-teal-600 rounded cursor-pointer"
                        />
                        <span>Automatically sync this new timing to all upcoming roster assignments</span>
                      </label>
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="submit"
                      className="px-5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold shadow-md shadow-teal-600/15 cursor-pointer transition-all"
                    >
                      {editingTemplate ? 'Save Shift Changes' : 'Create Shift'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex justify-between items-center">
                  <span className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                    Configured Shifts ({shiftTemplates.length})
                  </span>
                  <button
                    onClick={handleOpenNewTemplate}
                    className="flex items-center gap-1.5 bg-teal-600 hover:bg-teal-700 text-white px-3.5 py-1.5 rounded-xl text-xs font-bold shadow-sm transition-all cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add New Shift</span>
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {shiftTemplates.map((tmpl) => (
                  <div
                    key={tmpl.label}
                    className={`p-3.5 rounded-2xl border ${tmpl.colorClass} flex items-center justify-between shadow-xs transition-all`}
                  >
                    <div className="flex flex-col">
                      <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                        {tmpl.label}
                        {tmpl.isOvernight && (
                          <span className="text-[9px] bg-indigo-200 text-indigo-900 font-bold px-1.5 py-0.2 rounded-md">
                            Night +1
                          </span>
                        )}
                      </span>
                      <span className="text-xs font-mono font-medium opacity-85 mt-0.5">
                        {tmpl.label === 'Off' ? 'No Shift / Weekly Off' : `${tmpl.start} - ${tmpl.end}`}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleOpenEditTemplate(tmpl)}
                        className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-black/5 rounded-lg transition-colors cursor-pointer"
                        title="Edit Timing"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      {tmpl.label !== 'Off' && (
                        <button
                          type="button"
                          onClick={() => handleDeleteTemplate(tmpl.label)}
                          className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-black/5 rounded-lg transition-colors cursor-pointer"
                          title="Deactivate Shift"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/80 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowShiftManager(false)}
                className="px-5 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: ASSIGN SHIFT TO CELL (SINGLE DAY OR CUSTOM DATE RANGE) */}
      {/* ========================================================================= */}
      {editingCell && (() => {
        const cellEmp = employees.find(e => e.id === editingCell.empId);
        const approvedLeave = getApprovedLeaveForCell(cellEmp, editingCell.date);
        const customHrs = calcShiftDurationHours(customShiftStart, customShiftEnd, customShiftLabel);

        return (
          <div
            className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto animate-fadeIn"
            onClick={() => setEditingCell(null)}
          >
            <div
              className="bg-white rounded-3xl shadow-2xl border border-slate-200 p-5 flex flex-col gap-4 max-w-md w-full animate-scaleUp my-auto"
              onClick={e => e.stopPropagation()}
            >
              {/* Cell Header */}
              <div className="flex items-start justify-between border-b border-slate-100 pb-3">
                <div>
                  <p className="text-sm font-bold text-slate-800">{cellEmp?.name}</p>
                  <p className="text-xs font-bold text-teal-700 mt-0.5">
                    {new Date(editingCell.date + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' })}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    Weekly Off Quota: {cellEmp?.gender === 'female' ? '3/month (Female)' : '2/month (Male)'} • 30-min punch-in buffer
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingCell(null)}
                  className="w-7 h-7 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center text-xs font-bold cursor-pointer"
                >
                  ✕
                </button>
              </div>

              {approvedLeave && (
                <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-[11px] text-blue-800 font-semibold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>Employee has Approved Leave ({approvedLeave.type.toUpperCase()}) on this date.</span>
                </div>
              )}

              {/* Optional Custom Date Range Toggle inside Cell Modal */}
              <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200/80 space-y-2">
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cellRangeEnabled}
                    onChange={e => setCellRangeEnabled(e.target.checked)}
                    className="w-4 h-4 text-teal-600 rounded cursor-pointer"
                  />
                  <span>Apply across Custom Date Range (From {editingCell.date})</span>
                </label>

                {cellRangeEnabled && (
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-bold text-slate-500">To Date:</span>
                    <input
                      type="date"
                      value={cellRangeEndDate}
                      min={editingCell.date}
                      onChange={e => setCellRangeEndDate(e.target.value)}
                      className="border border-slate-200 bg-white rounded-lg px-2.5 py-1 text-xs font-mono font-bold text-slate-700"
                    />
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-600 font-semibold cursor-pointer ml-auto">
                      <input
                        type="checkbox"
                        checked={cellSkipLeaves}
                        onChange={e => setCellSkipLeaves(e.target.checked)}
                        className="w-3.5 h-3.5 text-teal-600 rounded"
                      />
                      <span>Skip Approved Leaves</span>
                    </label>
                  </div>
                )}
              </div>

              {/* Tabs */}
              <div className="flex bg-slate-100 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setAssignmentTab('templates')}
                  className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    assignmentTab === 'templates' ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Company Shifts
                </button>
                <button
                  type="button"
                  onClick={() => setAssignmentTab('custom')}
                  className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    assignmentTab === 'custom' ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Custom Hours
                </button>
              </div>

              {assignmentTab === 'templates' && (
                <div className="space-y-3">
                  <p className="text-[11px] text-slate-400">
                    {cellRangeEnabled
                      ? `Select a shift to apply from ${editingCell.date} to ${cellRangeEndDate}:`
                      : 'Select a shift timing (employees get a 30-min punch-in buffer after shift start):'}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[260px] overflow-y-auto p-1">
                    {shiftTemplates.map(tmpl => (
                      <button
                        key={tmpl.label}
                        type="button"
                        onClick={() => handleSelectShift(editingCell.empId, editingCell.date, tmpl)}
                        className={`text-xs font-bold p-3 rounded-xl text-left transition-all active:scale-95 border ${tmpl.colorClass} hover:ring-2 hover:ring-teal-500/20 flex flex-col cursor-pointer shadow-xs`}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span>{tmpl.label}</span>
                          {tmpl.isOvernight && <Moon className="w-3 h-3 opacity-60" />}
                        </div>
                        <span className="opacity-80 text-[10px] font-mono mt-0.5">
                          {tmpl.label === 'Off' ? 'Weekly Off' : `${tmpl.start} - ${tmpl.end}`}
                        </span>
                        {tmpl.label !== 'Off' && (
                          <span className="text-[9px] opacity-65 mt-0.5">
                            Buffer: {formatTimeWindowHint(tmpl.start)}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {assignmentTab === 'custom' && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Shift Label / Purpose</label>
                    <input
                      type="text"
                      value={customShiftLabel}
                      onChange={(e) => setCustomShiftLabel(e.target.value)}
                      placeholder="e.g. Special Camp, Covering Shift"
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-teal-600 font-semibold"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">Start Time</label>
                      <input
                        type="time"
                        value={customShiftStart}
                        onChange={(e) => setCustomShiftStart(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-200 focus:outline-teal-600"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">End Time</label>
                      <input
                        type="time"
                        value={customShiftEnd}
                        onChange={(e) => setCustomShiftEnd(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-200 focus:outline-teal-600"
                      />
                    </div>
                  </div>

                  <div className={`p-2 rounded-xl text-[11px] font-semibold border ${
                    customHrs > 0 && customHrs < 8
                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                      : 'bg-slate-50 border-slate-200 text-slate-600'
                  }`}>
                    Duration: <strong>{customHrs} hrs</strong> • Buffer: {formatTimeWindowHint(customShiftStart)}
                    {customHrs > 0 && customHrs < 8 && ' (Note: < 8 hrs standard full shift)'}
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Badge Color</label>
                    <div className="flex gap-1.5 overflow-x-auto pb-1">
                      {SHIFT_COLOR_PALETTES.map((palette) => (
                        <button
                          key={palette.name}
                          type="button"
                          onClick={() => setCustomShiftColor(palette.class)}
                          className={`w-7 h-7 rounded-lg border shrink-0 transition-all cursor-pointer ${palette.class} ${
                            customShiftColor === palette.class ? 'ring-2 ring-teal-600 scale-105' : ''
                          }`}
                        />
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Optional Note for Employee</label>
                    <input
                      type="text"
                      value={customShiftNote}
                      onChange={(e) => setCustomShiftNote(e.target.value)}
                      placeholder="e.g. Report to Lab Counter 2"
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-teal-600"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={handleAssignCustomShift}
                    className="w-full py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-md shadow-teal-600/15"
                  >
                    {cellRangeEnabled ? `Assign Custom Shift (${editingCell.date} → ${cellRangeEndDate})` : 'Assign Custom Shift'}
                  </button>
                </div>
              )}

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => handleClearShift(editingCell.empId, editingCell.date)}
                  className="text-xs font-bold text-rose-500 hover:text-rose-700 px-2 py-1.5 rounded-lg hover:bg-rose-50 transition-colors cursor-pointer"
                >
                  {cellRangeEnabled ? 'Clear Range (Standard Hours)' : 'Clear Shift (Standard Hours)'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingCell(null)}
                  className="text-xs font-bold px-4 py-2 rounded-xl text-slate-500 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ========================================================================= */}
      {/* MODAL 3: BULK CUSTOM DATE-RANGE SCHEDULER (FROM DATE -> TO DATE) */}
      {/* ========================================================================= */}
      {showBulkModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 overflow-y-auto animate-fadeIn"
          onClick={() => setShowBulkModal(false)}
        >
          <div
            className="bg-white rounded-[28px] sm:rounded-[32px] w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl animate-scaleUp my-auto overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between shrink-0 bg-white">
              <div>
                <h3 className="text-base sm:text-lg font-bold text-slate-800 flex items-center gap-2">
                  <CalendarRange className="w-5 h-5 text-indigo-600" />
                  <span>{language === 'te' ? 'కస్టమ్ తేదీల శ్రేణి షిఫ్ట్ కేటాయింపు' : 'Assign Shifts by Custom Date Range'}</span>
                </h3>
                <p className="text-[11px] text-slate-400">
                  Schedule shifts across multiple days (From Date → To Date) for one or more employees at once.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBulkModal(false)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleBulkSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
              <div className="p-6 overflow-y-auto flex-1 space-y-5">
                {/* 1. Employee Multi-Selector */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-teal-600" />
                      <span>Select Employees ({bulkSelectedEmpIds.length} selected)</span>
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setBulkSelectedEmpIds(bulkFilteredEmployees.map(e => e.id))}
                        className="text-[11px] font-bold text-teal-700 hover:underline cursor-pointer"
                      >
                        Select All
                      </button>
                      <span className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() => setBulkSelectedEmpIds([])}
                        className="text-[11px] font-bold text-slate-500 hover:underline cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={bulkEmpSearch}
                    onChange={e => setBulkEmpSearch(e.target.value)}
                    placeholder="Filter staff by name or ID..."
                    className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs"
                  />
                  <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-2xl divide-y divide-slate-100 bg-slate-50/40">
                    {bulkFilteredEmployees.map(emp => {
                      const checked = bulkSelectedEmpIds.includes(emp.id);
                      return (
                        <label key={emp.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-white cursor-pointer">
                          <div className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setBulkSelectedEmpIds(prev =>
                                  checked ? prev.filter(id => id !== emp.id) : [...prev, emp.id]
                                )
                              }
                              className="w-4 h-4 text-teal-600 rounded cursor-pointer"
                            />
                            <span className="font-bold text-slate-800">{emp.name}</span>
                            <span className="text-[10px] text-slate-400">({emp.designation})</span>
                          </div>
                          <span className="text-[10px] font-mono text-slate-400">
                            {emp.gender === 'female' ? 'WO: 3/mo' : 'WO: 2/mo'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Date Range & Weekday Filters */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 p-4 rounded-2xl border border-slate-200/70">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">From Date</label>
                    <input
                      type="date"
                      required
                      value={bulkFromDate}
                      onChange={e => setBulkFromDate(e.target.value)}
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-700"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">To Date</label>
                    <input
                      type="date"
                      required
                      value={bulkToDate}
                      min={bulkFromDate}
                      onChange={e => setBulkToDate(e.target.value)}
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-mono font-bold text-slate-700"
                    />
                  </div>

                  <div className="sm:col-span-2 space-y-2">
                    <span className="block text-[10px] font-bold text-slate-500 uppercase">Apply on Weekdays</span>
                    <div className="flex flex-wrap gap-1.5">
                      {WEEKDAY_PILLS.map(wp => {
                        const active = bulkDaysOfWeek.includes(wp.day);
                        return (
                          <button
                            key={wp.day}
                            type="button"
                            onClick={() =>
                              setBulkDaysOfWeek(prev =>
                                active ? prev.filter(d => d !== wp.day) : [...prev, wp.day]
                              )
                            }
                            className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer ${
                              active
                                ? 'bg-teal-600 text-white border-teal-600'
                                : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            {wp.short}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 3. Conflict & Leave Rules */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="bg-slate-50 p-3 rounded-xl border border-slate-200/70 space-y-1">
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Existing Shift Rule</span>
                    <select
                      value={bulkMode}
                      onChange={e => setBulkMode(e.target.value as 'overwrite' | 'fill_empty')}
                      className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-bold text-slate-700"
                    >
                      <option value="overwrite">Overwrite existing shifts</option>
                      <option value="fill_empty">Only fill unassigned (empty) days</option>
                    </select>
                  </div>
                  <label className="bg-slate-50 p-3 rounded-xl border border-slate-200/70 flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bulkSkipLeaves}
                      onChange={e => setBulkSkipLeaves(e.target.checked)}
                      className="w-4 h-4 text-teal-600 rounded cursor-pointer"
                    />
                    <span className="text-xs font-bold text-slate-700">Skip dates with Approved Leave</span>
                  </label>
                </div>

                {/* 4. Shift Action Tabs */}
                <div className="space-y-3">
                  <div className="flex bg-slate-100 p-1 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setBulkTab('templates')}
                      className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                        bulkTab === 'templates' ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      Company Shift
                    </button>
                    <button
                      type="button"
                      onClick={() => setBulkTab('custom')}
                      className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                        bulkTab === 'custom' ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      Custom Hours
                    </button>
                    <button
                      type="button"
                      onClick={() => setBulkTab('clear')}
                      className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                        bulkTab === 'clear' ? 'bg-white text-rose-700 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      Clear Shifts
                    </button>
                  </div>

                  {bulkTab === 'templates' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {shiftTemplates.map(tmpl => {
                        const selected = bulkSelectedTemplate?.label === tmpl.label;
                        return (
                          <button
                            key={tmpl.label}
                            type="button"
                            onClick={() => setBulkSelectedTemplate(tmpl)}
                            className={`text-xs font-bold p-3 rounded-xl text-left transition-all border cursor-pointer ${tmpl.colorClass} ${
                              selected ? 'ring-2 ring-teal-600 shadow-sm scale-[1.01]' : 'opacity-80 hover:opacity-100'
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span>{tmpl.label}</span>
                              {selected && <Check className="w-4 h-4 text-teal-800" />}
                            </div>
                            <span className="block opacity-80 text-[10px] font-mono mt-0.5">
                              {tmpl.label === 'Off' ? 'Weekly Off' : `${tmpl.start} - ${tmpl.end} (Buffer: ${formatTimeWindowHint(tmpl.start)})`}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {bulkTab === 'custom' && (
                    <div className="space-y-3 bg-slate-50 p-4 rounded-2xl border border-slate-200/70">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 mb-1">Shift Label</label>
                          <input
                            type="text"
                            value={bulkCustomLabel}
                            onChange={e => setBulkCustomLabel(e.target.value)}
                            className="w-full bg-white px-3 py-2 text-xs rounded-xl border border-slate-200 font-semibold"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 mb-1">Start Time</label>
                          <input
                            type="time"
                            value={bulkCustomStart}
                            onChange={e => setBulkCustomStart(e.target.value)}
                            className="w-full bg-white px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-200"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 mb-1">End Time</label>
                          <input
                            type="time"
                            value={bulkCustomEnd}
                            onChange={e => setBulkCustomEnd(e.target.value)}
                            className="w-full bg-white px-3 py-2 text-xs font-mono font-bold rounded-xl border border-slate-200"
                          />
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-600 font-semibold">
                        Duration: {calcShiftDurationHours(bulkCustomStart, bulkCustomEnd, bulkCustomLabel)} hrs • Strict 30-min Punch-In Buffer: {formatTimeWindowHint(bulkCustomStart)}
                      </div>
                      <div className="flex gap-1.5 overflow-x-auto pb-1">
                        {SHIFT_COLOR_PALETTES.map(palette => (
                          <button
                            key={palette.name}
                            type="button"
                            onClick={() => setBulkCustomColor(palette.class)}
                            className={`w-7 h-7 rounded-lg border shrink-0 cursor-pointer ${palette.class} ${
                              bulkCustomColor === palette.class ? 'ring-2 ring-teal-600 scale-105' : ''
                            }`}
                          />
                        ))}
                      </div>
                      <input
                        type="text"
                        value={bulkCustomNote}
                        onChange={e => setBulkCustomNote(e.target.value)}
                        placeholder="Optional note for employees..."
                        className="w-full bg-white px-3 py-2 text-xs rounded-xl border border-slate-200"
                      />
                    </div>
                  )}

                  {bulkTab === 'clear' && (
                    <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-semibold">
                      Removes assigned Duty Roster shifts for the selected employees and weekdays in this date range, reverting them to flexible unassigned hours (06:00 AM – 10:30 AM cutoff; e.g. 08:25 → 08:00 shift, 08:45 → 09:00 shift).
                    </div>
                  )}
                </div>
              </div>

              <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between gap-3 shrink-0">
                <span className="text-[11px] font-bold text-slate-500">
                  {bulkSelectedEmpIds.length} staff × {enumerateDatesBetween(bulkFromDate, bulkToDate).filter(d => bulkDaysOfWeek.includes(d.dayOfWeek)).length} matching day(s)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowBulkModal(false)}
                    className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isBulkSubmitting}
                    className={`px-5 py-2 text-white rounded-xl text-xs font-bold shadow-md cursor-pointer disabled:opacity-50 ${
                      bulkTab === 'clear' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-teal-600 hover:bg-teal-700'
                    }`}
                  >
                    {isBulkSubmitting
                      ? 'Applying...'
                      : bulkTab === 'clear'
                        ? 'Clear Shifts'
                        : 'Apply Date Range'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
