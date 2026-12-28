import type { DutyRosterShift } from '../../types';

export interface ShiftWindowStatus {
  allowed: boolean;
  shiftLabel: string;
  shiftStart: string;
  shiftEnd: string;
  windowStartStr: string;
  windowEndStr: string;
  cutoffTime: string;
  isEarly: boolean;
  isLate: boolean;
  message?: string;
}

const formatMins = (mins: number) => {
  const normalized = ((mins % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const displayH = h % 12 || 12;
  return `${String(displayH).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;
};

/**
 * Checks if current time is within the allowed punch-in window for the employee's shift.
 *
 * Rules:
 * 1. Assigned Duty Roster Shift (todayShift exists & !== 'Off'):
 *    - Strict 30-minute buffer around assigned shiftStart: [shiftStart - 30m, shiftStart + 30m].
 *    - Example: Shift starts at 09:00 -> opens 08:30 AM, closes at 09:30 AM.
 *    - After shiftStart + 30m -> direct punch-in locks; Missed Punch Request must be applied.
 *
 * 2. Unassigned Day (No Duty Roster shift assigned):
 *    - Open Morning/Day window: 06:00 AM to 10:30 AM (10:30 AM is the last direct punch-in cutoff).
 *    - Punch-in time snaps to the employee's effective 8-hr hour slot (6:00 to 10:00):
 *        * 06:00 - 06:30 -> 06:00 shift (06:00 - 14:00)
 *        * 06:31 - 07:30 -> 07:00 shift (07:00 - 15:00)
 *        * 07:31 - 08:30 -> 08:00 shift (08:00 - 16:00)  [e.g. 08:25 -> 08:00 shift]
 *        * 08:31 - 09:30 -> 09:00 shift (09:00 - 17:00)  [e.g. 08:45 -> 09:00 shift]
 *        * 09:31 - 10:30 -> 10:00 shift (10:00 - 18:00)  [last cutoff 10:30 AM]
 *    - Unassigned Afternoon slot: 01:00 PM - 01:30 PM (13:00 - 21:00)
 *    - Unassigned Night slot: 08:00 PM - 08:30 PM (20:00 - 04:00)
 *    - Outside these windows (e.g. 10:31 AM+): Missed Punch Request required.
 */
export function getShiftPunchInWindow(
  todayShift: DutyRosterShift | null,
  now: Date = new Date()
): ShiftWindowStatus {
  const istTimeStr = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
  const [istH, istM] = istTimeStr.split(':').map(Number);
  const currentMinutes = (Number.isFinite(istH) ? istH : now.getHours()) * 60 + (Number.isFinite(istM) ? istM : now.getMinutes());

  // 1. Assigned Duty Roster Shift
  if (todayShift) {
    if (todayShift.shiftLabel === 'Off') {
      return {
        allowed: false,
        shiftLabel: 'Off',
        shiftStart: '00:00',
        shiftEnd: '00:00',
        windowStartStr: '--:--',
        windowEndStr: 'Weekly Off',
        cutoffTime: 'Weekly Off',
        isEarly: false,
        isLate: false,
        message: 'Today is your scheduled Weekly Off.'
      };
    }

    const shiftLabel = todayShift.shiftLabel || 'Assigned Shift';
    const shiftStart = (todayShift.shiftStart || '09:00').slice(0, 5);
    const shiftEnd = (todayShift.shiftEnd || '17:00').slice(0, 5);

    const [startH, startM] = shiftStart.split(':').map(Number);
    const shiftStartMinutes = (isNaN(startH) ? 9 : startH) * 60 + (isNaN(startM) ? 0 : startM);

    const rawStart = shiftStartMinutes - 30;
    const rawEnd = shiftStartMinutes + 30;
    const windowStartMinutes = ((rawStart % 1440) + 1440) % 1440;
    const windowEndMinutes = ((rawEnd % 1440) + 1440) % 1440;

    const windowStartStr = formatMins(windowStartMinutes);
    const windowEndStr = formatMins(windowEndMinutes);

    const wrapsMidnight = windowStartMinutes > windowEndMinutes;
    const inWindow = wrapsMidnight
      ? currentMinutes >= windowStartMinutes || currentMinutes <= windowEndMinutes
      : currentMinutes >= windowStartMinutes && currentMinutes <= windowEndMinutes;

    if (!inWindow) {
      const distToStart = (windowStartMinutes - currentMinutes + 1440) % 1440;
      const distSinceEnd = (currentMinutes - windowEndMinutes + 1440) % 1440;
      const isEarly = distToStart <= distSinceEnd;

      if (isEarly) {
        return {
          allowed: false,
          shiftLabel,
          shiftStart,
          shiftEnd,
          windowStartStr,
          windowEndStr,
          cutoffTime: windowEndStr,
          isEarly: true,
          isLate: false,
          message: `${shiftLabel} starts at ${formatMins(shiftStartMinutes)}. Punch-in opens at ${windowStartStr} (30 mins before start).`
        };
      }

      return {
        allowed: false,
        shiftLabel,
        shiftStart,
        shiftEnd,
        windowStartStr,
        windowEndStr,
        cutoffTime: windowEndStr,
        isEarly: false,
        isLate: true,
        message: `Punch-in buffer closed at ${windowEndStr} (30 mins after ${formatMins(shiftStartMinutes)} start). Missed Punch must be applied.`
      };
    }

    return {
      allowed: true,
      shiftLabel,
      shiftStart,
      shiftEnd,
      windowStartStr,
      windowEndStr,
      cutoffTime: windowEndStr,
      isEarly: false,
      isLate: false
    };
  }

  // 2. No Shift Assigned in Duty Roster
  // Open morning/day window: 06:00 AM to 10:30 AM (last cutoff 10:30 AM)
  if (currentMinutes >= 6 * 60 && currentMinutes <= 10 * 60 + 30) {
    const slotHour = Math.min(10, Math.max(6, Math.ceil((currentMinutes - 30) / 60)));
    const endHour = slotHour + 8;
    const slotStart = `${String(slotHour).padStart(2, '0')}:00`;
    const slotEnd = `${String(endHour).padStart(2, '0')}:00`;

    return {
      allowed: true,
      shiftLabel: `Shift (${formatMins(slotHour * 60)})`,
      shiftStart: slotStart,
      shiftEnd: slotEnd,
      windowStartStr: '06:00 AM',
      windowEndStr: '10:30 AM',
      cutoffTime: '10:30 AM',
      isEarly: false,
      isLate: false
    };
  }

  // Unassigned Afternoon slot: 01:00 PM - 01:30 PM
  if (currentMinutes >= 13 * 60 && currentMinutes <= 13 * 60 + 30) {
    return {
      allowed: true,
      shiftLabel: 'Afternoon Shift',
      shiftStart: '13:00',
      shiftEnd: '21:00',
      windowStartStr: '01:00 PM',
      windowEndStr: '01:30 PM',
      cutoffTime: '01:30 PM',
      isEarly: false,
      isLate: false
    };
  }

  // Unassigned Night slot: 08:00 PM - 08:30 PM
  if (currentMinutes >= 20 * 60 && currentMinutes <= 20 * 60 + 30) {
    return {
      allowed: true,
      shiftLabel: 'Night Shift',
      shiftStart: '20:00',
      shiftEnd: '04:00',
      windowStartStr: '08:00 PM',
      windowEndStr: '08:30 PM',
      cutoffTime: '08:30 PM',
      isEarly: false,
      isLate: false
    };
  }

  // Before 06:00 AM when unassigned
  if (currentMinutes < 6 * 60) {
    return {
      allowed: false,
      shiftLabel: 'Unassigned Schedule',
      shiftStart: '06:00',
      shiftEnd: '14:00',
      windowStartStr: '06:00 AM',
      windowEndStr: '10:30 AM',
      cutoffTime: '10:30 AM',
      isEarly: true,
      isLate: false,
      message: 'Unassigned punch-in window opens at 06:00 AM (Last cutoff: 10:30 AM).'
    };
  }

  // Past cutoff when unassigned -> Missed Punch required (keep existing cutoffs & show clear next-shift context)
  let cutoffStr = '10:30 AM (Morning/Day)';
  let detailMsg = 'Direct punch-in is closed (Cutoff: 10:30 AM (Morning/Day)). Afternoon window is 01:00 PM–01:30 PM; otherwise submit a Missed Punch Request.';
  if (currentMinutes > 13 * 60 + 30 && currentMinutes < 20 * 60) {
    cutoffStr = '01:30 PM (Afternoon Shift)';
    detailMsg = 'Afternoon punch-in window closed at 01:30 PM (Night window opens 08:00 PM–08:30 PM). Submit a Missed Punch Request for late Afternoon entry.';
  } else if (currentMinutes > 20 * 60 + 30) {
    cutoffStr = '08:30 PM (Night Shift)';
    detailMsg = 'Direct punch-in is closed (Cutoff: 08:30 PM (Night Shift)). Please submit a Missed Punch Request.';
  }

  return {
    allowed: false,
    shiftLabel: 'Shift Closed',
    shiftStart: '--:--',
    shiftEnd: '--:--',
    windowStartStr: '--:--',
    windowEndStr: cutoffStr,
    cutoffTime: cutoffStr,
    isEarly: false,
    isLate: true,
    message: detailMsg
  };
}
