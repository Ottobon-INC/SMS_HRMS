import React, { useState, useEffect, useMemo } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Clock, Moon } from 'lucide-react';
import { Language, DutyRosterShift, ShiftTemplate } from '../types';
import {
  fetchRosterRange,
  fetchShiftTemplates,
  enumerateDatesBetween,
  addDaysToDateStr
} from '../lib/services/roster-service';
import { PREDEFINED_SHIFTS } from '../lib/constants/shifts';

interface EmployeeRosterProps {
  language: Language;
  employeeId: string;
}

export default function EmployeeRoster({ language, employeeId }: EmployeeRosterProps) {
  const todayStr = new Date().toLocaleDateString('en-CA');
  const [viewMode, setViewMode] = useState<'week' | 'range'>('week');

  // Safe week start calculation using setDate
  const [currentWeekStart, setCurrentWeekStart] = useState<Date>(() => {
    const d = new Date();
    const day = d.getDay() || 7; // Monday = 1, Sunday = 7
    if (day !== 1) {
      d.setDate(d.getDate() - (day - 1));
    }
    d.setHours(0, 0, 0, 0);
    return d;
  });

  const [rangeFromDate, setRangeFromDate] = useState<string>(todayStr);
  const [rangeToDate, setRangeToDate] = useState<string>(() => addDaysToDateStr(todayStr, 13));

  const [roster, setRoster] = useState<DutyRosterShift[]>([]);
  const [shiftTemplates, setShiftTemplates] = useState<ShiftTemplate[]>(PREDEFINED_SHIFTS);
  const [isLoading, setIsLoading] = useState(true);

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
    if (!rangeFromDate || !rangeToDate || rangeFromDate > rangeToDate) return [];
    return enumerateDatesBetween(rangeFromDate, rangeToDate)
      .slice(0, 62)
      .map(({ dateStr }) => {
        const [y, m, d] = dateStr.split('-').map(Number);
        return new Date(y, m - 1, d);
      });
  }, [viewMode, currentWeekStart, rangeFromDate, rangeToDate]);

  const activeFromStr = displayDates[0]?.toLocaleDateString('en-CA') || todayStr;
  const activeToStr = displayDates[displayDates.length - 1]?.toLocaleDateString('en-CA') || activeFromStr;

  useEffect(() => {
    loadVisibleRoster();
  }, [activeFromStr, activeToStr, employeeId]);

  useEffect(() => {
    loadTemplates();

    const handleRosterUpdated = () => loadVisibleRoster();
    const handleShiftsUpdated = () => loadTemplates();

    window.addEventListener('hrms:roster-updated', handleRosterUpdated);
    window.addEventListener('hrms:shifts-updated', handleShiftsUpdated);

    return () => {
      window.removeEventListener('hrms:roster-updated', handleRosterUpdated);
      window.removeEventListener('hrms:shifts-updated', handleShiftsUpdated);
    };
  }, [activeFromStr, activeToStr, employeeId]);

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
    const data = await fetchRosterRange(activeFromStr, activeToStr, employeeId);
    setRoster(data.filter(s => s.isPublished !== false));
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

  const getShiftForCell = (dateStr: string) => {
    return roster.find(s => s.shiftDate === dateStr);
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Header Panel */}
      <div className="bg-white rounded-[32px] p-6 border border-slate-100 shadow-sm flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold font-display text-slate-800 flex items-center gap-2">
            <Calendar className="w-6 h-6 text-teal-600" />
            {language === 'te' ? 'నా డ్యూటీ రోస్టర్' : 'My Duty Roster'}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {language === 'te'
              ? 'కేటాయించిన షిఫ్ట్‌కు 30 నిమిషాల బఫర్; షిఫ్ట్ కేటాయించకపోతే ఉదయం 06:00 – 10:30 వరకు పంచ్-ఇన్ అందుబాటులో ఉంటుంది.'
              : 'Assigned shifts enforce a strict 30-min punch-in buffer; unassigned days allow flexible punch-in from 06:00 AM to 10:30 AM.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex bg-slate-100 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setViewMode('week')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${viewMode === 'week' ? 'bg-white text-teal-800 shadow-xs' : 'text-slate-500'}`}
            >
              {language === 'te' ? 'వారం' : 'Weekly'}
            </button>
            <button
              type="button"
              onClick={() => setViewMode('range')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${viewMode === 'range' ? 'bg-white text-teal-800 shadow-xs' : 'text-slate-500'}`}
            >
              {language === 'te' ? 'కస్టమ్ తేదీలు' : 'Custom Range'}
            </button>
          </div>

          {viewMode === 'week' ? (
            <div className="flex items-center gap-2 bg-slate-50 p-1 rounded-xl border border-slate-200">
              <button onClick={handlePrevWeek} className="p-2 text-slate-400 hover:text-slate-800 transition-colors cursor-pointer" title="Previous Week">
                <ChevronLeft className="w-4 h-4" />
              </button>
              <div className="px-4 py-1 text-xs font-bold text-slate-700 min-w-[140px] text-center">
                {currentWeekStart.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                {' - '}
                {(displayDates[displayDates.length - 1] || currentWeekStart).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
              </div>
              <button onClick={handleNextWeek} className="p-2 text-slate-400 hover:text-slate-800 transition-colors cursor-pointer" title="Next Week">
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-200">
              <span className="text-[10px] font-bold text-slate-400 uppercase">From</span>
              <input
                type="date"
                value={rangeFromDate}
                onChange={e => setRangeFromDate(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono font-bold text-slate-700"
              />
              <span className="text-[10px] font-bold text-slate-400 uppercase">To</span>
              <input
                type="date"
                value={rangeToDate}
                min={rangeFromDate}
                onChange={e => setRangeToDate(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono font-bold text-slate-700"
              />
            </div>
          )}
        </div>
      </div>

      {/* Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-7 gap-4">
        {isLoading ? (
          <div className="col-span-full p-12 text-center text-slate-400">Loading your schedule...</div>
        ) : (
          displayDates.map(d => {
            const dateStr = d.toLocaleDateString('en-CA');
            const shift = getShiftForCell(dateStr);
            const template = shift ? shiftTemplates.find(t => t.label === shift.shiftLabel) : null;
            const colorClass =
              shift?.colorClass ||
              template?.colorClass ||
              (shift?.shiftLabel === 'Off'
                ? 'bg-slate-100 text-slate-700 border-slate-200'
                : 'bg-teal-50 text-teal-800 border-teal-200');
            const isToday = todayStr === dateStr;

            return (
              <div
                key={dateStr}
                className={`bg-white rounded-2xl p-4 border shadow-sm flex flex-col gap-3 relative transition-all ${
                  isToday ? 'border-teal-400 ring-2 ring-teal-400/20 shadow-md' : 'border-slate-100 hover:border-slate-200'
                }`}
              >
                {isToday && (
                  <span className="absolute -top-2.5 right-3 bg-teal-600 text-white text-[9px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-xs">
                    Today
                  </span>
                )}

                <div className="flex flex-col items-center pb-3 border-b border-slate-100">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                    {d.toLocaleDateString('en-GB', { weekday: 'short' })}
                  </span>
                  <span className="text-lg font-bold text-slate-700">
                    {d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                  </span>
                </div>

                <div className="flex-1 flex flex-col items-center justify-center min-h-[90px]">
                  {shift ? (
                    shift.shiftLabel === 'Off' ? (
                      <div className="w-full flex flex-col items-center justify-center p-3 rounded-xl border border-slate-200 bg-slate-50 text-slate-600">
                        <span className="text-xs font-bold text-center">Weekly Off</span>
                        <span className="text-[10px] opacity-70 mt-1">Scheduled Off Day</span>
                      </div>
                    ) : (
                      <div className={`w-full flex flex-col items-center justify-center p-3 rounded-xl border border-solid ${colorClass}`}>
                        <div className="flex items-center gap-1 justify-center w-full">
                          <span className="text-xs font-bold text-center truncate">{shift.shiftLabel}</span>
                          {shift.isOvernight && <Moon className="w-3 h-3 text-indigo-700 shrink-0" />}
                        </div>
                        <div className="flex items-center gap-1 mt-1 opacity-90 font-mono">
                          <Clock className="w-3 h-3 shrink-0" />
                          <span className="text-[10px] font-bold">
                            {shift.shiftStart} - {shift.shiftEnd}
                            {shift.isOvernight && <span className="text-[8px] font-black ml-1 text-indigo-700">(+1)</span>}
                          </span>
                        </div>
                        {shift.notes && (
                          <span className="text-[9px] opacity-75 mt-1 text-center italic line-clamp-1" title={shift.notes}>
                            {shift.notes}
                          </span>
                        )}
                      </div>
                    )
                  ) : (
                    <div className="w-full flex flex-col items-center justify-center p-3 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 text-slate-500">
                      <span className="text-[11px] font-bold text-slate-600">Regular Schedule</span>
                      <div className="flex items-center gap-1 mt-1 opacity-75 font-mono">
                        <Clock className="w-3 h-3" />
                        <span className="text-[10px] font-semibold">09:00 - 17:00</span>
                      </div>
                      <span className="text-[9px] text-slate-400 mt-0.5">Standard Hours</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
