import { supabase } from '../supabase-client';
import { DB_TABLES } from '../../core/database.tables';
import { LeaveRequest, LeaveType } from '../../types';
import {
  getIstDateStr,
  getIstMonthStr,
  getPreviousIstDateStr,
  isValidAdvanceWeekOffDate,
} from '../../shared/utils/date-format';
import {
  buildLeaveAnnouncementText,
  buildLeaveNoticeTag,
  GROUP_ALL_CHANNEL_NAME,
  LEAVE_NOTICE_ATTACHMENT_TYPE,
} from '../utils/leave-announcement';

export interface LeaveApproverInfo {
  id?: string;
  name?: string;
}

const inFlightLeaveKeys = new Set<string>();

function toUtcDayEpochMs(dateStr: string): number {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return Date.UTC(y || 1970, (m || 1) - 1, d || 1);
}

function getInclusiveDayCount(fromDate: string, toDate: string): number {
  const diffMs = toUtcDayEpochMs(toDate) - toUtcDayEpochMs(fromDate);
  return Math.floor(diffMs / 86400000) + 1;
}

export async function submitLeaveRequest(empId: string, leave: Omit<LeaveRequest, 'id'>): Promise<void> {
  const flightKey = `${empId}_${leave.fromDate}_${leave.toDate}`;
  if (inFlightLeaveKeys.has(flightKey)) {
    throw new Error('Leave request is already being submitted. Please wait.');
  }
  inFlightLeaveKeys.add(flightKey);
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(leave.fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(leave.toDate)) {
      throw new Error('Invalid date format. Expected YYYY-MM-DD.');
    }
    if (leave.toDate < leave.fromDate) {
      throw new Error('To Date cannot be earlier than From Date.');
    }

    const todayIst = getIstDateStr();
    const yesterdayIst = getPreviousIstDateStr(todayIst);

    if (leave.type === 'weekoff') {
      if (!isValidAdvanceWeekOffDate(leave.fromDate, todayIst)) {
        throw new Error(
          'Week Off must be applied in advance (before the Week Off date). You cannot apply for today or a past/previous date.'
        );
      }
    } else if (leave.fromDate < yesterdayIst) {
      throw new Error(
        'You cannot apply for past dates beyond yesterday (retroactive applications allowed within 24 hours).'
      );
    }

    const diffDays = getInclusiveDayCount(leave.fromDate, leave.toDate);

    if (leave.type === 'weekoff') {
      if (diffDays > 2) {
        throw new Error('Week off cannot be applied for more than 2 consecutive days.');
      }
    } else if (['casual', 'sick', 'monthly', 'lop'].includes(leave.type)) {
      if (diffDays > 3) {
        throw new Error('Continuous leave cannot exceed 3 days. Longer leaves must be approved separately or marked as Absent.');
      }
    } else if (leave.type === 'paternity') {
      if (diffDays > 7) {
        throw new Error('Paternity leave can only be applied for up to 7 consecutive days at a time. After 7 days, you can re-apply for remaining days.');
      }
    } else if (leave.type === 'maternity' || leave.type === 'maternity_unpaid') {
      if (diffDays > 90) {
        throw new Error('Maternity leave cannot exceed 90 days.');
      }
    }

    // Anti-Spam & Overlap Check: Block duplicate submissions for the same dates
    const { data: existingRequests, error: checkErr } = await supabase
      .from(DB_TABLES.LEAVE_REQUESTS)
      .select('id, from_date, to_date, status, leave_type')
      .eq('employee_id', empId)
      .in('status', ['Pending', 'Approved', 'pending', 'approved']);

    if (checkErr) throw checkErr;

    if (existingRequests && existingRequests.length > 0) {
      for (const ex of existingRequests) {
        if (leave.fromDate <= ex.to_date && leave.toDate >= ex.from_date) {
          throw new Error(
            `You already have a leave request (${ex.status}) covering ${ex.from_date} to ${ex.to_date}. If you wish to re-apply, please cancel/delete your pending request first.`
          );
        }
      }
    }

    // Enforce monthly Week Off quota across already-pending and approved requests
    if (leave.type === 'weekoff') {
      const { data: empProfile } = await supabase
        .from(DB_TABLES.EMPLOYEES)
        .select('gender')
        .eq('id', empId)
        .maybeSingle();
      const maxWoPerMonth = String(empProfile?.gender || '').toLowerCase() === 'female' ? 3 : 2;
      const targetMonth = leave.fromDate.slice(0, 7);
      let usedWoInMonth = 0;
      (existingRequests || []).forEach((ex: any) => {
        if (String(ex.leave_type || '').toLowerCase() !== 'weekoff') return;
        const [sy, sm, sd] = String(ex.from_date).split('-').map(Number);
        const [ey, em, ed] = String(ex.to_date).split('-').map(Number);
        const c = new Date(Date.UTC(sy, (sm || 1) - 1, sd || 1));
        const e = new Date(Date.UTC(ey, (em || 1) - 1, ed || 1));
        let guard = 0;
        while (c <= e && guard < 10) {
          if (c.toISOString().slice(0, 7) === targetMonth) usedWoInMonth += 1;
          c.setUTCDate(c.getUTCDate() + 1);
          guard++;
        }
      });
      const reqWoDaysInMonth = (() => {
        let count = 0;
        const [sy, sm, sd] = leave.fromDate.split('-').map(Number);
        const [ey, em, ed] = leave.toDate.split('-').map(Number);
        const c = new Date(Date.UTC(sy, (sm || 1) - 1, sd || 1));
        const e = new Date(Date.UTC(ey, (em || 1) - 1, ed || 1));
        let guard = 0;
        while (c <= e && guard < 10) {
          if (c.toISOString().slice(0, 7) === targetMonth) count += 1;
          c.setUTCDate(c.getUTCDate() + 1);
          guard++;
        }
        return count;
      })();
      if (usedWoInMonth + reqWoDaysInMonth > maxWoPerMonth) {
        throw new Error(
          `Monthly Week Off limit reached (${usedWoInMonth}/${maxWoPerMonth} already used or pending for ${targetMonth}).`
        );
      }
    }

    const { data: insertedRow, error } = await supabase
      .from(DB_TABLES.LEAVE_REQUESTS)
      .insert([{
        employee_id: empId,
        leave_type: leave.type,
        from_date: leave.fromDate,
        to_date: leave.toDate,
        reason: leave.reason,
        status: 'Pending'
      }])
      .select('id')
      .single();

    if (error) throw error;

    // Race-condition safety: if two requests slipped past SELECT concurrently, delete the newer duplicate row immediately
    if (insertedRow?.id) {
      const { data: postRows } = await supabase
        .from(DB_TABLES.LEAVE_REQUESTS)
        .select('id, from_date, to_date, status')
        .eq('employee_id', empId)
        .in('status', ['Pending', 'Approved', 'pending', 'approved'])
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });

      const overlappingPost = (postRows || []).filter(
        r => leave.fromDate <= r.to_date && leave.toDate >= r.from_date
      );
      if (overlappingPost.length > 1 && overlappingPost[0].id !== insertedRow.id) {
        await supabase.from(DB_TABLES.LEAVE_REQUESTS).delete().eq('id', insertedRow.id);
      }
    }
  } finally {
    inFlightLeaveKeys.delete(flightKey);
  }
}

