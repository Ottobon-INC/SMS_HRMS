import { supabase } from '../supabase-client';
import { DB_TABLES } from '../../core/database.tables';
import { DutyRosterShift, ShiftTemplate, BulkAssignRosterRequest, BulkAssignRosterResult } from '../../types';
import { PREDEFINED_SHIFTS } from '../../core/constants';

const SHIFTS_LOCAL_KEY = 'sms_hrms_shift_templates_custom';

function computeIsOvernight(start?: string, end?: string, label?: string): boolean {
  if (!start || !end || label === 'Off') return false;
  return end.slice(0, 5) <= start.slice(0, 5);
}

async function callRosterApi<T = any>(
  url: string,
  method: 'GET' | 'POST',
  body?: unknown
): Promise<T | null> {
  if (typeof window === 'undefined') return null;
  const token = localStorage.getItem('hrms_auth_token');
  if (!token) return null;

  try {
    const res = await fetch(url, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });

    if (res.ok) {
      return (await res.json()) as T;
    }

    const errJson = await res.json().catch(() => ({}));
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new Error(errJson.error || 'Duty roster request failed');
    }
  } catch (apiErr: any) {
    if (apiErr?.message && !String(apiErr.message).includes('Failed to fetch')) {
      throw apiErr;
    }
  }
  return null;
}

/**
 * Fetch all configured shift templates.
 * Checks Supabase dlabs.sms_hrms_shift_templates -> LocalStorage -> PREDEFINED_SHIFTS fallback
 */
export async function fetchShiftTemplates(): Promise<ShiftTemplate[]> {
  let localTemplates: ShiftTemplate[] = [];
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(SHIFTS_LOCAL_KEY);
      if (stored) {
        localTemplates = JSON.parse(stored);
      }
    } catch {}
  }

  try {
    const { data, error } = await supabase
      .from(DB_TABLES.SHIFT_TEMPLATES)
      .select('*')
      .eq('is_active', true)
      .order('display_order', { ascending: true });

    if (!error && Array.isArray(data) && data.length > 0) {
      const mapped: ShiftTemplate[] = data.map((row: any) => {
        const start = row.start_time?.slice(0, 5) || '09:00';
        const end = row.end_time?.slice(0, 5) || '17:00';
        return {
          id: row.id,
          label: row.label,
          start,
          end,
          colorClass: row.color_class,
          isActive: row.is_active,
          isOvernight: computeIsOvernight(start, end, row.label),
          displayOrder: row.display_order
        };
      });

      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(SHIFTS_LOCAL_KEY, JSON.stringify(mapped));
        } catch {}
      }
      return mapped;
    }
  } catch {}

  if (localTemplates.length > 0) {
    return localTemplates;
  }

  return PREDEFINED_SHIFTS;
}

/**
 * Save or update a shift template in LocalStorage and Supabase.
 */
export async function saveShiftTemplate(template: ShiftTemplate): Promise<void> {
  const start = template.start?.slice(0, 5) || '09:00';
  const end = template.end?.slice(0, 5) || '17:00';
  const isOvernight = computeIsOvernight(start, end, template.label);
  const cleanTemplate: ShiftTemplate = {
    ...template,
    start,
    end,
    isOvernight,
    isActive: true
  };

  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(SHIFTS_LOCAL_KEY);
      const list: ShiftTemplate[] = stored ? JSON.parse(stored) : [...PREDEFINED_SHIFTS];
      const existingIdx = list.findIndex(s => s.label === cleanTemplate.label);
      if (existingIdx >= 0) {
        list[existingIdx] = { ...list[existingIdx], ...cleanTemplate };
      } else {
        list.push({ ...cleanTemplate, displayOrder: list.length + 1 });
      }
      localStorage.setItem(SHIFTS_LOCAL_KEY, JSON.stringify(list));
      window.dispatchEvent(new CustomEvent('hrms:shifts-updated'));
    } catch {}
  }

  try {
    const basePayload = {
      label: cleanTemplate.label,
      start_time: cleanTemplate.start,
      end_time: cleanTemplate.end,
      color_class: cleanTemplate.colorClass,
      is_active: true
    };
    let { error } = await supabase
      .from(DB_TABLES.SHIFT_TEMPLATES)
      .upsert({ ...basePayload, updated_at: new Date().toISOString() }, { onConflict: 'label' });

    if (error) {
      const retry = await supabase
        .from(DB_TABLES.SHIFT_TEMPLATES)
        .upsert(basePayload, { onConflict: 'label' });
      error = retry.error;
    }

    if (error) {
      console.warn('Supabase shift template save notice:', error.message);
    }
  } catch (err) {
    console.warn('Supabase shift template save notice:', err);
  }
}

