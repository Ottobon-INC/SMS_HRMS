import { supabase } from '../../core/supabase';
import { DB_TABLES } from '../../core/database.tables';
import { AttendanceStatus, PunchType } from '../../types';
import { computeWorkedHours, getIstEpochMs, isNonOvernightSessionExpiredNextDay } from '../../shared/utils/date-format';

function getAuthHeader(): Record<string, string> {
  const token = localStorage.getItem('hrms_auth_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

const PUNCH_TYPE_COMPAT_MAP: Record<string, 'in_office' | 'out_of_office'> = {
  in_office: 'in_office',
  system_terminal: 'in_office',
  out_of_office: 'out_of_office',
  camp: 'out_of_office',
  field_visit: 'out_of_office',
};

function getIstNow(): { todayStr: string; timeStr: string } {
  const now = new Date();
  return {
    todayStr: now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
    timeStr: now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }),
  };
}

function getPreviousDateStr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  return dt.toISOString().slice(0, 10);
}

function isMissingColumnError(err: any): boolean {
  const msg = String(err?.message || '').toLowerCase();
  return err?.code === '42703' || err?.code === 'PGRST204' || msg.includes('column') && msg.includes('does not exist');
}

function isCheckConstraintError(err: any): boolean {
  return err?.code === '23514' || String(err?.message || '').toLowerCase().includes('check constraint');
}

function stripMissingColumns(payload: Record<string, any>, err: any): Record<string, any> | null {
  if (!isMissingColumnError(err)) return null;
  const msg = String(err?.message || '');
  const optionalCols = [
    'check_in_photo_url',
    'check_out_photo_url',
    'check_out_location',
    'check_out_lat_lng',
    'check_in_location',
    'check_in_lat_lng',
    'is_admin_override',
    'updated_at',
  ];
  const next = { ...payload };
  let removedAny = false;
  for (const col of optionalCols) {
    if (col in next && (msg.includes(col) || col.startsWith('check_out_'))) {
      delete next[col];
      removedAny = true;
    }
  }
  if (!removedAny) {
    for (const col of optionalCols) {
      if (col in next) {
        delete next[col];
        removedAny = true;
      }
    }
  }
  return removedAny ? next : null;
}