/** Cancel / Delete a pending leave request so employee can re-apply */
export async function deleteLeaveRequest(requestId: string, empId?: string): Promise<void> {
  let query = supabase
    .from(DB_TABLES.LEAVE_REQUESTS)
    .delete()
    .eq('id', requestId)
    .in('status', ['Pending', 'pending']);

  if (empId) {
    query = query.eq('employee_id', empId);
  }

  const { error } = await query;
  if (error) throw error;
}

async function postLeaveApprovalToGroupChat(params: {
  request: any;
  adminNote?: string;
  approver?: LeaveApproverInfo;
}): Promise<void> {
  try {
    const { request, adminNote, approver } = params;
    if (!request?.id || !request?.employee_id) return;

    // 1. Resolve employee profile dynamically from database
    const { data: empRow } = await supabase
      .from(DB_TABLES.EMPLOYEES)
      .select('id, name, designation')
      .eq('id', request.employee_id)
      .maybeSingle();

    const employeeName = empRow?.name || request.employee_id;
    const designation = empRow?.designation || null;

    // 2. Resolve a valid sender_id (FK -> sms_hrms_employees.id) & approver name dynamically
    let senderId = approver?.id?.trim() || '';
    let approverName = approver?.name?.trim() || '';

    if (senderId && !approverName) {
      const { data: approverRow } = await supabase
        .from(DB_TABLES.EMPLOYEES)
        .select('id, name')
        .eq('id', senderId)
        .maybeSingle();
      if (approverRow?.name) approverName = approverRow.name;
    }

    if (!senderId) {
      const { data: adminRows } = await supabase
        .from(DB_TABLES.EMPLOYEES)
        .select('id, name')
        .eq('role', 'admin')
        .order('created_at', { ascending: true })
        .limit(1);
      const firstAdmin = adminRows?.[0];
      if (firstAdmin?.id) {
        senderId = firstAdmin.id;
        if (!approverName) approverName = firstAdmin.name || firstAdmin.id;
      } else {
        senderId = request.employee_id;
      }
    }

    // 3. Find or auto-create the Company Group channel (`group_all`)
    const { data: existingChannels } = await supabase
      .from(DB_TABLES.CHAT_CHANNELS)
      .select('id')
      .eq('name', GROUP_ALL_CHANNEL_NAME)
      .eq('type', 'group')
      .order('created_at', { ascending: true })
      .limit(1);

    let channelId = existingChannels?.[0]?.id as string | undefined;
    if (!channelId) {
      const { data: createdChannel } = await supabase
        .from(DB_TABLES.CHAT_CHANNELS)
        .insert([{ name: GROUP_ALL_CHANNEL_NAME, type: 'group' }])
        .select('id')
        .single();
      channelId = createdChannel?.id;
    }
    if (!channelId) return;

    // 4. DB-level idempotency check using unique leave request tag
    const noticeTag = buildLeaveNoticeTag(request.id);
    const { data: alreadyPosted } = await supabase
      .from(DB_TABLES.CHAT_MESSAGES)
      .select('id')
      .eq('channel_id', channelId)
      .eq('attachment_name', noticeTag)
      .limit(1)
      .maybeSingle();

    if (alreadyPosted?.id) return;

    const text = buildLeaveAnnouncementText({
      employeeId: request.employee_id,
      employeeName,
      designation,
      leaveType: request.leave_type,
      fromDate: request.from_date,
      toDate: request.to_date,
      approverName: approverName || undefined,
      adminNote,
    });

    const { data: insertedMsg, error: msgErr } = await supabase
      .from(DB_TABLES.CHAT_MESSAGES)
      .insert([{
        channel_id: channelId,
        sender_id: senderId,
        text,
        attachment_type: LEAVE_NOTICE_ATTACHMENT_TYPE,
        attachment_name: noticeTag,
      }])
      .select('*')
      .single();

    if (msgErr) {
      console.warn('Leave notice chat insert warning:', msgErr.message);
      return;
    }

    // 5. Broadcast live to active Company Group subscribers cleanly
    if (insertedMsg) {
      const ch = supabase.channel(`chat_${channelId}`);
      await ch.send({
        type: 'broadcast',
        event: 'new_message',
        payload: insertedMsg,
      });
      await supabase.removeChannel(ch);
    }
  } catch (err) {
    // Non-blocking: leave approval itself already succeeded
    console.warn('Could not post leave approval announcement to group chat:', err);
  }
}

