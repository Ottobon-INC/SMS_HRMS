import React, { useState, useEffect } from 'react';
import { History, FileWarning, RefreshCw } from 'lucide-react';
import { Language, Employee, MissedPunchRequest } from '../types';
import { translations } from '../translations';
import { fetchEmployeeMissedPunches, submitMissedPunchRequest } from '../lib/services/missed-punch-service';

interface EmployeeMissedPunchesProps {
  language: Language;
  currentUser: Employee;
}

export default function EmployeeMissedPunches({ language, currentUser }: EmployeeMissedPunchesProps) {
  const t = translations[language];
  const [requests, setRequests] = useState<MissedPunchRequest[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  const [applyDate, setApplyDate] = useState('');
  const [applyType, setApplyType] = useState<'in' | 'out'>('out');
  const [applyReason, setApplyReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState(false);

  useEffect(() => {
    loadRequests();
  }, [currentUser.id]);

  const loadRequests = async () => {
    setIsLoading(true);
    try {
      const data = await fetchEmployeeMissedPunches(currentUser.id);
      setRequests(data);
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleApplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess(false);

    if (!applyDate) {
      setFormError(language === 'te' ? 'దయచేసి తేదీని ఎంచుకోండి.' : 'Please select a date.');
      return;
    }

    // Check date bounds in IST
    const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const isToday = applyDate === todayStr;

    if (applyDate > todayStr) {
      setFormError(language === 'te' ? 'భవిష్యత్తు తేదీలను ఎంచుకోలేరు.' : 'You cannot apply for future dates.');
      return;
    }

    if (applyType === 'out' && isToday) {
      setFormError(language === 'te' 
        ? 'ఈ రోజు కోసం మీరు డ్యాష్‌బోర్డ్ నుండి నేరుగా పంచ్-అవుట్ చేయవచ్చు. గత తేదీలకు మాత్రమే మిస్డ్ పంచ్-అవుట్ వర్తిస్తుంది.' 
        : 'For today, please punch out directly from the dashboard when leaving. Missed Punch-Out applies to unclosed past dates.');
      return;
    }

    // Check if a request already exists in state
    const alreadyExists = requests.some(r => r.missedDate === applyDate && r.punchType === applyType);
    if (alreadyExists) {
      setFormError(language === 'te' ? 'మీరు ఇప్పటికే ఈ తేదీ కోసం అభ్యర్థించారు.' : 'You have already submitted a request for this date and punch type.');
      return;
    }

    // Attendance state validation across all sessions on that date
    const dayRecords = (currentUser.attendanceRecords || []).filter(r => r.date === applyDate);
    const dayLogs = (currentUser.checkInLogs || []).filter(l => l.date === applyDate);
    const recordedCheckInTime = dayRecords.find(r => r.checkInTime)?.checkInTime || dayLogs.find(l => l.checkInTime)?.checkInTime;
    const hasCheckIn = Boolean(recordedCheckInTime);
    const dayRecord = dayRecords[0];

    if (applyType === 'out') {
      if (!hasCheckIn) {
        setFormError(language === 'te' 
          ? 'మీరు ఈ తేదీన పంచ్-ఇన్ చేయలేదు. పంచ్-ఇన్ చేయని రోజుకు మిస్డ్ పంచ్-అవుట్ వర్తించదు.' 
          : 'You did not punch-in on this date. You cannot apply for a Missed Punch-Out without an existing Punch-In.');
        return;
      }
      if (dayRecord?.status === 'leave') {
        setFormError(language === 'te' 
          ? 'ఈ తేదీన మీరు సెలవు (Leave) లో ఉన్నారు. సెలవు రోజున పంచ్-అవుట్ వర్తించదు.' 
          : 'You were marked On Leave on this date. Missed Punch-Out cannot be applied for leave days.');
        return;
      }
      if (dayRecord?.status === 'absent') {
        setFormError(language === 'te' 
          ? 'ఈ తేదీన మీరు రాలేదు (Absent). మీరు పనిచేసినట్లయితే దయచేసి మిస్డ్ పంచ్-ఇన్ అప్లై చేయండి.' 
          : 'You were marked Absent on this date. If you worked, please apply for Missed Punch-IN instead.');
        return;
      }
      if (dayRecord?.status === 'weekoff' || dayRecord?.status === 'holiday') {
        setFormError(language === 'te' 
          ? 'ఈ తేదీన వారాంతపు సెలవు (Week Off / Holiday). పంచ్-అవుట్ వర్తించదు.' 
          : 'This was a scheduled Week Off / Holiday. Missed Punch-Out is not applicable.');
        return;
      }
    } else if (applyType === 'in') {
      if (hasCheckIn) {
        setFormError(language === 'te' 
          ? `మీరు ఈ తేదీన ఇప్పటికే ${recordedCheckInTime} గంటలకు పంచ్-ఇన్ చేశారు.` 
          : `You already have a recorded punch-in on this date at ${recordedCheckInTime}.`);
        return;
      }
      if (dayRecord?.status === 'leave') {
        setFormError(language === 'te' 
          ? 'ఈ తేదీన మీరు అధికారికంగా సెలవు (Leave) లో ఉన్నారు. సెలవు రద్దు చేయాలనుకుంటే అడ్మిన్‌ను సంప్రదించండి.' 
          : 'You are officially marked On Leave on this date. If you cancelled your leave and worked, please contact Admin.');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      await submitMissedPunchRequest(currentUser.id, applyDate, applyType, applyReason);
      setFormSuccess(true);
      setApplyDate('');
      setApplyReason('');
      setApplyType('out');
      await loadRequests();
    } catch (err: any) {
      setFormError(err.message || 'Failed to submit request');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Date helpers for date picker (IST)
  const getTodayStr = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const getYesterdayStr = () => {
    const todayIst = getTodayStr();
    const [y, m, d] = todayIst.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      {/* Header */}
      <div className="bg-white rounded-[32px] p-6 sm:p-8 border border-slate-100 shadow-sm flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold font-display text-slate-800 flex items-center gap-2">
            <History className="w-6 h-6 text-teal-600" />
            {language === 'te' ? 'నా మిస్ అయిన పంచ్ అభ్యర్థనలు' : 'My Missed Punch Requests'}
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            {language === 'te' 
              ? 'మీరు సమర్పించిన మిస్ అయిన పంచ్ అవుట్ అభ్యర్థనల స్థితిని చూడండి.' 
              : 'Track the status of your submitted missed punch-out requests.'}
          </p>
        </div>
        <button
          onClick={loadRequests}
          disabled={isLoading}
          className="px-4 py-2 bg-slate-50 text-slate-600 hover:bg-slate-100 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          <span className="hidden sm:inline">{language === 'te' ? 'రిఫ్రెష్' : 'Refresh'}</span>
        </button>
      </div>

      {/* Policy Card (2-Cycle Rule matching Auto Punch-Out) */}
      <div className="bg-amber-50/60 border border-amber-200/80 rounded-2xl p-5 text-xs text-amber-900 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="font-bold flex items-center gap-2 text-amber-800">
            <FileWarning className="w-4 h-4 text-amber-600" />
            <span>{language === 'te' ? 'మిస్డ్ & ఆటో పంచ్-అవుట్ కటింగ్ నిబంధనలు (2-Cycle Policy):' : 'Missed Punch & Auto Punch-Out Deduction Policy (2 Cycles):'}</span>
          </div>
          <p className="text-amber-700 leading-relaxed">
            {language === 'te'
              ? 'సైకిల్ 1: #1 & #2 గ్రేస్ (₹0), #3 హాఫ్-డే కట్. సైకిల్ 2: #4 & #5 గ్రేస్ (₹0), #6 నుండి ప్రతి మిస్డ్ లేదా ఆటో పంచ్-అవుట్‌కు 0.5 రోజు కట్ అవుతుంది.'
              : 'Cycle 1: #1 & #2 Grace (₹0), #3 Half-Day Cut (0.5d). Cycle 2: #4 & #5 Grace (₹0), from #6 onwards every Missed Punch or Auto Punch-Out incurs a 0.5-day cut.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-[11px] font-mono shrink-0">
          <span className="bg-white/80 border border-amber-200 px-2.5 py-1 rounded-lg">1–2: Grace</span>
          <span className="bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-1 rounded-lg font-bold">3rd: 0.5d Cut</span>
          <span className="bg-white/80 border border-amber-200 px-2.5 py-1 rounded-lg">4–5: Grace</span>
          <span className="bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-1 rounded-lg font-bold">6+: 0.5d Cut</span>
        </div>
      </div>

      {/* Apply Form */}
      <div className="bg-white rounded-[32px] p-6 sm:p-8 border border-slate-100 shadow-sm">
        <h3 className="text-lg font-bold text-slate-800 mb-4 border-b border-slate-100 pb-4">
          {language === 'te' ? 'కొత్త అభ్యర్థన సమర్పించండి' : 'Apply for Mispunch Correction'}
        </h3>
        
        <form onSubmit={handleApplySubmit} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-2">
                {language === 'te' ? 'తేదీ' : 'Missed Date'}
              </label>
              <input 
                type="date"
                required
                max={applyType === 'in' ? getTodayStr() : getYesterdayStr()}
                value={applyDate}
                onChange={e => setApplyDate(e.target.value)}
                className="w-full border border-slate-200 bg-slate-50 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/20"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-2">
                {language === 'te' ? 'పంచ్ రకం' : 'Punch Type'}
              </label>
              <select
                value={applyType}
                onChange={e => setApplyType(e.target.value as 'in' | 'out')}
                className="w-full border border-slate-200 bg-slate-50 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/20"
              >
                <option value="out">{language === 'te' ? 'మిస్ అయిన పంచ్ అవుట్' : 'Missed Punch-Out'}</option>
                <option value="in">{language === 'te' ? 'మిస్ అయిన పంచ్ ఇన్' : 'Missed Punch-In'}</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-2">
              {language === 'te' ? 'కారణం (ఐచ్ఛికం)' : 'Reason (Optional)'}
            </label>
            <input 
              type="text"
              value={applyReason}
              onChange={e => setApplyReason(e.target.value)}
              placeholder={language === 'te' ? 'ఉదా: మర్చిపోయాను...' : 'e.g., Forgot to punch...'}
              className="w-full border border-slate-200 bg-slate-50 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/20"
            />
          </div>

          {formError && (
            <div className="p-3 bg-rose-50 border border-rose-100 text-rose-600 rounded-xl text-xs font-bold">
              {formError}
            </div>
          )}
          {formSuccess && (
            <div className="p-3 bg-emerald-50 border border-emerald-100 text-emerald-600 rounded-xl text-xs font-bold">
              {language === 'te' ? 'విజయవంతంగా సమర్పించబడింది!' : 'Successfully submitted request!'}
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-6 py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-colors disabled:opacity-50"
            >
              {isSubmitting ? (language === 'te' ? 'పంపుతున్నారు...' : 'Submitting...') : (language === 'te' ? 'సమర్పించండి' : 'Submit Request')}
            </button>
          </div>
        </form>
      </div>

      <div className="bg-white rounded-[32px] p-6 sm:p-8 border border-slate-100 shadow-sm">
        {isLoading ? (
          <div className="py-8 text-center text-slate-500 text-xs font-bold uppercase tracking-widest animate-pulse">
            Loading...
          </div>
        ) : requests.length === 0 ? (
          <div className="py-12 text-center text-slate-500 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
            <FileWarning className="w-8 h-8 mx-auto text-slate-300 mb-2" />
            {language === 'te' ? 'మీరు ఎలాంటి అభ్యర్థనలు సమర్పించలేదు' : 'You have not submitted any missed punch requests.'}
          </div>
        ) : (
          <div className="space-y-4">
            {requests.map(req => {
              const isPending = req.status === 'pending';
              const isApproved = req.status === 'approved';

              return (
                <div key={req.id} className="p-5 border rounded-2xl bg-white shadow-sm hover:shadow-md transition-shadow">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-3 mb-1">
                        <span className="text-sm font-bold text-slate-800">{req.missedDate}</span>
                        <span className={`text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${
                          req.punchType === 'in' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}>
                          {req.punchType === 'in' ? 'PUNCH-IN' : 'PUNCH-OUT'}
                        </span>
                        <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full ${
                          isPending ? 'bg-amber-100 text-amber-700' : 
                          isApproved ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'
                        }`}>
                          {req.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500">
                        {language === 'te' ? 'సమర్పించిన తేదీ:' : 'Submitted on:'} {new Date(req.createdAt).toLocaleDateString()}
                      </p>
                    </div>
                    
                    {(req.reason || req.adminNote) && (
                      <div className="text-xs space-y-1 bg-slate-50 p-3 rounded-xl border border-slate-100 sm:max-w-xs w-full">
                        {req.reason && (
                          <p className="text-slate-600"><span className="font-bold">Reason:</span> {req.reason}</p>
                        )}
                        {req.adminNote && (
                          <p className="text-slate-600"><span className="font-bold">Admin Note:</span> {req.adminNote}</p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