export async function autoPunchOutExpiredSessions(empId: string): Promise<void> {
  const { todayStr, timeStr: currentIstTime } = getIstNow();
  let directSucceeded = false;

  try {
    // 1. Find unclosed sessions WITH an actual check_in_time older than today (IST)
    const { data: openSessions, error: openErr } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .select('id, date, status, check_in_time, check_out_time, punch_note')
      .eq('employee_id', empId)
      .not('check_in_time', 'is', null)
      .is('check_out_time', null)
      .lt('date', todayStr)
      .order('date', { ascending: true });

    if (!openErr) {
      directSucceeded = true;
      if (openSessions && openSessions.length > 0) {
        // Prefetch employee roster shifts for open session dates to respect Night / Afternoon shift end times
        const openDates = Array.from(new Set(openSessions.map((s: any) => s.date).filter(Boolean)));
        const rosterMap = new Map<string, any>();
        if (openDates.length > 0) {
          const { data: rosterRows } = await supabase
            .from(DB_TABLES.DUTY_ROSTER)
            .select('shift_date, shift_start, shift_end, shift_label, is_overnight')
            .eq('employee_id', empId)
            .in('shift_date', openDates);
          (rosterRows || []).forEach((r: any) => rosterMap.set(r.shift_date, r));
        }

        const nowDate = new Date();
        for (const session of openSessions) {
          const stLower = String(session.status || '').toLowerCase();
          if (stLower === 'leave' || stLower === 'weekoff' || stLower === 'absent') continue;

          // Respect Night/Afternoon shifts crossing midnight while expiring abandoned Morning shifts next day (>= 05:00 IST / >= 16h)
          const rs = rosterMap.get(session.date);
          const shiftObj = rs
            ? { shiftStart: rs.shift_start, shiftEnd: rs.shift_end, shiftLabel: rs.shift_label, isOvernight: rs.is_overnight }
            : null;
          if (!isNonOvernightSessionExpiredNextDay(session.date, session.check_in_time, shiftObj, nowDate)) {
            continue;
          }

          const sessionDate = session.date;
          const monthStr = sessionDate.slice(0, 7);
          const [my, mm] = monthStr.split('-').map(Number);
          const monthEnd = `${monthStr}-${String(new Date(my, mm, 0).getDate()).padStart(2, '0')}`;

          // Count ALL unique prior mispunch dates in this month
          const [{ data: monthRecords }, { data: monthReqs }] = await Promise.all([
            supabase
              .from(DB_TABLES.ATTENDANCE)
              .select('id, date, punch_note, status, check_in_time')
              .eq('employee_id', empId)
              .gte('date', `${monthStr}-01`)
              .lte('date', monthEnd),
            supabase
              .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
              .select('missed_date, status, admin_note')
              .eq('employee_id', empId)
              .gte('missed_date', `${monthStr}-01`)
              .lte('missed_date', monthEnd)
          ]);

          const priorUniqueDates = new Set<string>();
          (monthRecords || []).forEach((r: any) => {
            if (!r.date || r.date >= sessionDate) return;
            const st = String(r.status || '').toLowerCase();
            if (st === 'leave' || st === 'weekoff' || st === 'absent') return;
            const noteLower = String(r.punch_note || '').toLowerCase();
            const hasMarker =
              noteLower.includes('auto punch-out') ||
              noteLower.includes('auto-closed by system') ||
              noteLower.includes('[missed punch') ||
              noteLower.includes('missed #');
            if (st === 'mispunch' || (hasMarker && (r.check_in_time || st === 'half-day'))) {
              priorUniqueDates.add(r.date);
            }
          });
          (monthReqs || []).forEach((m: any) => {
            if (!m.missed_date || m.missed_date >= sessionDate) return;
            const st = String(m.status || '').toLowerCase();
            const adm = String(m.admin_note || '').toLowerCase();
            if (st === 'approved' || st === 'pending' || (st === 'rejected' && (adm.includes('auto-resolved') || adm.includes('auto-expired')))) {
              priorUniqueDates.add(m.missed_date);
            }
          });

          const thisMissedNumber = priorUniqueDates.size + 1;

          // 2-Cycle Policy Rule: #1 & #2 Grace -> #3 Half-Day Cut -> #4 & #5 Grace -> #6+ Half-Day Cut
          const isHalfDayCut = thisMissedNumber === 3 || thisMissedNumber >= 6;
          const newStatus = isHalfDayCut ? 'Half-day' : normalizeDbStatus((session.status || 'Present') as AttendanceStatus);
          // Record the actual IST timestamp when Auto Punch-Out occurred
          const autoOutTime = getIstNow().timeStr || currentIstTime;
          const autoNote = `Auto Punch-Out (at ${autoOutTime} IST on ${todayStr}) - Missed #${thisMissedNumber}${isHalfDayCut ? ' (Half-Day deduction)' : ' (Grace)'}`;
          const finalNote = session.punch_note ? `${session.punch_note} | ${autoNote}` : autoNote;

          const { error: updErr } = await supabase
            .from(DB_TABLES.ATTENDANCE)
            .update({
              check_out_time: autoOutTime,
              status: newStatus,
              punch_note: finalNote
            })
            .eq('id', session.id);

          if (updErr) {
            directSucceeded = false;
            throw updErr;
          }

          // Auto-resolve any pending request for this date
          await supabase
            .from(DB_TABLES.MISSED_PUNCH_REQUESTS)
            .update({
              status: 'rejected',
              admin_note: `Auto-resolved: 24-hr cycle elapsed. Missed #${thisMissedNumber}: ${newStatus}.`,
              resolved_at: new Date().toISOString()
            })
            .eq('employee_id', empId)
            .eq('missed_date', sessionDate)
            .eq('status', 'pending');
        }
      }
    }
  } catch (err) {
    console.warn("Direct autoPunchOutExpiredSessions notice:", err);
  }

  if (directSucceeded) return;

  // REST API fallback only when direct query/update failed
  try {
    await fetch('/api/hrms/attendance/auto-expire-missed', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeader()
      },
      body: JSON.stringify({ empId })
    });
  } catch {}
}

export async function autoExpireMissedPunches(empId: string): Promise<void> {
  await autoPunchOutExpiredSessions(empId);
}

export async function checkMissedPunchOut(empId: string): Promise<{ missedDate: string; hasPending: boolean } | null> {
  // Automatically close any expired sessions in the background; never block punch-in
  await autoPunchOutExpiredSessions(empId);
  return null;
}