export async function updateLeaveRequestStatus(
  requestId: string,
  status: 'Approved' | 'Rejected',
  adminNote?: string,
  approver?: LeaveApproverInfo
): Promise<void> {
  const { data: request, error: fetchErr } = await supabase
    .from(DB_TABLES.LEAVE_REQUESTS)
    .select('*')
    .eq('id', requestId)
    .single();

  if (fetchErr) throw fetchErr;
  // Prevent duplicate balance deductions if request was already decided
  if (request && String(request.status || '').toLowerCase() !== 'pending') {
    return;
  }

  // Atomic optimistic lock on Pending status so concurrent clicks cannot double-approve
  const { data: updatedRows, error } = await supabase
    .from(DB_TABLES.LEAVE_REQUESTS)
    .update({ status: status, admin_note: adminNote || '' })
    .eq('id', requestId)
    .in('status', ['Pending', 'pending'])
    .select('id');

  if (error) throw error;
  if (!updatedRows || updatedRows.length === 0) {
    return;
  }

  if (status === 'Approved' && request) {
    const diffDays = getInclusiveDayCount(request.from_date, request.to_date);

    if (request.leave_type === 'monthly') {
      const monthStr = request.from_date.substring(0, 7); // YYYY-MM
      // Ensure the row exists or initialize it
      const { data: quota } = await supabase
        .from(DB_TABLES.MONTHLY_LEAVE_QUOTA)
        .select('*')
        .eq('employee_id', request.employee_id)
        .eq('month', monthStr)
        .maybeSingle();

      if (quota) {
        await supabase
          .from(DB_TABLES.MONTHLY_LEAVE_QUOTA)
          .update({ used: Number(quota.used || 0) + diffDays })
          .eq('id', quota.id);
      } else {
        await supabase
          .from(DB_TABLES.MONTHLY_LEAVE_QUOTA)
          .insert([{
            employee_id: request.employee_id,
            month: monthStr,
            allotted: 1,
            used: diffDays
          }]);
      }
    } else {
      const { data: balance } = await supabase
        .from(DB_TABLES.LEAVE_BALANCES)
        .select('*')
        .eq('employee_id', request.employee_id)
        .eq('leave_type', request.leave_type)
        .maybeSingle();

      if (balance) {
        await supabase
          .from(DB_TABLES.LEAVE_BALANCES)
          .update({ used: Number(balance.used || 0) + diffDays })
          .eq('id', balance.id);
      } else {
        let allotted = 0;
        if (request.leave_type === 'sick') allotted = 1;
        else if (request.leave_type === 'casual') allotted = 1;
        else if (request.leave_type === 'weekoff') {
          const { data: empGenderRow } = await supabase
            .from(DB_TABLES.EMPLOYEES)
            .select('gender')
            .eq('id', request.employee_id)
            .maybeSingle();
          allotted = String(empGenderRow?.gender || '').toLowerCase() === 'female' ? 3 : 2;
        }
        else if (request.leave_type === 'maternity' || request.leave_type === 'maternity_unpaid') allotted = 90;
        else if (request.leave_type === 'paternity') allotted = 15;
        else if (request.leave_type === 'lop') allotted = 0;

        await supabase
          .from(DB_TABLES.LEAVE_BALANCES)
          .insert([{
            employee_id: request.employee_id,
            leave_type: request.leave_type,
            total_allotted: allotted,
            used: diffDays
          }]);
      }
    }

    // Auto-sync approved leave into Attendance table using exact normalized DB statuses
    const [startYear, startMonth, startDay] = request.from_date.split('-').map(Number);
    const [endYear, endMonth, endDay] = request.to_date.split('-').map(Number);
    const cur = new Date(Date.UTC(startYear, startMonth - 1, startDay));
    const end = new Date(Date.UTC(endYear, endMonth - 1, endDay));

    const isWeekoff = request.leave_type === 'weekoff';
    const targetStatus = isWeekoff ? 'Weekoff' : 'Leave';
    const targetNote = isWeekoff ? 'Approved Week Off' : `Approved Leave: ${request.leave_type}`;

    while (cur <= end) {
      const dateStr = cur.toISOString().slice(0, 10);

      const { data: attList } = await supabase
        .from(DB_TABLES.ATTENDANCE)
        .select('id')
        .eq('employee_id', request.employee_id)
        .eq('date', dateStr)
        .order('session_number', { ascending: true });

      const att = attList?.[0];
      if (att) {
        await supabase
          .from(DB_TABLES.ATTENDANCE)
          .update({
            status: targetStatus,
            punch_note: targetNote
          })
          .eq('id', att.id);
      } else {
        await supabase
          .from(DB_TABLES.ATTENDANCE)
          .insert([{
            employee_id: request.employee_id,
            date: dateStr,
            status: targetStatus,
            punch_note: targetNote,
            session_number: 1
          }]);
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    // Broadcast approved leave announcement to Company Group (`group_all`)
    await postLeaveApprovalToGroupChat({ request, adminNote, approver });
  }
}

export async function updateLeaveBalances(empId: string, leaveType: LeaveType, allotted: number, used: number): Promise<void> {
  if (leaveType === 'monthly') {
    const currentMonth = getIstMonthStr();
    const { data: quota } = await supabase
      .from(DB_TABLES.MONTHLY_LEAVE_QUOTA)
      .select('id')
      .eq('employee_id', empId)
      .eq('month', currentMonth)
      .maybeSingle();
      
    if (quota) {
      await supabase
        .from(DB_TABLES.MONTHLY_LEAVE_QUOTA)
        .update({ allotted, used })
        .eq('id', quota.id);
    } else {
      await supabase
        .from(DB_TABLES.MONTHLY_LEAVE_QUOTA)
        .insert([{ employee_id: empId, month: currentMonth, allotted, used }]);
    }
    return;
  }

  const { data: balance, error: fetchErr } = await supabase
    .from(DB_TABLES.LEAVE_BALANCES)
    .select('id')
    .eq('employee_id', empId)
    .eq('leave_type', leaveType)
    .maybeSingle();

  if (fetchErr) throw fetchErr;

  if (balance) {
    const { error } = await supabase
      .from(DB_TABLES.LEAVE_BALANCES)
      .update({ total_allotted: allotted, used: used })
      .eq('id', balance.id);
    if (error) throw error;
  } else {
    const { error } = await supabase
      .from(DB_TABLES.LEAVE_BALANCES)
      .insert([{ employee_id: empId, leave_type: leaveType, total_allotted: allotted, used: used }]);
    if (error) throw error;
  }
}

export async function deductPenaltyLeave(empId: string, leaveType: LeaveType, penaltyDays: number): Promise<void> {
  const { data: balance, error: fetchErr } = await supabase
    .from(DB_TABLES.LEAVE_BALANCES)
    .select('*')
    .eq('employee_id', empId)
    .eq('leave_type', leaveType)
    .maybeSingle();

  if (fetchErr) throw fetchErr;

  if (balance) {
    const { error } = await supabase
      .from(DB_TABLES.LEAVE_BALANCES)
      .update({ used: Number(balance.used || 0) + penaltyDays })
      .eq('id', balance.id);
    if (error) throw error;
  } else {
    // If no record exists, create one with standard default allotted and the penalty as used
    let allotted = 0;
    if (leaveType === 'sick') allotted = 1;
    else if (leaveType === 'casual') allotted = 1;
    
    const { error } = await supabase
      .from(DB_TABLES.LEAVE_BALANCES)
      .insert([{ employee_id: empId, leave_type: leaveType, total_allotted: allotted, used: penaltyDays }]);
    if (error) throw error;
  }
}
