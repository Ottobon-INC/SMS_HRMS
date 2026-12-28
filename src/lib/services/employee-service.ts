import { supabase } from '../supabase-client';
import { DB_TABLES } from '../../core/database.tables';
import { Employee, LeaveBalance, LeaveType, LeaveStatus, AttendanceRecord, AttendanceStatus, CheckInLog, Payslip, MonthlyLeaveQuota } from '../../types';
import { computeWorkedHours, getIstDateStr, getIstEpochMs, getPreviousIstDateStr, getRequiredShiftHours } from '../../shared/utils/date-format';
import { hasMispunchMarker } from '../utils/attendance-mispunch';
import { mapDbOvertimeRow } from './overtime-service';

async function fetchAllSupabaseRowsPaged(table: string, orderCol: string = 'id', pageSize: number = 1000): Promise<any[]> {
  const all: any[] = [];
  let offset = 0;
  while (true) {
    let q = supabase.from(table).select('*').range(offset, offset + pageSize - 1);
    if (orderCol) q = q.order(orderCol, { ascending: true });
    const { data, error } = await q;
    if (error) break;
    const batch = data || [];
    all.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

export async function fetchAllEmployeesData(): Promise<Employee[]> {
  let emps: any[] = [];
  let attendanceList: any[] = [];
  let leavesList: any[] = [];
  let balancesList: any[] = [];
  let payrollList: any[] = [];
  let advancesList: any[] = [];
  let pinsList: any[] = [];
  let quotaList: any[] = [];
  let missedPunchesList: any[] = [];
  let dutyRosterList: any[] = [];
  let overtimeRequestsList: any[] = [];

  const token = typeof window !== 'undefined' ? localStorage.getItem('hrms_auth_token') : null;
  let fetchedFromDirectory = false;

  if (token) {
    try {
      const res = await fetch('/api/hrms/directory', {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (res.status === 401) {
        if (typeof window !== 'undefined') {
          localStorage.removeItem('hrms_auth_token');
          window.dispatchEvent(new CustomEvent('hrms:unauthorized'));
        }
        return [];
      }
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        if (Array.isArray(json.employees) && json.employees.length > 0) {
          emps = json.employees;
          attendanceList = json.sms_hrms_attendance || [];
          leavesList = json.sms_hrms_leave_requests || [];
          balancesList = json.sms_hrms_leave_balances || [];
          payrollList = json.sms_hrms_payroll || [];
          advancesList = json.sms_hrms_advance_requests || [];
          pinsList = json.sms_hrms_location_pins || [];
          quotaList = json.sms_hrms_monthly_leave_quota || [];
          missedPunchesList = json.sms_hrms_missed_punch_requests || [];
          dutyRosterList = json.sms_hrms_duty_roster || [];
          overtimeRequestsList = json.sms_hrms_overtime_requests || [];
          fetchedFromDirectory = true;
        }
      }
    } catch {
      // directory request failed, fallback to Supabase
    }
  }

  if (!fetchedFromDirectory) {
    const sanitizeCached = (raw: any[]): Employee[] => {
      return (raw || []).map((e: any) => ({
        ...e,
        payslips: e.payslips || [],
        leaveRequests: e.leaveRequests || [],
        attendanceRecords: e.attendanceRecords || [],
        checkInLogs: e.checkInLogs || [],
        locationPins: e.locationPins || [],
        advanceRequests: e.advanceRequests || []
      }));
    };

    if (!token) {
      const cached = typeof window !== 'undefined' ? localStorage.getItem('hrms_local_employees') : null;
      if (cached) {
        try {
          return sanitizeCached(JSON.parse(cached));
        } catch { }
      }
      return [];
    }

    const { data: dbEmps, error: empError } = await supabase
      .from(DB_TABLES.EMPLOYEES)
      .select('*')
      .order('id', { ascending: true });

    if (empError) {
      console.warn('Supabase directory fetch noticed:', empError.message);
      const cached = typeof window !== 'undefined' ? localStorage.getItem('hrms_local_employees') : null;
      if (cached) {
        try {
          return sanitizeCached(JSON.parse(cached));
        } catch { }
      }
      return [];
    }
    if (!dbEmps) return [];
    emps = dbEmps;

    attendanceList = await fetchAllSupabaseRowsPaged(DB_TABLES.ATTENDANCE, 'date');
    leavesList = await fetchAllSupabaseRowsPaged(DB_TABLES.LEAVE_REQUESTS, 'from_date');
    const { data: balances } = await supabase.from(DB_TABLES.LEAVE_BALANCES).select('*');
    const { data: payroll } = await supabase.from(DB_TABLES.PAYROLL).select('*');
    const { data: advances } = await supabase.from(DB_TABLES.ADVANCE_REQUESTS).select('*');
    const { data: pins } = await supabase.from(DB_TABLES.LOCATION_PINS).select('*');
    const { data: quotas } = await supabase.from(DB_TABLES.MONTHLY_LEAVE_QUOTA).select('*');
    missedPunchesList = await fetchAllSupabaseRowsPaged(DB_TABLES.MISSED_PUNCH_REQUESTS, 'missed_date');
    dutyRosterList = await fetchAllSupabaseRowsPaged(DB_TABLES.DUTY_ROSTER, 'shift_date');
    overtimeRequestsList = await fetchAllSupabaseRowsPaged(DB_TABLES.OVERTIME_REQUESTS, 'work_date').catch(() => []);

    balancesList = balances || [];
    payrollList = payroll || [];
    advancesList = advances || [];
    pinsList = pins || [];
    quotaList = quotas || [];
  }

  const currentMonth = new Date().toISOString().substring(0, 7);

  return emps.map(emp => {
    // Determine 1-year tenure eligibility & current IST month
    const todayIst = getIstDateStr();
    const currentMonthPrefix = todayIst.slice(0, 7);
    const joinDate = emp.joining_date ? new Date(emp.joining_date + 'T00:00:00') : null;
    const nowIstDate = new Date(todayIst + 'T00:00:00');
    let hasOneYearTenure = false;
    if (joinDate && !isNaN(joinDate.getTime())) {
      const oneYearAfterJoin = new Date(joinDate);
      oneYearAfterJoin.setFullYear(oneYearAfterJoin.getFullYear() + 1);
      hasOneYearTenure = nowIstDate >= oneYearAfterJoin;
    }

    // Tally approved leaves by exact calendar days inside the current month (splitting cross-month leaves cleanly)
    let currentMonthSickTaken = 0;
    let currentMonthCasualTaken = 0;
    let currentMonthLopTaken = 0;
    let currentMonthWeekoffTaken = 0;
    let totalMaternityPaidTaken = 0;
    let totalMaternityUnpaidTaken = 0;
    let totalPaternityTaken = 0;

    leavesList
      .filter(l => l.employee_id === emp.id && (l.status || '').toLowerCase() === 'approved')
      .forEach(l => {
        if (!l.from_date || !l.to_date) return;
        const [sy, sm, sd] = String(l.from_date).split('-').map(Number);
        const [ey, em, ed] = String(l.to_date).split('-').map(Number);
        const cur = new Date(sy, (sm || 1) - 1, sd || 1);
        const end = new Date(ey, (em || 1) - 1, ed || 1);
        if (isNaN(cur.getTime()) || isNaN(end.getTime()) || cur > end) return;

        let totalDays = 0;
        let currentMonthDays = 0;
        let guard = 0;
        while (cur <= end && guard < 400) {
          const y = cur.getFullYear();
          const mStr = String(cur.getMonth() + 1).padStart(2, '0');
          const dStr = `${y}-${mStr}-${String(cur.getDate()).padStart(2, '0')}`;
          totalDays += 1;
          if (dStr.startsWith(currentMonthPrefix)) {
            currentMonthDays += 1;
          }
          cur.setDate(cur.getDate() + 1);
          guard += 1;
        }

        const type = (l.leave_type || '').toLowerCase();
        if (currentMonthDays > 0) {
          if (type === 'sick') currentMonthSickTaken += currentMonthDays;
          else if (type === 'casual' || type === 'monthly') currentMonthCasualTaken += currentMonthDays;
          else if (type === 'lop') currentMonthLopTaken += currentMonthDays;
          else if (type === 'weekoff') currentMonthWeekoffTaken += currentMonthDays;
        }
        if (type === 'maternity') totalMaternityPaidTaken += totalDays;
        if (type === 'maternity_unpaid') totalMaternityUnpaidTaken += totalDays;
        if (type === 'paternity') totalPaternityTaken += totalDays;
      });

    // Map leave balances (1 CL and 1 SL per month only after 1 year of tenure, Week Off: 3 for women, 2 for men)
    const empBalances = balancesList.filter(b => b.employee_id === emp.id);
    const weekOffAllowed = emp.gender === 'female' ? 3 : 2;
    const leaveBalance: LeaveBalance = {
      sick: { allowed: hasOneYearTenure ? 1 : 0, taken: currentMonthSickTaken },
      casual: { allowed: hasOneYearTenure ? 1 : 0, taken: currentMonthCasualTaken },
      lop: { taken: currentMonthLopTaken },
      weekoff: { allowed: weekOffAllowed, taken: currentMonthWeekoffTaken }
    };
    if (emp.gender === 'female') {
      leaveBalance.maternity = { allowed: 90, taken: totalMaternityPaidTaken };
      leaveBalance.maternity_unpaid = { allowed: 90, taken: totalMaternityUnpaidTaken };
    } else if (emp.gender === 'male') {
      leaveBalance.paternity = { allowed: 15, taken: totalPaternityTaken };
    }
    empBalances.forEach(b => {
      const type = b.leave_type as LeaveType;
      if (type === 'maternity' && leaveBalance.maternity) {
        leaveBalance.maternity.allowed = b.total_allotted || 90;
      } else if (type === 'maternity_unpaid' && leaveBalance.maternity_unpaid) {
        leaveBalance.maternity_unpaid.allowed = b.total_allotted || 90;
      } else if (type === 'paternity' && leaveBalance.paternity) {
        leaveBalance.paternity.allowed = b.total_allotted || 15;
      }
    });

    // Map leave requests
    const empLeaves = leavesList
      .filter(l => l.employee_id === emp.id)
      .map(l => ({
        id: l.id,
        type: l.leave_type as LeaveType,
        fromDate: l.from_date,
        toDate: l.to_date,
        reason: l.reason,
        status: (l.status as string).toLowerCase() as LeaveStatus,
        submittedAt: l.created_at || l.submitted_at || l.from_date
      }));

    // Map duty roster shifts for this employee first so shift duration thresholds stay exact
    const empShifts = dutyRosterList
      .filter(s => s.employee_id === emp.id)
      .map(s => {
        const start = s.shift_start?.slice(0, 5) || s.shift_start;
        const end = s.shift_end?.slice(0, 5) || s.shift_end;
        return {
          id: s.id,
          employeeId: s.employee_id,
          shiftDate: s.shift_date,
          shiftStart: start,
          shiftEnd: end,
          shiftLabel: s.shift_label,
          notes: s.notes,
          colorClass: s.color_class || undefined,
          isPublished: s.is_published,
          isOvernight: s.is_overnight ?? (end <= start && s.shift_label !== 'Off')
        };
      });

    // Map attendance records and check-in logs
    const empAtt = attendanceList.filter(a => a.employee_id === emp.id);
    const attendanceRecords: AttendanceRecord[] = empAtt.map(a => {
      const isOverride = Boolean(a.is_admin_override);
      let recStatus = (a.status || 'present').toLowerCase() as AttendanceStatus;
      // If NOT an Admin manual override and NOT a mispunch/auto-punchout row, promote >= shift requirement to Present
      if (!isOverride && !hasMispunchMarker(a.punch_note) && recStatus !== 'mispunch') {
        const hrs = computeWorkedHours(a.check_in_time, a.check_out_time);
        const dayRoster = empShifts.find(s => s.shiftDate === a.date);
        const reqHrs = getRequiredShiftHours(dayRoster);
        if (hrs !== null && hrs >= reqHrs - 0.2) {
          recStatus = 'present';
        }
      }
      return {
        id: a.id,
        date: a.date,
        status: recStatus,
        note: a.check_in_time ? `Checked In: ${a.check_in_time}` : undefined,
        photoUrl: a.check_in_photo_url || undefined,
        punchNote: a.punch_note || undefined,
        checkInTime: a.check_in_time || undefined,
        checkOutTime: a.check_out_time || undefined,
        sessionNumber: a.session_number ?? 1,
        isAdminOverride: isOverride,
        updatedBy: a.updated_by || undefined
      };
    });

    const checkInLogs: CheckInLog[] = empAtt
      .filter(a => a.check_in_time)
      .map(a => {
        const totalHours = computeWorkedHours(a.check_in_time, a.check_out_time);
        return {
          id: a.id,
          date: a.date,
          checkInTime: a.check_in_time,
          checkOutTime: a.check_out_time,
          totalHours,
          checkInLocation: a.check_in_location || undefined,
          checkInLatLng: a.check_in_lat_lng || undefined,
          photoUrl: a.check_in_photo_url || undefined,
          checkOutLocation: a.check_out_location || undefined,
          checkOutLatLng: a.check_out_lat_lng || undefined,
          checkOutPhotoUrl: a.check_out_photo_url || undefined,
          punchType: (a.punch_type || 'in_office') as import('../../types').PunchType,
          punchNote: a.punch_note || undefined,
          sessionNumber: a.session_number || 1,
          isAdminOverride: Boolean(a.is_admin_override),
          updatedBy: a.updated_by || undefined
        };

      });

    const locationPins = pinsList
      .filter(p => p.employee_id === emp.id)
      .map(p => ({
        id: p.id,
        date: p.date,
        pinnedAt: p.pinned_at,
        label: p.label || undefined,
        latitude: p.latitude ? Number(p.latitude) : undefined,
        longitude: p.longitude ? Number(p.longitude) : undefined,
        locationName: p.location_name || undefined,
        photoUrl: p.photo_url || undefined,
        pinType: (p.pin_type || 'other') as import('../../types').PinType
      }));

    // Determine check-in status for today (IST) OR yesterday's open overnight shift (< 18h elapsed)
    const todayStr = getIstDateStr();
    const yesterdayStr = getPreviousIstDateStr(todayStr);
    const nowMs = Date.now();
    const isCheckedIn = empAtt.some(a => {
      if (!a.check_in_time || a.check_out_time) return false;
      if (a.date === todayStr) return true;
      if (a.date === yesterdayStr) {
        const startMs = getIstEpochMs(a.date, a.check_in_time);
        if (startMs !== null) {
          const elapsedHrs = (nowMs - startMs) / 3600000;
          return elapsedHrs >= 0 && elapsedHrs <= 18;
        }
      }
      return false;
    });

    // Map payslips sorted reverse-chronologically (latest month first)
    const empPayslips: Payslip[] = payrollList
      .filter(p => p.employee_id === emp.id)
      .map(p => ({
        id: p.id,
        month: p.month,
        basicPay: Number(p.basic_pay),
        allowances: Array.isArray(p.allowances) ? p.allowances : [],
        deductions: Array.isArray(p.deductions) ? p.deductions : [],
        advanceMoneyTaken: p.advance_money_taken,
        advanceMoneyAmount: Number(p.advance_money_amount),
        workingDays: p.working_days !== null && p.working_days !== undefined ? Number(p.working_days) : undefined,
        daysPresent: p.days_present !== null && p.days_present !== undefined ? Number(p.days_present) : undefined,
        leavesTaken: p.leaves_taken !== null && p.leaves_taken !== undefined ? Number(p.leaves_taken) : undefined,
        isManuallyEdited: Boolean(p.is_manually_edited),
        customFields: Array.isArray(p.custom_fields) ? p.custom_fields : [],
        statutorySnapshot: p.statutory_snapshot && typeof p.statutory_snapshot === 'object' ? p.statutory_snapshot : undefined
      }))
      .sort((a, b) => (b.month || '').localeCompare(a.month || ''));

    // Map monthly quota
    const empQuota = quotaList.find(q => q.employee_id === emp.id && q.month === currentMonth);
    let monthlyQuota: MonthlyLeaveQuota | undefined = undefined;
    if (empQuota) {
      monthlyQuota = {
        id: empQuota.id,
        month: empQuota.month,
        allotted: empQuota.allotted,
        used: empQuota.used,
        remaining: empQuota.allotted - empQuota.used
      };
    } else {
      // Create an empty virtual one for the UI if not fetched/initialized yet
      monthlyQuota = {
        id: 'virtual',
        month: currentMonth,
        allotted: 3,
        used: 0,
        remaining: 3
      };
    }

    return {
      id: emp.id,
      name: emp.name,
      email: emp.email,
      designation: emp.designation,
      joiningDate: emp.joining_date,
      basicSalary: Number(emp.basic_pay),
      role: emp.role as 'employee' | 'admin',
      password: emp.password,
      status: (emp.status || 'active') as 'active' | 'inactive',
      phone: emp.phone,
      gender: emp.gender as 'male' | 'female' | 'other' | undefined,
      experience: Number(emp.experience) || 0,
      bankDetails: emp.bank_details as any,
      panNo: emp.pan_no || '',
      pfUan: emp.pf_uan || '',
      esiNo: emp.esi_no || '',
      customPayrollFields: Array.isArray(emp.custom_payroll_fields) ? emp.custom_payroll_fields : [],
      isCheckedIn,
      leaveBalance,
      monthlyQuota,
      leaveRequests: empLeaves,
      attendanceRecords,
      checkInLogs,
      payslips: empPayslips,
      locationPins,
      advanceRequests: advancesList
        .filter(a => a.employee_id === emp.id)
        .map(a => {
          const amount = Number(a.amount);
          const repaymentMonths = Number(a.repayment_months || 1) as import('../../types').RepaymentTimeline;
          const monthlyInstallment = a.monthly_installment ? Number(a.monthly_installment) : Math.ceil(amount / repaymentMonths);
          const installmentsRemaining = a.installments_remaining ?? (a.status === 'deducted' || a.status === 'rejected' ? 0 : repaymentMonths);
          const hasExplicitPaid = a.paid_amount !== undefined && a.paid_amount !== null;
          const paidAmount = hasExplicitPaid
            ? Number(a.paid_amount)
            : a.status === 'deducted'
              ? amount
              : a.status === 'approved'
                ? Math.min(amount, Math.max(0, repaymentMonths - installmentsRemaining) * monthlyInstallment)
                : 0;
          const hasExplicitRemaining = a.remaining_amount !== undefined && a.remaining_amount !== null;
          const remainingAmount = hasExplicitRemaining
            ? Number(a.remaining_amount)
            : a.status === 'deducted' || a.status === 'rejected'
              ? 0
              : Math.max(0, amount - paidAmount);

          const rawOriginTs = a.approved_at || a.submitted_at || a.created_at;
          const fallbackTakenDate = rawOriginTs
            ? new Date(rawOriginTs).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
            : undefined;
          const takenDate = a.taken_date || fallbackTakenDate;
          const emiStartMonth = a.emi_start_month || (takenDate ? takenDate.slice(0, 7) : undefined);

          return {
            id: a.id,
            advanceType: (a.advance_type || 'salary') as 'salary' | 'medical',
            amount,
            reason: a.reason,
            status: a.status as any,
            submittedAt: a.submitted_at,
            approvedAt: a.approved_at,
            deductedInMonth: a.deducted_in_month,
            repaymentMonths,
            monthlyInstallment,
            installmentsRemaining,
            paidAmount,
            remainingAmount,
            adminNote: a.admin_note || undefined,
            addedBy: a.added_by || undefined,
            lastDeductedMonth: a.last_deducted_month || undefined,
            takenDate,
            emiStartMonth
          };
        }),
      missedPunchRequests: missedPunchesList
        .filter(m => m.employee_id === emp.id)
        .map(m => ({
          id: m.id,
          employeeId: m.employee_id,
          employeeName: emp.name,
          missedDate: m.missed_date,
          punchType: (m.punch_type || 'out') as 'in' | 'out',
          reason: m.reason,
          status: m.status as any,
          adminNote: m.admin_note,
          resolvedAt: m.resolved_at,
          resolvedBy: m.resolved_by,
          createdAt: m.created_at
        })),
      shifts: empShifts,
      overtimeRequests: overtimeRequestsList
        .filter(o => o.employee_id === emp.id)
        .map(o => mapDbOvertimeRow(o, new Map([[emp.id, emp.name]])))
    };

  });
}

export async function createEmployee(emp: Omit<Employee, 'isCheckedIn' | 'leaveBalance' | 'leaveRequests' | 'attendanceRecords' | 'checkInLogs' | 'payslips'>): Promise<void> {
  const { error } = await supabase
    .from(DB_TABLES.EMPLOYEES)
    .insert([{
      id: emp.id,
      name: emp.name,
      email: emp.email,
      password: emp.password || 'password',
      role: emp.role,
      designation: emp.designation,
      joining_date: emp.joiningDate,
      basic_pay: emp.basicSalary,
      status: emp.status || 'active',
      phone: emp.phone || null,
      gender: emp.gender || null,
      experience: emp.experience || 0,
      bank_details: emp.bankDetails || null,
      pan_no: emp.panNo ? emp.panNo.trim().toUpperCase() : null,
      pf_uan: emp.pfUan ? emp.pfUan.trim() : null,
      esi_no: emp.esiNo ? emp.esiNo.trim() : null,
      custom_payroll_fields: Array.isArray(emp.customPayrollFields) ? emp.customPayrollFields : []
    }]);

  if (error) {
    console.error("First insert failed:", error);
    // Fallback if the remote DB has not been migrated with status and phone columns
    const fallbackData = {
      id: emp.id,
      name: emp.name || 'Unknown',
      email: emp.email,
      password: emp.password || 'password',
      role: emp.role || 'employee',
      designation: emp.designation || 'Employee',
      joining_date: emp.joiningDate || new Date().toISOString().split('T')[0],
      basic_pay: Number(emp.basicSalary) || 0,
      gender: emp.gender || null,
      experience: emp.experience || 0
    };
    const { error: retryError } = await supabase
      .from(DB_TABLES.EMPLOYEES)
      .insert([fallbackData]);
    if (retryError) {
      console.error("Retry insert failed:", retryError);
      throw retryError;
    }
  }

  const initialBalances: any[] = [
    { employee_id: emp.id, leave_type: 'sick', total_allotted: 1, used: 0 },
    { employee_id: emp.id, leave_type: 'casual', total_allotted: 1, used: 0 }
  ];
  if (emp.gender === 'female') {
    initialBalances.push({ employee_id: emp.id, leave_type: 'maternity', total_allotted: 90, used: 0 });
  } else if (emp.gender === 'male') {
    initialBalances.push({ employee_id: emp.id, leave_type: 'paternity', total_allotted: 15, used: 0 });
  }
  await supabase.from(DB_TABLES.LEAVE_BALANCES).insert(initialBalances);
}

export async function updateEmployee(id: string, fields: Partial<Employee>): Promise<void> {
  const hasPayrollProfileFields =
    fields.bankDetails !== undefined ||
    fields.panNo !== undefined ||
    fields.pfUan !== undefined ||
    fields.esiNo !== undefined ||
    fields.customPayrollFields !== undefined;

  const hasCoreFields =
    fields.name !== undefined ||
    fields.email !== undefined ||
    fields.designation !== undefined ||
    fields.joiningDate !== undefined ||
    fields.basicSalary !== undefined ||
    fields.role !== undefined ||
    fields.password !== undefined ||
    fields.status !== undefined ||
    fields.phone !== undefined ||
    fields.gender !== undefined ||
    fields.experience !== undefined;

  // If payroll/statutory profile fields are being updated, route through backend admin API first
  if (hasPayrollProfileFields && typeof window !== 'undefined') {
    const token = localStorage.getItem('hrms_auth_token');
    if (token) {
      try {
        const res = await fetch(`/api/hrms/employees/${encodeURIComponent(id)}/payroll-profile`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({
            bankDetails: fields.bankDetails,
            panNo: fields.panNo,
            pfUan: fields.pfUan,
            esiNo: fields.esiNo,
            customPayrollFields: fields.customPayrollFields
          })
        });
        if (res.ok && !hasCoreFields) {
          return;
        }
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          if (res.status === 401 || res.status === 403) {
            throw new Error(errJson.error || 'Unauthorized');
          }
          // If schema missing or API error, throw clearly unless backend offline (502/404)
          if (res.status === 500 && errJson.details) {
            throw new Error(errJson.error || errJson.details);
          }
        }
      } catch (apiErr: any) {
        if (apiErr?.message && !String(apiErr.message).includes('Failed to fetch')) {
          throw apiErr;
        }
      }
    }
  }

  const updatePayload: any = {};
  if (fields.name !== undefined) updatePayload.name = fields.name;
  if (fields.email !== undefined) updatePayload.email = fields.email;
  if (fields.designation !== undefined) updatePayload.designation = fields.designation;
  if (fields.joiningDate !== undefined) updatePayload.joining_date = fields.joiningDate;
  if (fields.basicSalary !== undefined) updatePayload.basic_pay = fields.basicSalary;
  if (fields.role !== undefined) updatePayload.role = fields.role;
  if (fields.password !== undefined) updatePayload.password = fields.password;
  if (fields.status !== undefined) updatePayload.status = fields.status;
  if (fields.phone !== undefined) updatePayload.phone = fields.phone;
  if (fields.gender !== undefined) updatePayload.gender = fields.gender;
  if (fields.experience !== undefined) updatePayload.experience = fields.experience;
  if (fields.bankDetails !== undefined) updatePayload.bank_details = fields.bankDetails;
  if (fields.panNo !== undefined) updatePayload.pan_no = fields.panNo ? fields.panNo.trim().toUpperCase() : null;
  if (fields.pfUan !== undefined) updatePayload.pf_uan = fields.pfUan ? fields.pfUan.trim() : null;
  if (fields.esiNo !== undefined) updatePayload.esi_no = fields.esiNo ? fields.esiNo.trim() : null;
  if (fields.customPayrollFields !== undefined) updatePayload.custom_payroll_fields = fields.customPayrollFields;

  if (Object.keys(updatePayload).length > 0) {
    const { error } = await supabase
      .from(DB_TABLES.EMPLOYEES)
      .update(updatePayload)
      .eq('id', id);
    if (error) {
      throw error;
    }
  }
}

export async function deleteEmployee(id: string): Promise<void> {
  const { error } = await supabase
    .from(DB_TABLES.EMPLOYEES)
    .delete()
    .eq('id', id);
  if (error) throw error;
}

export async function toggleEmployeeStatus(id: string, status: 'active' | 'inactive'): Promise<void> {
  const { error } = await supabase
    .from(DB_TABLES.EMPLOYEES)
    .update({ status })
    .eq('id', id);
  if (error) {
    console.warn("Status toggle failed, likely because 'status' column is missing from remote DB.");
  }
}

export async function seedInitialDatabase() {
  // Remote database schema and tables are already provisioned on backend.
  // Avoid client-side PostgREST writes under RLS.
  return;
}