/**
 * Delete / deactivate a shift template by label
 */
export async function deleteShiftTemplate(label: string): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(SHIFTS_LOCAL_KEY);
      if (stored) {
        let list: ShiftTemplate[] = JSON.parse(stored);
        list = list.filter(s => s.label !== label);
        localStorage.setItem(SHIFTS_LOCAL_KEY, JSON.stringify(list));
        window.dispatchEvent(new CustomEvent('hrms:shifts-updated'));
      }
    } catch {}
  }

  try {
    const { error } = await supabase
      .from(DB_TABLES.SHIFT_TEMPLATES)
      .update({ is_active: false })
      .eq('label', label);
    if (error) {
      console.warn('Supabase shift template deactivate notice:', error.message);
    }
  } catch (err) {
    console.warn('Supabase shift template deactivate notice:', err);
  }
}

/**
 * Propagate timing changes to upcoming duty roster entries with the same label
 */
export async function propagateShiftTimingChanges(label: string, newStart: string, newEnd: string): Promise<number> {
  const todayStr = new Date().toLocaleDateString('en-CA');
  const start = newStart.slice(0, 5);
  const end = newEnd.slice(0, 5);
  const isOvernight = computeIsOvernight(start, end, label);

  try {
    let { data, error } = await supabase
      .from(DB_TABLES.DUTY_ROSTER)
      .update({
        shift_start: start,
        shift_end: end,
        is_overnight: isOvernight
      })
      .eq('shift_label', label)
      .gte('shift_date', todayStr)
      .select('id');

    if (error) {
      const retry = await supabase
        .from(DB_TABLES.DUTY_ROSTER)
        .update({
          shift_start: start,
          shift_end: end
        })
        .eq('shift_label', label)
        .gte('shift_date', todayStr)
        .select('id');
      data = retry.data;
      error = retry.error;
    }

    if (!error && data) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('hrms:roster-updated'));
      }
      return data.length;
    }
  } catch (err) {
    console.warn('Propagate timing notice:', err);
  }
  return 0;
}

/** Local-safe YYYY-MM-DD date arithmetic avoiding UTC drift */
export function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = (dateStr || '').split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function enumerateDatesBetween(fromDate: string, toDate: string, maxDays: number = 95): { dateStr: string; dayOfWeek: number }[] {
  if (!fromDate || !toDate || fromDate > toDate) return [];
  const [sy, sm, sd] = fromDate.split('-').map(Number);
  const [ey, em, ed] = toDate.split('-').map(Number);
  if (!sy || !sm || !sd || !ey || !em || !ed) return [];

  const cur = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  const res: { dateStr: string; dayOfWeek: number }[] = [];
  while (cur <= end && res.length < maxDays) {
    const dateStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
    res.push({ dateStr, dayOfWeek: cur.getDay() });
    cur.setDate(cur.getDate() + 1);
  }
  return res;
}

function mapRosterRow(row: any): DutyRosterShift {
  const start = row.shift_start?.slice(0, 5) || row.shift_start || '09:00';
  const end = row.shift_end?.slice(0, 5) || row.shift_end || '17:00';
  return {
    id: row.id,
    employeeId: row.employee_id,
    shiftDate: row.shift_date,
    shiftStart: start,
    shiftEnd: end,
    shiftLabel: row.shift_label,
    notes: row.notes,
    colorClass: row.color_class || undefined,
    isPublished: row.is_published,
    isOvernight: Boolean(row.is_overnight) || computeIsOvernight(start, end, row.shift_label)
  };
}

