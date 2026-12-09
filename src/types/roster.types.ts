export interface ShiftTemplate {
  id?: string;
  label: string;
  start: string; // HH:mm
  end: string;   // HH:mm
  colorClass: string;
  isActive?: boolean;
  isOvernight?: boolean;
  displayOrder?: number;
}

export interface DutyRosterShift {
  id: string;
  employeeId: string;
  shiftDate: string; // YYYY-MM-DD
  shiftStart: string; // HH:MM
  shiftEnd: string; // HH:MM
  shiftLabel?: string;
  notes?: string;
  colorClass?: string;
  isPublished: boolean;
  isOvernight?: boolean;
}

export interface BulkAssignRosterRequest {
  employeeIds: string[];
  fromDate: string;
  toDate: string;
  daysOfWeek?: number[]; // 0=Sun..6=Sat
  shift: {
    shiftStart: string;
    shiftEnd: string;
    shiftLabel: string;
    notes?: string;
    colorClass?: string;
    isOvernight?: boolean;
    isPublished?: boolean;
  };
  mode?: 'overwrite' | 'fill_empty';
  skipApprovedLeaves?: boolean;
}

export interface BulkAssignRosterResult {
  assignedCount: number;
  skippedCount: number;
  shifts: DutyRosterShift[];
}
