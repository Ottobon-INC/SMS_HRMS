import { PunchType } from './common.types';

export type AttendanceStatus = 'present' | 'absent' | 'half-day' | 'leave' | 'holiday' | 'mispunch' | 'weekoff';

export interface CheckInLog {
  id: string;
  date: string; // YYYY-MM-DD
  checkInTime: string; // HH:MM:SS
  checkOutTime: string | null; // HH:MM:SS
  totalHours: number | null; // Decimal hours
  checkInLocation?: string; // e.g. "Visakhapatnam, AP"
  checkInLatLng?: string; // e.g. "17.7,83.3"
  photoUrl?: string; // base64 photo data
  checkOutLocation?: string;
  checkOutLatLng?: string;
  checkOutPhotoUrl?: string; // check-out photo
  punchType?: PunchType; // 'in_office' | 'out_of_office'
  punchNote?: string;
  sessionNumber?: number;
  isAdminOverride?: boolean;
  updatedBy?: string;
}

export interface AttendanceRecord {
  id?: string;
  date: string; // YYYY-MM-DD
  status: AttendanceStatus;
  note?: string;
  photoUrl?: string;
  punchNote?: string;
  checkInTime?: string;
  checkOutTime?: string | null;
  sessionNumber?: number;
  isAdminOverride?: boolean;
  updatedBy?: string;
}

// Missed Punch Correction Requests
export type MissedPunchStatus = 'pending' | 'approved' | 'rejected';
export type MissedPunchCorrectionType = 'in' | 'out';

export interface MissedPunchRequest {
  id: string;
  employeeId: string;
  employeeName?: string;       // joined for admin display
  missedDate: string;          // YYYY-MM-DD
  punchType: MissedPunchCorrectionType;
  reason?: string;
  status: MissedPunchStatus;
  adminNote?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  createdAt: string;
}

export type OvertimeStatus = 'pending' | 'approved' | 'rejected';

export interface OvertimeRequest {
  id: string;
  employeeId: string;
  employeeName?: string;
  employeeDesignation?: string;
  attendanceId?: string;
  workDate: string; // YYYY-MM-DD
  shiftLabel?: string;
  scheduledHours: number;
  checkInTime?: string;
  checkOutTime?: string;
  totalWorkedHours: number;
  claimedOtHours: number;
  approvedOtHours?: number;
  hourlyRateSnapshot?: number;
  otMultiplier: number;
  otAmount?: number;
  reasonCategory: string;
  reasonDetails?: string;
  checkInLocation?: string;
  checkOutLocation?: string;
  checkInPhotoUrl?: string;
  checkOutPhotoUrl?: string;
  status: OvertimeStatus;
  adminNote?: string;
  resolvedBy?: string;
  resolvedAt?: string;
  createdAt: string;
}