/**
 * Fetch duty roster entries for any custom date range [fromDate, toDate]
 */
export async function fetchRosterRange(fromDate: string, toDate: string, employeeId?: string): Promise<DutyRosterShift[]> {
  if (!fromDate || !toDate || fromDate > toDate) return [];

  try {
    const params = new URLSearchParams({ from: fromDate, to: toDate });
    if (employeeId) params.set('employeeId', employeeId);
    const apiJson = await callRosterApi<{ shifts?: any[] }>(`/api/hrms/roster?${params.toString()}`, 'GET');
    if (apiJson && Array.isArray(apiJson.shifts)) {
      return apiJson.shifts.map(mapRosterRow);
    }
  } catch {}

  let query = supabase
    .from(DB_TABLES.DUTY_ROSTER)
    .select('*')
    .gte('shift_date', fromDate)
    .lte('shift_date', toDate)
    .order('shift_date', { ascending: true });

  if (employeeId) {
    query = query.eq('employee_id', employeeId);
  }

  const { data, error } = await query;

  if (error) {
    console.error('Failed to fetch duty roster:', error);
    return [];
  }

  return (data || []).map(mapRosterRow);
}

/**
 * Fetch duty roster entries for a given 7-day week
 */
export async function fetchRoster(weekStartDate: string): Promise<DutyRosterShift[]> {
  const weekEndDateStr = addDaysToDateStr(weekStartDate, 6);
  return fetchRosterRange(weekStartDate, weekEndDateStr);
}

/**
 * Upsert a shift entry for an employee on a specific date.
 * Defaults isPublished to true so the employee immediately sees their timing.
 */
export async function upsertShiftEntry(shift: Omit<DutyRosterShift, 'id'>): Promise<void> {
  const start = shift.shiftStart.slice(0, 5);
  const end = shift.shiftEnd.slice(0, 5);
  const isPublished = shift.isPublished ?? true;
  const isOvernight = shift.isOvernight ?? computeIsOvernight(start, end, shift.shiftLabel);

  const fullPayload = {
    employee_id: shift.employeeId,
    shift_date: shift.shiftDate,
    shift_start: start,
    shift_end: end,
    shift_label: shift.shiftLabel || 'Custom Shift',
    notes: shift.notes || null,
    color_class: shift.colorClass || null,
    is_overnight: isOvernight,
    is_published: isPublished,
    updated_at: new Date().toISOString()
  };

  let { error } = await supabase
    .from(DB_TABLES.DUTY_ROSTER)
    .upsert(fullPayload, { onConflict: 'employee_id,shift_date' });

  if (error) {
    // Graceful fallback if SQL 10 hasn't added extended columns yet
    const { color_class, is_overnight, updated_at, ...legacyPayload } = fullPayload;
    const retry = await supabase
      .from(DB_TABLES.DUTY_ROSTER)
      .upsert(legacyPayload, { onConflict: 'employee_id,shift_date' });
    error = retry.error;
  }

  if (error) {
    throw error;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hrms:roster-updated', {
      detail: { employeeId: shift.employeeId, shiftDate: shift.shiftDate, shift }
    }));
  }
}

async function upsertRosterChunked(rows: any[]): Promise<any[]> {
  const CHUNK_SIZE = 200;
  const collected: any[] = [];
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    let upsertRes = await supabase
      .from(DB_TABLES.DUTY_ROSTER)
      .upsert(chunk, { onConflict: 'employee_id,shift_date' })
      .select('*');

    if (upsertRes.error) {
      const legacyChunk = chunk.map(({ color_class, is_overnight, updated_at, ...rest }) => rest);
      upsertRes = await supabase
        .from(DB_TABLES.DUTY_ROSTER)
        .upsert(legacyChunk, { onConflict: 'employee_id,shift_date' })
        .select('*');
    }

    if (upsertRes.error) {
      throw upsertRes.error;
    }
    if (Array.isArray(upsertRes.data)) {
      collected.push(...upsertRes.data);
    }
  }
  return collected;
}