export async function clockInEmployee(
  empId: string, 
  location?: string, 
  latLng?: string,
  photoUrl?: string,
  punchType: PunchType = 'in_office',
  punchNote?: string
): Promise<void> {
  const { todayStr, timeStr } = getIstNow();

  // Check if employee is inactive BEFORE any fallback path so deactivated users can never bypass to REST
  const { data: empCheck } = await supabase
    .from(DB_TABLES.EMPLOYEES)
    .select('status')
    .eq('id', empId)
    .maybeSingle();

  if (empCheck && empCheck.status === 'inactive') {
    throw new Error("Account has been deactivated. Punch in is disabled.");
  }

  try {
    // Check today's sessions first: avoid inserting duplicate open row if already clocked in today
    const { data: existingSessions, error: sessErr } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .select('id, session_number, check_in_time, check_out_time')
      .eq('employee_id', empId)
      .eq('date', todayStr);

    if (sessErr) throw sessErr;

    const alreadyOpenToday = (existingSessions || []).find((s: any) => s.check_in_time && s.check_out_time === null);
    if (alreadyOpenToday) {
      return;
    }

    let nextSessionNumber = 1;
    if (existingSessions && existingSessions.length > 0) {
      const maxSession = Math.max(...existingSessions.map((s: any) => s.session_number || 1));
      nextSessionNumber = maxSession + 1;
    }

    const basePayload: Record<string, any> = {
      employee_id: empId,
      date: todayStr,
      status: 'Present',
      check_in_time: timeStr,
      check_in_location: location || null,
      check_in_lat_lng: latLng || null,
      punch_type: punchType,
      punch_note: punchNote || null,
      session_number: nextSessionNumber
    };
    if (photoUrl) basePayload.check_in_photo_url = photoUrl;

    let attemptPayload: Record<string, any> = { ...basePayload };
    for (let attempt = 0; attempt < 3; attempt++) {
      const { error } = await supabase
        .from(DB_TABLES.ATTENDANCE)
        .insert([attemptPayload]);

      if (!error) return;

      if (isCheckConstraintError(error) && attemptPayload.punch_type in PUNCH_TYPE_COMPAT_MAP) {
        const compatType = PUNCH_TYPE_COMPAT_MAP[attemptPayload.punch_type];
        if (compatType !== attemptPayload.punch_type) {
          const tag = attemptPayload.punch_type === 'system_terminal'
            ? '[System Terminal]'
            : attemptPayload.punch_type === 'camp'
              ? '[Camp Duty]'
              : '[Field Visit]';
          attemptPayload = {
            ...attemptPayload,
            punch_type: compatType,
            punch_note: attemptPayload.punch_note ? `${tag} ${attemptPayload.punch_note}` : tag,
          };
          continue;
        }
      }

      const stripped = stripMissingColumns(attemptPayload, error);
      if (stripped) {
        attemptPayload = stripped;
        continue;
      }

      throw error;
    }
  } catch (directErr) {
    console.warn("Direct clock-in failed, trying REST fallback:", directErr);
  }

  // REST API fallback
  const res = await fetch('/api/hrms/attendance/clock-in', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeader()
    },
    body: JSON.stringify({ empId, location, latLng, photoUrl, punchType, punchNote })
  }).catch(() => null);

  if (res && res.ok) return;
  const errBody = res ? await res.json().catch(() => ({})) : {};
  throw new Error(errBody?.error || 'Failed to record clock-in');
}

