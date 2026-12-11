export const LEAVE_NOTICE_ATTACHMENT_TYPE = 'leave_notice';
export const GROUP_ALL_CHANNEL_NAME = 'group_all';

const LEAVE_TYPE_LABELS: Record<string, string> = {
  casual: 'Casual Leave (Paid)',
  sick: 'Sick Leave (Paid)',
  monthly: 'Monthly Leave (Paid)',
  weekoff: 'Week Off (Paid)',
  maternity: 'Maternity Leave (With Pay)',
  maternity_unpaid: 'Maternity Leave (Without Pay / LOP)',
  paternity: 'Paternity Leave (Paid)',
  lop: 'Loss of Pay (LOP)',
};

export function getLeaveTypeDisplayLabel(leaveType?: string | null): string {
  const normalized = String(leaveType || '').trim().toLowerCase();
  if (!normalized) return 'Leave';
  if (LEAVE_TYPE_LABELS[normalized]) return LEAVE_TYPE_LABELS[normalized];
  return normalized
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function formatLeaveDateDisplay(dateStr?: string | null): string {
  if (!dateStr) return 'N/A';
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return String(dateStr);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (isNaN(dt.getTime())) return String(dateStr);
  return dt.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function computeLeaveDayCount(fromDate?: string | null, toDate?: string | null): number {
  if (!fromDate || !toDate) return 1;
  const from = new Date(`${fromDate}T00:00:00Z`);
  const to = new Date(`${toDate}T00:00:00Z`);
  if (isNaN(from.getTime()) || isNaN(to.getTime()) || to < from) return 1;
  return Math.floor((to.getTime() - from.getTime()) / 86400000) + 1;
}

export function buildLeaveNoticeTag(requestId: string): string {
  return `leave:${requestId}`.slice(0, 255);
}

export interface LeaveAnnouncementInput {
  employeeId: string;
  employeeName: string;
  designation?: string | null;
  leaveType: string;
  fromDate: string;
  toDate: string;
  approverName?: string | null;
  adminNote?: string | null;
}

export function buildLeaveAnnouncementText(input: LeaveAnnouncementInput): string {
  const days = computeLeaveDayCount(input.fromDate, input.toDate);
  const fromFmt = formatLeaveDateDisplay(input.fromDate);
  const toFmt = formatLeaveDateDisplay(input.toDate);
  const dateRange =
    input.fromDate === input.toDate
      ? `${fromFmt} (${days} day)`
      : `${fromFmt} – ${toFmt} (${days} days)`;

  const empMeta = [input.employeeId, input.designation?.trim()].filter(Boolean).join(' • ');
  const employeeLine = empMeta ? `${input.employeeName} (${empMeta})` : input.employeeName;
  const typeLabel = getLeaveTypeDisplayLabel(input.leaveType);

  const lines = [
    'APPROVED LEAVE NOTICE',
    `Employee: ${employeeLine}`,
    `Leave Type: ${typeLabel}`,
    `Dates: ${dateRange}`,
  ];

  if (input.approverName?.trim()) {
    lines.push(`Approved By: ${input.approverName.trim()}`);
  }
  if (input.adminNote?.trim()) {
    lines.push(`Note: ${input.adminNote.trim()}`);
  }

  return lines.join('\n');
}

export interface ParsedLeaveNotice {
  isLeaveNotice: boolean;
  employeeLine?: string;
  leaveType?: string;
  datesLine?: string;
  approvedBy?: string;
  note?: string;
}

export function parseLeaveAnnouncementText(text?: string | null): ParsedLeaveNotice {
  if (!text) return { isLeaveNotice: false };
  const lines = String(text)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0 || !lines[0].toUpperCase().includes('APPROVED LEAVE NOTICE')) {
    return { isLeaveNotice: false };
  }

  const parsed: ParsedLeaveNotice = { isLeaveNotice: true };
  for (const line of lines.slice(1)) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();
    if (!val) continue;
    if (key === 'employee') parsed.employeeLine = val;
    else if (key === 'leave type') parsed.leaveType = val;
    else if (key === 'dates') parsed.datesLine = val;
    else if (key === 'approved by') parsed.approvedBy = val;
    else if (key === 'note') parsed.note = val;
  }

  return parsed;
}