/**
 * Bulk assign a shift across a custom date range (From Date -> To Date) for one or more employees
 */
export async function bulkAssignRoster(req: BulkAssignRosterRequest): Promise<BulkAssignRosterResult> {
  if (!req.employeeIds?.length || !req.fromDate || !req.toDate || req.fromDate > req.toDate) {
    return { assignedCount: 0, skippedCount: 0, shifts: [] };
  }

  const apiJson = await callRosterApi<{ assignedCount?: number; skippedCount?: number; shifts?: any[] }>(
    '/api/hrms/roster/bulk-assign',
    'POST',
    req
  );
  if (apiJson) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('hrms:roster-updated'));
    }
    return {
      assignedCount: apiJson.assignedCount || 0,
      skippedCount: apiJson.skippedCount || 0,
      shifts: (apiJson.shifts || []).map(mapRosterRow)
    };
  }

  // Fallback direct Supabase batch upsert (enforce 92-day max parity with backend)
  const dates = enumerateDatesBetween(req.fromDate, req.toDate, 93);
  if (dates.length === 0 || dates.length > 92) {
    throw new Error('Date range must be between 1 and 92 days');
  }
  const allowedDays = req.daysOfWeek && req.daysOfWeek.length > 0 ? new Set(req.daysOfWeek) : null;
  const targetDates = allowedDays ? dates.filter(d => allowedDays.has(d.dayOfWeek)) : dates;
  if (targetDates.length === 0) {
    return { assignedCount: 0, skippedCount: 0, shifts: [] };
  }

  const shiftLabel = req.shift.shiftLabel || 'Custom Shift';
  const shiftStart = req.shift.shiftStart.slice(0, 5);
  const shiftEnd = req.shift.shiftEnd.slice(0, 5);
  const isOvernight = req.shift.isOvernight ?? computeIsOvernight(shiftStart, shiftEnd, shiftLabel);
  const isPublished = req.shift.isPublished !== false;

  const [{ data: dbEmps }, { data: existingRows }, { data: approvedLeaves }] = await Promise.all([
    supabase.from(DB_TABLES.EMPLOYEES).select('id, status, joining_date').in('id', req.employeeIds),
    req.mode === 'fill_empty'
      ? supabase.from(DB_TABLES.DUTY_ROSTER).select('employee_id, shift_date').in('employee_id', req.employeeIds).gte('shift_date', req.fromDate).lte('shift_date', req.toDate)
      : Promise.resolve({ data: [] as any[] }),
    req.skipApprovedLeaves !== false
      ? supabase.from(DB_TABLES.LEAVE_REQUESTS).select('employee_id, from_date, to_date, status').in('employee_id', req.employeeIds).lte('from_date', req.toDate).gte('to_date', req.fromDate)
      : Promise.resolve({ data: [] as any[] })
  ]);

  const empMap = new Map((dbEmps || []).map((e: any) => [e.id, e]));
  const existingSet = new Set((existingRows || []).map((r: any) => `${r.employee_id}::${r.shift_date}`));
  const leaveMap = new Map<string, { from: string; to: string }[]>();
  (approvedLeaves || []).forEach((l: any) => {
    if (String(l.status || '').toLowerCase() === 'approved') {
      const arr = leaveMap.get(l.employee_id) || [];
      arr.push({ from: l.from_date, to: l.to_date });
      leaveMap.set(l.employee_id, arr);
    }
  });

  const rows: any[] = [];
  let skippedCount = 0;

  for (const empId of req.employeeIds) {
    const emp = empMap.get(empId);
    if (!emp || emp.status === 'inactive') {
      skippedCount += targetDates.length;
      continue;
    }
    const empLeaves = leaveMap.get(empId) || [];
    for (const { dateStr } of targetDates) {
      if (emp.joining_date && dateStr < emp.joining_date) {
        skippedCount++;
        continue;
      }
      if (req.skipApprovedLeaves !== false && empLeaves.some(lr => dateStr >= lr.from && dateStr <= lr.to)) {
        skippedCount++;
        continue;
      }
      if (req.mode === 'fill_empty' && existingSet.has(`${empId}::${dateStr}`)) {
        skippedCount++;
        continue;
      }
      rows.push({
        employee_id: empId,
        shift_date: dateStr,
        shift_start: shiftStart,
        shift_end: shiftEnd,
        shift_label: shiftLabel,
        notes: req.shift.notes || null,
        color_class: req.shift.colorClass || null,
        is_overnight: isOvernight,
        is_published: isPublished,
        updated_at: new Date().toISOString()
      });
    }
  }

  if (rows.length === 0) {
    return { assignedCount: 0, skippedCount, shifts: [] };
  }

  const upsertedData = await upsertRosterChunked(rows);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hrms:roster-updated'));
  }

  return {
    assignedCount: rows.length,
    skippedCount,
    shifts: upsertedData.map(mapRosterRow)
  };
}