export async function clockOutEmployee(
  empId: string, 
  photoUrl?: string,
  location?: string,
  latLng?: string,
  punchNote?: string,
  status?: AttendanceStatus
): Promise<void> {
  const { todayStr, timeStr } = getIstNow();
  const normalizedStatus = status ? normalizeDbStatus(status) : undefined;

  let directCompleted = false;
  try {
    const { data: todaySessions, error: fetchErr } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .select('id, date, session_number, check_in_time, check_out_time, punch_note')
      .eq('employee_id', empId)
      .eq('date', todayStr)
      .order('session_number', { ascending: false });

    if (!fetchErr) {
      directCompleted = true;
      let activeSession = todaySessions?.find(s => Boolean(s.check_in_time) && s.check_out_time === null);

      // If no open session today, match ANY yesterday unclosed shift (Afternoon 13:00+ or Night 20:00+) within 18 hours
      if (!activeSession) {
        const yesterdayStr = getPreviousDateStr(todayStr);
        const { data: yesterdaySessions } = await supabase
          .from(DB_TABLES.ATTENDANCE)
          .select('id, date, session_number, check_in_time, check_out_time, punch_note')
          .eq('employee_id', empId)
          .eq('date', yesterdayStr)
          .is('check_out_time', null)
          .not('check_in_time', 'is', null)
          .order('session_number', { ascending: false });

        const nowMs = Date.now();
        activeSession = (yesterdaySessions || []).find((s: any) => {
          const startMs = getIstEpochMs(s.date, s.check_in_time);
          if (startMs === null) return false;
          const elapsedHrs = (nowMs - startMs) / 3600000;
          return elapsedHrs >= 0 && elapsedHrs <= 18;
        });
      }

      if (activeSession) {
        let payload: Record<string, any> = {
          check_out_time: timeStr
        };
        if (photoUrl) payload.check_out_photo_url = photoUrl;
        if (location) payload.check_out_location = location;
        if (latLng) payload.check_out_lat_lng = latLng;
        if (punchNote) {
          payload.punch_note = activeSession.punch_note ? `${activeSession.punch_note} | ${punchNote}` : punchNote;
        }
        if (normalizedStatus) payload.status = normalizedStatus;

        for (let attempt = 0; attempt < 3; attempt++) {
          const { error } = await supabase
            .from(DB_TABLES.ATTENDANCE)
            .update(payload)
            .eq('id', activeSession.id);
          if (!error) return;

          const stripped = stripMissingColumns(payload, error);
          if (stripped) {
            payload = stripped;
            continue;
          }
          throw error;
        }
      } else {
        throw Object.assign(
          new Error('No open check-in session found to punch out from. Please submit a Missed Punch-Out request if needed.'),
          { code: 'NO_OPEN_SESSION' }
        );
      }
    }
  } catch (directErr: any) {
    if (directErr?.code === 'NO_OPEN_SESSION') {
      throw directErr;
    }
    if (directCompleted) throw directErr;
    console.warn("Direct clock-out failed, trying REST fallback:", directErr);
  }

  // REST API fallback
  const res = await fetch('/api/hrms/attendance/clock-out', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeader()
    },
    body: JSON.stringify({ empId, photoUrl, location, latLng, punchNote, status: normalizedStatus || status })
  }).catch(() => null);

  if (res && res.ok) return;
  const errBody = res ? await res.json().catch(() => ({})) : {};
  throw new Error(errBody?.error || 'Failed to record clock-out');
}

export interface AdminAttendanceOverrideInput {
  empId: string;
  date: string;
  status: AttendanceStatus;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  punchNote?: string | null;
  punchType?: PunchType;
  sessionId?: string;
  consolidateSessions?: boolean;
  isAdminOverride?: boolean;
}

function normalizeDbStatus(status: AttendanceStatus): string {
  const s = String(status || 'present').toLowerCase();
  if (s === 'half-day') return 'Half-day';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function normalizeTimeValue(val?: string | null): string | null | undefined {
  if (val === undefined) return undefined;
  const trimmed = String(val || '').trim();
  if (!trimmed) return null;
  return /^\d{2}:\d{2}$/.test(trimmed) ? `${trimmed}:00` : trimmed;
}

export async function adminOverrideAttendance(input: AdminAttendanceOverrideInput): Promise<void> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('hrms_auth_token') : null;
  if (token) {
    try {
      const res = await fetch('/api/hrms/attendance/admin-override', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(input)
      });
      if (res.ok) return;
      const errJson = await res.json().catch(() => ({}));
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new Error(errJson.error || 'Admin permission required to modify attendance.');
      }
    } catch (apiErr: any) {
      if (apiErr?.message && !String(apiErr.message).includes('Failed to fetch')) {
        throw apiErr;
      }
    }
  }

  // Fallback: direct Supabase full-control update/insert
  const dbStatus = normalizeDbStatus(input.status);
  const normIn = normalizeTimeValue(input.checkInTime);
  const normOut = normalizeTimeValue(input.checkOutTime);
  const overrideMeta = {
    is_admin_override: input.isAdminOverride !== false,
    updated_at: new Date().toISOString()
  };

  const { data: existingRows, error: fetchErr } = await supabase
    .from(DB_TABLES.ATTENDANCE)
    .select('id, session_number')
    .eq('employee_id', input.empId)
    .eq('date', input.date)
    .order('session_number', { ascending: true });

  if (fetchErr) throw fetchErr;

  const targetRow = input.sessionId
    ? (existingRows || []).find((r: any) => r.id === input.sessionId)
    : (existingRows || [])[0];

  if (targetRow) {
    const updatePayload: any = {
      status: dbStatus,
      ...(normIn !== undefined ? { check_in_time: normIn } : {}),
      ...(normOut !== undefined ? { check_out_time: normOut } : {}),
      ...(input.punchNote !== undefined ? { punch_note: input.punchNote?.trim() || null } : {}),
      ...(input.punchType ? { punch_type: input.punchType } : {}),
      ...(input.consolidateSessions !== false && !input.sessionId ? { session_number: 1 } : {}),
      ...overrideMeta
    };

    let { error: updErr } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .update(updatePayload)
      .eq('id', targetRow.id);

    if (updErr) {
      const { is_admin_override, updated_at, ...legacyPayload } = updatePayload;
      const retry = await supabase.from(DB_TABLES.ATTENDANCE).update(legacyPayload).eq('id', targetRow.id);
      updErr = retry.error;
    }
    if (updErr) throw updErr;

    if (input.consolidateSessions !== false && !input.sessionId && (existingRows || []).length > 1) {
      const extraIds = (existingRows || []).filter((r: any) => r.id !== targetRow.id).map((r: any) => r.id);
      if (extraIds.length > 0) {
        await supabase.from(DB_TABLES.ATTENDANCE).delete().in('id', extraIds);
      }
    }
  } else {
    const insertPayload: any = {
      employee_id: input.empId,
      date: input.date,
      status: dbStatus,
      check_in_time: normIn ?? null,
      check_out_time: normOut ?? null,
      punch_note: input.punchNote !== undefined ? (input.punchNote?.trim() || null) : null,
      punch_type: input.punchType || 'in_office',
      session_number: 1,
      ...overrideMeta
    };

    let { error: insErr } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .insert([insertPayload]);

    if (insErr) {
      const { is_admin_override, updated_at, ...legacyPayload } = insertPayload;
      const retry = await supabase.from(DB_TABLES.ATTENDANCE).insert([legacyPayload]);
      insErr = retry.error;
    }
    if (insErr) throw insErr;
  }
}

