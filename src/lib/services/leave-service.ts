import { supabase } from '../supabase-client';
import { DB_TABLES } from '../../core/database.tables';
import { LeaveRequest, LeaveType } from '../../types';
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

export async function submitLeaveRequest(empId: string, leave: Omit<LeaveRequest, 'id'>): Promise<void> {
  const flightKey = `${empId}_${leave.fromDate}_${leave.toDate}`;
  if (inFlightLeaveKeys.has(flightKey)) {
    throw new Error('Leave request is already being submitted. Please wait.');
  }
  inFlightLeaveKeys.add(flightKey);
  try {
    const from = new Date(leave.fromDate);
    const to = new Date(leave.toDate);
    const diffDays = Math.ceil((to.getTime() - from.getTime()) / (1000 * 3600 * 24)) + 1;
    
    if (['casual', 'sick', 'monthly', 'lop', 'weekoff'].includes(leave.type)) {
      if (leave.type === 'weekoff' && diffDays > 2) {
        throw new Error("Week off cannot be applied for more than 2 consecutive days.");
      } else if (diffDays > 3) {
        throw new Error("Continuous leave cannot exceed 3 days. Longer leaves must be approved separately or marked as Absent.");
      }
    } else if (leave.type === 'maternity' || leave.type === 'maternity_unpaid') {
      if (diffDays > 90) {
        throw new Error("Maternity leave cannot exceed 90 days.");
      }
    } else if (leave.type === 'paternity') {
      if (diffDays > 7) {
        throw new Error("Paternity leave can only be applied for up to 7 consecutive days at a time. After 7 days, you can re-apply for remaining days.");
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
      const reqFrom = from.getTime();
      const reqTo = to.getTime();

      for (const ex of existingRequests) {
        const exFrom = new Date(ex.from_date).getTime();
        const exTo = new Date(ex.to_date).getTime();

        // Overlap collision detected
        if (reqFrom <= exTo && reqTo >= exFrom) {
          throw new Error(
            `You already have a leave request (${ex.status}) covering ${ex.from_date} to ${ex.to_date}. If you wish to re-apply, please cancel/delete your pending request first.`
          );
        }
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

      const overlappingPost = (postRows || []).filter(r => {
        const rf = new Date(r.from_date).getTime();
        const rt = new Date(r.to_date).getTime();
        return from.getTime() <= rt && to.getTime() >= rf;
      });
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

  const { error } = await supabase
    .from(DB_TABLES.LEAVE_REQUESTS)
    .update({ status: status, admin_note: adminNote || '' })
    .eq('id', requestId);

  if (error) throw error;

  if (status === 'Approved' && request) {
    const from = new Date(request.from_date);
    const to = new Date(request.to_date);
    const diffDays = Math.ceil((to.getTime() - from.getTime()) / (1000 * 3600 * 24)) + 1;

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

    // Auto-sync approved leave into Attendance table
    const [startYear, startMonth, startDay] = request.from_date.split('-').map(Number);
    const [endYear, endMonth, endDay] = request.to_date.split('-').map(Number);
    const cur = new Date(startYear, startMonth - 1, startDay);
    const end = new Date(endYear, endMonth - 1, endDay);

    const isWeekoff = request.leave_type === 'weekoff';
    const targetStatus = isWeekoff ? 'weekoff' : 'leave';
    const targetNote = isWeekoff ? 'Approved Week Off' : `Approved Leave: ${request.leave_type}`;

    while (cur <= end) {
      const y = cur.getFullYear();
      const m = String(cur.getMonth() + 1).padStart(2, '0');
      const d = String(cur.getDate()).padStart(2, '0');
      const dateStr = `${y}-${m}-${d}`;

      const { data: attList } = await supabase
        .from(DB_TABLES.ATTENDANCE)
        .select('id')
        .eq('employee_id', request.employee_id)
        .eq('date', dateStr)
        .order('session_number', { ascending: true })
        .limit(1);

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
            punch_note: targetNote
          }]);
      }
      cur.setDate(cur.getDate() + 1);
    }

    // Broadcast approved leave announcement to Company Group (`group_all`)
    await postLeaveApprovalToGroupChat({ request, adminNote, approver });
  }
}

export async function updateLeaveBalances(empId: string, leaveType: LeaveType, allotted: number, used: number): Promise<void> {
  if (leaveType === 'monthly') {
    const currentMonth = new Date().toISOString().substring(0, 7);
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