/**
 * Bulk clear shifts across a custom date range
 */
export async function bulkClearRoster(
  employeeIds: string[],
  fromDate: string,
  toDate: string,
  daysOfWeek?: number[]
): Promise<number> {
  if (!employeeIds?.length || !fromDate || !toDate || fromDate > toDate) {
    return 0;
  }

  const apiJson = await callRosterApi<{ clearedCount?: number }>(
    '/api/hrms/roster/bulk-clear',
    'POST',
    { employeeIds, fromDate, toDate, daysOfWeek }
  );
  if (apiJson) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('hrms:roster-updated'));
    }
    return apiJson.clearedCount || 0;
  }

  let query = supabase
    .from(DB_TABLES.DUTY_ROSTER)
    .delete()
    .in('employee_id', employeeIds)
    .gte('shift_date', fromDate)
    .lte('shift_date', toDate);

  if (daysOfWeek && daysOfWeek.length > 0 && daysOfWeek.length < 7) {
    const allowed = new Set(daysOfWeek);
    const matching = enumerateDatesBetween(fromDate, toDate)
      .filter(d => allowed.has(d.dayOfWeek))
      .map(d => d.dateStr);
    if (matching.length === 0) return 0;
    query = query.in('shift_date', matching);
  }

  const { data, error } = await query.select('id');
  if (error) throw error;

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hrms:roster-updated'));
  }
  return (data || []).length;
}

/**
 * Delete a specific shift entry by ID
 */
export async function deleteShiftEntry(id: string): Promise<void> {
  const { error } = await supabase
    .from(DB_TABLES.DUTY_ROSTER)
    .delete()
    .eq('id', id);

  if (error) {
    throw error;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hrms:roster-updated'));
  }
}

/**
 * Delete shift entry for a specific employee and date (clear cell / revert to standard hours)
 */
export async function deleteShiftForCell(employeeId: string, shiftDate: string): Promise<void> {
  const { error } = await supabase
    .from(DB_TABLES.DUTY_ROSTER)
    .delete()
    .eq('employee_id', employeeId)
    .eq('shift_date', shiftDate);

  if (error) {
    throw error;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hrms:roster-updated', {
      detail: { employeeId, shiftDate, cleared: true }
    }));
  }
}

/**
 * Publish all shifts in any custom date range [fromDate, toDate]
 */
export async function publishRosterRange(fromDate: string, toDate: string): Promise<void> {
  if (!fromDate || !toDate || fromDate > toDate) return;

  const apiJson = await callRosterApi<{ success?: boolean }>(
    '/api/hrms/roster/publish',
    'POST',
    { fromDate, toDate }
  );
  if (apiJson) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('hrms:roster-updated'));
    }
    return;
  }

  const { error } = await supabase
    .from(DB_TABLES.DUTY_ROSTER)
    .update({ is_published: true })
    .gte('shift_date', fromDate)
    .lte('shift_date', toDate);

  if (error) {
    throw error;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('hrms:roster-updated'));
  }
}

/**
 * Publish all shifts in a given 7-day week
 */
export async function publishRoster(weekStartDate: string): Promise<void> {
  const weekEndDateStr = addDaysToDateStr(weekStartDate, 6);
  return publishRosterRange(weekStartDate, weekEndDateStr);
}