export async function deleteAdminAttendanceRecord(params: {
  recordId?: string;
  empId?: string;
  date?: string;
}): Promise<void> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('hrms_auth_token') : null;
  if (token) {
    try {
      const res = await fetch('/api/hrms/attendance/admin-record', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(params)
      });
      if (res.ok) return;
      const errJson = await res.json().catch(() => ({}));
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new Error(errJson.error || 'Failed to delete attendance log.');
      }
    } catch (apiErr: any) {
      if (apiErr?.message && !String(apiErr.message).includes('Failed to fetch')) {
        throw apiErr;
      }
    }
  }

  if (params.recordId) {
    const { error } = await supabase.from(DB_TABLES.ATTENDANCE).delete().eq('id', params.recordId);
    if (error) throw error;
    return;
  }

  if (params.empId && params.date) {
    const { error } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .delete()
      .eq('employee_id', params.empId)
      .eq('date', params.date);
    if (error) throw error;
  }
}

export async function updateAttendanceRecord(
  empId: string,
  date: string,
  status: AttendanceStatus,
  checkIn?: string,
  checkOut?: string
): Promise<void> {
  await adminOverrideAttendance({
    empId,
    date,
    status,
    ...(checkIn !== undefined ? { checkInTime: checkIn } : {}),
    ...(checkOut !== undefined ? { checkOutTime: checkOut } : {}),
    consolidateSessions: true,
    isAdminOverride: true
  });
}

export async function forceCloseAttendanceSession(
  empId: string, 
  date: string, 
  time?: string
): Promise<void> {
  const normalizedTime = normalizeTimeValue(time) || '18:00:00';

  try {
    const { data: openRows, error: fetchErr } = await supabase
      .from(DB_TABLES.ATTENDANCE)
      .select('id, punch_note')
      .eq('employee_id', empId)
      .eq('date', date)
      .is('check_out_time', null);

    if (!fetchErr && openRows) {
      for (const row of openRows) {
        const nextNote = row.punch_note
          ? `${row.punch_note} | Force closed by admin`
          : 'Force closed by admin';
        const { error } = await supabase
          .from(DB_TABLES.ATTENDANCE)
          .update({
            check_out_time: normalizedTime,
            punch_note: nextNote
          })
          .eq('id', row.id);
        if (error) throw error;
      }
      return;
    }
  } catch (err) {
    console.warn("Direct force-close failed, trying REST fallback:", err);
  }

  // REST API fallback
  const res = await fetch('/api/hrms/attendance/force-close', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeader()
    },
    body: JSON.stringify({ empId, date, time: normalizedTime })
  }).catch(() => null);

  if (res && res.ok) return;
  const errBody = res ? await res.json().catch(() => ({})) : {};
  throw new Error(errBody?.error || 'Failed to force close attendance session');
}
